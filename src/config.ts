import { readFileSync, existsSync } from "fs";
import type { InputConfig } from "./types";

export function loadInputConfig(): InputConfig {
  let providers: InputConfig["providers"] = {};

  try {
    const configPath = "./INPUT.json";
    if (existsSync(configPath)) {
      const raw = readFileSync(configPath, "utf-8");
      const parsed = JSON.parse(raw) as InputConfig;
      providers = parsed.providers || {};
      console.log("[Config] Loaded INPUT.json");
    } else {
      console.log("[Config] INPUT.json not found, checking environment variables");
    }
  } catch (error) {
    console.error("[Config] Failed to load INPUT.json:", error);
  }

  // Environment variable overrides
  const envOverrides: Record<string, { key: string; model: string }> = {
    gemini: { key: "GEMINI_API_KEY", model: "gemini-2.0-flash" },
    groq: { key: "GROQ_API_KEY", model: "llama-3.1-8b-instant" },
    openrouter: { key: "OPENROUTER_API_KEY", model: "google/gemini-2.0-flash-001" },
  };

  for (const [name, env] of Object.entries(envOverrides)) {
    const envKey = process.env[env.key];
    if (envKey) {
      const existing = providers[name as keyof typeof providers];
      providers[name as keyof typeof providers] = {
        enabled: true,
        apiKey: envKey,
        model: existing?.model || env.model,
      };
      console.log(`[Config] ${name} loaded from environment variable ${env.key}`);
    }
  }

  return { providers };
}
