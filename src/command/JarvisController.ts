import { EventEmitter } from "events";
import { WhisperStream } from "../perception/WhisperStream";
import { ScreenPerception } from "../perception/ScreenPerception";
import { ModelRouter, type RouterResponse } from "./ModelRouter";
import { Database } from "../db/Database";
import { AgentEngine } from "../execution/AgentEngine";
import { LeadGenAPI } from "../execution/LeadGenAPI";
import { buildConversationalPrompt } from "../perception/SystemPrompt";
import type {
  JarvisConfig,
  IntentResult,
  ExecutionPlan,
  PlanStep,
  ChatMessage,
  ScreenContext
} from "../types";

interface VisualTrigger {
  pattern: RegExp;
  action: string;
  query: string;
  message: string;
}

const VISUAL_TRIGGERS: VisualTrigger[] = [
  {
    pattern: /google maps|google search results|search results|map results/i,
    action: "dork",
    query: "",
    message: "Sir, I see a list of prospects. Shall I initiate lead discovery?"
  },
  {
    pattern: /linkedin|profile|business profile/i,
    action: "scrape",
    query: "",
    message: "Sir, I detect a business profile. Would you like me to extract the contact information?"
  },
  {
    pattern: /directory|listings|yellow pages|yp/i,
    action: "dork",
    query: "",
    message: "Sir, I see a business directory. Shall I scrape these listings for leads?"
  }
];

export class JarvisController extends EventEmitter {
  private readonly config: JarvisConfig;
  private readonly router: ModelRouter;
  private readonly agent: AgentEngine;
  private readonly leadGenAPI: LeadGenAPI;
  private whisper?: WhisperStream;
  private screen?: ScreenPerception;
  private db?: Database;
  private isProcessing = false;
  private currentTask: string = "Idle, Sir.";
  private taskQueue: { id: string; description: string; status: "queued" | "running" | "completed"; result?: string }[] = [];
  private taskIdCounter = 0;
  private contextBuffer: ChatMessage[] = [];
  private startTime: number;
  private pendingVisualTrigger?: VisualTrigger;
  private lastScreenAnalysis: string = "";
  private currentProvider: string = "gemini";
  private providerOverride: "gemini" | "groq" | "openrouter" | null = null;

  constructor(config: JarvisConfig) {
    super();
    this.config = config;
    this.router = new ModelRouter({
      inputConfig: config.inputConfig
    });
    this.agent = new AgentEngine(this.router);
    this.leadGenAPI = new LeadGenAPI();
    this.startTime = Date.now();
  }

  async initialize(): Promise<void> {
    console.log("[Jarvis] Initializing system...");

    if (this.config.whisperEnabled) {
      this.whisper = new WhisperStream();
      this.whisper.on("transcript", (text: string) => {
        void this.handleVoiceInput(text);
      });
      await this.whisper.start();
    }

    if (this.config.screenPerceptionEnabled) {
      this.screen = new ScreenPerception();
      this.screen.on("context", (ctx) => this.handleScreenContext(ctx));
    }

    this.db = new Database();
    await this.db.initialize();

    console.log("[Jarvis] System online. Awaiting commands.");
  }

  private async handleScreenContext(context: ScreenContext): Promise<void> {
    this.lastScreenAnalysis = context.analysis || "";
    this.updateContext({ screen: context.analysis });
    
    const trigger = this.detectVisualTrigger(this.lastScreenAnalysis);
    
    if (trigger && !this.pendingVisualTrigger) {
      this.pendingVisualTrigger = trigger;
      console.log(`[VisualTrigger] Detected: ${trigger.pattern.source}`);
      this.emit("visual-trigger", trigger);
    }
  }

  private detectVisualTrigger(analysis: string): VisualTrigger | null {
    for (const trigger of VISUAL_TRIGGERS) {
      if (trigger.pattern.test(analysis)) {
        return trigger;
      }
    }
    return null;
  }

  acknowledgeVisualTrigger(): string | null {
    if (this.pendingVisualTrigger) {
      const trigger = this.pendingVisualTrigger;
      this.pendingVisualTrigger = undefined;
      return trigger.message;
    }
    return null;
  }

  async executeVisualTrigger(): Promise<string> {
    if (!this.pendingVisualTrigger) {
      return "No pending visual trigger to execute, Sir.";
    }

    const trigger = this.pendingVisualTrigger;
    this.pendingVisualTrigger = undefined;

    console.log(`[Jarvis] Executing visual trigger: ${trigger.action}`);

    try {
      if (trigger.action === "dork") {
        const result = await this.leadGenAPI.discoverLeads({
          industry: this.lastScreenAnalysis,
          limit: 20,
          headless: true
        });
        return `Lead discovery complete. Found ${result.leadsFound} leads, Sir.`;
      } else if (trigger.action === "scrape") {
        const result = await this.leadGenAPI.scrapeUrl(this.lastScreenAnalysis);
        return result.success ? "Profile data extracted, Sir." : "Failed to extract data, Sir.";
      }
      
      return "Visual trigger executed, Sir.";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return `Visual trigger failed: ${message}`;
    }
  }

  hasPendingVisualTrigger(): boolean {
    return this.pendingVisualTrigger !== undefined;
  }

  getUptime(): number {
    return Date.now() - this.startTime;
  }

  getCurrentLocalTime(): string {
    return new Date().toLocaleString("en-US", { 
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone 
    });
  }

  getLocalTimeOnly(): string {
    return new Date().toLocaleTimeString("en-US", { 
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone 
    });
  }

  getLocalDateOnly(): string {
    return new Date().toLocaleDateString("en-US", { 
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone 
    });
  }

  getCurrentProvider(): string {
    return this.agent.getLastProvider();
  }

  isReady(): boolean {
    return !this.isProcessing;
  }

  async processTextInput(input: string): Promise<string> {
    const lowerInput = input.toLowerCase();
    
    if (this.hasPendingVisualTrigger()) {
      if (lowerInput.includes("yes") || lowerInput.includes("go") || lowerInput.includes("do it")) {
        return await this.executeVisualTrigger();
      } else if (lowerInput.includes("no") || lowerInput.includes("skip") || lowerInput.includes("ignore")) {
        this.acknowledgeVisualTrigger();
        return "Understood, Sir. Visual trigger dismissed.";
      }
    }

    const providerMatch = input.match(/^\/setprovider\s+(\w+)/i);
    if (providerMatch) {
      const provider = providerMatch[1]!.toLowerCase();
      const validProviders = ["gemini", "groq", "openrouter", "auto"];
      
      if (!validProviders.includes(provider)) {
        return `Invalid provider, Sir. Valid options: ${validProviders.join(", ")}`;
      }
      
      if (provider === "auto") {
        this.providerOverride = null;
        this.currentProvider = "gemini";
        this.router.setForcedProvider(null);
        return "Provider set to automatic fallback, Sir.";
      }
      
      const providerMap: Record<string, "gemini" | "groq" | "openrouter"> = {
        gemini: "gemini",
        groq: "groq",
        openrouter: "openrouter"
      };
      
      this.providerOverride = providerMap[provider]!;
      this.currentProvider = this.providerOverride;
      this.router.setForcedProvider(this.providerOverride);
      return `Provider switched to ${provider.toUpperCase()}, Sir. All AI requests will use ${provider} until reset.`;
    }

    const scanPathsMatch = input.match(/^\/scanpaths$/i);
    if (scanPathsMatch) {
      const result = await this.agent.rescanSystemPaths();
      return `System scan complete, Sir.\n\n${result}\n\nThe paths are now loaded into my memory. I know about:\n- Your directories (Documents, Downloads, etc.)\n- Installed applications (browsers, AI apps, editors)\n\nYou can ask me to "open VS Code" or "check my Downloads folder" and I'll know the exact paths.`;
    }

    if (this.isProcessing) {
      console.log("[Jarvis] isProcessing=true, checking BTW for:", input);
      const isBtw = lowerInput.includes("btw") || 
                    lowerInput.includes("by the way") ||
                    lowerInput.includes("executing") ||
                    lowerInput.startsWith("what ") ||
                    lowerInput.startsWith("who ") ||
                    lowerInput.startsWith("when ") ||
                    lowerInput.startsWith("where ") ||
                    lowerInput.startsWith("why ") ||
                    lowerInput.startsWith("how ") ||
                    lowerInput.startsWith("quick ") ||
                    lowerInput === "status" ||
                    lowerInput === "what are you doing" ||
                    lowerInput === "what's the status" ||
                    lowerInput === "what are you executing";
      
      if (isBtw) {
        console.log("[Jarvis] BTW detected - using quick response");
        return this.quickResponse(input);
      }
      
      const taskMatch = lowerInput.match(/^(?:agent|tasks?|queue)\s*(?:menu|list)?$/);
      if (taskMatch) {
        return this.showTaskQueue();
      }
      
      return "I'm currently executing a task, Sir. Please hold. (Use 'btw', 'tasks', or 'agent menu' to check status)";
    }

    const taskCmdMatch = lowerInput.match(/^(?:agent|tasks?|queue)\s*(?:menu|list)?$/);
    if (taskCmdMatch) {
      return this.showTaskQueue();
    }

    this.isProcessing = true;
    this.currentTask = this.describeTask(input);
    const taskId = `task-${++this.taskIdCounter}`;
    this.taskQueue.push({ id: taskId, description: this.currentTask, status: "running" });
    try {
      const agentResponse = await this.agent.process(input);
      return agentResponse;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("[Jarvis] Agent error:", message);
      
      try {
        const response = await this.handleConversationalWithFallback(input);
        return response;
      } catch (fallbackError) {
        console.error("[Jarvis] Fallback also failed:", fallbackError);
        return "I apologize, Sir. I'm experiencing technical difficulties at the moment. The system is operating in degraded mode. How may I assist you?";
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private async handleConversationalWithFallback(input: string): Promise<string> {
    const localTime = this.getCurrentLocalTime();
    const systemPrompt = buildConversationalPrompt(localTime);

    try {
      const response = await this.router.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: input }
      ], input);
      return response.content;
    } catch {
      return "Systems are currently operating at reduced capacity, Sir. I can still assist you with basic tasks. What would you like me to do?";
    }
  }

  private async handleVoiceInput(text: string): Promise<void> {
    console.log(`[Jarvis] Voice input: ${text}`);
    this.emit("voice-input", text);
    
    const response = await this.processTextInput(text);
    console.log(`[Jarvis] Response: ${response}`);
    // processTextInput already returns the response to the WS handler,
    // which broadcasts it. The event emission is removed to prevent duplicates.
  }

  private async parseIntent(input: string): Promise<IntentResult> {
    const systemPrompt = `You are Jarvis, an intelligent assistant. 
Analyze the user's input and categorize it as "conversational" (casual talk, questions, greetings) 
or "functional" (tasks like scraping, searching, automation).
Also extract any entities or parameters mentioned.

Respond in JSON format:
{
  "type": "conversational" | "functional",
  "action": "action_name" (if functional),
  "entities": {},
  "raw": "original input"
}`;

    try {
      const response = await this.router.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: input }
      ], input);
      this.currentProvider = response.provider;

      return JSON.parse(response.content) as IntentResult;
    } catch {
      return {
        type: "conversational",
        entities: {},
        raw: input
      };
    }
  }

  private async handleConversational(intent: IntentResult): Promise<string> {
    this.contextBuffer.push({ role: "user", content: intent.raw });

    const localTime = this.getCurrentLocalTime();
    const systemPrompt = buildConversationalPrompt(localTime);

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...this.contextBuffer.slice(-5)
    ];

    try {
      const response = await this.router.chat(messages, intent.raw);
      this.currentProvider = response.provider;
      return response.content;
    } catch (error) {
      return "I'm having trouble processing that right now, Sir.";
    }
  }

  private async generateExecutionPlan(intent: IntentResult): Promise<ExecutionPlan> {
    const planningPrompt = `Given this task: ${intent.raw}
Generate a step-by-step execution plan in JSON format:
{
  "steps": [{"id": 1, "action": "...", "params": {}}],
  "confidence": 0.0-1.0
}`;

    try {
      const response = await this.router.chat([
        { role: "system", content: planningPrompt }
      ], intent.raw);

      return JSON.parse(response.content) as ExecutionPlan;
    } catch {
      return {
        steps: [{ 
          id: 1, 
          action: "dork", 
          params: { queries: [intent.raw] } 
        }],
        confidence: 0.5
      };
    }
  }

  private async executePlan(plan: ExecutionPlan): Promise<string> {
    const results: string[] = [];

    for (const step of plan.steps) {
      this.emit("execution-step", step);
      
      try {
        const result = await this.executeStep(step);
        results.push(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`[Jarvis] Step ${step.id} failed:`, message);
        results.push(`Step ${step.id} failed: ${message}`);
      }
    }
    
    return results.length > 0 
      ? results.join("; ")
      : "Task completed, Sir.";
  }

  private async executeStep(step: PlanStep): Promise<string> {
    switch (step.action) {
      case "dork":
        return this.executeDorkTask(step.params);
      case "scrape":
        return this.executeScrapeTask(step.params);
      default:
        console.log(`[Jarvis] Unknown action: ${step.action}`);
        return `Unknown action: ${step.action}`;
    }
  }

  private async executeDorkTask(params: Record<string, unknown>): Promise<string> {
    const queries = (params.queries as string[]) ?? [params.query as string ?? ""].filter(Boolean);
    const query = queries[0] || "";
    
    const result = await this.leadGenAPI.discoverLeads({
      industry: query,
      limit: 20,
      headless: true
    });
    
    return `Discovered ${result.leadsFound} leads, Sir.`;
  }

  private async executeScrapeTask(params: Record<string, unknown>): Promise<string> {
    const url = params.url as string;
    if (!url) {
      return "No URL provided for scraping.";
    }
    
    const result = await this.leadGenAPI.scrapeUrl(url);
    
    if (!result.success) {
      return `Failed to scrape ${url}. ${result.error || ""}`;
    }
    
    return `Scraped data from ${url}, Sir.`;
  }

  private updateContext(context: Record<string, unknown>): void {
    this.contextBuffer.push({
      role: "system",
      content: `Screen context: ${JSON.stringify(context)}`
    });
    
    if (this.contextBuffer.length > 20) {
      this.contextBuffer = this.contextBuffer.slice(-20);
    }
  }

  async shutdown(): Promise<void> {
    console.log("[Jarvis] Shutting down...");
    
    if (this.whisper) {
      await this.whisper.stop();
    }
    if (this.screen) {
      await this.screen.stop();
    }
    if (this.db) {
      await this.db.close();
    }
    await this.agent.shutdown();
    
    console.log("[Jarvis] System shutdown complete.");
  }

  getAgent(): AgentEngine {
    return this.agent;
  }

  private showTaskQueue(): string {
    if (this.taskQueue.length === 0) {
      return "No active tasks, Sir. The system is idle.";
    }
    
    let output = "═══ AGENT MENU ═══\n\n";
    for (const task of this.taskQueue) {
      const statusIcon = task.status === "running" ? "◉" : (task.status === "completed" ? "✓" : "○");
      output += statusIcon + " " + task.id + ": " + task.description + "\n";
    }
    output += "\nCurrent: " + this.currentTask;
    return output;
  }

  private describeTask(input: string): string {
    const lower = input.toLowerCase();
    
    if (lower.includes("leads") || lower.includes("find") || lower.includes("prospects")) {
      return "Finding leads";
    }
    if (lower.includes("search") || lower.includes("web")) {
      return "Searching the web";
    }
    if (lower.includes("audit") || lower.includes("performance")) {
      return "Auditing website performance";
    }
    if (lower.includes("browser") && !lower.includes("search")) {
      return "Opening browser";
    }
    if (lower.includes("dm") || lower.includes("message")) {
      return "Sending direct message";
    }
    if (lower.includes("file") || lower.includes("read") || lower.includes("write")) {
      return "Managing files";
    }
    if (lower.includes("memory") || lower.includes("remember")) {
      return "Saving to memory";
    }
    if (lower.includes("scan") || lower.includes("social")) {
      return "Scanning social profile";
    }
    
    return `Processing: ${input.slice(0, 30)}${input.length > 30 ? "..." : ""}`;
  }

  private quickResponse(input: string): string {
    const lower = input.toLowerCase();
    
    if (lower.includes("what") && (lower.includes("doing") || lower.includes("task") || lower.includes("status") || lower.includes("executing") || lower.includes("running"))) {
      return `Currently executing: ${this.currentTask}`;
    }
    
    if (lower.includes("what") && (lower.includes("provider") || lower.includes("model") || lower.includes("ai"))) {
      const forced = this.router.getForcedProvider();
      return `Current AI provider: ${forced || "auto"} (fallback enabled)`;
    }
    
    if (lower === "btw" || lower === "by the way" || lower === "status") {
      return `Task in progress: ${this.currentTask}`;
    }
    
    if (lower.includes("quick") || lower === "hi" || lower === "hey" || lower === "hello") {
      return `I'm still working on: ${this.currentTask} - What's your question, Sir?`;
    }
    
    const localTime = this.getCurrentLocalTime();
    return `Working on: ${this.currentTask}. Current time: ${localTime}. What's your question, Sir?`;
  }
}

export type { JarvisConfig, IntentResult, ExecutionPlan, PlanStep };