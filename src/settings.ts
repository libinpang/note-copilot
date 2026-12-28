import {
  EditTask,
  EmbeddingProvider,
  ModelConfig,
  PdfContextMode,
  Persona,
  ProviderConfig,
  ReasoningEffort,
  Shortcut,
} from "./types";
import type { LanguageSetting } from "./utils/i18n";

export interface LlmSettings {
  language: LanguageSetting;
  autoContext: boolean;
  stream: boolean;
  timeout: number;
  retries: number;
  maxTokens: number;
  temperature: number;
  reasoningEffort: ReasoningEffort;
  pdfMode: PdfContextMode;
  maxPdfPages: number;
  includeNoteImages: boolean;
  showSelectionToolbar: boolean;
  editWithSurroundingContext: boolean;
  enableAutoRouting: boolean;
  enableAgentTools: boolean;
  embedding: string;
  embeddingProvider: EmbeddingProvider;
  embeddingApiUrl: string;
  embeddingApiKey: string;
  writing: string;
  translation: string;
  research: string;
  fallback: string;
  model: string;
  providers: ProviderConfig[];
  models: ModelConfig[];
  personas: Persona[];
  activePersonaId: string;
  systemPrompt: string;
  newNoteFolder: string;
  newNoteNameTemplate: string;
  pdfNoteFolder: string;
  pdfNoteTemplate: string;
  editTasks: EditTask[];
  shortcuts: Shortcut[];
}

export const DEFAULT_PERSONAS: Persona[] = [
  {
    id: "default",
    name: "默认助手 / Default",
    systemPrompt:
      "You are a helpful assistant integrated into an Obsidian side panel. You have access to the user's current open document or context in Obsidian. Answer their question based on the context. If they have selected specific text, focus on that text.",
  },
  {
    id: "paper-reader",
    name: "论文精读 / Paper Reader",
    systemPrompt:
      "You are a rigorous academic research assistant inside Obsidian. Analyze papers with structured sections: research question, methodology, datasets/experiments, key findings, innovations, limitations, and open questions. Always cite exact Obsidian links and PDF page numbers (e.g. [[file.pdf#page=N]]) when available. Never fabricate data or citations.",
  },
  {
    id: "academic-editor",
    name: "学术润色 / Academic Editor",
    systemPrompt:
      "You are a precision academic editor. Improve clarity, flow, and scholarly tone while strictly preserving original meaning, citations, LaTeX math, and Markdown syntax. Briefly explain major revisions when asked.",
  },
  {
    id: "knowledge-cards",
    name: "知识卡片 / Zettelkasten",
    systemPrompt:
      "You are a Zettelkasten knowledge architect inside Obsidian. Distill complex notes into atomic concepts, clear Markdown hierarchies, potential [[wikilinks]], tags, and Q&A flashcards for spaced repetition.",
  },
];

export const DEFAULT_EDIT_TASKS: EditTask[] = [
  { id: "polish", label: "润色", prompt: "润色以下文字，提升流畅度与表达准确度，保留原意。" },
  { id: "expand", label: "扩写", prompt: "适度扩写以下内容，补充清晰解释或例子，不虚构事实。" },
  { id: "translate", label: "翻译", prompt: "中英互译，保留公式、专业术语和 Markdown 格式。" },
  { id: "correct", label: "纠错", prompt: "修正错别字、标点和语法问题，尽量保持原句结构。" },
  { id: "explain", label: "解释", prompt: "用清晰易懂的语言解释选文中的核心概念与逻辑。" },
  { id: "summarize", label: "总结", prompt: "简明扼要地总结选文要点。" },
  { id: "custom", label: "自定义", prompt: "" },
];

export const DEFAULT_SETTINGS: LlmSettings = {
  language: "auto",
  autoContext: true,
  stream: true,
  timeout: 120,
  retries: 1,
  maxTokens: 4096,
  temperature: 0.7,
  reasoningEffort: "",
  pdfMode: "auto",
  maxPdfPages: 100,
  includeNoteImages: false,
  showSelectionToolbar: true,
  editWithSurroundingContext: true,
  enableAutoRouting: true,
  enableAgentTools: false,
  embedding: "",
  embeddingProvider: "ollama",
  embeddingApiUrl: "https://api.openai.com/v1/embeddings",
  embeddingApiKey: "",
  writing: "",
  translation: "",
  research: "",
  fallback: "",
  model: "",
  providers: [
    {
      id: "openai-default",
      name: "OpenAI",
      apiUrl: "https://api.openai.com/v1/chat/completions",
      apiKey: "",
      authMode: "api_key",
    },
  ],
  models: [
    {
      providerId: "openai-default",
      name: "",
      apiUrl: "https://api.openai.com/v1/chat/completions",
      apiKey: "",
      authMode: "api_key",
    },
  ],
  personas: DEFAULT_PERSONAS.map((p) => ({ ...p })),
  activePersonaId: "default",
  systemPrompt: DEFAULT_PERSONAS[0]!.systemPrompt,
  newNoteFolder: "inbox",
  newNoteNameTemplate: "Copilot ${date} ${time}",
  pdfNoteFolder: "inbox",
  pdfNoteTemplate: `---
source: \${sourceLink}
Date: \${createdAt}
base: "[[Inbox.base]]"
Category:
aliases:
tags:
  - llm-generated
  - pdf-note
---
# \${pdfName}
--- LLM \${label} ---
\${content}`,
  editTasks: DEFAULT_EDIT_TASKS.map((task) => ({ ...task })),
  shortcuts: [
    {
      label: "Summarize",
      prompt: "Summarize the document in 3-5 bullet points.",
    },
    { label: "Key Points", prompt: "List the key points." },
    {
      label: "Translate",
      prompt: "请将文段或选中内容精准翻译成容易理解的中文。",
    },
  ],
};

export function inferProviderName(apiUrl: string, authMode: "api_key" | "codex_auth"): string {
  if (authMode === "codex_auth" || apiUrl.includes("chatgpt.com")) return "Codex";
  try {
    const host = new URL(apiUrl).hostname.toLowerCase();
    if (host.includes("openai.com")) return "OpenAI";
    if (host.includes("anthropic.com")) return "Anthropic";
    if (host.includes("googleapis.com")) return "Google Gemini";
    if (host.includes("deepseek.com")) return "DeepSeek";
    if (host.includes("openrouter.ai")) return "OpenRouter";
    if (host.includes("groq.com")) return "Groq";
    if (host.includes("moonshot.cn")) return "Moonshot";
    if (host.includes("siliconflow.cn")) return "SiliconFlow";
    if (host === "localhost" || host === "127.0.0.1") return "Local / Ollama";
    return host;
  } catch {
    return "Custom Provider";
  }
}

export function syncProvidersAndModels(settings: LlmSettings): void {
  const providers: ProviderConfig[] = Array.isArray(settings.providers)
    ? settings.providers.filter((p) => p && p.id)
    : [];

  // Build map by id
  const byId = new Map<string, ProviderConfig>();
  for (const p of providers) {
    p.apiUrl = (p.apiUrl || "").trim() || "https://api.openai.com/v1/chat/completions";
    p.authMode = p.authMode === "codex_auth" ? "codex_auth" : "api_key";
    p.apiKey = p.apiKey || "";
    p.name = (p.name || "").trim() || inferProviderName(p.apiUrl, p.authMode);
    byId.set(p.id, p);
  }

  // Migrate legacy models (including keyFrom) into providers if they have no providerId
  const models = Array.isArray(settings.models) ? settings.models : [];
  for (const m of models) {
    m.name = (m.name || "").trim();
    m.apiUrl = (m.apiUrl || "").trim() || "https://api.openai.com/v1/chat/completions";
    m.authMode = m.authMode === "codex_auth" ? "codex_auth" : "api_key";
    m.apiKey = m.apiKey || "";

    if (m.providerId && byId.has(m.providerId)) {
      const p = byId.get(m.providerId)!;
      m.apiUrl = p.apiUrl;
      m.apiKey = p.apiKey;
      m.authMode = p.authMode;
      continue;
    }

    // Resolve legacy keyFrom
    let effectiveKey = m.apiKey;
    if (!effectiveKey && m.keyFrom) {
      const owner = models.find((x) => x.name === m.keyFrom && !x.keyFrom);
      if (owner) effectiveKey = owner.apiKey;
    }

    // Find matching provider by url + authMode + apiKey (or same keyFrom owner)
    let matched = providers.find(
      (p) => p.apiUrl === m.apiUrl && p.authMode === m.authMode && p.apiKey === effectiveKey
    );
    if (!matched) {
      const id = `prov-${providers.length + 1}-${Date.now().toString(36)}`;
      matched = {
        id,
        name: inferProviderName(m.apiUrl, m.authMode),
        apiUrl: m.apiUrl,
        apiKey: effectiveKey,
        authMode: m.authMode,
      };
      providers.push(matched);
      byId.set(id, matched);
    }
    m.providerId = matched.id;
    m.apiKey = matched.apiKey;
    delete m.keyFrom;
  }

  if (providers.length === 0) {
    const def = { ...DEFAULT_SETTINGS.providers[0]! };
    providers.push(def);
    byId.set(def.id, def);
  }

  settings.providers = providers;
  settings.models = models;
}
