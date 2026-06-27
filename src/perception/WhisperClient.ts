import { readFileSync, existsSync } from "fs";
import { join } from "path";

export interface TranscriptionResult {
  text: string;
  language?: string;
  segments?: { start: number; end: number; text: string }[];
  duration?: number;
}

export class WhisperClient {
  private endpoint: string;
  private isInitialized: boolean = false;

  constructor(endpoint: string = "http://localhost:8765") {
    this.endpoint = endpoint;
  }

  async initialize(): Promise<boolean> {
    if (this.isInitialized) return true;
    
    console.log("[Whisper] Initializing Whisper model...");
    
    try {
      const response = await fetch(`${this.endpoint}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(5000)
      });
      
      if (response.ok) {
        this.isInitialized = true;
        console.log("[Whisper] Model ready");
        return true;
      }
    } catch (error) {
      console.log("[Whisper] Server not running, starting...");
    }
    
    return false;
  }

  async transcribeFile(filePath: string): Promise<TranscriptionResult> {
    if (!existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const audioData = readFileSync(filePath);
    const base64Audio = audioData.toString("base64");

    try {
      const response = await fetch(`${this.endpoint}/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audio: base64Audio,
          language: "en",
          beam_size: 5,
          vad_filter: true
        }),
        signal: AbortSignal.timeout(60000)
      });

      if (!response.ok) {
        throw new Error(`Transcription failed: ${response.statusText}`);
      }

      const result = await response.json() as TranscriptionResult;
      return result;
    } catch (error) {
      console.error("[Whisper] Transcription error:", error);
      throw error;
    }
  }

  async transcribeBase64(base64Audio: string): Promise<TranscriptionResult> {
    try {
      const response = await fetch(`${this.endpoint}/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audio: base64Audio,
          language: "en",
          beam_size: 5,
          vad_filter: true
        }),
        signal: AbortSignal.timeout(60000)
      });

      if (!response.ok) {
        throw new Error(`Transcription failed: ${response.statusText}`);
      }

      return await response.json() as TranscriptionResult;
    } catch (error) {
      console.error("[Whisper] Transcription error:", error);
      throw error;
    }
  }

  isReady(): boolean {
    return this.isInitialized;
  }

  static getDefaultPaths(): string[] {
    return [
      join(process.cwd(), "audio"),
      join(process.cwd(), "recordings"),
      join(process.cwd(), "voice"),
      join(process.cwd(), "tools", "audio"),
      "E:\\backups\\audio",
      "E:\\recordings"
    ];
  }

  async findAudioFiles(): Promise<string[]> {
    const searchPaths = WhisperClient.getDefaultPaths();
    const extensions = [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm", ".mp4"];
    const foundFiles: string[] = [];

    for (const searchPath of searchPaths) {
      try {
        if (!existsSync(searchPath)) continue;
        
        const { readdirSync, statSync } = await import("fs");
        const entries = readdirSync(searchPath);
        
        for (const entry of entries) {
          const ext = entry.toLowerCase().slice(entry.lastIndexOf("."));
          if (extensions.includes(ext)) {
            foundFiles.push(join(searchPath, entry));
          }
        }
      } catch {
        // Skip inaccessible paths
      }
    }

    return foundFiles;
  }
}