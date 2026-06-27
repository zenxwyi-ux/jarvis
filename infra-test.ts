import { TTSEngine } from "./src/perception/TTSEngine.js";
import { Database } from "./src/db/Database.js";
import { ScreenPerception } from "./src/perception/ScreenPerception.js";

console.log("═══════════════════════════════════════════");
console.log("    JARVIS-OS INFRASTRUCTURE TEST");
console.log("═══════════════════════════════════════════\n");

async function runTests() {
  let passed = 0;
  let failed = 0;

  // Test 1: Cloud Provider Health Check
  console.log("[1] Testing Cloud Provider Config...");
  try {
    const { readFileSync, existsSync } = await import("fs");
    const configPath = "./INPUT.json";
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, "utf-8"));
      const enabledProviders = Object.entries(config.providers || {})
        .filter(([, cfg]: [string, unknown]) => {
          const c = cfg as { enabled?: boolean; apiKey?: string };
          return c?.enabled && c.apiKey;
        })
        .map(([name]) => name);
      
      if (enabledProviders.length > 0) {
        console.log(`    ✓ Cloud providers configured: ${enabledProviders.join(", ")}`);
        passed++;
      } else {
        console.log("    ✗ No cloud providers enabled in INPUT.json");
        failed++;
      }
    } else {
      console.log("    ✗ INPUT.json not found");
      failed++;
    }
  } catch (e) {
    console.log("    ✗ Config check failed:", e);
    failed++;
  }

  // Test 2: TTS
  console.log("\n[2] Testing TTS Engine...");
  try {
    const tts = new TTSEngine();
    await tts.speak("Testing, testing, one two three");
    console.log("    ✓ TTS executed (audio generated)");
    passed++;
  } catch (e: any) {
    console.log("    ✗ TTS failed:", e.message || e);
    failed++;
  }

  // Test 3: Database
  console.log("\n[3] Testing Database...");
  try {
    const db = new Database("./test-jarvis.db");
    await db.initialize();
    await db.saveLead({ url: "https://test.com", category: "test" });
    const leads = await db.getLeads();
    await db.close();

    if (leads.length > 0) {
      console.log("    ✓ Database working,", leads.length, "leads stored");
      passed++;
    } else {
      console.log("    ✗ Database empty after insert");
      failed++;
    }
  } catch (e: any) {
    console.log("    ✗ Database failed:", e.message || e);
    failed++;
  }

  // Test 4: Screen Capture
  console.log("\n[4] Testing Screen Capture...");
  try {
    const screen = new ScreenPerception({ captureInterval: 60000 });
    const ctx = await screen.captureFrame();
    if (ctx.timestamp) {
      console.log("    ✓ Screen capture working");
      passed++;
    } else {
      console.log("    ✗ Screen capture failed");
      failed++;
    }
  } catch (e: any) {
    console.log("    ✗ Screen capture error:", e.message || e);
    failed++;
  }

  // Test 5: Dashboard Server
  console.log("\n[5] Testing Dashboard Server...");
  try {
    const response = await fetch("http://localhost:3001");
    if (response.ok) {
      const text = await response.text();
      if (text.includes("JARVIS")) {
        console.log("    ✓ Dashboard serving HTML");
        passed++;
      } else {
        console.log("    ✗ Dashboard missing JARVIS");
        failed++;
      }
    } else {
      console.log("    ✗ Dashboard HTTP", response.status);
      failed++;
    }
  } catch (e: any) {
    console.log("    ✗ Dashboard unreachable:", e.message || e);
    failed++;
  }

  // Test 6: WebSocket
  console.log("\n[6] Testing WebSocket Server...");
  try {
    const response = await fetch("http://localhost:3001/ws");
    console.log("    ✓ WebSocket port is open (server running)");
    passed++;
  } catch (e: any) {
    console.log("    ✗ WebSocket unreachable:", e.message || e);
    failed++;
  }

  // Summary
  console.log("\n═══════════════════════════════════════════");
  console.log(`    RESULTS: ${passed} passed, ${failed} failed`);
  console.log("═══════════════════════════════════════════");

  if (failed === 0) {
    console.log("\n✓ ALL SYSTEMS OPERATIONAL");
  } else {
    console.log("\n✗ SOME SYSTEMS REQUIRE ATTENTION");
  }
}

runTests().catch(console.error);
