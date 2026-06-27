import { Controller, Get } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class SystemController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("system")
  async getSystem() {
    try {
      const os = await import("os");
      return {
        platform: process.platform,
        uptime: this.jarvis.getUptime(),
        cpus: os.cpus().length,
        memory: { total: os.totalmem(), free: os.freemem() },
      };
    } catch {
      return { platform: process.platform, uptime: this.jarvis.getUptime() };
    }
  }
}
