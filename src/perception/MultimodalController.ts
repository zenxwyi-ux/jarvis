import { EventEmitter } from "events";
import { ModelRouter, type RouterResponse } from "../command/ModelRouter";
import { BrowserController, type VisionResult } from "./BrowserController";
import { ScreenPerception } from "./ScreenPerception";
import { WhisperClient, type TranscriptionResult } from "./WhisperClient";
import { getLocalContext, formatContextForPrompt, type LocalContext } from "./LocalContext";
import { buildSystemPrompt } from "./SystemPrompt";

export interface MultimodalRequest {
  type: "text" | "voice" | "vision" | "audio";
  content: string;
  context?: string;
}

export interface MultimodalResponse {
  text: string;
  provider: string;
  visionResult?: VisionResult;
  transcription?: TranscriptionResult;
}

export class MultimodalController extends EventEmitter {
  private router: ModelRouter;
  private browser: BrowserController;
  private screen: ScreenPerception;
  private whisper: WhisperClient;
  private localContext: LocalContext | null = null;
  private isInitialized: boolean = false;

  constructor(router: ModelRouter) {
    super();
    this.router = router;
    this.browser = new BrowserController();
    this.screen = new ScreenPerception();
    this.whisper = new WhisperClient();
  }

  async initialize(): Promise<void> {
    console.log("[Multimodal] Initializing Phi-Llava-Whisper system...");
    
    try {
      this.localContext = await getLocalContext();
      console.log("[Multimodal] Context loaded:", this.localContext.time, this.localContext.location);
    } catch (error) {
      console.log("[Multimodal] Could not fetch local context");
    }

    try {
      await this.browser.initialize(false);
      console.log("[Multimodal] Browser (Llava eyes) ready");
    } catch (error) {
      console.log("[Multimodal] Browser init failed:", error);
    }

    try {
      await this.whisper.initialize();
      console.log("[Multimodal] Whisper (ears) ready");
    } catch (error) {
      console.log("[Multimodal] Whisper not available:", error);
    }

    this.isInitialized = true;
    this.emit("ready");
  }

  async process(request: MultimodalRequest): Promise<MultimodalResponse> {
    const systemPrompt = this.buildSystemPrompt();

    switch (request.type) {
      case "voice":
        return await this.processVoiceRequest(request.content, systemPrompt);
      case "vision":
        return await this.processVisionRequest(request.content);
      case "audio":
        return await this.processAudioRequest(request.content);
      case "text":
      default:
        return await this.processTextRequest(request.content, systemPrompt);
    }
  }

  private async processTextRequest(input: string, systemPrompt: string): Promise<MultimodalResponse> {
    const isBrowserCommand = /\b(open|launch|start)\s+(the\s+)?(my\s+)?(web\s+)?(browser|chrome|brave|firefox|edge)\b|\bbrowse\s+the\s+web\b|\bgo\s+to\s+/i.test(input);
    const isVisionCommand = /\b(look\s+at|see|what.*(?:on\s+)?screen|analyze\s+(?:the\s+)?screen)\b/i.test(input);
    const isAudioCommand = /\b(transcribe|transcription)\b/i.test(input);

    if (isBrowserCommand) {
      const searchMatch = input.match(/(?:search|for|go to|visit|open)\s+(.+)/i);
      const query = searchMatch?.[1]?.trim() || input;
      
      console.log("[Multimodal] Browser task:", query);
      const result = await this.browser.followInstruction(query);
      
      const visionResult = await this.browser.analyzeWithVision();
      
      return {
        text: `${result}\n\nPage analysis: ${visionResult.description}`,
        provider: "phi-llava",
        visionResult
      };
    }

    if (isVisionCommand) {
      console.log("[Multimodal] Analyzing screen...");
      const visionResult = await this.browser.analyzeWithVision();
      
      const phiResponse = await this.router.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: `The user asked to analyze the screen. Here's what I see: ${visionResult.description}. Elements: ${visionResult.elements.join(", ")}. Is it stuck: ${visionResult.stuck ? "YES - " + visionResult.stuckReason : "no"}` }
      ], input);
      
      return {
        text: phiResponse.content,
        provider: phiResponse.provider,
        visionResult
      };
    }

    if (isAudioCommand) {
      const result = await this.processAudioRequest(input);
      return result;
    }

    const response = await this.router.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: input }
    ], input);

    return {
      text: response.content,
      provider: response.provider
    };
  }

  private async processVoiceRequest(audioContent: string, systemPrompt: string): Promise<MultimodalResponse> {
    let transcription: TranscriptionResult | undefined;
    
    try {
      if (audioContent.startsWith("data:") || /^[A-Za-z0-9+/=]+$/.test(audioContent.slice(0, 100))) {
        transcription = await this.whisper.transcribeBase64(audioContent);
      } else if (audioContent.includes("\\") || audioContent.includes("/")) {
        transcription = await this.whisper.transcribeFile(audioContent);
      }
    } catch (error) {
      console.log("[Multimodal] Voice transcription failed:", error);
    }

    const transcriptText = transcription?.text || audioContent;
    
    console.log("[Multimodal] Voice input:", transcriptText);

    const response = await this.router.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: `Voice input: ${transcriptText}` }
    ], transcriptText);

    return {
      text: response.content,
      provider: response.provider,
      transcription
    };
  }

  private async processVisionRequest(prompt?: string): Promise<MultimodalResponse> {
    console.log("[Multimodal] Processing vision request...");
    
    const visionResult = await this.browser.analyzeWithVision(prompt);
    
    const phiResponse = await this.router.chat([
      { role: "system", content: this.buildSystemPrompt() },
      { role: "user", content: `Screen analysis: ${visionResult.description}. Elements: ${visionResult.elements.join(", ")}. Is stuck: ${visionResult.stuck}. What should I do?` }
    ], prompt || "What do you see on the screen?");

    return {
      text: phiResponse.content,
      provider: "phi-llava",
      visionResult
    };
  }

  private async processAudioRequest(filePathOrContent: string): Promise<MultimodalResponse> {
    let transcription: TranscriptionResult | undefined;
    
    try {
      if (filePathOrContent.includes("\\") || filePathOrContent.includes("/")) {
        transcription = await this.whisper.transcribeFile(filePathOrContent);
      } else {
        transcription = await this.whisper.transcribeBase64(filePathOrContent);
      }
    } catch (error) {
      return {
        text: `Audio transcription failed: ${error}`,
        provider: "whisper"
      };
    }

    const phiResponse = await this.router.chat([
      { role: "system", content: this.buildSystemPrompt() },
      { role: "user", content: `Audio transcript: ${transcription.text}. Summarize or extract key information.` }
    ], "Summarize this audio");

    return {
      text: phiResponse.content,
      provider: "phi-whisper",
      transcription
    };
  }

  private buildSystemPrompt(): string {
    const contextStr = this.localContext 
      ? formatContextForPrompt(this.localContext)
      : "Location: Unknown | Time: Unknown";
    
    const multimodalInfo = `## Multimodal Capabilities
- PHI (Brain): ${this.router ? "Using ModelRouter for decisions" : "Unavailable"}
- LLAVA (Eyes): ${this.browser.isReady() ? "Browser control + screen analysis ready" : "Unavailable"}  
- WHISPER (Ears): ${this.whisper.isReady() ? "Audio transcription ready" : "Unavailable"}

## Available Commands:
- "Search for X" → Opens browser, searches, shows results
- "What do you see?" → Analyzes current screen
- "Transcribe audio" → Transcribes audio file
- "Am I stuck?" → Checks if browser is stuck in loading loop

${contextStr}`;

    return buildSystemPrompt(multimodalInfo);
  }

  async analyzeScreen(): Promise<VisionResult> {
    return await this.browser.analyzeWithVision();
  }

  async takeScreenshot(): Promise<string> {
    return await this.browser.captureScreenshot();
  }

  async close(): Promise<void> {
    await this.browser.close();
    await this.screen.stop();
    console.log("[Multimodal] Closed all resources");
  }

  getBrowser(): BrowserController {
    return this.browser;
  }

  getWhisper(): WhisperClient {
    return this.whisper;
  }

  isReady(): boolean {
    return this.isInitialized;
  }
}