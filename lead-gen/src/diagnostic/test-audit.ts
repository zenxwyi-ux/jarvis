#!/usr/bin/env node
import PipelineCoordinator from "../coordinator/PipelineCoordinator";
import { ConfigInput } from "../types";
import * as fs from "fs";
import * as path from "path";

// Test a single Google Maps place URL through the audit pipeline
async function main() {
  if (process.argv.length < 3) {
    console.error("Usage: npx tsx src/diagnostic/test-audit.ts <google-maps-place-url>");
    process.exit(1);
  }

  const testUrl = process.argv[2];
  console.log(`Testing audit task for URL: ${testUrl}`);

  try {
    // Load config from disk
    const INPUT_PATH = path.resolve(process.cwd(), "storage", "key_value_stores", "default", "INPUT.json");
    if (!fs.existsSync(INPUT_PATH)) {
      throw new Error("INPUT.json not found at storage/key_value_stores/default/INPUT.json");
    }
    const raw = fs.readFileSync(INPUT_PATH, "utf-8");
    const config: ConfigInput = JSON.parse(raw);
    console.log(`Loaded config: ${JSON.stringify(config, null, 2)}`);

    // Create coordinator
    const coordinator = new PipelineCoordinator(config);
    await coordinator.init();

    // Create a test audit task
    const testTask = {
      url: testUrl,
      coord: { lat: 25.7825, lng: -80.195 }, // dummy coordinate
      rawAnchor: testUrl
    };

    console.log("Running audit task...");
    await coordinator.runAuditTask(testTask);

    console.log("Audit task completed successfully.");
    await coordinator.shutdown();

  } catch (err) {
    console.error("Test audit failed:", err);
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Unhandled error:", err);
  process.exit(1);
});