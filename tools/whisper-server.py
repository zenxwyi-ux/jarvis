#!/usr/bin/env python3
"""
Faster-Whisper STT Server for JARVIS
Real-time speech-to-text using faster-whisper with high sensitivity
"""

import asyncio
import base64
import json
import logging
import os
import signal
import sys
import traceback
import uuid
from datetime import datetime
from typing import Optional

import numpy as np
import websockets
from faster_whisper import WhisperModel

logging.basicConfig(
    level=logging.INFO, format="[Whisper] %(asctime)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

MODEL_SIZE = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE", "int8")
SERVER_HOST = os.environ.get("WHISPER_HOST", "0.0.0.0")
SERVER_PORT = int(os.environ.get("WHISPER_PORT", "8765"))

AUDIODIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audio")
os.makedirs(AUDIODIR, exist_ok=True)

clients: dict[str, dict] = {}
audio_buffers: dict[str, list[bytes]] = {}

whisper_model: Optional[WhisperModel] = None


def load_model():
    global whisper_model
    logger.info(
        f"Loading Whisper model: {MODEL_SIZE} on {DEVICE} with {COMPUTE_TYPE} compute"
    )
    try:
        whisper_model = WhisperModel(
            MODEL_SIZE, device=DEVICE, compute_type=COMPUTE_TYPE
        )
        logger.info("Model loaded successfully")
    except Exception as e:
        logger.error(f"Failed to load model: {e}")
        traceback.print_exc()
        sys.exit(1)


def transcribe_audio(audio_data: bytes) -> dict:
    """Transcribe audio data and return result with metadata"""
    if not whisper_model:
        return {"text": "", "error": "Model not loaded"}

    if len(audio_data) < 5000:
        logger.warning(f"Audio too small: {len(audio_data)} bytes, skipping")
        return {"text": "", "error": "Audio chunk too small", "skipped": True}

    audio_path = os.path.join(AUDIODIR, f"{uuid.uuid4()}.webm")

    try:
        with open(audio_path, "wb") as f:
            f.write(audio_data)

        try:
            logger.info(f"Transcribing {len(audio_data)} bytes...")
            segments, info = whisper_model.transcribe(
                audio_path,
                language="en",
                beam_size=5,
                vad_filter=False,
                word_timestamps=False,
            )

            text = " ".join([seg.text.strip() for seg in segments])

            if text:
                logger.info(f"Got: '{text[:50]}...'")
                result = {
                    "text": text,
                    "language": info.language,
                    "language_probability": round(info.language_probability, 3),
                    "duration": round(info.duration, 2) if info.duration else 0,
                }
            else:
                result = {"text": "", "language": "en"}

            return result
        except Exception as trans_err:
            err_msg = str(trans_err).lower()
            if "invalid data" in err_msg or "corrupt" in err_msg:
                logger.warning(f"[SERVER] Audio Fragment Corrupt - Retrying...")
                return {
                    "text": "",
                    "error": "Audio Fragment Corrupt - Retrying...",
                    "corrupt": True,
                }
            raise

    except Exception as e:
        logger.error(f"Transcription error: {e}")
        return {"text": "", "error": str(e)}
    finally:
        if os.path.exists(audio_path):
            try:
                os.remove(audio_path)
            except:
                pass


async def handle_transcribe(websocket, data: dict):
    """Handle transcription request"""
    audio_b64 = data.get("audio", "")

    if not audio_b64:
        logger.warning("No audio data in request")
        await websocket.send(
            json.dumps({"type": "error", "message": "No audio data provided"})
        )
        return

    try:
        if "," in audio_b64:
            audio_b64 = audio_b64.split(",")[1]

        audio_data = base64.b64decode(audio_b64)
        logger.info(
            f"Received audio data: {len(audio_data)} bytes (type: {type(audio_data)})"
        )

        if len(audio_data) < 1000:
            logger.warning(f"Audio data too small: {len(audio_data)} bytes")
            await websocket.send(
                json.dumps(
                    {"type": "transcript", "text": "", "error": "Audio too short"}
                )
            )
            return

        result = transcribe_audio(audio_data)

        await websocket.send(
            json.dumps(
                {
                    "type": "transcript",
                    "text": result.get("text", ""),
                    "language": result.get("language", "en"),
                    "confidence": result.get("language_probability", 0),
                    "duration": result.get("duration", 0),
                    "error": result.get("error", ""),
                }
            )
        )
    except Exception as e:
        logger.error(f"Error processing audio: {e}")
        traceback.print_exc()
        await websocket.send(json.dumps({"type": "error", "message": str(e)}))


async def handle_client(websocket):
    client_id = str(uuid.uuid4())
    clients[client_id] = {
        "websocket": websocket,
        "connected_at": datetime.now().isoformat(),
    }
    audio_buffers[client_id] = []

    logger.info(f"Client connected: {client_id}")

    try:
        async for message in websocket:
            try:
                if isinstance(message, bytes):
                    audio_buffers[client_id].append(message)
                    if len(audio_buffers[client_id]) >= 10:
                        combined_audio = b"".join(audio_buffers[client_id])
                        result = transcribe_audio(combined_audio)
                        if result.get("text", "").strip():
                            await websocket.send(
                                json.dumps(
                                    {
                                        "type": "transcript",
                                        "text": result.get("text", ""),
                                        "stream": True,
                                    }
                                )
                            )
                        audio_buffers[client_id] = []
                else:
                    data = json.loads(message)
                    msg_type = data.get("type", "")

                    if msg_type == "transcribe":
                        await handle_transcribe(websocket, data)
                    elif msg_type == "ping":
                        await websocket.send(
                            json.dumps(
                                {
                                    "type": "pong",
                                    "timestamp": datetime.now().isoformat(),
                                }
                            )
                        )
                    elif msg_type == "stop_stream":
                        audio_buffers[client_id] = []
                    else:
                        logger.warning(f"Unknown message type: {msg_type}")

            except json.JSONDecodeError:
                logger.error("Invalid JSON received")
            except Exception as e:
                logger.error(f"Error handling message: {e}")
                traceback.print_exc()

    except websockets.exceptions.ConnectionClosed:
        logger.info(f"Client disconnected: {client_id}")
    except Exception as e:
        logger.error(f"Client error: {e}")
        traceback.print_exc()
    finally:
        clients.pop(client_id, None)
        audio_buffers.pop(client_id, None)


async def main():
    load_model()

    logger.info(f"Starting Whisper server on {SERVER_HOST}:{SERVER_PORT}")

    async with websockets.serve(handle_client, SERVER_HOST, SERVER_PORT):
        logger.info(f"Whisper STT Server ready")
        logger.info(f"WebSocket endpoint: ws://{SERVER_HOST}:{SERVER_PORT}")
        logger.info(f"Model: {MODEL_SIZE} | Device: {DEVICE} | Compute: {COMPUTE_TYPE}")

        await asyncio.Future()


if __name__ == "__main__":

    def signal_handler(sig, frame):
        logger.info("Shutting down Whisper server...")
        sys.exit(0)

    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
