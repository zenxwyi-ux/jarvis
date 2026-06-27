import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { WsAdapter } from "@nestjs/platform-ws";
import { AppModule } from "./app.module";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"] });
  app.useWebSocketAdapter(new WsAdapter(app));
  app.enableCors({
    origin: ["http://localhost:5173", "http://localhost:5555", "http://127.0.0.1:5173"],
    methods: ["GET", "POST", "OPTIONS"],
  });
  await app.listen(3001, "0.0.0.0");
  console.log("[NestJS] Server ready: http://localhost:3001");
}

bootstrap().catch((e) => {
  console.error("[NestJS] Startup failed:", e);
  process.exit(1);
});

process.on("SIGINT", () => {
  console.log("[NestJS] Shutting down");
  process.exit(0);
});
