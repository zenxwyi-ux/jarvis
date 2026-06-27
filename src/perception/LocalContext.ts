import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

export interface LocalContext {
  time: string;
  date: string;
  dayOfWeek: string;
  timezone: string;
  location: string;
  ipAddress: string;
  hostname: string;
  tailscaleIP: string;
}

export async function getLocalContext(): Promise<LocalContext> {
  const now = new Date();
  
  const time = now.toLocaleTimeString("en-US", { 
    hour: "2-digit", 
    minute: "2-digit",
    hour12: true 
  });
  
  const date = now.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric"
  });
  
  const dayOfWeek = now.toLocaleDateString("en-US", { weekday: "long" });
  
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  
  let location = "Unknown";
  let ipAddress = "Unknown";
  
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const response = await fetch("https://ipapi.co/json/", { signal: controller.signal });
    clearTimeout(timeout);
    const geoData = await response.json() as { city?: string; country_code?: string; ip?: string };
    if (geoData.city && geoData.country_code) {
      location = `${geoData.city}, ${geoData.country_code}`;
    }
    ipAddress = geoData.ip || "Unknown";
  } catch {
    console.log("[LocalContext] Could not fetch location data (offline or timed out)");
  }
  
  let hostname = "Unknown";
  try {
    if (process.platform === "win32") {
      const { stdout } = await execAsync("hostname", { timeout: 5000 });
      hostname = stdout.trim();
    } else {
      const { stdout } = await execAsync("hostname", { timeout: 5000 });
      hostname = stdout.trim();
    }
  } catch {
    hostname = "JARVIS-Desktop";
  }
  
  let tailscaleIP = "Not connected";
  try {
    const platform = process.platform;
    let cmd = "";
    if (platform === "win32") {
      cmd = `powershell -Command "& { (Get-NetIPAddress -InterfaceAlias 'Tailscale*' -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress }"`;
    } else {
      cmd = "tailscale ip -4 2>/dev/null || echo ''";
    }
    const { stdout } = await execAsync(cmd, { timeout: 5000 });
    if (stdout && stdout.trim()) {
      tailscaleIP = stdout.trim();
    }
  } catch {
    console.log("[LocalContext] Could not get Tailscale IP");
  }
  
  return {
    time,
    date,
    dayOfWeek,
    timezone,
    location,
    ipAddress,
    hostname,
    tailscaleIP
  };
}

export function formatContextForPrompt(context: LocalContext): string {
  return `CURRENT LOCAL CONTEXT:
- Time: ${context.time}
- Date: ${context.date} (${context.dayOfWeek})
- Timezone: ${context.timezone}
- Location: ${context.location}
- Public IP: ${context.ipAddress}
- Remote Access: http://${context.tailscaleIP}:3001
- Device: ${context.hostname}`;
}