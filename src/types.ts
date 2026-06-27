export interface Lead {
  id?: number;
  url: string;
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  category?: string;
  createdAt?: string;
}

export interface Conversation {
  id?: number;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp?: string;
}

export interface AuditResult {
  id?: number;
  leadId: number;
  seoScore?: number;
  findings?: string;
  timestamp?: string;
}

export interface ProviderConfig {
  enabled: boolean;
  apiKey: string;
  model: string;
  priority?: number;
}

export interface InputConfig {
  providers: {
    gemini?: ProviderConfig;
    groq?: ProviderConfig;
    openrouter?: ProviderConfig;
  };
}

export interface JarvisConfig {
  whisperEnabled: boolean;
  screenPerceptionEnabled: boolean;
  inputConfig: InputConfig;
}

export type IntentType = "conversational" | "functional";

export interface IntentResult {
  type: IntentType;
  action?: string;
  entities: Record<string, unknown>;
  raw: string;
}

export interface PlanStep {
  id: number;
  action: string;
  params: Record<string, unknown>;
}

export interface ExecutionPlan {
  steps: PlanStep[];
  confidence: number;
}

export type ChatMessageRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatMessageRole;
  content: string;
}

export type SystemStatus = "initializing" | "ready" | "processing" | "error" | "shutdown";

export interface SystemState {
  status: SystemStatus;
  lastCommand?: string;
  lastResponse?: string;
  activeTasks: number;
  uptime: number;
}

export interface DorkResult {
  url: string;
  title?: string;
  snippet?: string;
}

export interface ScrapeResult {
  url: string;
  success: boolean;
  data: Record<string, unknown>;
  captchaDetected: boolean;
  title?: string;
  description?: string;
  emails?: string[];
  phones?: string[];
}

export interface ScreenContext {
  windowTitle?: string;
  activeUrl?: string;
  uiElements?: string[];
  analysis?: string;
  timestamp: number;
}

export type VerificationStatus = "pending" | "verified" | "failed" | "captcha";

export interface LeadVerification {
  leadId: number;
  status: VerificationStatus;
  details?: string;
  checkedAt?: string;
}