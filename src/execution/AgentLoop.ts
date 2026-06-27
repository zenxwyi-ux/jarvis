import { ContextManager } from "./ContextManager";
import { AGENT_LOOP_PROMPT } from "../perception/SystemPrompt";
import { formatToolList } from "./ToolRouter";

type AgentEventHandler = (event: string, data: Record<string, unknown>) => void;

export interface AgentAction {
  tool: string;
  args: Record<string, unknown>;
  thought: string;
}

export interface AgentStep {
  thought: string;
  action: AgentAction | null;
  observation: string;
  timestamp: number;
}

export type ToolHandler = (tool: string, args: Record<string, unknown>, context: string) => Promise<string>;

const MAX_STEPS = 8;
const MAX_TOOL_RESPONSE_LENGTH = 2000;
const DEFAULT_DEADLINE_MS = 180_000;

// Tool name normalization — cloud models sometimes use different casing or separators
const TOOL_ALIASES: Record<string, string> = {
  websearch: "web_search",
  "web-search": "web_search",
  web_scrape: "web_scrape",
  "web-scrape": "web_scrape",
  fileread: "file_read",
  "file-read": "file_read",
  filewrite: "file_write",
  "file-write": "file_write",
  filelist: "file_list",
  "file-list": "file_list",
  memorysearch: "memory_search",
  "memory-search": "memory_search",
  memorysave: "memory_save",
  "memory-save": "memory_save",
  leadgen: "lead_gen",
  "lead-gen": "lead_gen",
  openbrowser: "open_browser",
  "open-browser": "open_browser",
  systemrun: "system_run",
  "system-run": "system_run",
  generatepdf: "generate_pdf",
  "generate-pdf": "generate_pdf",
  pdf: "generate_pdf",
};

function normalizeTool(name: string): string {
  const lower = name.replace(/['"]/g, "").toLowerCase().replace(/_/g, "").replace(/-/g, "");
  return TOOL_ALIASES[lower] || name;
}

// Extract JSON from model response — handles markdown code blocks, nested braces, and stray text
function extractJson(raw: string): Record<string, unknown> | null {
  // Try parsing the raw response first
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { /* continue */ }

  // Try extracting from markdown code block
  const mdMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (mdMatch) {
    try { return JSON.parse(mdMatch[1]!.trim()) as Record<string, unknown>; } catch { /* continue */ }
  }

  // Try finding a top-level JSON object (handle nested braces correctly)
  let depth = 0;
  let start = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "{") {
      if (start === -1) start = i;
      depth++;
    } else if (raw[i] === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try { return JSON.parse(raw.slice(start, i + 1)) as Record<string, unknown>; } catch { return null; }
      }
    }
  }
  return null;
}

export class AgentLoop {
  private context: ContextManager;
  private toolHandler: ToolHandler;
  private modelChat: (messages: { role: string; content: string }[], hint: string) => Promise<string>;
  private telemetry: string[] = [];
  private onEvent: AgentEventHandler;

  constructor(
    sessionId: string,
    toolHandler: ToolHandler,
    modelChat: (messages: { role: string; content: string }[], hint: string) => Promise<string>,
    onEvent?: AgentEventHandler,
  ) {
    this.context = new ContextManager(sessionId);
    this.toolHandler = toolHandler;
    this.modelChat = modelChat;
    this.onEvent = onEvent || (() => {});
  }

  getContext(): ContextManager { return this.context; }
  getTelemetry(): string[] { return this.telemetry; }

  async run(userInput: string): Promise<string> {
    await this.context.add("user", userInput);

    const systemPrompt = `${AGENT_LOOP_PROMPT}

AVAILABLE TOOLS:
${formatToolList()}

EXAMPLE: User asks "search for AI news"
{"thought":"The user wants recent AI news","action":{"tool":"web_search","args":{"query":"AI news 2026"}}}

EXAMPLE: Tool returns results, now save them
{"thought":"Found results, saving to memory","action":{"tool":"memory_save","args":{"content":"AI news: ...","category":"research"}}}

EXAMPLE: Task complete
{"thought":"All done","done":true,"response":"I've searched for AI news and saved the results."}`;

    let steps = 0;
    const stepsLog: AgentStep[] = [];
    const deadline = Date.now() + DEFAULT_DEADLINE_MS;

    while (steps < MAX_STEPS && Date.now() < deadline) {
      steps++;
      this.onEvent("thinking", { stage: `step-${steps}`, total: MAX_STEPS });

      const recent = this.context.getMessages(15);
      const response = await this.modelChat(
        [{ role: "system", content: systemPrompt }, ...recent],
        `jarvis-step-${steps}`
      );
      this.telemetry.push(`Step ${steps}: model responded`);

      // Parse JSON with cloud-friendly extraction
      const clean = response.trim();
      const decision = extractJson(clean);

      if (!decision) {
        // Model didn't return valid JSON — return its text directly
        this.telemetry.push(`Step ${steps}: JSON parse failed, using raw response`);
        await this.context.add("assistant", clean);
        return clean;
      }

      // Check if done
      if (decision.done) {
        const finalResponse = String(decision.response || decision.thought || clean);
        await this.context.add("assistant", finalResponse);
        this.telemetry.push(`Step ${steps}: done → "${finalResponse.slice(0, 80)}"`);
        return finalResponse;
      }

      const action = decision.action as Record<string, unknown> | undefined;
      const toolName = action?.tool ? normalizeTool(String(action.tool)) : "";
      const toolArgs = (action?.args || {}) as Record<string, unknown>;

      // No tool requested or chat tool — direct response
      if (!toolName || toolName === "chat") {
        const chatResponse = String(toolArgs?.message || decision.thought || decision.response || clean);
        await this.context.add("assistant", chatResponse);
        this.telemetry.push(`Step ${steps}: chat → "${chatResponse.slice(0, 80)}"`);
        return chatResponse;
      }

      // Execute tool
      this.onEvent("executing", { action: toolName, args: toolArgs });
      this.telemetry.push(`Step ${steps}: executing ${toolName}`);

      let observation: string;
      try {
        const result = await this.toolHandler(toolName, toolArgs, this.context.getFullContext().slice(-2000));
        observation = result.length > MAX_TOOL_RESPONSE_LENGTH
          ? result.slice(0, MAX_TOOL_RESPONSE_LENGTH) + "\n...(truncated)"
          : result;
      } catch (err) {
        observation = `Error executing ${toolName}: ${err instanceof Error ? err.message : String(err)}`;
        this.telemetry.push(`Step ${steps}: ${toolName} failed → ${observation.slice(0, 100)}`);
      }

      stepsLog.push({
        thought: String(decision.thought || ""),
        action: { tool: toolName, args: toolArgs, thought: String(decision.thought || "") },
        observation,
        timestamp: Date.now(),
      });

      // Feed the FULL observation back to the model so it can decide next step
      await this.context.add("assistant", `[${toolName} result]\n${observation.slice(0, MAX_TOOL_RESPONSE_LENGTH)}`);
    }

    const finalMsg = `I completed ${steps} steps: ${stepsLog.map(s => s.thought).join(" → ")}. How would you like to proceed, Sir?`;
    await this.context.add("assistant", finalMsg);
    this.telemetry.push(`Loop ended: ${steps} steps, ${stepsLog.length} tools executed`);
    return finalMsg;
  }
}
