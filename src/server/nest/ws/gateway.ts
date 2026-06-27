import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from "@nestjs/websockets";
import type { OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect } from "@nestjs/websockets";
import { Logger } from "@nestjs/common";
import { WebSocket } from "ws";
import type { Server } from "ws";
import { IncomingMessageSchema, AppError } from "../../../validation";
import { JarvisService } from "../jarvis.service";

interface Client {
  id: string;
  socket: WebSocket;
}

interface QueuedRequest {
  rid: string;
  input: string;
  startedAt: number;
  resolve: (v: string) => void;
}

@WebSocketGateway({ path: "/ws" })
export class JarvisGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(JarvisGateway.name);
  @WebSocketServer() server!: Server;
  private readonly clients = new Map<string, Client>();
  private readonly requestQueue: QueuedRequest[] = [];
  private processingQueue = false;

  constructor(private readonly jarvis: JarvisService) {}

  afterInit(): void {
    this.logger.log("WebSocket gateway initialized");
  }

  handleConnection(client: WebSocket): void {
    const id = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.clients.set(id, { id, socket: client });
    this.jarvis.metrics.connectedClients = this.clients.size;
    this.logger.log(`Client connected: ${id} (total: ${this.clients.size})`);
    client.send(JSON.stringify({ type: "connected", clientId: id }));
  }

  handleDisconnect(client: WebSocket): void {
    for (const [id, c] of this.clients) {
      if (c.socket === client) {
        this.clients.delete(id);
        this.jarvis.metrics.connectedClients = this.clients.size;
        this.logger.log(`Client disconnected: ${id}`);
        break;
      }
    }
  }

  @SubscribeMessage("message")
  async handleMessage(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() data: unknown,
  ): Promise<void> {
    let clientId = "";
    for (const [id, c] of this.clients) {
      if (c.socket === client) {
        clientId = id;
        break;
      }
    }

    try {
      let parsed: unknown;
      try {
        parsed = typeof data === "string" ? JSON.parse(data) : data;
      } catch {
        throw AppError.validation("Invalid JSON");
      }
      const result = IncomingMessageSchema.safeParse(parsed);
      if (!result.success) {
        throw AppError.validation(`Invalid: ${result.error.issues.map((i: { message: string }) => i.message).join("; ")}`);
      }
      const msg = result.data;

      switch (msg.type) {
        case "command": {
          const rid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          this.requestQueue.push({ rid, input: msg.message, startedAt: Date.now(), resolve: () => {} });
          this.processQueue().catch((e) => this.logger.error(`Queue error: ${(e as Error).message}`));
          break;
        }
        case "ping": {
          if (client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: "pong" }));
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.jarvis.metrics.messagesFailed++;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`WS error: ${msg}`);
      this.broadcast({ type: "error", content: msg });
    }
  }

  private async processQueue(): Promise<void> {
    if (this.processingQueue || this.requestQueue.length === 0) return;
    this.processingQueue = true;
    while (this.requestQueue.length > 0) {
      const req = this.requestQueue.shift()!;
      try {
        this.jarvis.log("INFO", `Processing`, { rid: req.rid, input: req.input.slice(0, 60) });
        const response = await this.jarvis.processInput(req.input);
        const elapsed = Date.now() - req.startedAt;
        this.broadcast({ type: "response", content: response, responseTime: elapsed, rid: req.rid });
        req.resolve(response);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.broadcast({ type: "error", content: `Error: ${msg}` });
        req.resolve(`Error: ${msg}`);
      }
    }
    this.processingQueue = false;
  }

  broadcast(msg: Record<string, unknown>): void {
    const payload = JSON.stringify({ ...msg, timestamp: Date.now() });
    for (const c of this.clients.values()) {
      if (c.socket.readyState === WebSocket.OPEN) {
        try {
          c.socket.send(payload);
        } catch {
          /* drop */
        }
      }
    }
  }
}
