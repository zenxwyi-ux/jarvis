import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_FILE = join(__dirname, "../system-paths.md");

interface AppInfo { name: string; path: string; type: string }
interface PathInfo { name: string; path: string; exists: boolean }

function findInPath(exeName: string): string | null {
  try {
    const result = execSync(`where ${exeName}`, { encoding: "utf-8", timeout: 5000 });
    return result.split("\n")[0]?.trim() || null;
  } catch { return null; }
}

function queryInstalledApps(): Map<string, string> {
  const apps = new Map<string, string>();
  try {
    const ps = `$apps = @(); $paths = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); foreach ($p in $paths) { Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.InstallLocation } | ForEach-Object { $apps += [PSCustomObject]@{ Name = $_.DisplayName; Path = $_.InstallLocation; Exe = ($_.DisplayName -replace '[^\\w\\d\\s]','') -replace '\\s+\\.exe$','.exe' } } }; $apps | ConvertTo-Json -Compress`;
    const result = execSync(`powershell -Command "${ps}"`, { encoding: "utf-8", timeout: 15000 });
    const parsed = JSON.parse(result);
    const appList = Array.isArray(parsed) ? parsed : [parsed];
    for (const app of appList) { if (app.Path && app.Name) apps.set(app.Name.toLowerCase(), app.Path); }
  } catch { console.log("[Registry query failed]"); }
  return apps;
}

function findInAppData(subPath: string, appName: string): string | null {
  const basePaths = [
    join(process.env.LOCALAPPDATA || "", subPath),
    join(process.env.APPDATA || "", subPath),
  ];
  for (const basePath of basePaths) {
    if (!existsSync(basePath)) continue;
    try {
      for (const entry of readdirSync(basePath)) {
        const lower = entry.toLowerCase();
        if (lower.includes(appName.toLowerCase().replace(" ", ""))) {
          const p = join(basePath, entry);
          if (statSync(p).isDirectory()) {
            try {
              for (const sub of readdirSync(p)) {
                const sl = sub.toLowerCase();
                if ((sl.includes(appName.split(" ")[0]!.toLowerCase()) || sl === "app.exe") && sub.endsWith(".exe")) return join(p, sub);
              }
            } catch {}
          } else if (entry.endsWith(".exe")) return p;
        }
      }
    } catch {}
  }
  return null;
}

function findInWindowsApps(appName: string): string | null {
  const p = "C:\\Program Files\\WindowsApps";
  if (!existsSync(p)) return null;
  try {
    for (const entry of readdirSync(p)) {
      if (entry.toLowerCase().includes(appName.toLowerCase().replace(" ", ""))) {
        const ep = join(p, entry);
        if (statSync(ep).isDirectory()) {
          try {
            for (const sub of readdirSync(ep)) {
              if (sub.endsWith(".exe")) return join(ep, sub);
              if (sub.toLowerCase().includes("root")) {
                try { for (const r of readdirSync(join(ep, sub))) { if (r.endsWith(".exe")) return join(ep, sub, r); } } catch {}
              }
            }
          } catch {}
        }
      }
    }
  } catch {}
  return null;
}

function getUserDirs(): PathInfo[] {
  const up = process.env.USERPROFILE || "";
  return [
    { name: "Home", path: up, exists: existsSync(up) },
    { name: "Documents", path: join(up, "Documents"), exists: existsSync(join(up, "Documents")) },
    { name: "Downloads", path: join(up, "Downloads"), exists: existsSync(join(up, "Downloads")) },
    { name: "Desktop", path: join(up, "Desktop"), exists: existsSync(join(up, "Desktop")) },
    { name: "Pictures", path: join(up, "Pictures"), exists: existsSync(join(up, "Pictures")) },
    { name: "Videos", path: join(up, "Videos"), exists: existsSync(join(up, "Videos")) },
    { name: "Music", path: join(up, "Music"), exists: existsSync(join(up, "Music")) },
    { name: "OneDrive", path: join(up, "OneDrive"), exists: existsSync(join(up, "OneDrive")) },
  ].filter((d) => d.exists);
}

function scanApplications(): AppInfo[] {
  const apps: AppInfo[] = [];
  const knownApps: { name: string; type: string; finders: (() => string | null)[] }[] = [
    { name: "Brave", type: "Browser", finders: [() => "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"] },
    { name: "Edge", type: "Browser", finders: [() => "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"] },
    { name: "Chrome", type: "Browser", finders: [() => findInAppData("Google\\Chrome\\Application", "chrome")] },
    { name: "VS Code", type: "Editor", finders: [() => findInAppData("Programs\\Microsoft VS Code", "Code")] },
    { name: "Notepad++", type: "Editor", finders: [() => findInPath("notepad++.exe")] },
    { name: "PowerShell", type: "Development", finders: [() => findInPath("powershell.exe")] },
    { name: "Terminal", type: "Development", finders: [() => findInAppData("Microsoft\\WindowsApps", "wt.exe")] },
    { name: "Ollama", type: "AI", finders: [() => findInAppData("Programs\\Ollama", "ollama")] },
    { name: "Claude", type: "AI", finders: [() => join(process.env.USERPROFILE || "", ".local\\bin\\claude.exe")] },
    { name: "Spotify", type: "Media", finders: [() => findInAppData("Spotify", "Spotify")] },
    { name: "VLC", type: "Media", finders: [() => findInPath("vlc.exe")] },
    { name: "Zoom", type: "Social", finders: [() => findInAppData("Zoom", "Zoom")] },
    { name: "Discord", type: "Social", finders: [() => findInAppData("Discord", "Discord")] },
    { name: "Steam", type: "Gaming", finders: [() => findInPath("steam.exe")] },
  ];

  for (const app of knownApps) {
    let found: string | null = null;
    for (const finder of app.finders) {
      try { const r = finder(); if (r && existsSync(r)) { found = r; break; } } catch {}
    }
    if (found) {
      apps.push({ name: app.name, path: found, type: app.type });
      console.log(`[+] ${app.name}`);
    } else {
      console.log(`[-] ${app.name}`);
    }
  }
  return apps;
}

function generateMarkdown(apps: AppInfo[], dirs: PathInfo[]): string {
  const ts = new Date().toISOString();
  const groups = new Map<string, AppInfo[]>();
  for (const a of apps) {
    if (!groups.has(a.type)) groups.set(a.type, []);
    groups.get(a.type)!.push(a);
  }
  let md = `# System Paths\n*Generated: ${ts}*\n\n## User Directories\n\n| Name | Path |\n|------|------|\n`;
  for (const d of dirs) md += `| ${d.name} | \`${d.path}\` |\n`;
  md += `\n## Applications (${apps.length})\n\n`;
  for (const [type, list] of groups) {
    md += `### ${type}\n| Name | Path |\n|------|------|\n`;
    for (const a of list) md += `| ${a.name} | \`${a.path}\` |\n`;
    md += `\n`;
  }
  md += `## Quick Reference\n\`\`\`\n`;
  for (const [, list] of groups) for (const a of list) md += `${a.name}="${a.path}"\n`;
  md += "```\n";
  return md;
}

async function main() {
  console.log("═══ JARVIS SYSTEM SCANNER ═══\n");
  const apps = scanApplications();
  const dirs = getUserDirs();
  const md = generateMarkdown(apps, dirs);
  writeFileSync(OUTPUT_FILE, md);
  console.log(`\n[+] ${apps.length} apps, ${dirs.length} dirs`);
  console.log(`[+] Written to system-paths.md`);
}

main().catch(console.error);
