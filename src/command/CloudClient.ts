import type { ChatMessage } from "../types";
import type { InputConfig, ProviderConfig } from "../types";
import { JARVIS_PERSONA } from "../perception/SystemPrompt";

export type CloudProvider = "openrouter" | "gemini" | "groq";

interface ProviderEndpoint {
  name: CloudProvider;
  baseUrl: string;
  buildHeaders: (apiKey: string) => Record<string, string>;
  buildBody: (messages: ChatMessage[], model: string) => Record<string, unknown>;
  extractResponse: (data: unknown) => string;
}

const OPENAI_COMPATIBLE_ENDPOINTS: ProviderEndpoint[] = [
  {
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    buildHeaders: (apiKey) => ({
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "HTTP-Referer": "http://localhost:3001",
      "X-Title": "JARVIS"
    }),
    buildBody: (messages, model) => ({
      model,
      messages: messages.map(m => ({
        role: m.role === "system" ? "system" : m.role === "assistant" ? "assistant" : "user",
        content: m.content
      })),
      max_tokens: 1024
    }),
    extractResponse: (data) => {
      const d = data as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
      if (d.error) {
        if (d.error.message?.includes("rate_limit")) throw new Error("RATE_LIMIT");
        throw new Error(d.error.message || "Provider error");
      }
      return d.choices?.[0]?.message?.content || "";
    }
  },
  {
    name: "groq",
    baseUrl: "https://api.groq.com/openai/v1/chat/completions",
    buildHeaders: (apiKey) => ({
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    }),
    buildBody: (messages, model) => ({
      model,
      messages: messages.map(m => ({
        role: m.role === "system" ? "system" : m.role === "assistant" ? "assistant" : "user",
        content: m.content
      })),
      max_tokens: 1024,
      temperature: 0.7
    }),
    extractResponse: (data) => {
      const d = data as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
      if (d.error) {
        if (d.error.message?.includes("rate_limit")) throw new Error("RATE_LIMIT");
        throw new Error(d.error.message || "Provider error");
      }
      return d.choices?.[0]?.message?.content || "";
    }
  }
];

const GEMINI_ENDPOINT: ProviderEndpoint = {
  name: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  buildHeaders: () => ({ "Content-Type": "application/json" }),
  buildBody: () => ({}),
  extractResponse: (data) => {
    const d = data as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
    if (d.error) {
      if (d.error.message?.includes("rate limit")) throw new Error("RATE_LIMIT");
      throw new Error(d.error.message || "Gemini error");
    }
    return d.candidates?.[0]?.content?.parts?.[0]?.text || "";
  }
};

export class CloudClient {
  private readonly inputConfig: InputConfig;

  constructor(inputConfig: InputConfig) {
    this.inputConfig = inputConfig;
  }

  async chat(messages: ChatMessage[], provider: CloudProvider): Promise<string> {
    if (provider === "gemini") {
      return this.callGemini(messages);
    }

    const endpoint = OPENAI_COMPATIBLE_ENDPOINTS.find(e => e.name === provider);
    if (!endpoint) {
      throw new Error(`SKIP_PROVIDER:${provider}`);
    }

    return this.callOpenAICompatible(messages, endpoint);
  }

  private getProvider(name: CloudProvider): ProviderConfig | undefined {
    return this.inputConfig.providers[name];
  }

  private async callOpenAICompatible(messages: ChatMessage[], endpoint: ProviderEndpoint): Promise<string> {
    const cfg = this.getProvider(endpoint.name);
    if (!cfg?.apiKey) {
      throw new Error(`SKIP_PROVIDER:${endpoint.name}`);
    }

    try {
      const response = await fetch(endpoint.baseUrl, {
        method: "POST",
        headers: endpoint.buildHeaders(cfg.apiKey),
        body: JSON.stringify(endpoint.buildBody(messages, cfg.model))
      });

      if (response.status === 429) {
        throw new Error("RATE_LIMIT");
      }

      if (!response.ok) {
        const error = await response.text();
        if (error.includes("429") || error.includes("rate_limit")) {
          throw new Error("RATE_LIMIT");
        }
        throw new Error(`${endpoint.name} error: ${response.status}`);
      }

      const data = await response.json();
      return endpoint.extractResponse(data);
    } catch (error) {
      if (error instanceof Error && error.message === "RATE_LIMIT") {
        throw error;
      }
      console.error(`[CloudClient] ${endpoint.name} error:`, error);
      throw error;
    }
  }

  private async callGemini(messages: ChatMessage[]): Promise<string> {
    const cfg = this.getProvider("gemini");
    if (!cfg?.apiKey) {
      throw new Error("SKIP_PROVIDER:Gemini");
    }

    try {
      const systemMsg = messages.find(m => m.role === "system");
      const otherMessages = messages.filter(m => m.role !== "system");

      const contents = otherMessages.map(m => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }]
      }));

      const response = await fetch(
        `${GEMINI_ENDPOINT.baseUrl}/models/${cfg.model}:generateContent?key=${cfg.apiKey}`,
        {
          method: "POST",
          headers: GEMINI_ENDPOINT.buildHeaders(cfg.apiKey),
          body: JSON.stringify({
            contents,
            systemInstruction: systemMsg ? { parts: [{ text: systemMsg.content }] } : undefined,
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: 1024
            }
          })
        }
      );

      if (response.status === 429) {
        throw new Error("RATE_LIMIT");
      }

      if (!response.ok) {
        const error = await response.text();
        if (error.includes("429") || error.includes("rate limit")) {
          throw new Error("RATE_LIMIT");
        }
        throw new Error(`Gemini error: ${response.status}`);
      }

      const data = await response.json();
      return GEMINI_ENDPOINT.extractResponse(data);
    } catch (error) {
      if (error instanceof Error && error.message === "RATE_LIMIT") {
        throw error;
      }
      console.error("[CloudClient] Gemini error:", error);
      throw error;
    }
  }

  getSystemPrompt(): string {
    return JARVIS_PERSONA;
  }
}
