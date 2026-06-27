import { EventEmitter } from "events";
import { spawn, type ChildProcess } from "child_process";

export interface TTSOptions {
  voice?: string;
  rate?: number;
}

const EMOJI_PATTERN = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{200D}\u{20E3}\u{231A}-\u{23FF}]/gu;

export class TTSEngine extends EventEmitter {
  private isSpeaking = false;
  private voice: string;
  private rate: number;
  private activeProcess: ChildProcess | null = null;

  constructor(options: TTSOptions = {}) {
    super();
    this.voice = options.voice ?? "Microsoft David Desktop";
    this.rate = options.rate ?? 0;
  }

  async speak(text: string): Promise<void> {
    if (this.isSpeaking) await this.stop();

    this.isSpeaking = true;
    this.emit("speaking", true);
    console.log(`[TTS]: ${text}`);

    const cleaned = text
      .replace(/<[^>]*>/g, "")
      .replace(EMOJI_PATTERN, "")
      .replace(/\n+/g, ". ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) { this.isSpeaking = false; return; }

    try {
      await this.speakWithSapi(cleaned);
    } catch (err) {
      console.log(`[TTS] SAPI failed: ${err}`);
      try { await this.speakFallback(cleaned); } catch (err2) {
        console.log(`[TTS] All methods failed: ${err2}`);
      }
    }

    this.isSpeaking = false;
    this.emit("speaking", false);
    this.emit("complete");
  }

  private speakWithSapi(text: string): Promise<void> {
    // Pipe PowerShell script through stdin — no shell interpretation of text content
    const script = `
$text = @'
${text.replace(/'/g, "''")}
'@
try {
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.Rate = ${this.rate}
  try { $s.SelectVoice("${this.voice.replace(/"/g, '`"')}") } catch {}
  $s.Speak($text)
} catch { exit 1 }
`;
    return new Promise((resolve, reject) => {
      const child = spawn("powershell", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-",
      ], { stdio: ["pipe", "pipe", "pipe"], timeout: 30000 });
      this.activeProcess = child;
      let stderr = "";
      child.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
      child.on("close", (code) => {
        this.activeProcess = null;
        if (code === 0) resolve();
        else reject(new Error(stderr || `Exit code ${code}`));
      });
      child.on("error", (err) => {
        this.activeProcess = null;
        reject(err);
      });
      child.stdin.write(script);
      child.stdin.end();
    });
  }

  private speakFallback(text: string): Promise<void> {
    const script = `
$text = @'
${text.replace(/'/g, "''")}
'@
$v = New-Object -ComObject SAPI.SpVoice
$v.Speak($text)
`;
    return new Promise((resolve, reject) => {
      const child = spawn("powershell", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-",
      ], { stdio: ["pipe", "pipe", "pipe"], timeout: 30000 });
      this.activeProcess = child;
      child.on("close", (code) => {
        this.activeProcess = null;
        code === 0 ? resolve() : reject(new Error(`exit ${code}`));
      });
      child.on("error", (err) => {
        this.activeProcess = null;
        reject(err);
      });
      child.stdin.write(script);
      child.stdin.end();
    });
  }

  async stop(): Promise<void> {
    this.isSpeaking = false;
    if (this.activeProcess) {
      try {
        this.activeProcess.kill();
      } catch {
        // Process may have already exited
      }
      this.activeProcess = null;
    }
    this.emit("speaking", false);
    this.emit("stopped");
  }
}
