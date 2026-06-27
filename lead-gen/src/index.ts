#!/usr/bin/env node
import PipelineCoordinator from "./coordinator/PipelineCoordinator";

async function main() {
  const config = PipelineCoordinator.loadConfigFromDisk();
  const coordinator = new PipelineCoordinator(config);

  try {
    await coordinator.init();
    // temporary test anchor was removed after validation
    // start run and keep reference
    const runPromise = coordinator.run();

    const shutdownHandler = async (signal: string) => {
      console.log(`Received ${signal}, shutting down...`);
      try {
        await coordinator.shutdown();
      } catch (e) {
        console.error("Error during shutdown", e);
      } finally {
        process.exit(0);
      }
    };

    process.on("SIGINT", () => shutdownHandler("SIGINT"));
    process.on("SIGTERM", () => shutdownHandler("SIGTERM"));

    await runPromise;
    await coordinator.shutdown();
  } catch (err) {
    console.error("Fatal error in pipeline", err);
    try {
      await coordinator.shutdown();
    } catch (e) {}
    process.exit(1);
  }
}

main();
