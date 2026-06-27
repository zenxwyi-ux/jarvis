import { chromium, type Browser, type Page, type BrowserContext } from "playwright";
import { BROWSER_VISION_PROMPT } from "./SystemPrompt";

export interface VisionResult {
  description: string;
  actionable: boolean;
  elements: string[];
  stuck: boolean;
  stuckReason?: string;
}

export interface BrowserAction {
  type: "click" | "type" | "navigate" | "scroll" | "wait" | "analyze" | "extract";
  target?: string;
  value?: string;
  description: string;
}

type VisionAnalyzer = (prompt: string, imageDataUrl: string) => Promise<string>;

export class BrowserController {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private visionAnalyzer: VisionAnalyzer;
  private isInitialized: boolean = false;

  constructor(visionAnalyzer?: VisionAnalyzer) {
    this.visionAnalyzer = visionAnalyzer || (async () => "Vision analysis not available");
  }

  async initialize(headless: boolean = false): Promise<void> {
    if (this.isInitialized) return;

    console.log("[BrowserController] Launching browser...");

    this.browser = await chromium.launch({
      headless,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--start-maximized"
      ]
    });

    this.context = await this.browser.newContext({
      viewport: { width: 1920, height: 1080 },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    });

    this.page = await this.context.newPage();
    this.isInitialized = true;
    console.log("[BrowserController] Browser ready");
  }

  async navigate(url: string): Promise<void> {
    if (!this.page) throw new Error("Browser not initialized");
    console.log("[BrowserController] Navigating to:", url);
    await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  }

  async open(url: string = "https://google.com"): Promise<string> {
    await this.initialize(false);
    await this.navigate(url);
    const title = await this.page?.title() || url;
    return `Browser opened to ${title}, Sir.`;
  }

  async click(selector: string): Promise<void> {
    if (!this.page) throw new Error("Browser not initialized");
    await this.page.click(selector, { timeout: 5000 });
  }

  async type(selector: string, text: string): Promise<void> {
    if (!this.page) throw new Error("Browser not initialized");
    await this.page.fill(selector, text);
  }

  async searchGoogle(query: string): Promise<void> {
    await this.navigate(`https://www.google.com/search?q=${encodeURIComponent(query)}`);
    await this.page?.waitForLoadState("networkidle");
  }

  async captureScreenshot(): Promise<string> {
    if (!this.page) throw new Error("Browser not initialized");
    const screenshot = await this.page.screenshot({ type: "png" });
    return screenshot.toString("base64");
  }

  async analyzeWithVision(prompt?: string): Promise<VisionResult> {
    const base64Image = await this.captureScreenshot();
    const dataUrl = `data:image/png;base64,${base64Image}`;

    const analysisPrompt = prompt || BROWSER_VISION_PROMPT;

    try {
      const response = await this.visionAnalyzer(analysisPrompt, dataUrl);

      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          description: parsed.description || "Unknown",
          actionable: parsed.actionable || false,
          elements: parsed.elements || [],
          stuck: parsed.stuck || false,
          stuckReason: parsed.stuckReason
        };
      }

      return {
        description: response.slice(0, 200),
        actionable: false,
        elements: [],
        stuck: false
      };
    } catch (error) {
      console.error("[BrowserController] Vision analysis failed:", error);
      return {
        description: "Analysis failed",
        actionable: false,
        elements: [],
        stuck: false,
        stuckReason: "Vision model error"
      };
    }
  }

  async followInstruction(instruction: string): Promise<string> {
    const vision = await this.analyzeWithVision();

    const decisionPrompt = `You are JARVIS. The user said: "${instruction}"

Current browser state:
${vision.description}
Actionable elements: ${vision.elements.join(", ") || "none"}
Stuck: ${vision.stuck ? "YES - " + vision.stuckReason : "no"}

What should I do? Respond with JSON:
{"action":"click|navigate|type|scroll|wait|analyze","target":"element or URL","value":"text if typing"}`;

    const response = await this.visionAnalyzer(decisionPrompt, "");

    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const decision = JSON.parse(jsonMatch[0]);

        switch (decision.action) {
          case "navigate":
            await this.navigate(decision.target);
            return `Navigated to ${decision.target}`;
          case "click":
            await this.click(decision.target);
            return `Clicked on ${decision.target}`;
          case "type":
            await this.type(decision.target, decision.value);
            return `Typed "${decision.value}" into ${decision.target}`;
          case "scroll":
            await this.page?.evaluate(() => window.scrollBy(0, 300));
            return "Scrolled down";
          case "wait":
            await this.page?.waitForTimeout(2000);
            return "Waited for 2 seconds";
          case "analyze":
            const reAnalyze = await this.analyzeWithVision();
            return `Current page: ${reAnalyze.description}. Elements: ${reAnalyze.elements.join(", ")}`;
          default:
            return "Unable to determine action";
        }
      }
    } catch (error) {
      console.error("[BrowserController] Decision parsing failed:", error);
    }

    return "I couldn't understand what to do. Let me analyze the page again.";
  }

  async close(): Promise<void> {
    if (this.context) await this.context.close();
    if (this.browser) await this.browser.close();
    this.isInitialized = false;
  }

  isReady(): boolean {
    return this.isInitialized;
  }

  getPage(): Page | undefined {
    return this.page;
  }
}
