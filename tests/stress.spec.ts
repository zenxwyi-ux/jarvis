import { test, expect } from "@playwright/test";

// These tests validate the core infrastructure without requiring Ollama

test.describe("Jarvis Infrastructure Tests", () => {
  test("ModelRouter instantiation with cloud config", async () => {
    const { ModelRouter } = await import("../src/command/ModelRouter");
    const router = new ModelRouter({
      inputConfig: {
        providers: {
          gemini: { enabled: true, apiKey: "test-key", model: "gemini-2.0-flash" }
        }
      }
    });
    const status = router.getStatus();
    expect(Array.isArray(status)).toBe(true);
    expect(status.length).toBe(1);
    expect(status[0]).toHaveProperty("provider");
    expect(status[0]).toHaveProperty("rateLimited");
  });

  test("ModelRouter provider switching works", async () => {
    const { ModelRouter } = await import("../src/command/ModelRouter");
    const router = new ModelRouter({
      inputConfig: {
        providers: {
          gemini: { enabled: true, apiKey: "test-key", model: "gemini-2.0-flash" },
          groq: { enabled: true, apiKey: "test-key", model: "llama-3.1-8b-instant" }
        }
      }
    });

    expect(router.getForcedProvider()).toBeNull();
    router.setForcedProvider("groq");
    expect(router.getForcedProvider()).toBe("groq");
    router.setForcedProvider(null);
    expect(router.getForcedProvider()).toBeNull();
  });

  test("ModelRouter handles no providers gracefully", async () => {
    const { ModelRouter } = await import("../src/command/ModelRouter");
    const router = new ModelRouter({
      inputConfig: { providers: {} }
    });
    const result = await router.chat([{ role: "user", content: "test" }]);
    expect(result.content).toContain("No AI providers configured");
  });

  test("CloudClient handles missing keys gracefully", async () => {
    const { CloudClient } = await import("../src/command/CloudClient");
    const client = new CloudClient({ providers: {} });
    try {
      await client.chat([{ role: "user", content: "test" }], "groq");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      expect(msg).toContain("SKIP_PROVIDER");
    }
  });

  const bunAvailable = typeof Bun !== "undefined";

  (bunAvailable ? test : test.skip)("AgentEngine router status", async () => {
    const { ModelRouter } = await import("../src/command/ModelRouter");
    const { AgentEngine } = await import("../src/execution/AgentEngine");
    const router = new ModelRouter({
      inputConfig: {
        providers: {
          gemini: { enabled: true, apiKey: "test-key", model: "gemini-2.0-flash" }
        }
      }
    });
    const engine = new AgentEngine(router);
    const status = engine.getRouterStatus();
    expect(Array.isArray(status)).toBe(true);
    await engine.shutdown();
  });

  (bunAvailable ? test : test.skip)("Conversation history lifecycle", async () => {
    const { ModelRouter } = await import("../src/command/ModelRouter");
    const { AgentEngine } = await import("../src/execution/AgentEngine");
    const router = new ModelRouter({
      inputConfig: {
        providers: {
          gemini: { enabled: true, apiKey: "test-key", model: "gemini-2.0-flash" }
        }
      }
    });
    const engine = new AgentEngine(router);
    expect(engine.getHistory()).toEqual([]);
    engine.clearHistory();
    expect(engine.getHistory()).toEqual([]);
    await engine.shutdown();
  });
});
