import { Controller, Get, Query } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class LogsController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("logs")
  getLogs(@Query("lines") lines?: string) {
    const count = parseInt(lines || "100", 10);
    return { logs: this.jarvis.getLogs(count) };
  }
}
