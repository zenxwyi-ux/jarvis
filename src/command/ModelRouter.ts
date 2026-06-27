import { CloudClient, type CloudProvider } from "./CloudClient";
import type { InputConfig, ProviderConfig } from "../types";

export type ModelProvider = "openrouter" | "gemini" | "groq";

export interface RouterConfig {
  inputConfig: InputConfig;
}

export interface RouterResponse {
  content: string;
  provider: ModelProvider;
  responseTime?: number;
}

interface ActiveProvider {
  name: ModelProvider;
  config: ProviderConfig;
  timeout: number;
}

export class ModelRouter {
  private readonly cloud: CloudClient;
  private readonly providers: ActiveProvider[] = [];
  private rateLimitedProviders: Set<ModelProvider> = new Set();
  private rateLimitTimers: Map<ModelProvider, NodeJS.Timeout> = new Map();
  private forcedProvider: ModelProvider | null = null;
  private stickyProvider: ModelProvider | null = null;
  private stickyDecayAt = 0;
  private providerHistory: Map<ModelProvider, { success: boolean; lastAttempt: number }> = new Map();

  constructor(config: RouterConfig) {
    const enabledProviders = this.buildProviderList(config.inputConfig);
    this.providers = enabledProviders;
    this.cloud = new CloudClient(config.inputConfig);
    console.log(`[ModelRouter] Enabled providers: ${enabledProviders.map(p => p.name).join(", ") || "none"}`);
  }

  private buildProviderList(inputConfig: InputConfig): ActiveProvider[] {
    const defaultPriorities: Record<ModelProvider, number> = {
      gemini: 10,
      groq: 20,
      openrouter: 30,
    };

    const defaultTimeouts: Record<ModelProvider, number> = {
      gemini: 15000,
      groq: 10000,
      openrouter: 20000,
    };

    const active: ActiveProvider[] = [];
    for (const [name, cfg] of Object.entries(inputConfig.providers)) {
      if (cfg?.enabled && cfg.apiKey) {
        const providerName = name as ModelProvider;
        active.push({
          name: providerName,
          config: cfg,
          timeout: defaultTimeouts[providerName] || 15000,
        });
      }
    }

    active.sort((a, b) => {
      const priorityA = a.config.priority ?? defaultPriorities[a.name] ?? 50;
      const priorityB = b.config.priority ?? defaultPriorities[b.name] ?? 50;
      return priorityA - priorityB;
    });

    return active;
  }

  setForcedProvider(provider: ModelProvider | null): void {
    this.forcedProvider = provider;
    this.stickyProvider = null;
    console.log(`[ModelRouter] Forced provider set to: ${provider || "auto"}`);
  }

  getForcedProvider(): ModelProvider | null {
    return this.forcedProvider;
  }

  async chat(messages: { role: string; content: string }[], inputHint?: string): Promise<RouterResponse> {
    if (this.providers.length === 0) {
      return {
        content: "No AI providers configured, Sir. Add your API key to INPUT.json under the 'providers' section.",
        provider: "gemini"
      };
    }

    if (this.forcedProvider) {
      const forced = this.providers.find(p => p.name === this.forcedProvider);
      if (forced) {
        return this.tryProvider(forced, messages);
      }
    }

    if (this.stickyProvider && Date.now() < this.stickyDecayAt && !this.rateLimitedProviders.has(this.stickyProvider)) {
      const sticky = this.providers.find(p => p.name === this.stickyProvider);
      if (sticky) {
        try {
          return await this.tryProvider(sticky, messages);
        } catch { /* fall through */ }
      }
    }

    for (const provider of this.providers) {
      if (this.rateLimitedProviders.has(provider.name)) continue;
      const history = this.providerHistory.get(provider.name);
      if (history && !history.success && Date.now() - history.lastAttempt < 30000) continue;

      try {
        const result = await this.tryProvider(provider, messages);
        this.stickyProvider = provider.name;
        this.stickyDecayAt = Date.now() + 60000;
        this.providerHistory.set(provider.name, { success: true, lastAttempt: Date.now() });
        return result;
      } catch (error) {
        this.providerHistory.set(provider.name, { success: false, lastAttempt: Date.now() });
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(`[ModelRouter] ${provider.name}: ${msg.slice(0, 100)}`);
        this.handleProviderFailure(provider.name, error).catch(() => {});
      }
    }

    return {
      content: "All configured AI providers are unavailable, Sir. Check your API keys in INPUT.json.",
      provider: this.providers[0]!.name
    };
  }

  private async tryProvider(provider: ActiveProvider, messages: { role: string; content: string }[]): Promise<RouterResponse> {
    const start = Date.now();
    const content = await this.invokeWithTimeout(provider, messages);
    return { content, provider: provider.name, responseTime: Date.now() - start };
  }

  private async invokeWithTimeout(provider: ActiveProvider, messages: { role: string; content: string }[]): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout after ${provider.timeout}ms`)), provider.timeout);
      this.cloud.chat(messages as never, provider.name)
        .then((result) => { clearTimeout(timer); resolve(result); })
        .catch((error) => { clearTimeout(timer); reject(error); });
    });
  }

  private async handleProviderFailure(provider: ModelProvider, error: unknown): Promise<void> {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("RATE_LIMIT") || msg.includes("429") || msg.includes("timeout") || msg.includes("fetch failed")) {
      console.log(`[ModelRouter] Rate limiting ${provider} for 60s`);
      this.rateLimitedProviders.add(provider);
      clearTimeout(this.rateLimitTimers.get(provider));
      const timer = setTimeout(() => { this.rateLimitedProviders.delete(provider); this.rateLimitTimers.delete(provider); }, 60000);
      this.rateLimitTimers.set(provider, timer);
    }
  }

  getStatus(): { provider: ModelProvider; rateLimited: boolean }[] {
    return this.providers.map(p => ({
      provider: p.name,
      rateLimited: this.rateLimitedProviders.has(p.name)
    }));
  }
}
