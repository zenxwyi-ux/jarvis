"""Obsidian Agent — entry point."""
from __future__ import annotations

import asyncio
import logging
import os
import socket
import sys
import threading
import time
import webbrowser

import uvicorn

_PORT = 5000
_HOST = "127.0.0.1"

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] %(levelname)s %(name)s — %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("obsidian")


def _enforce_api_key() -> None:
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key:
        print(
            "\n[Obsidian] ✗ GROQ_API_KEY is not set.\n"
            "  Windows:     set GROQ_API_KEY=your_key_here\n"
            "  Linux/macOS: export GROQ_API_KEY=your_key_here\n"
        )
        sys.exit(1)


def _check_port() -> None:
    """Exit early with a clear message if the port is already in use."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((_HOST, _PORT))
        except OSError:
            print(
                f"\n[Obsidian] ✗ Port {_PORT} is already in use.\n"
                f"  Kill the process using that port, or change _PORT in run.py.\n"
                f"  Windows: netstat -ano | findstr :{_PORT}\n"
            )
            sys.exit(1)


def _patch_event_loop() -> None:
    # Uvicorn needs SelectorEventLoop on Windows (ProactorEventLoop is default in 3.10+)
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())


def _start_server() -> None:
    try:
        from obsidian.dashboard import app
        uvicorn.run(
            app,
            host=_HOST,
            port=_PORT,
            log_level="info",   # info so startup errors are visible
            reload=False,
        )
    except Exception as exc:
        print(f"\n[Obsidian] ✗ Server crashed: {exc}\n")
        logger.exception("Server crashed")


def _wait_for_server(timeout: float = 10.0) -> bool:
    """Poll until the server responds or timeout expires."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((_HOST, _PORT), timeout=0.5):
                return True
        except OSError:
            time.sleep(0.2)
    return False


def main() -> None:
    _enforce_api_key()
    _check_port()
    _patch_event_loop()

    print(f"[Obsidian] Starting server on http://{_HOST}:{_PORT} …")

    server_thread = threading.Thread(target=_start_server, daemon=True)
    server_thread.start()

    if _wait_for_server(timeout=15.0):
        url = f"http://{_HOST}:{_PORT}"
        print(f"[Obsidian] ✓ Server ready → {url}")
        webbrowser.open(url)
    else:
        print(
            "[Obsidian] ✗ Server did not start within 15 seconds.\n"
            "  Check the logs above for import errors or missing packages.\n"
            "  Quick debug: set OBSIDIAN_HEADLESS=0 and re-run to see the browser."
        )
        sys.exit(1)

    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        print("\n[Obsidian] Shutting down.")


if __name__ == "__main__":
    main()
