import { Controller, Get } from "@nestjs/common";
import { join } from "path";
import { readFileSync, existsSync } from "fs";

const ROOT = process.cwd();

@Controller("api")
export class HelpController {
  @Get("help")
  getHelp() {
    const p = join(ROOT, "commandhelp.md");
    return {
      content: existsSync(p) ? readFileSync(p, "utf-8") : "Available: /help /search /setprovider /clear",
      format: "markdown",
    };
  }
}
