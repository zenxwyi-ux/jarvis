import { JarvisController, type JarvisConfig } from "./src/command/JarvisController";
import { TTSEngine } from "./src/perception/TTSEngine";
import { ScreenPerception } from "./src/perception/ScreenPerception";
import { loadInputConfig } from "./src/config";

const inputConfig = loadInputConfig();

const config: JarvisConfig = {
  whisperEnabled: process.env.WHISPER_ENABLED === "true",
  screenPerceptionEnabled: process.env.SCREEN_ENABLED === "true",
  inputConfig
};

async function startupRoutine(): Promise<void> {
  console.log("");
  console.log("╔═══════════════════════════╗");
  console.log("║       JARVIS-OS v2.0      ║");
  console.log("║   Cloud AI Orchestrator   ║");
  console.log("╚═══════════════════════════╝");
  console.log("");

  const enabledProviders = Object.entries(inputConfig.providers)
    .filter(([, cfg]: [string, unknown]) => {
      const c = cfg as { enabled?: boolean; apiKey?: string };
      return c?.enabled && c.apiKey;
    })
    .map(([name]) => name);

  console.log("Configuration:");
  console.log(`  ├── Providers: ${enabledProviders.join(", ") || "none configured"}`);
  console.log(`  ├── Whisper: ${config.whisperEnabled ? "enabled" : "disabled"}`);
  console.log(`  └── Screen: ${config.screenPerceptionEnabled ? "enabled" : "disabled"}`);
  console.log("");

  const tts = new TTSEngine();

  if (enabledProviders.length > 0) {
    await tts.speak("Systems online. AI providers ready. I am at your service, Sir.");
  } else {
    await tts.speak("No AI providers configured. Please add your API key to INPUT.json.");
  }

  console.log("");

  const jarvis = new JarvisController(config);

  jarvis.on("voice-input", (text: string) => {
    console.log(`[Event] Voice Input: ${text}`);
  });

  jarvis.on("response", (text: string) => {
    console.log(`[Event] Response: ${text}`);
  });

  jarvis.on("execution-step", (step) => {
    console.log(`[Event] Executing Step ${step.id}: ${step.action}`);
  });

  jarvis.on("visual-trigger", (trigger) => {
    console.log("");
    console.log("┌─────────────────────────────────────────┐");
    console.log(`│  ${trigger.message.padEnd(42)}│`);
    console.log("│  (Type 'yes' to proceed, 'no' to skip) │");
    console.log("└─────────────────────────────────────────┘");
    console.log("");
  });

  try {
    await jarvis.initialize();

    if (config.screenPerceptionEnabled) {
      console.log("[Startup] Starting ScreenPerception loop (30s interval)...");
      const screenPerception = new ScreenPerception({ captureInterval: 30000 });
      screenPerception.on("context", (ctx) => {
        console.log(`[Screen] ${ctx.analysis?.slice(0, 80)}...`);
      });
      await screenPerception.start();
    }

    console.log("");
    console.log("┌─────────────────────────────────────────┐");
    console.log("│  System ready. Awaiting commands...      │");
    console.log("└─────────────────────────────────────────┘");
    console.log("");

    if (process.argv.length > 2) {
      const testInput = process.argv.slice(2).join(" ");
      console.log(`[Test] Processing: "${testInput}"`);
      const response = await jarvis.processTextInput(testInput);
      console.log(`[Result] ${response}`);
      console.log("");
    }

    const shutdown = async (): Promise<void> => {
      console.log("\n[System] Shutting down...");
      await jarvis.shutdown();
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

  } catch (error) {
    console.error("[Error] Failed to initialize:", error);
  }
}

startupRoutine().catch(console.error);
