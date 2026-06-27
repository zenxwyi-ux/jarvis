import { Controller, Get } from "@nestjs/common";
import { JarvisService } from "../jarvis.service";

@Controller("api")
export class ProviderController {
  constructor(private readonly jarvis: JarvisService) {}

  @Get("provider")
  getProvider() {
    try {
      return {
        current: this.jarvis.getCurrentProvider(),
        forced: null,
        providers: this.jarvis.getRouterStatus(),
      };
    } catch {
      return { current: "unknown" };
    }
  }
}
