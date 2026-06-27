import { Injectable, Logger } from "@nestjs/common";
import type { OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { JarvisController, type JarvisConfig } from "../../command/JarvisController";
import { loadInputConfig } from "../../config";

export interface Metrics {
  messagesProcessed: number;
  messagesFailed: number;
  avgResponseTime: number;
  lastCommandTime: number;
  startupTime: number;
  connectedClients: number;
}

@Injectable()
export class JarvisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JarvisService.name);
  private controller!: JarvisController;
  private readonly logs: string[] = [];
  readonly metrics: Metrics = {
    messagesProcessed: 0,
    messagesFailed: 0,
    avgResponseTime: 0,
    lastCommandTime: 0,
    startupTime: Date.now(),
    connectedClients: 0,
  };

  async onModuleInit(): Promise<void> {
    this.logger.log("Initializing JarvisController");
    const config = this.loadConfig();
    this.controller = new JarvisController(config);
    await this.controller.initialize();
    this.logger.log("JarvisController ready");
  }

  async onModuleDestroy(): Promise<void> {
    this.logger.log("Shutting down JarvisController");
    try {
      await this.controller?.shutdown();
    } catch {
      /* ignore */
    }
  }

  private loadConfig(): JarvisConfig {
    const inputConfig = loadInputConfig();
    return {
      whisperEnabled: false,
      screenPerceptionEnabled: false,
      inputConfig
    };
  }

  async processInput(input: string): Promise<string> {
    const startTime = Date.now();
    try {
      this.log("INFO", `Processing input`, { input: input.slice(0, 60) });
      const response = await this.controller.processTextInput(input);
      const elapsed = Date.now() - startTime;
      this.metrics.messagesProcessed++;
      this.metrics.lastCommandTime = startTime;
      this.metrics.avgResponseTime =
        this.metrics.messagesProcessed === 1
          ? elapsed
          : (this.metrics.avgResponseTime * (this.metrics.messagesProcessed - 1) + elapsed) / this.metrics.messagesProcessed;
      return response;
    } catch (err) {
      this.metrics.messagesFailed++;
      const msg = err instanceof Error ? err.message : String(err);
      this.log("ERROR", `Processing failed`, { error: msg });
      return `Error: ${msg}`;
    }
  }

  getCurrentProvider(): string {
    try {
      return this.controller.getCurrentProvider();
    } catch {
      return "unknown";
    }
  }

  getRouterStatus(): unknown {
    try {
      return this.controller.getAgent().getRouterStatus?.() || [];
    } catch {
      return [];
    }
  }

  getHistory(): unknown[] {
    try {
      return this.controller.getAgent().getHistory() || [];
    } catch {
      return [];
    }
  }

  clearHistory(): void {
    try {
      this.controller.getAgent().clearHistory();
    } catch {
      /* ignore */
    }
  }

  getUptime(): string {
    const s = Math.floor((Date.now() - this.metrics.startupTime) / 1000);
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  log(level: string, msg: string, ctx?: Record<string, unknown>): void {
    const ts = new Date().toISOString().slice(11, 19);
    const extras = Object.entries(ctx || {})
      .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
      .join(" ");
    const line = `[${ts}] [${level}] ${msg}${extras ? ` (${extras})` : ""}`;
    this.logs.push(line);
    if (this.logs.length > 2000) this.logs.splice(0, this.logs.length - 1000);
    level === "ERROR" ? this.logger.error(line) : this.logger.log(line);
  }

  getLogs(count: number): string[] {
    return this.logs.slice(-Math.min(count, 500));
  }
}
