export interface Message {
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  model?: string;
  timestamp?: number;
}

export interface Attachment {
  name: string;
  mimeType: string;
  data: string;
  kind?: "pdf" | "image";
}

export interface ModelConfig {
  providerId?: string;
  favorite?: boolean;
  capabilities?: string[];
  keyFrom?: string;
  unavailable?: boolean;
  name: string;
  apiUrl: string;
  apiKey: string;
  authMode: "api_key" | "codex_auth";
  maxTokens?: number;
  temperature?: number;
}

export interface ProviderConfig {
  id: string;
  name: string;
  apiUrl: string;
  apiKey: string;
  authMode: "api_key" | "codex_auth";
  collapsed?: boolean;
}

export interface Persona {
  id: string;
  name: string;
  systemPrompt: string;
  model?: string;
}

export interface EditTask {
  id: string;
  label: string;
  prompt: string;
}

export interface Shortcut {
  label: string;
  prompt: string;
}

export interface ChatSession {
  id?: string;
  favorite?: boolean;
  timestamp: number;
  messages: Message[];
  attached: string[];
  personaId?: string;
}

export interface HistoryIndexEntry {
  path: string;
  hash: string;
  sessionCount: number;
  lastTimestamp: number;
  preview: string;
}

export interface StreamUpdate {
  text: string;
  thinking?: string;
  status?: string;
}

export interface LlmResult {
  text: string;
  thinking?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface CodexAuthState {
  tokens?: {
    access_token?: string;
    refresh_token?: string;
  };
  last_refresh?: string;
}

export interface CodexAuthResult {
  accessToken: string;
  refreshToken: string;
  authPath: string;
}

export interface CodexTestResult {
  authPath: string;
  tokenSource: "access_token" | "refresh_token";
  lastRefresh?: string;
}

export interface ModelTestParams {
  apiUrl: string;
  apiKey: string;
  model: string;
  authMode?: "api_key" | "codex_auth";
}

export interface ModelTestResult {
  preview: string;
}

export interface CodexRequestParams {
  apiUrl: string;
  model: string;
  messages: Message[];
  token: string;
  attachments?: Attachment[];
  reasoningEffort?: "" | "low" | "medium" | "high";
}

export interface CodexRequestResponse {
  status: number;
  text: string;
}

export interface ModelPreset {
  provider: string;
  apiUrl: string;
  authMode: "api_key" | "codex_auth";
}

export type PdfContextMode = "auto" | "native" | "text";
export type EmbeddingProvider = "ollama" | "api";
export type ReasoningEffort = "" | "low" | "medium" | "high";
