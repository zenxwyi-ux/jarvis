import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyCors from "@fastify/cors";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { readFileSync, existsSync, mkdirSync, appendFileSync } from "fs";
import { WebSocketServer, WebSocket } from "ws";
import { JarvisController, type JarvisConfig } from "../command/JarvisController";
import { TTSEngine } from "../perception/TTSEngine";
import { IncomingMessageSchema, AppError, ErrorCode } from "../validation";
import { loadInputConfig } from "../config";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "../..");
const LOGS_DIR = join(ROOT, "logs");
if (!existsSync(LOGS_DIR)) mkdirSync(LOGS_DIR, { recursive: true });

const LOG_FILE = join(LOGS_DIR, `jarvis-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.log`);
const LOG_LINES: string[] = [];
appendFileSync(LOG_FILE, `\n${"═".repeat(55)}\nJARVIS SERVER STARTUP: ${new Date().toISOString().slice(0, 19)}\n${"═".repeat(55)}\n`);

const logBuffer: string[] = [];
let logFlushScheduled = false;

function flushLogBuffer(): void {
  if (logBuffer.length === 0) { logFlushScheduled = false; return; }
  const batch = logBuffer.splice(0).join("\n") + "\n";
  appendFileSync(LOG_FILE, batch);
  logFlushScheduled = false;
}

function logger(level: string, msg: string, ctx?: Record<string, unknown>): void {
  const ts = new Date().toISOString().slice(11, 19);
  const rid = ctx?.rid ? ` [${ctx.rid}]` : "";
  const extras = Object.entries(ctx || {}).filter(([k]) => k !== "rid").map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" ");
  const line = `[${ts}] [${level}]${rid} ${msg}${extras ? ` (${extras})` : ""}`;
  LOG_LINES.push(line);
  if (LOG_LINES.length > 2000) LOG_LINES.splice(0, LOG_LINES.length - 1000);
  logBuffer.push(line);
  if (!logFlushScheduled) {
    logFlushScheduled = true;
    setTimeout(flushLogBuffer, 50);
  }
  level === "ERROR" ? console.error(line) : console.log(line);
}
const log = { info: (m: string, c?: Record<string, unknown>) => logger("INFO", m, c), warn: (m: string, c?: Record<string, unknown>) => logger("WARN", m, c), error: (m: string, c?: Record<string, unknown>) => logger("ERROR", m, c) };

process.on("uncaughtException", (err) => {
  log.error("UNCAUGHT EXCEPTION", { error: err.message, stack: (err.stack ?? "").slice(0, 500) });
});
process.on("unhandledRejection", (reason) => {
  log.error("UNHANDLED REJECTION", { error: reason instanceof Error ? reason.message : String(reason) });
});

interface Client { id: string; socket: WebSocket }
const clients = new Map<string, Client>();

const METRICS = { messagesProcessed: 0, messagesFailed: 0, avgResponseTime: 0, lastCommandTime: 0, startupTime: Date.now() };

const inputConfig = loadInputConfig();
const config: JarvisConfig = {
  whisperEnabled: false, screenPerceptionEnabled: false,
  inputConfig
};

let jarvis: JarvisController;
const server = Fastify({ logger: false });
await server.register(fastifyCors, { origin: ["http://localhost:5173", "http://localhost:5555", "http://127.0.0.1:5173"], methods: ["GET", "POST", "OPTIONS"] });

const possibleDistPaths = [join(ROOT, "frontend"), join(ROOT, "claude_frontend")];
const staticRoot = possibleDistPaths.find(p => existsSync(join(p, "index.html"))) || possibleDistPaths[0]!;
await server.register(fastifyStatic, { root: staticRoot, prefix: "/" });
server.setNotFoundHandler((_req, reply) => {
  const p = join(staticRoot, "index.html");
  if (existsSync(p)) return reply.type("text/html").send(readFileSync(p));
  return reply.status(404).send({ error: "Not found" });
});

server.get("/api/health", async () => ({ status: "ok", uptime: Date.now() - METRICS.startupTime, uptimeFormatted: formatUptime(Date.now() - METRICS.startupTime), messagesProcessed: METRICS.messagesProcessed, messagesFailed: METRICS.messagesFailed, avgResponseTime: Math.round(METRICS.avgResponseTime) + "ms", clients: clients.size }));
server.get("/api/metrics", async () => ({ ...METRICS, uptimeFormatted: formatUptime(Date.now() - METRICS.startupTime), connectedClients: clients.size }));
server.get("/api/provider", async () => { try { if (!jarvis) return { current: "initializing" }; return { current: jarvis.getCurrentProvider(), forced: null, providers: jarvis.getAgent().getRouterStatus?.() || [] }; } catch { return { current: "unknown" }; } });
server.get("/api/logs", async (req) => { const q = req.query as Record<string, string>; return { logs: LOG_LINES.slice(-Math.min(parseInt(q.lines || "100"), 500)) }; });
server.get("/api/help", async () => { const p = join(ROOT, "commandhelp.md"); return { content: existsSync(p) ? readFileSync(p, "utf-8") : "Available: /help /search /setprovider /clear", format: "markdown" }; });
server.post("/api/clear-history", async () => { jarvis?.getAgent().clearHistory(); return { success: true }; });
server.get("/api/history", async () => ({ history: jarvis?.getAgent().getHistory() || [] }));
server.get("/api/system", async () => { try { const os = await import("os"); return { platform: process.platform, uptime: formatUptime(Date.now() - METRICS.startupTime), cpus: os.cpus().length, memory: { total: os.totalmem(), free: os.freemem() } }; } catch { return { platform: process.platform, uptime: formatUptime(Date.now() - METRICS.startupTime) }; } });
function formatUptime(ms: number): string { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; }

async function initJarvis() {
  log.info("Initializing Jarvis");
  jarvis = new JarvisController(config);
  await jarvis.initialize();
  log.info("Jarvis ready");
}

const requestQueue: { rid: string; input: string; startedAt: number; resolve: (v: string) => void }[] = [];
let processingQueue = false;

async function processQueue(): Promise<void> {
  if (processingQueue || requestQueue.length === 0 || !jarvis) return;
  processingQueue = true;
  while (requestQueue.length > 0) {
    const req = requestQueue.shift()!;
    const startTime = Date.now();
    try {
      log.info(`Processing`, { rid: req.rid, input: req.input.slice(0, 60) });
      const response = await jarvis.processTextInput(req.input);
      const elapsed = Date.now() - startTime;
      METRICS.messagesProcessed++;
      METRICS.lastCommandTime = startTime;
      METRICS.avgResponseTime = METRICS.messagesProcessed === 1 ? elapsed : (METRICS.avgResponseTime * (METRICS.messagesProcessed - 1) + elapsed) / METRICS.messagesProcessed;
      broadcast({ type: "response", content: response, responseTime: elapsed, rid: req.rid });
      req.resolve(response);
    } catch (err) {
      METRICS.messagesFailed++;
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`Processing failed`, { rid: req.rid, error: msg });
      const errorResponse = `Error: ${msg}`;
      try { broadcast({ type: "error", content: errorResponse }); } catch {}
      req.resolve(errorResponse);
    }
  }
  processingQueue = false;
}

async function handleWsMessage(clientId: string, raw: string): Promise<void> {
  try {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw AppError.validation("Invalid JSON"); }
    const result = IncomingMessageSchema.safeParse(parsed);
    if (!result.success) throw AppError.validation(`Invalid: ${result.error.issues.map(i => i.message).join("; ")}`);
    const msg = result.data;
    switch (msg.type) {
      case "command": {
        const rid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        requestQueue.push({ rid, input: msg.message, startedAt: Date.now(), resolve: () => {} });
        processQueue().catch(e => log.error("Queue error", { error: (e as Error).message }));
        break;
      }
      case "ping": {
        const client = clients.get(clientId);
        if (client?.socket && client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify({ type: "pong" }));
        break;
      }
      default: break;
    }
  } catch (err) {
    METRICS.messagesFailed++;
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`WS error`, { clientId, msg });
    try { broadcast({ type: "error", content: msg }); } catch {}
  }
}

function broadcast(msg: Record<string, unknown>): void {
  const payload = JSON.stringify({ ...msg, timestamp: Date.now() });
  for (const c of clients.values()) {
    if (c.socket.readyState === WebSocket.OPEN) { try { c.socket.send(payload); } catch { /* drop */ } }
  }
}

async function start() {
  await initJarvis();
  await server.listen({ port: 3001, host: "0.0.0.0" });
  const wss = new WebSocketServer({ server: server.server, path: "/ws" });
  wss.on("connection", (ws) => {
    const id = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    clients.set(id, { id, socket: ws });
    log.info(`Client connected`, { clientId: id, total: wss.clients.size });
    ws.send(JSON.stringify({ type: "connected", clientId: id }));
    ws.on("message", (data: Buffer) => { handleWsMessage(id, data.toString()).catch(e => log.error("WS handler crash", { error: (e as Error).message })); });
    ws.on("close", () => { clients.delete(id); log.info(`Client disconnected`, { clientId: id }); });
    ws.on("error", (e) => log.error(`WS socket error`, { clientId: id, error: e.message }));
  });
  wss.on("error", (e) => log.error("WS server error", { error: e.message }));
  log.info(`Server ready: http://localhost:3001`);
}

start().catch((e) => { log.error("Startup failed", { error: (e as Error).message }); process.exit(1); });

process.on("SIGINT", async () => {
  log.info("Shutting down");
  flushLogBuffer();
  try { await jarvis?.shutdown(); } catch {}
  await server.close();
  process.exit(0);
});
