import { z } from "zod";

// ─── Error classification (from UI-TARS pattern) ───

export enum ErrorCode {
  VALIDATION = "VALIDATION_ERROR",
  NETWORK = "NETWORK_ERROR",
  PROVIDER = "PROVIDER_ERROR",
  RATE_LIMIT = "RATE_LIMIT_ERROR",
  TIMEOUT = "TIMEOUT_ERROR",
  INTERNAL = "INTERNAL_ERROR",
  NOT_FOUND = "NOT_FOUND_ERROR",
}

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = `AppError[${code}]`;
  }

  static validation(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.VALIDATION, msg, cause);
  }
  static network(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.NETWORK, msg, cause);
  }
  static provider(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.PROVIDER, msg, cause);
  }
  static rateLimit(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.RATE_LIMIT, msg, cause);
  }
  static timeout(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.TIMEOUT, msg, cause);
  }
  static internal(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.INTERNAL, msg, cause);
  }
  static notFound(msg: string, cause?: unknown) {
    return new AppError(ErrorCode.NOT_FOUND, msg, cause);
  }

  toJSON() {
    return { code: this.code, message: this.message };
  }
}

// ─── WebSocket message schemas ───

export const CommandSchema = z.object({
  type: z.literal("command"),
  message: z.string().min(1, "Command message cannot be empty").max(4000, "Command too long"),
});

export const PingSchema = z.object({
  type: z.literal("ping"),
});

export const VoiceToggleSchema = z.object({
  type: z.literal("voice-toggle"),
  enabled: z.boolean(),
});

export const VoiceInputSchema = z.object({
  type: z.literal("voice-input"),
  content: z.string(),
});

export const IncomingMessageSchema = z.discriminatedUnion("type", [
  CommandSchema,
  PingSchema,
  VoiceToggleSchema,
  VoiceInputSchema,
]);

export type IncomingMessage = z.infer<typeof IncomingMessageSchema>;

// ─── Response schemas ───

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  uptime: z.number(),
  uptimeFormatted: z.string(),
  messagesProcessed: z.number(),
  messagesFailed: z.number(),
  avgResponseTime: z.string(),
  clients: z.number(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
