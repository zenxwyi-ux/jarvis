import { Controller, Get, Post } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class HistoryController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("history")
  getHistory() {
    return { history: this.jarvis.getHistory() };
  }

  @Post("clear-history")
  clearHistory() {
    this.jarvis.clearHistory();
    return { success: true };
  }
}
