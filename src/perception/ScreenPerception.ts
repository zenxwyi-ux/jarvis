import { EventEmitter } from "events";
import { exec } from "child_process";
import screenshot from "screenshot-desktop";
import type { ScreenContext } from "../types";
import { SCREEN_VISION_PROMPT } from "./SystemPrompt";

export interface ScreenPerceptionOptions {
  captureInterval?: number;
  visionAnalyzer?: VisionAnalyzer;
}

export type VisionAnalyzer = (prompt: string, imageDataUrl: string) => Promise<string>;

export class ScreenPerception extends EventEmitter {
  private isActive = false;
  private captureInterval: number;
  private visionAnalyzer: VisionAnalyzer;
  private intervalId?: ReturnType<typeof setInterval>;

  constructor(options: ScreenPerceptionOptions = {}) {
    super();
    this.captureInterval = options.captureInterval || 30000;
    this.visionAnalyzer = options.visionAnalyzer || (async () => "Vision analysis not available");
    console.log(`[ScreenPerception] Capture interval: ${this.captureInterval}ms`);
  }

  async start(): Promise<void> {
    if (this.isActive) return;

    console.log("[ScreenPerception] Initializing screen capture...");
    console.log(`[ScreenPerception] Capture interval: ${this.captureInterval}ms`);

    this.isActive = true;

    this.intervalId = setInterval(() => {
      void this.captureAndAnalyze();
    }, this.captureInterval);

    await this.captureAndAnalyze();
    this.emit("ready");
  }

  async stop(): Promise<void> {
    if (!this.isActive) return;

    console.log("[ScreenPerception] Stopping screen capture...");
    this.isActive = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = undefined;
    }

    this.emit("stopped");
  }

  async captureAndAnalyze(): Promise<ScreenContext> {
    let imgBuffer: Buffer;

    try {
      console.log("[ScreenPerception] Capturing screen...");
      imgBuffer = await screenshot({ format: "png" });
      console.log(`[ScreenPerception] Captured ${imgBuffer.length} bytes`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("[ScreenPerception] Screen capture failed:", message);

      const context: ScreenContext = {
        timestamp: Date.now(),
        analysis: `Capture failed: ${message}`
      };
      this.emit("error", error);
      return context;
    }

    const visionPrompt = SCREEN_VISION_PROMPT;

    let analysis = `Screen captured (${imgBuffer.length} bytes)`;
    let detectedType = "other";
    let triggers: string[] = [];
    let isActionable = false;
    let recommendation: string | null = null;

    const visionStartTime = Date.now();
    const VISION_TIMEOUT_MS = 45000;

    try {
      const base64Image = imgBuffer.toString("base64");
      const dataUrl = `data:image/png;base64,${base64Image}`;

      console.log("[ScreenPerception] Analyzing with vision model...");

      const visionPromise = this.visionAnalyzer(visionPrompt, dataUrl);
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Vision timeout")), VISION_TIMEOUT_MS)
      );

      const visionResponse = await Promise.race([visionPromise, timeoutPromise]);

      if (visionResponse) {
        const jsonMatch = visionResponse.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          analysis = parsed.context || analysis;
          detectedType = parsed.type || "other";
          triggers = parsed.triggers || [];
          isActionable = parsed.actionable || false;
          recommendation = parsed.recommendation;

          console.log(`[ScreenPerception] Detected: ${detectedType} - ${analysis}`);

          if (isActionable && recommendation) {
            console.log(`[ScreenPerception] Recommendation: ${recommendation}`);
          }
        } else {
          analysis = visionResponse.slice(0, 200);
        }
      }
    } catch (visionError) {
      const elapsed = Date.now() - visionStartTime;
      console.log(`[ScreenPerception] Vision analysis failed after ${elapsed}ms, using basic capture`);
    }

    const context: ScreenContext = {
      timestamp: Date.now(),
      analysis,
      windowTitle: detectedType,
      uiElements: triggers,
      activeUrl: isActionable ? "actionable_content" : undefined
    };

    console.log(`[ScreenPerception] ${context.analysis}`);
    this.emit("context", context);

    if (isActionable && recommendation) {
      this.emit("actionable", { context, recommendation });
    }

    return context;
  }

  async captureFrame(): Promise<ScreenContext> {
    return this.captureAndAnalyze();
  }

  async captureRegion(_x: number, _y: number, _width: number, _height: number): Promise<Buffer> {
    console.log(`[ScreenPerception] Region capture requested (${_x},${_y} ${_width}x${_height}), capturing full screen`);

    try {
      const imgBuffer = await screenshot({ format: "png" });
      return imgBuffer;
    } catch {
      return Buffer.alloc(0);
    }
  }

  setCaptureInterval(intervalMs: number): void {
    this.captureInterval = intervalMs;
    console.log(`[ScreenPerception] Capture interval set to ${intervalMs}ms`);

    if (this.isActive && this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = setInterval(() => {
        void this.captureAndAnalyze();
      }, this.captureInterval);
    }
  }

  async getActiveWindowTitle(): Promise<string> {
    return new Promise((resolve) => {
      exec(
        'powershell -Command "(Get-Process | Where-Object {$_.MainWindowTitle -ne \'\'} | Sort-Object -Property LastActivityTime -Descending | Select-Object -First 1).MainWindowTitle"',
        { timeout: 5000 },
        (error: Error | null, stdout: string) => {
          if (error) {
            resolve("Unknown");
          } else {
            resolve(stdout.trim() || "Unknown");
          }
        }
      );
    });
  }
}

export interface ActionableContext {
  context: ScreenContext;
  recommendation: string;
}

export type ScreenPerceptionEvents = {
  context: [ScreenContext];
  ready: [];
  stopped: [];
  error: [Error];
  actionable: [ActionableContext];
};
