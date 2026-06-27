import { existsSync } from "fs";
import { spawn } from "child_process";

const BROWSER_MAP: Record<string, string> = {
  "brave": "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  "chrome": "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "edge": "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "firefox": "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
  "default": "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
};

export async function openBrowser(target: string): Promise<string> {
  console.log(`[Browser] Opening: ${target}`);

  let exePath = BROWSER_MAP["default"] || "";

  if (target && target !== "default") {
    const lowerTarget = target.toLowerCase();
    for (const [name, path] of Object.entries(BROWSER_MAP)) {
      if (lowerTarget.includes(name)) {
        exePath = path;
        break;
      }
    }
  }

  if (!existsSync(exePath)) {
    return `Browser executable not found at ${exePath}. Run /scanpaths to detect installed browsers.`;
  }

  try {
    spawn(exePath, [], { detached: true, stdio: "ignore" });
    console.log(`[Browser] Launched: ${exePath}`);
    return `Browser launched successfully, Sir.`;
  } catch (error) {
    console.error(`[Browser] Failed to launch:`, error);
    return `Failed to launch browser, Sir.`;
  }
}
