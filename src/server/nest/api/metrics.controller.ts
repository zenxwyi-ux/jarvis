import { Controller, Get } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class MetricsController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("metrics")
  getMetrics() {
    return {
      ...this.jarvis.metrics,
      uptimeFormatted: this.jarvis.getUptime(),
      connectedClients: this.jarvis.metrics.connectedClients,
    };
  }
}
