import { EventEmitter } from "events";
import { ModelRouter, type RouterResponse } from "../command/ModelRouter";
import { FileManager } from "./FileManager";
import { MemoryStore, type Memory } from "../memory/MemoryStore";
import { LeadGenClient, type LeadGenOptions } from "./LeadGenClient";
import { LeadGenAPI } from "./LeadGenAPI";
import { getLocalContext, formatContextForPrompt, type LocalContext } from "../perception/LocalContext";
import { buildSystemPrompt } from "../perception/SystemPrompt";
import { openBrowser } from "./BrowserLauncher";
import { generatePdf } from "./PdfGenerator";
import { isDangerousInput, runSystemCommand } from "./SystemCommands";
import type { ChatMessage } from "../types";
import { execSync } from "child_process";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { AgentLoop } from "./AgentLoop";

export interface AgentTask {
  id: string;
  description: string;
  tools: string[];
  status: "pending" | "executing" | "completed" | "failed";
  result?: string;
  error?: string;
}

export interface AgentPlan {
  thought: string;
  action: string;
  tool?: string;
  target?: string;
  parameters?: Record<string, unknown>;
  steps?: AgentPlanStep[];
}

export interface AgentPlanStep {
  thought: string;
  action: string;
  tool?: string;
  target?: string;
  parameters?: Record<string, unknown>;
}

export class AgentEngine extends EventEmitter {
  private router: ModelRouter;
  private fileManager: FileManager;
  private memory: MemoryStore;
  private leadGen: LeadGenClient;
  private leadGenAPI: LeadGenAPI;
  private currentTask?: AgentTask;
  private isAutonomous: boolean;
  private executionLog: string[] = [];
  private conversationHistory: { role: "user" | "assistant"; content: string }[] = [];
  private lastProvider: string = "gemini";
  private localContext: LocalContext | null = null;

  constructor(router: ModelRouter) {
    super();
    this.router = router;
    this.fileManager = new FileManager();
    this.memory = new MemoryStore();
    this.leadGen = new LeadGenClient();
    this.leadGenAPI = new LeadGenAPI();
    this.isAutonomous = true;
    this.initLocalContext();
  }

  private systemPaths: string = "";

  private async initLocalContext(): Promise<void> {
    try {
      this.localContext = await getLocalContext();
      console.log(`[Agent] Local context: ${this.localContext.location} | ${this.localContext.time} | ${this.localContext.dayOfWeek}`);
    } catch (error) {
      console.log("[Agent] Could not fetch local context:", error);
    }

    this.loadSystemPaths();
  }

  private loadSystemPaths(): void {
    try {
      const path = join(dirname(fileURLToPath(import.meta.url)), "../../system-paths.md");
      if (existsSync(path)) {
        this.systemPaths = readFileSync(path, "utf-8");
        console.log("[Agent] Loaded system paths from system-paths.md");
      } else {
        console.log("[Agent] system-paths.md not found, run scripts/system-scanner.ts");
      }
    } catch (error) {
      console.log("[Agent] Could not load system paths:", error);
    }
  }

  async rescanSystemPaths(): Promise<string> {
    try {
      const scannerPath = join(dirname(fileURLToPath(import.meta.url)), "../../scripts/system-scanner.ts");
      execSync(`bun run "${scannerPath}"`, { stdio: "inherit" });
      this.loadSystemPaths();
      return "System paths rescanned successfully";
    } catch (error) {
      return `Failed to rescan: ${error}`;
    }
  }

  getSystemPrompt(): string {
    const contextStr = this.localContext
      ? formatContextForPrompt(this.localContext)
      : "Location: Unknown | Time: Unknown";
    return buildSystemPrompt(contextStr);
  }

  getSystemPaths(): string {
    return this.systemPaths;
  }

  getLocalContext(): LocalContext | null {
    return this.localContext;
  }

  getForcedProvider(): string | null {
    return this.router.getForcedProvider();
  }

  clearHistory(): void {
    this.conversationHistory = [];
    console.log("[Agent] Conversation history cleared");
  }

  getHistory(): { role: "user" | "assistant"; content: string }[] {
    return this.conversationHistory;
  }

  setAutonomous(enabled: boolean): void {
    this.isAutonomous = enabled;
    console.log(`[Agent] Autonomous mode: ${enabled ? "enabled" : "disabled"}`);
  }

  async process(input: string): Promise<string> {
    console.log(`[Agent] ========== PROCESSING: ${input} ==========`);
    const startTime = Date.now();
    this.executionLog = [];

    if (isDangerousInput(input)) {
      return "I'm sorry, Sir. I cannot execute that command as it could be harmful.";
    }

    this.emit("thinking", { input, stage: "recalling" });
    const relevantMemories = await this.memory.query({ searchText: input, limit: 3 }).catch(() => []);
    const memoryContext = relevantMemories.length > 0
      ? relevantMemories.map(m => m.content).join("\n---")
      : "";

    const sessionId = `session_${Date.now()}`;
    const loop = new AgentLoop(
      sessionId,
      async (tool, args, context) => {
        return await this.executeTool(tool, args, context);
      },
      async (messages, hint) => {
        const resp = await this.router.chat(messages as ChatMessage[], hint);
        this.lastProvider = resp.provider;
        return resp.content;
      },
      (event, data) => {
        if (event === "thinking") this.emit("thinking", data);
        else if (event === "executing") this.emit("executing", data);
      },
    );

    if (memoryContext) {
      loop.getContext().add("system", `Relevant memories:\n${memoryContext}`).catch(() => {});
    }

    try {
      const response = await loop.run(input);
      const elapsed = Date.now() - startTime;
      console.log(`[Agent] Completed in ${elapsed}ms: ${response.slice(0, 100)}...`);

      this.conversationHistory.push({ role: "user", content: input });
      this.conversationHistory.push({ role: "assistant", content: response });
      if (this.conversationHistory.length > 20) {
        this.conversationHistory = this.conversationHistory.slice(-20);
      }

      this.learnFromInteraction(input, response, "agent-loop").catch(() => {});

      return response;
    } catch (err) {
      console.error(`[Agent] Loop failed:`, err);
      return "I apologize, Sir. I encountered an error processing that request. Could you try rephrasing?";
    }
  }

  private async executeTool(tool: string, args: Record<string, unknown>, _context: string): Promise<string> {
    switch (tool) {
      case "web_search": return await this.executeWebSearch(String(args.query || args.q || ""));
      case "web_scrape": return await this.executeWebScrape(String(args.url || ""));
      case "file_read": return await this.executeFileRead(String(args.path || ""));
      case "file_write": return await this.executeFileWrite(String(args.path || ""), String(args.content || ""));
      case "file_list": return await this.executeFileList(String(args.path || "."));
      case "memory_search": return await this.executeMemorySearch(String(args.query || ""));
      case "memory_save": return await this.executeMemorySave(String(args.content || ""), String(args.category || "general"));
      case "lead_gen": return await this.executeLeadGen(args as unknown as LeadGenOptions);
      case "open_browser": return await openBrowser(String(args.url || "default"));
      case "generate_pdf": return await generatePdf(String(args.markdown_path || args.path || ""), String(args.output_path || ""));
      default: return `Unknown tool: ${tool}`;
    }
  }

  private async executeWebSearch(query: string): Promise<string> {
    console.log(`[Agent] Web search: ${query}`);

    const result = await this.leadGenAPI.discoverLeads({
      industry: query,
      limit: 10,
      headless: true,
      engine: "google"
    });

    if (!result.success || result.leadsFound === 0) {
      return `I couldn't find any results for that search, Sir. ${result.error || "No leads discovered."}`;
    }

    return `Found ${result.leadsFound} leads via Obsidian engine, Sir. Results saved to ${result.outputPath || "output directory"}.`;
  }

  private async executeWebScrape(url: string): Promise<string> {
    console.log(`[Agent] Web scrape: ${url}`);

    const result = await this.leadGenAPI.scrapeUrl(url);

    if (!result.success) {
      return `I couldn't access that page, Sir. ${result.error || "The page may be unavailable."}`;
    }

    return `Scraped data from ${url}, Sir. ${result.leadsFound > 0 ? `${result.leadsFound} leads extracted.` : "Data processed."}`;
  }

  private async executeFileRead(path: string): Promise<string> {
    const result = await this.fileManager.execute({ action: "read", path });

    if (!result.success) {
      return `I couldn't read that file, Sir. ${result.error}`;
    }

    const content = result.result as string;
    const truncated = content.length > 2000 ? content.slice(0, 2000) + "\n\n... (truncated)" : content;

    return `Content of ${path}:\n\`\`\`\n${truncated}\n\`\`\``;
  }

  private async executeFileWrite(path: string, content: string): Promise<string> {
    const result = await this.fileManager.execute({ action: "write", path, content });

    if (!result.success) {
      return `I couldn't write to that file, Sir. ${result.error}`;
    }

    await this.learnFact(`Created/updated file: ${path}`, "file_manager");
    return `I've written the content to ${path}, Sir.`;
  }

  private async executeFileList(path: string): Promise<string> {
    const result = await this.fileManager.execute({ action: "list", path });

    if (!result.success) {
      return `I couldn't list that directory, Sir. ${result.error}`;
    }

    const files = result.result as { name: string; type: string; size?: number }[];
    const listing = files.slice(0, 20).map(f =>
      `${f.type === "directory" ? "[DIR]" : "[FILE]"} ${f.name}${f.size ? ` (${this.formatSize(f.size)})` : ""}`
    ).join("\n");

    return `Files in ${path}:\n${listing}`;
  }

  private async executeMemorySearch(query: string): Promise<string> {
    const memories = await this.memory.query({ searchText: query, limit: 5 });

    if (memories.length === 0) {
      return "I don't have any memories related to that, Sir.";
    }

    return `From my memory:\n${memories.map(m => `- ${m.content.slice(0, 150)}${m.content.length > 150 ? "..." : ""}`).join("\n\n")}`;
  }

  private async executeMemorySave(content: string, category: string): Promise<string> {
    const memory: Memory = {
      id: `manual_${Date.now()}`,
      content,
      category,
      tags: ["manual_save", "user_requested"],
      timestamp: new Date().toISOString(),
      importance: 0.8,
      accessCount: 0
    };

    await this.memory.save(memory);
    return `I've saved that to memory, Sir.`;
  }

  private async executeLeadGen(params: LeadGenOptions | undefined): Promise<string> {
    if (!params) {
      return "I need more information to find leads, Sir. Please specify an industry.";
    }

    console.log(`[Agent] Executing lead generation: ${params.industry}${params.location ? ` in ${params.location}` : ""}`);
    this.emit("thinking", { stage: "lead_generation", industry: params.industry });

    try {
      const result = await this.leadGen.findLeads(params);

      if (result.success) {
        return `Lead discovery complete, Sir. Found ${result.leadsFound} leads for "${params.industry}"${params.location ? ` in ${params.location}` : ""}. Results saved to ${result.outputPath}.`;
      } else {
        return `Lead discovery failed, Sir. ${result.error || "Unknown error occurred."}`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return `I encountered an error while finding leads, Sir. ${message}`;
    }
  }

  private async chatResponse(context: string): Promise<string> {
    const systemPrompt = this.getSystemPrompt();

    const recentHistory = this.conversationHistory.slice(-6).map(m =>
      `${m.role === "user" ? "User" : "Jarvis"}: ${m.content}`
    ).join("\n");

    const topicSummary = this.getTopicSummary();

    const contextHint = `You are having a conversation with the user.
Keep track of what you were just discussing - the user may refer to "it", "that", "the thing we discussed", etc.
Topics in recent conversation: ${topicSummary}

Recent messages:
${recentHistory}`;

    const response = await this.router.chat([
      { role: "system", content: systemPrompt },
      { role: "system", content: contextHint },
      { role: "user", content: context }
    ], context);

    this.lastProvider = response.provider;
    return response.content;
  }

  private getTopicSummary(): string {
    if (this.conversationHistory.length === 0) {
      return "No previous conversation";
    }

    const lastFew = this.conversationHistory.slice(-8);
    const topics: string[] = [];

    for (const msg of lastFew) {
      const lower = msg.content.toLowerCase();

      if (lower.includes("lead") || lower.includes("prospect") || lower.includes("business")) topics.push("Lead generation");
      if (lower.includes("search") || lower.includes("find") || lower.includes("google")) topics.push("Web search");
      if (lower.includes("file") || lower.includes("read") || lower.includes("output")) topics.push("File operations");
      if (lower.includes("location") || lower.includes("maps") || lower.includes("address")) topics.push("Location/maps");
      if (lower.includes("result") || lower.includes("found") || lower.includes("discovered")) topics.push("Discovery results");
    }

    const uniqueTopics = [...new Set(topics)];
    return uniqueTopics.length > 0 ? uniqueTopics.join(", ") : "General conversation";
  }

  private async learnFromInteraction(input: string, response: string, context?: string): Promise<void> {
    await this.memory.learnFromInteraction(input, response, context);
  }

  async learnFact(fact: string, source?: string): Promise<void> {
    await this.memory.learnFact(fact, source);
  }

  async learnPreference(key: string, value: string): Promise<void> {
    await this.memory.learnPreference(key, value);
  }

  getLastProvider(): string {
    return this.lastProvider;
  }

  getRouterStatus(): { provider: string; rateLimited: boolean }[] {
    try { return this.router.getStatus(); } catch { return []; }
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }

  async shutdown(): Promise<void> {
    // cleanup resources if needed
  }
}
