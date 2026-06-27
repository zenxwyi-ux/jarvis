import { exec } from "child_process";
import { join } from "path";
import { existsSync, readFileSync } from "fs";

export interface LeadGenOptions {
  industry: string;
  location?: string;
  limit?: number;
  headless?: boolean;
  engine?: "google" | "brave" | "bing" | "duckduckgo";
}

export interface LeadGenResult {
  success: boolean;
  leadsFound: number;
  outputPath?: string;
  error?: string;
}

export interface SocialScanResult {
  success: boolean;
  profiles?: SocialProfile[];
  error?: string;
}

export interface SocialProfile {
  handle: string;
  platform: string;
  name?: string;
  followers?: number;
  dm_sent?: boolean;
}

export interface AuditResult {
  success: boolean;
  lcp_score?: number;
  ssl_grade?: string;
  tech_stack?: string[];
  leaks?: string[];
  error?: string;
}

export interface DMResult {
  success: boolean;
  message: string;
}

export class LeadGenAPI {
  private readonly leadGenPath: string;
  private readonly apiEndpoint: string;

  constructor(
    leadGenPath: string = join(process.cwd(), "lead-gen"),
    apiEndpoint: string = "http://localhost:5000"
  ) {
    this.leadGenPath = leadGenPath;
    this.apiEndpoint = apiEndpoint;
  }

  async isServerRunning(): Promise<boolean> {
    try {
      const response = await fetch(`${this.apiEndpoint}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(5000)
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async startServer(): Promise<boolean> {
    if (await this.isServerRunning()) {
      console.log("[LeadGenAPI] Server already running");
      return true;
    }

    console.log(`[LeadGenAPI] Please start lead-gen server manually: python ${join(this.leadGenPath, "run.py")}`);
    return false;
  }

  async discoverLeads(options: LeadGenOptions): Promise<LeadGenResult> {
    const { industry, location, limit = 10, headless = true, engine = "google" } = options;
    
    console.log(`[LeadGenAPI] Discovering leads: ${industry} in ${location || "all locations"}`);
    console.log(`[LeadGenAPI] Using engine: ${engine}, limit: ${limit}`);

    try {
      const response = await fetch(`${this.apiEndpoint}/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          niche: industry,
          city: location || "all",
          max_results: limit,
          auto_audit: true,
          keyword: engine
        }),
        signal: AbortSignal.timeout(300000)
      });

      if (!response.ok) {
        throw new Error(`API error: ${response.statusText}`);
      }
      
      await this.waitForDiscovery();
      
      const discoveredResponse = await fetch(`${this.apiEndpoint}/discovered`);
      const discovered = await discoveredResponse.json() as { leads?: unknown[] };
      
      return {
        success: true,
        leadsFound: discovered.leads?.length || 0,
        outputPath: join(this.leadGenPath, "output")
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("[LeadGenAPI] Discovery failed:", message);
      return { success: false, leadsFound: 0, error: message };
    }
  }

  async scrapeUrl(url: string): Promise<LeadGenResult> {
    console.log(`[LeadGenAPI] Scraping URL: ${url}`);

    try {
      const response = await fetch(`${this.apiEndpoint}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          urls: [url],
          keyword: "",
          monitor_mode: false
        }),
        signal: AbortSignal.timeout(120000)
      });

      if (!response.ok) {
        throw new Error(`API error: ${response.statusText}`);
      }

      const data = await response.json() as { started?: boolean; count?: number; error?: string };
      
      if (data.error) {
        return { success: false, leadsFound: 0, error: data.error };
      }

      await new Promise(resolve => setTimeout(resolve, 5000));

      return {
        success: true,
        leadsFound: data.count || 1,
        outputPath: join(this.leadGenPath, "output")
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("[LeadGenAPI] Scrape failed:", message);
      return { success: false, leadsFound: 0, error: message };
    }
  }

  private async waitForDiscovery(maxWaitMs: number = 60000): Promise<void> {
    const start = Date.now();
    const pollInterval = 2000;
    
    while (Date.now() - start < maxWaitMs) {
      try {
        const response = await fetch(`${this.apiEndpoint}/status`, {
          method: "GET",
          signal: AbortSignal.timeout(5000)
        });
        const data = await response.json() as { status?: string };
        if (data.status === "completed" || data.status === "idle") {
          return;
        }
      } catch {
        // Status endpoint may not exist, fall back to fixed wait
        break;
      }
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }
  }

  async searchWeb(query: string, engine: string = "brave"): Promise<{ success: boolean; results?: string; error?: string }> {
    try {
      const response = await fetch(`${this.apiEndpoint}/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, engine }),
        signal: AbortSignal.timeout(120000)
      });

      const data = await response.json() as { status: string; results?: string };
      return { success: true, results: data.results };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async scanSocialProfile(urlOrHandle: string, platform: "instagram" | "x" | "reddit" = "x"): Promise<SocialScanResult> {
    try {
      const response = await fetch(`${this.apiEndpoint}/social/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlOrHandle, platform }),
        signal: AbortSignal.timeout(60000)
      });

      const data = await response.json() as { status: string; profiles?: SocialProfile[] };
      return { success: true, profiles: data.profiles };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async auditWebsite(url: string): Promise<AuditResult> {
    try {
      const response = await fetch(`${this.apiEndpoint}/monitor/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: [url] }),
        signal: AbortSignal.timeout(120000)
      });

      const data = await response.json() as { status: string; results?: { lcp_score?: number; ssl?: string; tech?: string[]; leaks?: string[] }[] };
      
      if (data.results && data.results[0]) {
        return {
          success: true,
          lcp_score: data.results[0].lcp_score,
          ssl_grade: data.results[0].ssl,
          tech_stack: data.results[0].tech,
          leaks: data.results[0].leaks
        };
      }
      
      return { success: false, error: "No results returned" };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async sendDM(handle: string, platform: "instagram" | "x" | "reddit", message?: string): Promise<DMResult> {
    try {
      const response = await fetch(`${this.apiEndpoint}/social/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle, platform, message }),
        signal: AbortSignal.timeout(60000)
      });

      const data = await response.json() as { status: string; message?: string };
      
      return {
        success: data.status === "success",
        message: data.message || "DM sent"
      };
    } catch (error) {
      return { success: false, message: String(error) };
    }
  }

  async getLeads(): Promise<{ success: boolean; leads?: unknown[]; error?: string }> {
    try {
      const response = await fetch(`${this.apiEndpoint}/leads`);
      const data = await response.json() as { leads?: unknown[] };
      return { success: true, leads: data.leads };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  parseCommand(input: string): { command: string; args: string } | null {
    const slashMatch = input.match(/^\/(\w+)\s*(.*)$/);
    if (slashMatch && slashMatch[1]) {
      return {
        command: slashMatch[1].toLowerCase(),
        args: slashMatch[2]?.trim() || ""
      };
    }
    
    const naturalPatterns = [
      { pattern: /find\s+(?:(\d+)\s+)?leads?(?:\s+(?:in|for))?\s+(.+)/i, cmd: "leads" },
      { pattern: /search\s+(?:the\s+)?web\s+(?:for\s+)?(.+)/i, cmd: "search" },
      { pattern: /audit\s+(?:website\s+)?(.+)/i, cmd: "audit" },
      { pattern: /scan\s+(?:social\s+)?(?:profile\s+)?(.+)/i, cmd: "scan" },
      { pattern: /send\s+(?:dm\s+)?to\s+(\w+)\s+(?:on\s+)?(\w+)/i, cmd: "dm" },
      { pattern: /check\s+(?:performance\s+)?(?:leaks?\s+)?(?:on\s+)?(.+)/i, cmd: "audit" },
      { pattern: /show\s+(?:me\s+)?(?:the\s+)?leads?$/i, cmd: "showleads" },
      { pattern: /help$/i, cmd: "help" }
    ];

    for (const { pattern, cmd } of naturalPatterns) {
      const match = input.match(pattern);
      if (match) {
        return { command: cmd, args: match[1] || match[2] || "" };
      }
    }

    return null;
  }
}