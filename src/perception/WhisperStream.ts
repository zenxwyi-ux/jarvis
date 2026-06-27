import { EventEmitter } from "events";

export interface WhisperStreamOptions {
  model?: string;
  endpoint?: string;
  activationWord?: string;
}

export class WhisperStream extends EventEmitter {
  private isListening = false;
  private activationWord: string;
  private model: string;
  private endpoint: string;

  constructor(options: WhisperStreamOptions = {}) {
    super();
    this.activationWord = options.activationWord || "jarvis";
    this.model = options.model || "base";
    this.endpoint = options.endpoint || "http://localhost:8080";
  }

  async start(): Promise<void> {
    if (this.isListening) return;
    
    console.log("[Whisper] Initializing local voice recognition...");
    console.log(`[Whisper] Listening for activation word: "${this.activationWord}"`);
    
    this.isListening = true;
    
    // TODO: Implement actual microphone stream processing
    // - Use Web Audio API to capture microphone input
    // - Stream audio chunks to local Whisper endpoint
    // - Detect activation word before processing full transcription
    
    this.emit("ready");
  }

  async stop(): Promise<void> {
    if (!this.isListening) return;
    
    console.log("[Whisper] Shutting down voice recognition...");
    this.isListening = false;
    
    this.emit("stopped");
  }

  private async processAudioChunk(audioData: Buffer): Promise<void> {
    // TODO: Send audio chunk to local Whisper for transcription
    // Implementation will use the local Whisper endpoint
  }

  private containsActivationWord(text: string): boolean {
    const lower = text.toLowerCase();
    return lower.includes(this.activationWord.toLowerCase());
  }
}

export type WhisperStreamEvents = {
  transcript: [string];
  ready: [];
  stopped: [];
  error: [Error];
};