import { Controller, Get } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class HealthController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("health")
  getHealth() {
    return {
      status: "ok",
      uptime: Date.now() - this.jarvis.metrics.startupTime,
      uptimeFormatted: this.jarvis.getUptime(),
      messagesProcessed: this.jarvis.metrics.messagesProcessed,
      messagesFailed: this.jarvis.metrics.messagesFailed,
      avgResponseTime: Math.round(this.jarvis.metrics.avgResponseTime) + "ms",
      clients: this.jarvis.metrics.connectedClients,
    };
  }
}
