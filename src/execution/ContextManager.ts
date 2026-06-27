import { readFile, writeFile } from "fs/promises";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

interface ContextEntry {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  timestamp: number;
  importance: number;
}

interface SessionMeta {
  id: string;
  name: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
}

const SESSIONS_DIR = "memory/sessions";
const MAX_ENTRIES = 200;
const SUMMARIZE_THRESHOLD = 150;
const HIGH_IMPORTANCE_THRESHOLD = 0.7;

const IMPORTANCE_KEYWORDS = [
  "remember", "important", "never forget", "always", "always use",
  "preference", "i like", "i prefer", "don't", "do not",
  "decision", "decided", "confirmed", "approved", "rejected",
  "fact", "learned", "discovered", "found out",
  "password", "key", "token", "credential", "api key",
  "address", "phone", "email", "contact",
];

export class ContextManager {
  private sessionId: string;
  private entries: ContextEntry[] = [];
  private sessionPath: string;
  private summaryEntry: ContextEntry | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    this.sessionPath = join(process.cwd(), SESSIONS_DIR);
    if (!existsSync(this.sessionPath)) {
      mkdirSync(this.sessionPath, { recursive: true });
    }
    this.loadFromDisk().catch(() => {});
  }

  private getMetaPath(): string {
    return join(this.sessionPath, `${this.sessionId}.json`);
  }

  private getMessagesPath(): string {
    return join(this.sessionPath, `${this.sessionId}_msgs.jsonl`);
  }

  private calculateImportance(content: string): number {
    const lower = content.toLowerCase();
    let score = 0.3;

    for (const keyword of IMPORTANCE_KEYWORDS) {
      if (lower.includes(keyword)) {
        score += 0.15;
      }
    }

    if (content.includes("{") && content.includes("}")) {
      score += 0.1;
    }

    if (lower.startsWith("you are") || lower.startsWith("your role")) {
      score += 0.2;
    }

    return Math.min(score, 1.0);
  }

  private async loadFromDisk(): Promise<void> {
    const path = this.getMessagesPath();
    try {
      await writeFile(path, "", { flag: "a" });
      const data = await readFile(path, "utf-8");
      const entries: ContextEntry[] = [];
      for (const line of data.split("\n")) {
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as ContextEntry;
          if (parsed.importance === undefined) {
            parsed.importance = this.calculateImportance(parsed.content);
          }
          entries.push(parsed);
        } catch {
          // skip corrupted line
        }
      }

      const summaryIdx = entries.findIndex(e => e.role === "system" && e.content.startsWith("[SESSION SUMMARY]"));
      if (summaryIdx >= 0) {
        this.summaryEntry = entries[summaryIdx]!;
        entries.splice(summaryIdx, 1);
      }

      this.entries = entries.slice(-MAX_ENTRIES);
    } catch {
      this.entries = [];
    }
  }

  private async appendToDisk(entry: ContextEntry): Promise<void> {
    try {
      await writeFile(this.getMessagesPath(), JSON.stringify(entry) + "\n", { flag: "a" });
    } catch { /* best effort */ }
  }

  private async rewriteDisk(): Promise<void> {
    try {
      const lines: string[] = [];
      if (this.summaryEntry) {
        lines.push(JSON.stringify(this.summaryEntry));
      }
      for (const entry of this.entries) {
        lines.push(JSON.stringify(entry));
      }
      await writeFile(this.getMessagesPath(), lines.join("\n") + "\n");
    } catch { /* best effort */ }
  }

  async add(role: ContextEntry["role"], content: string): Promise<void> {
    const entry: ContextEntry = {
      role,
      content,
      timestamp: Date.now(),
      importance: this.calculateImportance(content)
    };
    this.entries.push(entry);

    if (this.entries.length > SUMMARIZE_THRESHOLD) {
      await this.compressOldEntries();
    }

    await this.appendToDisk(entry);
  }

  private async compressOldEntries(): Promise<void> {
    if (this.entries.length <= SUMMARIZE_THRESHOLD) return;

    const keepCount = Math.floor(MAX_ENTRIES * 0.6);
    const toSummarize = this.entries.slice(0, this.entries.length - keepCount);
    const toKeep = this.entries.slice(this.entries.length - keepCount);

    const summaryParts: string[] = [];
    if (this.summaryEntry) {
      const existing = this.summaryEntry.content.replace("[SESSION SUMMARY] ", "");
      summaryParts.push(existing);
    }

    const recentTopics = toSummarize
      .filter(e => e.role === "user")
      .slice(-5)
      .map(e => e.content.slice(0, 80))
      .join("; ");

    if (recentTopics) {
      summaryParts.push(`Previous discussion covered: ${recentTopics}`);
    }

    const facts = toSummarize
      .filter(e => e.importance >= HIGH_IMPORTANCE_THRESHOLD)
      .map(e => e.content.slice(0, 100))
      .join("\n");

    if (facts) {
      summaryParts.push(`Key facts remembered:\n${facts}`);
    }

    const summary = summaryParts.length > 0
      ? summaryParts.join("\n\n")
      : `${toSummarize.length} earlier messages in this session`;

    this.summaryEntry = {
      role: "system",
      content: `[SESSION SUMMARY] ${summary}`,
      timestamp: Date.now(),
      importance: 1.0
    };

    this.entries = toKeep;
    await this.rewriteDisk();
    console.log(`[Context] Compressed ${toSummarize.length} entries into summary`);
  }

  getMessages(maxCount: number = 20): { role: string; content: string }[] {
    const result: { role: string; content: string }[] = [];

    if (this.summaryEntry) {
      result.push({ role: "system", content: this.summaryEntry.content });
    }

    const recent = this.entries.slice(-maxCount).map(e => ({ role: e.role, content: e.content }));
    result.push(...recent);

    return result.slice(-(maxCount + 1));
  }

  getFullContext(): string {
    const parts: string[] = [];
    if (this.summaryEntry) {
      parts.push(`[system] ${this.summaryEntry.content}`);
    }
    for (const e of this.entries) {
      parts.push(`[${e.role}] ${e.content}`);
    }
    return parts.join("\n");
  }

  async getSessionSummary(): Promise<string> {
    const path = this.getMetaPath();
    try {
      const data = await readFile(path, "utf-8");
      const meta = JSON.parse(data) as SessionMeta;
      if (meta.summary) return meta.summary;
    } catch {}
    const last = this.entries[this.entries.length - 1];
    return `${this.entries.length} messages, last at ${last ? new Date(last.timestamp).toLocaleString() : "never"}`;
  }

  getEntryCount(): number {
    return this.entries.length + (this.summaryEntry ? 1 : 0);
  }

  getRecentTopics(): string[] {
    const topics: string[] = [];
    const recent = this.entries.slice(-10);

    for (const msg of recent) {
      const lower = msg.content.toLowerCase();
      if (lower.includes("lead") || lower.includes("prospect")) topics.push("Lead generation");
      if (lower.includes("search") || lower.includes("find")) topics.push("Web search");
      if (lower.includes("file") || lower.includes("read") || lower.includes("write")) topics.push("File operations");
      if (lower.includes("code") || lower.includes("function") || lower.includes("debug")) topics.push("Coding");
      if (lower.includes("email") || lower.includes("message") || lower.includes("dm")) topics.push("Communication");
    }

    return [...new Set(topics)];
  }
}
