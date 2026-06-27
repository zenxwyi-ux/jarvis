import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, copyFileSync } from "fs";
import { join, extname, basename, resolve, normalize } from "path";

export interface FileInfo {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  modified?: string;
  extension?: string;
}

export interface FileOperation {
  action: "read" | "write" | "delete" | "copy" | "move" | "list" | "search" | "createDir";
  path: string;
  content?: string;
  destination?: string;
  pattern?: string;
}

export const DANGEROUS_PATTERNS = [
  /system32/i,
  /program\s*files(?!\\jarvis)/i,
  /\.env$/i,
  /\.key$/i,
  /id_rsa/i,
  /\.pem$/i,
  /passwords?\.txt/i,
  /secrets?\.json/i
];

export class FileManager {
  private basePath: string;
  private allowedExtensions: Set<string>;
  private maxFileSize: number;

  constructor(basePath: string = process.cwd()) {
    this.basePath = basePath;
    this.allowedExtensions = new Set([
      ".txt", ".md", ".json", ".js", ".ts", ".html", ".css", ".xml",
      ".csv", ".log", ".yaml", ".yml", ".toml", ".ini", ".conf",
      ".py", ".java", ".c", ".cpp", ".h", ".go", ".rs", ".rb",
      ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
      ".jpg", ".jpeg", ".png", ".gif", ".svg", ".ico",
      ".mp3", ".mp4", ".wav", ".avi", ".mov",
      ".zip", ".tar", ".gz", ".rar", ".7z"
    ]);
    this.maxFileSize = 10 * 1024 * 1024;
  }

  async execute(operation: FileOperation): Promise<{ success: boolean; result?: unknown; error?: string }> {
    try {
      const isDangerous = this.isPathDangerous(operation.path);
      if (isDangerous) {
        return { success: false, error: "Operation blocked: dangerous path detected" };
      }

      switch (operation.action) {
        case "read":
          return await this.readFile(operation.path);
        case "write":
          return await this.writeFile(operation.path, operation.content || "");
        case "delete":
          return await this.deleteFile(operation.path);
        case "copy":
          return await this.copyFile(operation.path, operation.destination || "");
        case "move":
          return await this.moveFile(operation.path, operation.destination || "");
        case "list":
          return await this.listDirectory(operation.path);
        case "search":
          return await this.searchFiles(operation.path, operation.pattern || "");
        case "createDir":
          return await this.createDirectory(operation.path);
        default:
          return { success: false, error: `Unknown operation: ${operation.action}` };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }

  async readFile(path: string): Promise<{ success: boolean; result?: string; error?: string }> {
    const fullPath = this.resolvePath(path);
    
    if (!existsSync(fullPath)) {
      return { success: false, error: "File not found" };
    }

    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      return { success: false, error: "Path is a directory, not a file" };
    }

    if (stats.size > this.maxFileSize) {
      return { success: false, error: "File too large" };
    }

    const ext = extname(fullPath).toLowerCase();
    if (!this.allowedExtensions.has(ext) && ext !== "") {
      return { success: false, error: "File type not allowed" };
    }

    try {
      const content = readFileSync(fullPath, "utf-8");
      return { success: true, result: content };
    } catch (error) {
      return { success: false, error: `Failed to read: ${error}` };
    }
  }

  async writeFile(path: string, content: string): Promise<{ success: boolean; error?: string }> {
    const fullPath = this.resolvePath(path);
    
    const ext = extname(fullPath).toLowerCase();
    if (ext && !this.allowedExtensions.has(ext)) {
      return { success: false, error: "File type not allowed" };
    }

    try {
      const dir = fullPath.substring(0, fullPath.lastIndexOf("/") || fullPath.lastIndexOf("\\"));
      if (dir && !existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      writeFileSync(fullPath, content, "utf-8");
      return { success: true };
    } catch (error) {
      return { success: false, error: `Failed to write: ${error}` };
    }
  }

  async deleteFile(path: string): Promise<{ success: boolean; error?: string }> {
    const fullPath = this.resolvePath(path);
    
    if (!existsSync(fullPath)) {
      return { success: false, error: "File not found" };
    }

    try {
      unlinkSync(fullPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: `Failed to delete: ${error}` };
    }
  }

  async copyFile(source: string, destination: string): Promise<{ success: boolean; error?: string }> {
    const srcPath = this.resolvePath(source);
    const destPath = this.resolvePath(destination);
    
    if (!existsSync(srcPath)) {
      return { success: false, error: "Source file not found" };
    }

    try {
      const destDir = destPath.substring(0, destPath.lastIndexOf("/") || destPath.lastIndexOf("\\"));
      if (destDir && !existsSync(destDir)) {
        mkdirSync(destDir, { recursive: true });
      }

      copyFileSync(srcPath, destPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: `Failed to copy: ${error}` };
    }
  }

  async moveFile(source: string, destination: string): Promise<{ success: boolean; error?: string }> {
    const copyResult = await this.copyFile(source, destination);
    if (!copyResult.success) {
      return copyResult;
    }

    return await this.deleteFile(source);
  }

  async listDirectory(path: string = "."): Promise<{ success: boolean; result?: FileInfo[]; error?: string }> {
    const fullPath = this.resolvePath(path);
    
    if (!existsSync(fullPath)) {
      return { success: false, error: "Directory not found" };
    }

    const stats = statSync(fullPath);
    if (!stats.isDirectory()) {
      return { success: false, error: "Path is not a directory" };
    }

    try {
      const entries = readdirSync(fullPath);
      const files: FileInfo[] = [];

      for (const entry of entries) {
        const entryPath = join(fullPath, entry);
        const entryStats = statSync(entryPath);
        
        files.push({
          name: entry,
          path: entryPath,
          type: entryStats.isDirectory() ? "directory" : "file",
          size: entryStats.size,
          modified: entryStats.mtime.toISOString(),
          extension: entryStats.isFile() ? extname(entry).toLowerCase() : undefined
        });
      }

      return { success: true, result: files };
    } catch (error) {
      return { success: false, error: `Failed to list: ${error}` };
    }
  }

  async searchFiles(path: string = ".", pattern: string): Promise<{ success: boolean; result?: FileInfo[]; error?: string }> {
    const results: FileInfo[] = [];
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      return { success: false, error: `Invalid regex pattern: ${pattern}` };
    }
    
    await this.walkDirectory(path, (file) => {
      if (regex.test(file.name) || regex.test(file.path)) {
        results.push(file);
      }
    });

    return { success: true, result: results };
  }

  async findOutputFiles(pattern: string = "lead|output|result"): Promise<{ success: boolean; result?: FileInfo[]; error?: string }> {
    const searchPaths = [
      "E:\\backups\\coding-projects\\lead-gen\\output",
      "E:\\backups\\coding-projects\\lead-gen\\results",
      "E:\\backups\\coding-projects\\lead-gen",
      "output",
      "results",
      "."
    ];

    const allResults: FileInfo[] = [];
    const regex = new RegExp(pattern, "i");

    for (const searchPath of searchPaths) {
      try {
        const resolvedPath = this.resolvePath(searchPath);
        if (!existsSync(resolvedPath)) continue;
        
        const stats = statSync(resolvedPath);
        
        if (stats.isDirectory()) {
          await this.walkDirectory(searchPath, (file) => {
            if (regex.test(file.name) || regex.test(file.path)) {
              allResults.push(file);
            }
          });
        } else if (regex.test(resolvedPath)) {
          const name = basename(resolvedPath);
          allResults.push({
            name,
            path: resolvedPath,
            type: "file",
            size: stats.size,
            extension: extname(resolvedPath)
          });
        }
      } catch {
        // Skip inaccessible paths
      }
    }

    const uniqueResults = allResults.filter((item, index, self) => 
      index === self.findIndex(t => t.path === item.path)
    );

    return { success: true, result: uniqueResults };
  }

  async readFirstAvailableFile(patterns: string[]): Promise<{ success: boolean; content?: string; path?: string; error?: string }> {
    for (const pattern of patterns) {
      try {
        const result = await this.findOutputFiles(pattern);
        if (result.success && result.result && result.result.length > 0) {
          const firstFile = result.result[0];
          if (firstFile && firstFile.type === "file") {
            const readResult = await this.readFile(firstFile.path);
            if (readResult.success && readResult.result !== undefined) {
              return { success: true, content: readResult.result, path: firstFile.path };
            }
          }
        }
      } catch {
        continue;
      }
    }
    return { success: false, error: "No matching files found" };
  }

  async createDirectory(path: string): Promise<{ success: boolean; error?: string }> {
    const fullPath = this.resolvePath(path);
    
    try {
      if (!existsSync(fullPath)) {
        mkdirSync(fullPath, { recursive: true });
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: `Failed to create directory: ${error}` };
    }
  }

  private async walkDirectory(path: string, callback: (file: FileInfo) => void): Promise<void> {
    const fullPath = this.resolvePath(path);
    
    if (!existsSync(fullPath)) return;

    const entries = readdirSync(fullPath);
    
    for (const entry of entries) {
      const entryPath = join(fullPath, entry);
      const stats = statSync(entryPath);
      
      if (stats.isDirectory()) {
        await this.walkDirectory(entryPath, callback);
      } else {
        callback({
          name: entry,
          path: entryPath,
          type: "file",
          size: stats.size,
          modified: stats.mtime.toISOString(),
          extension: extname(entry).toLowerCase()
        });
      }
    }
  }

  private resolvePath(path: string): string {
    // Resolve against basePath, then normalize to strip ../ traversal
    const resolved = resolve(normalize(join(this.basePath, path)));
    // Clamp to basePath — reject any path that escapes via ..
    if (!resolved.startsWith(this.basePath)) {
      throw new Error("Path traversal denied");
    }
    return resolved;
  }

  private isPathDangerous(path: string): boolean {
    const normalized = normalize(path);
    // Block explicit traversal patterns
    if (normalized.includes("..")) return true;
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(path)) return true;
    }
    return false;
  }

  getCapabilities(): string[] {
    return [
      "read", "write", "delete", "copy", "move", 
      "list", "search", "createDir"
    ];
  }
}