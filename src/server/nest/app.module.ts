import { Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { join } from "path";
import { existsSync } from "fs";
import { JarvisService } from "./jarvis.service";
import { JarvisGateway } from "./ws/gateway";
import { HealthController } from "./api/health.controller";
import { MetricsController } from "./api/metrics.controller";
import { ProviderController } from "./api/provider.controller";
import { HistoryController } from "./api/history.controller";
import { LogsController } from "./api/logs.controller";
import { SystemController } from "./api/system.controller";
import { HelpController } from "./api/help.controller";

const ROOT = join(process.cwd());
const possibleFrontendPaths = [join(ROOT, "frontend"), join(ROOT, "claude_frontend")];
const frontendRoot = possibleFrontendPaths.find((p) => existsSync(join(p, "index.html"))) || possibleFrontendPaths[0]!;

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: frontendRoot,
      serveRoot: "/",
      exclude: ["/api/(.*)", "/ws"],
    }),
  ],
  controllers: [
    HealthController,
    MetricsController,
    ProviderController,
    HistoryController,
    LogsController,
    SystemController,
    HelpController,
  ],
  providers: [JarvisService, JarvisGateway],
})
export class AppModule {}
