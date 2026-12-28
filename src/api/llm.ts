import { requestUrl } from "obsidian";
import {
  Attachment,
  CodexRequestParams,
  CodexRequestResponse,
  LlmResult,
  Message,
  ModelTestParams,
  ModelTestResult,
  ReasoningEffort,
} from "../types";
import { resolveCodexAuthState, refreshCodexAccessToken } from "./codex";

const DEFAULT_CODEX_API_BASE = "https://chatgpt.com/backend-api/codex/responses";

const TRUSTED_API_HOSTS = new Set([
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
  "api.deepseek.com",
  "openrouter.ai",
  "api.groq.com",
  "api.moonshot.cn",
  "api.siliconflow.cn",
  "chatgpt.com",
  "localhost",
  "127.0.0.1",
]);

export interface CallLlmOptions {
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
}

export function isOfficialOpenAiApiUrl(apiUrl: string): boolean {
  return apiUrl.includes("api.openai.com");
}

export function isNativePdfHost(apiUrl: string): boolean {
  try {
    const host = new URL(apiUrl.trim()).hostname.toLowerCase();
    return (
      host === "api.openai.com" ||
      host === "api.anthropic.com" ||
      host === "generativelanguage.googleapis.com"
    );
  } catch {
    return false;
  }
}

export function isImageAttachment(att: Attachment): boolean {
  return att.kind === "image" || att.mimeType.startsWith("image/");
}

export function isPdfAttachment(att: Attachment): boolean {
  return att.kind === "pdf" || att.mimeType === "application/pdf";
}

export async function callLlmApi(
  apiUrl: string,
  apiKey: string,
  model: string,
  messages: Message[],
  attachments: Attachment[] = [],
  authMode: "api_key" | "codex_auth" = "api_key",
  opts: CallLlmOptions = {}
): Promise<LlmResult> {
  if (!apiUrl) {
    throw new Error("API URL is empty. Please configure it in settings.");
  }
  const hostname = new URL(apiUrl).hostname;
  if (authMode !== "codex_auth" && !apiKey && !["localhost", "127.0.0.1"].includes(hostname)) {
    throw new Error("API Key is empty. Please configure it in settings.");
  }

  const isGoogleGemini = apiUrl.includes("generativelanguage.googleapis.com");
  const isAnthropic = apiUrl.includes("api.anthropic.com");
  const isOfficialOpenAI = isOfficialOpenAiApiUrl(apiUrl);
  const isCodexResponses =
    authMode === "codex_auth" || apiUrl.includes("chatgpt.com/backend-api/codex/responses");

  if (isCodexResponses) {
    if (new URL(apiUrl).origin !== "https://chatgpt.com") {
      throw new Error("Invalid Codex endpoint");
    }
    const auth = await resolveCodexAuthState();
    let response = await postCodexRequest({
      apiUrl,
      model,
      messages,
      token: auth.accessToken,
      attachments,
      reasoningEffort: opts.reasoningEffort,
    });

    if (response.status === 401 && auth.refreshToken) {
      const refreshedToken = await refreshCodexAccessToken(auth.refreshToken, auth.authPath);
      response = await postCodexRequest({
        apiUrl,
        model,
        messages,
        token: refreshedToken,
        attachments,
        reasoningEffort: opts.reasoningEffort,
      });
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(response.text || `Codex request failed, status ${response.status}`);
    }

    if (
      typeof response.text === "string" &&
      (response.text.includes("data:") || response.text.includes("event:"))
    ) {
      return extractCodexResultFromSSE(response.text);
    }

    try {
      return extractCodexResult(JSON.parse(response.text));
    } catch {
      throw new Error(response.text || "Invalid non-streaming response format from Codex");
    }
  } else if (isGoogleGemini) {
    return handleGoogleGeminiApi(apiUrl, apiKey, model, messages, attachments, opts);
  } else if (isAnthropic) {
    return handleAnthropicApi(apiUrl, apiKey, model, messages, attachments, opts);
  } else {
    return handleOpenAiCompatibleApi(
      apiUrl,
      apiKey,
      model,
      messages,
      attachments,
      isOfficialOpenAI,
      opts
    );
  }
}

export function buildGeminiContents(messages: Message[], attachments: Attachment[]) {
  const chatMsgs = messages.filter((m) => m.role !== "system");
  const lastUserIdx = findLastUserMessageIndex(chatMsgs);

  return chatMsgs.map((m, index) => {
    const parts: unknown[] = [{ text: m.content }];
    if (m.role === "user" && index === lastUserIdx && attachments.length > 0) {
      for (const att of attachments) {
        parts.push({
          inlineData: {
            mimeType: att.mimeType,
            data: att.data,
          },
        });
      }
    }
    return {
      role: m.role === "assistant" ? "model" : "user",
      parts,
    };
  });
}

async function handleGoogleGeminiApi(
  apiUrl: string,
  apiKey: string,
  model: string,
  messages: Message[],
  attachments: Attachment[],
  opts: CallLlmOptions
): Promise<LlmResult> {
  let finalUrl = apiUrl.trim().replace(/\/$/, "");
  if (!finalUrl.includes("/models/")) {
    finalUrl += `/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  }

  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const generationConfig: Record<string, unknown> = {
    temperature: opts.temperature ?? 0.7,
    maxOutputTokens: opts.maxTokens ?? 4096,
  };
  if (opts.reasoningEffort) {
    const budgetMap = { low: 1024, medium: 4096, high: 12288 };
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      thinkingBudget: budgetMap[opts.reasoningEffort],
    };
  }

  const payload: Record<string, unknown> = {
    contents: buildGeminiContents(messages, attachments),
    generationConfig,
  };

  if (systemText) {
    payload.system_instruction = { parts: [{ text: systemText }] };
  }

  try {
    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      throw: true,
    });

    const parts = response.json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const thinkingParts: string[] = [];
      const textParts: string[] = [];
      for (const p of parts) {
        if (typeof p?.text !== "string") continue;
        if (p.thought) thinkingParts.push(p.text);
        else textParts.push(p.text);
      }
      return {
        text: textParts.join(""),
        thinking: thinkingParts.join("") || undefined,
      };
    }
    throw new Error(response.json?.error?.message || "Invalid response from Google API");
  } catch (e: unknown) {
    console.error("Gemini API Error:", e);
    throw new Error(e instanceof Error ? e.message : "Gemini Request Failed");
  }
}

async function handleAnthropicApi(
  apiUrl: string,
  apiKey: string,
  model: string,
  messages: Message[],
  attachments: Attachment[],
  opts: CallLlmOptions
): Promise<LlmResult> {
  let finalUrl = apiUrl.trim();
  if (!finalUrl.endsWith("/v1/messages")) {
    finalUrl = finalUrl.replace(/\/$/, "") + "/v1/messages";
  }

  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const maxTokens = opts.maxTokens ?? 4096;
  const payload: Record<string, unknown> = {
    model,
    messages: buildAnthropicMessages(messages, attachments),
    max_tokens: maxTokens,
  };

  if (opts.reasoningEffort) {
    const budgetMap = { low: 1024, medium: 4096, high: 10240 };
    const budget = budgetMap[opts.reasoningEffort];
    payload.thinking = { type: "enabled", budget_tokens: budget };
    if (maxTokens <= budget) {
      payload.max_tokens = budget + 2048;
    }
  } else if (typeof opts.temperature === "number") {
    payload.temperature = Math.min(1, Math.max(0, opts.temperature));
  }

  if (systemText) {
    payload.system = systemText;
  }

  try {
    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(payload),
      throw: true,
    });

    if (response.json && Array.isArray(response.json.content)) {
      const thinking = response.json.content
        .filter((part: any) => part.type === "thinking" && typeof part.thinking === "string")
        .map((part: any) => part.thinking)
        .join("\n");
      const text = response.json.content
        .filter((part: any) => part.type === "text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("");
      return { text, thinking: thinking || undefined };
    }
    throw new Error(response.json?.error?.message || "Invalid response from Anthropic API");
  } catch (e: unknown) {
    console.error("Anthropic API Error:", e);
    throw new Error(e instanceof Error ? e.message : "Anthropic Request Failed");
  }
}

async function handleOpenAiCompatibleApi(
  apiUrl: string,
  apiKey: string,
  model: string,
  messages: Message[],
  attachments: Attachment[],
  isOfficialOpenAI: boolean,
  opts: CallLlmOptions
): Promise<LlmResult> {
  const defaultHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };

  const allowedAttachments = isOfficialOpenAI
    ? attachments
    : attachments.filter(isImageAttachment);

  const payload: Record<string, unknown> = {
    model,
    messages: buildOpenAiChatMessages(messages, allowedAttachments, isOfficialOpenAI),
  };

  if (typeof opts.maxTokens === "number" && opts.maxTokens > 0) {
    if (isOfficialOpenAI && /^o[1-9]|^gpt-5/i.test(model)) {
      payload.max_completion_tokens = opts.maxTokens;
    } else {
      payload.max_tokens = opts.maxTokens;
    }
  }
  if (typeof opts.temperature === "number" && !(isOfficialOpenAI && /^o[1-9]/i.test(model))) {
    payload.temperature = opts.temperature;
  }
  if (opts.reasoningEffort && (isOfficialOpenAI || /o[1-9]|gpt-5|deepseek-r/i.test(model))) {
    payload.reasoning_effort = opts.reasoningEffort;
  }

  let finalUrl = apiUrl.trim();
  if (!finalUrl.endsWith("/chat/completions")) {
    finalUrl = finalUrl.replace(/\/$/, "") + "/chat/completions";
  }

  try {
    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers: defaultHeaders,
      body: JSON.stringify(payload),
      throw: true,
    });

    const msg = response.json?.choices?.[0]?.message;
    if (msg && typeof msg.content === "string") {
      const thinking =
        typeof msg.reasoning_content === "string"
          ? msg.reasoning_content
          : typeof msg.reasoning === "string"
            ? msg.reasoning
            : undefined;
      return { text: msg.content, thinking: thinking || undefined };
    }
    throw new Error(response.json?.error?.message || "Invalid response format from API");
  } catch (e: unknown) {
    console.error("LLM API Error:", e);
    throw new Error(e instanceof Error ? e.message : "API Request Failed");
  }
}

export function buildAnthropicMessages(messages: Message[], attachments: Attachment[]) {
  const supported = attachments.filter((a) => isPdfAttachment(a) || isImageAttachment(a));
  const nonSystem = messages.filter((m) => m.role !== "system");
  const lastUserIndex = findLastUserMessageIndex(nonSystem);

  return nonSystem.map((message, index) => {
    const content: unknown[] = [];

    if (message.role === "user" && index === lastUserIndex && supported.length > 0) {
      for (const att of supported) {
        if (isPdfAttachment(att)) {
          content.push({
            type: "document",
            source: {
              type: "base64",
              media_type: att.mimeType,
              data: att.data,
            },
          });
        } else if (isImageAttachment(att)) {
          content.push({
            type: "image",
            source: {
              type: "base64",
              media_type: att.mimeType,
              data: att.data,
            },
          });
        }
      }
    }

    content.push({ type: "text", text: message.content });
    return { role: message.role, content };
  });
}

export function buildOpenAiChatMessages(
  messages: Message[],
  attachments: Attachment[],
  allowNativePdf = true
) {
  const usable = attachments.filter(
    (att) => isImageAttachment(att) || (allowNativePdf && isPdfAttachment(att))
  );
  const lastUserIndex = findLastUserMessageIndex(messages);

  return messages.map((message, index) => {
    if (message.role !== "user" || index !== lastUserIndex || usable.length === 0) {
      return { role: message.role, content: message.content };
    }

    const content: unknown[] = [];
    for (const att of usable) {
      if (isPdfAttachment(att)) {
        content.push({
          type: "file",
          file: {
            filename: att.name,
            file_data: `data:${att.mimeType};base64,${att.data}`,
          },
        });
      } else if (isImageAttachment(att)) {
        content.push({
          type: "image_url",
          image_url: {
            url: `data:${att.mimeType};base64,${att.data}`,
          },
        });
      }
    }

    content.push({ type: "text", text: message.content });
    return { role: message.role, content };
  });
}

function findLastUserMessageIndex(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const msg = messages[index];
    if (msg && msg.role === "user") return index;
  }
  return -1;
}

export async function postCodexRequest(
  params: CodexRequestParams
): Promise<CodexRequestResponse> {
  const finalUrl = normalizeCodexApiUrl(params.apiUrl);
  const payload = buildCodexPayload(
    params.model,
    params.messages,
    params.attachments,
    params.reasoningEffort
  );

  const response = await requestUrl({
    url: finalUrl,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify(payload),
    throw: false,
  });

  return {
    status: response.status,
    text: response.text,
  };
}

export function buildCodexPayload(
  model: string,
  messages: Message[],
  attachments: Attachment[] = [],
  reasoningEffort?: ReasoningEffort
) {
  const instructions = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const images = attachments.filter(isImageAttachment);
  const nonSystem = messages.filter((m) => m.role !== "system");
  const lastUserIdx = findLastUserMessageIndex(nonSystem);

  const input = nonSystem.map((message, idx) => {
    if (message.role === "user" && idx === lastUserIdx && images.length > 0) {
      return {
        type: "message",
        role: message.role,
        content: [
          ...images.map((img) => ({
            type: "input_image",
            image_url: `data:${img.mimeType};base64,${img.data}`,
          })),
          { type: "input_text", text: message.content },
        ],
      };
    }
    return {
      type: "message",
      role: message.role,
      content: message.content,
    };
  });

  return {
    model,
    input,
    ...(instructions ? { instructions } : {}),
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    store: false,
    stream: true,
  };
}

function extractCodexResult(data: any): LlmResult {
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return { text: data.output_text };
  }

  const output = Array.isArray(data?.output) ? data.output : [];
  const parts: string[] = [];
  const thoughts: string[] = [];

  for (const item of output) {
    if (item?.type === "reasoning" && Array.isArray(item.summary)) {
      for (const s of item.summary) {
        if (typeof s?.text === "string") thoughts.push(s.text);
      }
    }
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const part of content) {
      if (
        (part?.type === "output_text" || part?.type === "text") &&
        typeof part?.text === "string"
      ) {
        parts.push(part.text);
      }
    }
  }

  if (parts.length > 0) {
    return { text: parts.join(""), thinking: thoughts.join("\n") || undefined };
  }

  throw new Error("Invalid response format from Codex");
}

function extractCodexResultFromSSE(raw: string): LlmResult {
  const lines = raw.split(/\r?\n/);
  const parts: string[] = [];
  const thoughts: string[] = [];
  let completedText = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;

    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;

    try {
      const parsed = JSON.parse(payload);

      if (parsed.type === "response.reasoning_summary_text.delta" && typeof parsed.delta === "string") {
        thoughts.push(parsed.delta);
        continue;
      }

      if (typeof parsed.delta === "string" && parsed.delta) {
        parts.push(parsed.delta);
      }

      if (typeof parsed.response?.output_text === "string" && parsed.response.output_text) {
        completedText = parsed.response.output_text;
      }

      if (!completedText) {
        const output = Array.isArray(parsed.response?.output) ? parsed.response.output : [];
        for (const item of output) {
          const content = Array.isArray(item?.content) ? item.content : [];
          for (const part of content) {
            if (
              (part?.type === "output_text" || part?.type === "text") &&
              typeof part?.text === "string"
            ) {
              completedText += part.text;
            }
          }
        }
      }
    } catch {
      continue;
    }
  }

  const text = (completedText || parts.join("")).trim();
  if (!text) {
    throw new Error("Invalid streaming response format from Codex");
  }

  return { text, thinking: thoughts.join("") || undefined };
}

function normalizeCodexApiUrl(apiUrl: string): string {
  const trimmed = apiUrl.trim();
  return trimmed || DEFAULT_CODEX_API_BASE;
}

export function isLikelyTrustedApiUrl(apiUrl: string): boolean {
  const trimmed = (apiUrl || "").trim();
  if (!trimmed) return false;

  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();

    if (TRUSTED_API_HOSTS.has(hostname)) return true;
    if (
      hostname.endsWith(".openai.com") ||
      hostname.endsWith(".anthropic.com") ||
      hostname.endsWith(".googleapis.com")
    ) {
      return true;
    }
    if (hostname.endsWith(".local")) return true;

    return false;
  } catch {
    return false;
  }
}

export function getApiUrlRiskWarning(apiUrl: string): string {
  const trimmed = (apiUrl || "").trim();
  if (!trimmed || isLikelyTrustedApiUrl(trimmed)) return "";

  return `This API URL is not a built-in provider or localhost:\n${trimmed}\nSending a request may expose your prompt, attached note or PDF content, and API key to that service.`;
}

export async function testModelConnection(params: ModelTestParams): Promise<ModelTestResult> {
  const response = await callLlmApi(
    params.apiUrl,
    params.apiKey,
    params.model,
    [
      {
        role: "system",
        content: "You are a connection test. Reply with only: OK",
      },
      {
        role: "user",
        content: "Reply with only: OK",
      },
    ],
    [],
    params.authMode || "api_key",
    { maxTokens: 64, temperature: 0 }
  );

  return {
    preview: response.text.trim().slice(0, 120) || "(empty response)",
  };
}
