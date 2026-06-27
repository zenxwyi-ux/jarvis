import { spawn } from "child_process";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { readFileSync, existsSync, readdirSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface LeadGenOptions {
  industry: string;
  location?: string;
  limit?: number;
  headless?: boolean;
}

export interface LeadGenResult {
  success: boolean;
  leadsFound: number;
  outputPath?: string;
  outputFiles?: string[];
  error?: string;
}

export class LeadGenClient {
  private readonly leadGenPath: string;

  constructor(leadGenPath?: string) {
    // Default: look relative to project root, then fall back to hardcoded path
    const projectRoot = join(__dirname, "../..");
    this.leadGenPath = leadGenPath ?? (existsSync(join(projectRoot, "lead-gen", "run.py"))
      ? join(projectRoot, "lead-gen")
      : "E:\\backups\\coding-projects\\lead-gen");
    console.log(`[LeadGen] Path: ${this.leadGenPath}`);
  }

  async findLeads(options: LeadGenOptions): Promise<LeadGenResult> {
    const { industry, location, limit = 10, headless = true } = options;
    console.log(`[LeadGen] Starting: ${industry}${location ? ` in ${location}` : ""}`);

    const query = location ? `${industry} ${location}` : industry;
    const runPy = join(this.leadGenPath, "run.py");

    if (!existsSync(runPy)) {
      return { success: false, leadsFound: 0, error: `Lead-gen script not found at ${runPy}` };
    }

    return new Promise((resolve) => {
      const child = spawn("python", [
        runPy,
        "--query", query,
        "--limit", String(limit),
        "--headless", headless ? "1" : "0",
      ], {
        cwd: this.leadGenPath,
        timeout: 300000,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";

      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });

      child.on("close", (code) => {
        const outputDir = join(this.leadGenPath, "output");
        let outputFiles: string[] = [];
        try {
          if (existsSync(outputDir)) {
            outputFiles = readdirSync(outputDir)
              .filter(f => f.endsWith(".pdf") || f.endsWith(".csv") || f.endsWith(".json"))
              .map(f => join(outputDir, f));
          }
        } catch { /* ignore */ }

        if (code !== 0) {
          console.error(`[LeadGen] Exit code ${code}: ${stderr.slice(0, 500)}`);
          resolve({
            success: false,
            leadsFound: 0,
            error: stderr.slice(0, 500) || `Process exited with code ${code}`,
            outputFiles,
          });
          return;
        }

        // Count PDFs generated as leads found
        const pdfCount = outputFiles.filter(f => f.endsWith(".pdf")).length;
        // Also try to parse stdout for lead count
        const leadsMatch = stdout.match(/found (\d+) leads/i) || stdout.match(/(\d+) leads/i);
        const leadsFound = leadsMatch ? parseInt(leadsMatch[1]!, 10) : pdfCount;

        console.log(`[LeadGen] Complete: ${leadsFound} leads, ${outputFiles.length} files`);
        resolve({
          success: leadsFound > 0,
          leadsFound,
          outputPath: outputDir,
          outputFiles,
        });
      });

      child.on("error", (err) => {
        resolve({ success: false, leadsFound: 0, error: err.message });
      });
    });
  }

  parseLeadRequest(input: string): LeadGenOptions | null {
    const lower = input.toLowerCase();
    const patterns = [
      /find\s+(?:(\d+)\s+)?leads?(?:\s+(?:in|for|from|about))?\s+(.+?)(?:\s+in\s+(.+))?$/i,
      /find\s+(?:(\d+)\s+)?prospects?(?:\s+(?:in|for|from|about))?\s+(.+?)(?:\s+in\s+(.+))?$/i,
      /search\s+(?:for\s+)?(?:(\d+)\s+)?(?:leads?|prospects?)\s+(?:in\s+|for\s+)?(.+?)(?:\s+in\s+(.+))?$/i,
      /can\s+you\s+find\s+(?:(\d+)\s+)?leads?(?:\s+(?:in|for))?\s+(.+?)(?:\s+in\s+(.+))?$/i,
      /get\s+(?:(\d+)\s+)?leads?(?:\s+(?:in|from|for))\s+(.+?)(?:\s+in\s+(.+))?$/i,
    ];

    for (const pattern of patterns) {
      const match = lower.match(pattern);
      if (match) {
        const limit = match[1] ? parseInt(match[1], 10) : 10;
        let industry = (match[2]?.trim() || "").replace(/^(in|for|from|about)\s+/i, "").trim();
        const location = match[3]?.trim() || undefined;
        if (industry && industry.length > 1) return { industry, location, limit };
      }
    }
    return null;
  }
}
