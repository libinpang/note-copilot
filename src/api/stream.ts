import {
  buildAnthropicMessages,
  buildCodexPayload,
  buildGeminiContents,
  buildOpenAiChatMessages,
  CallLlmOptions,
  isImageAttachment,
  isOfficialOpenAiApiUrl,
} from "./llm";
import { resolveCodexAuthState, refreshCodexAccessToken } from "./codex";
import type { Attachment, LlmResult, Message, ModelConfig, StreamUpdate } from "../types";

export async function readStream(
  body: ReadableStream<Uint8Array>,
  update: (u: StreamUpdate) => void
): Promise<LlmResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let answer = "";
  let thinking = "";
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split(/\r?\n/);
      pending = done ? "" : lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") {
          finished = true;
          continue;
        }
        let event: any;
        try {
          event = JSON.parse(data);
        } catch {
          continue;
        }
        if (event.error || ["response.failed", "response.incomplete"].includes(event.type)) {
          throw new Error(event.error?.message || "Generation failed.");
        }
        const candidate = event.candidates?.[0];
        const choice = event.choices?.[0];
        if (
          choice?.finish_reason ||
          candidate?.finishReason ||
          ["message_stop", "response.completed"].includes(event.type)
        ) {
          finished = true;
        }

        // Extract thinking / reasoning deltas across providers
        let thinkDelta = "";
        if (typeof choice?.delta?.reasoning_content === "string") {
          thinkDelta = choice.delta.reasoning_content;
        } else if (typeof choice?.delta?.reasoning === "string") {
          thinkDelta = choice.delta.reasoning;
        } else if (event.delta?.type === "thinking_delta" && typeof event.delta.thinking === "string") {
          thinkDelta = event.delta.thinking;
        } else if (
          event.type === "response.reasoning_summary_text.delta" &&
          typeof event.delta === "string"
        ) {
          thinkDelta = event.delta;
        } else if (Array.isArray(candidate?.content?.parts)) {
          thinkDelta = candidate.content.parts
            .filter((p: { thought?: boolean }) => p.thought)
            .map((p: { text?: string }) => p.text || "")
            .join("");
        }

        // Extract visible text deltas across providers
        let textDelta = "";
        if (typeof choice?.delta?.content === "string") {
          textDelta = choice.delta.content;
        } else if (event.delta?.type === "text_delta" && typeof event.delta.text === "string") {
          textDelta = event.delta.text;
        } else if (typeof event.delta?.text === "string" && !event.delta?.type) {
          textDelta = event.delta.text;
        } else if (
          event.type === "response.output_text.delta" &&
          typeof event.delta === "string"
        ) {
          textDelta = event.delta;
        } else if (Array.isArray(candidate?.content?.parts)) {
          textDelta = candidate.content.parts
            .filter((p: { thought?: boolean }) => !p.thought)
            .map((p: { text?: string }) => p.text || "")
            .join("");
        }

        if (thinkDelta || textDelta) {
          if (thinkDelta) thinking += thinkDelta;
          if (textDelta) answer += textDelta;
          update({ text: answer, thinking: thinking || undefined });
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!finished && !answer.trim()) {
    throw new Error("Incomplete stream. Try turning off streaming.");
  }
  if (!answer.trim()) {
    throw new Error("Empty response from stream.");
  }
  return { text: answer, thinking: thinking || undefined };
}

export async function streamChat(
  m: ModelConfig,
  messages: Message[],
  files: Attachment[],
  signal: AbortSignal,
  update: (u: StreamUpdate) => void,
  opts: CallLlmOptions = {}
): Promise<LlmResult> {
  const url = new URL(m.apiUrl.trim());
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  let body: unknown;
  let auth;
  const system = messages
    .filter((x) => x.role === "system")
    .map((x) => x.content)
    .join("\n\n");

  if (m.authMode === "codex_auth") {
    if (url.origin !== "https://chatgpt.com") throw new Error("Invalid Codex endpoint");
    auth = await resolveCodexAuthState();
    headers.Authorization = "Bearer " + auth.accessToken;
    body = buildCodexPayload(m.name, messages, files, opts.reasoningEffort);
  } else if (url.hostname === "api.anthropic.com") {
    headers["x-api-key"] = m.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    url.pathname = "/v1/messages";
    const maxTokens = opts.maxTokens ?? 4096;
    const payload: Record<string, unknown> = {
      model: m.name,
      messages: buildAnthropicMessages(messages, files),
      max_tokens: maxTokens,
      stream: true,
    };
    if (system) payload.system = system;
    if (opts.reasoningEffort) {
      const budget = { low: 1024, medium: 4096, high: 10240 }[opts.reasoningEffort];
      payload.thinking = { type: "enabled", budget_tokens: budget };
      if (maxTokens <= budget) payload.max_tokens = budget + 2048;
    } else if (typeof opts.temperature === "number") {
      payload.temperature = Math.min(1, Math.max(0, opts.temperature));
    }
    body = payload;
  } else if (url.hostname === "generativelanguage.googleapis.com") {
    headers["x-goog-api-key"] = m.apiKey;
    url.pathname = "/v1beta/models/" + encodeURIComponent(m.name) + ":streamGenerateContent";
    url.searchParams.set("alt", "sse");
    const generationConfig: Record<string, unknown> = {
      temperature: opts.temperature ?? 0.7,
      maxOutputTokens: opts.maxTokens ?? 4096,
    };
    if (opts.reasoningEffort) {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingBudget: { low: 1024, medium: 4096, high: 12288 }[opts.reasoningEffort],
      };
    }
    body = {
      ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
      contents: buildGeminiContents(messages, files),
      generationConfig,
    };
  } else {
    if (m.apiKey) headers.Authorization = "Bearer " + m.apiKey;
    url.pathname = url.pathname.replace(/\/$/, "");
    if (!url.pathname.endsWith("/chat/completions")) {
      url.pathname = url.pathname.replace(/\/$/, "") + "/chat/completions";
    }
    const isOfficial = isOfficialOpenAiApiUrl(m.apiUrl);
    const allowedFiles = isOfficial ? files : files.filter(isImageAttachment);
    const payload: Record<string, unknown> = {
      model: m.name,
      messages: buildOpenAiChatMessages(messages, allowedFiles, isOfficial),
      stream: true,
    };
    if (typeof opts.maxTokens === "number" && opts.maxTokens > 0) {
      if (isOfficial && /^o[1-9]|^gpt-5/i.test(m.name)) {
        payload.max_completion_tokens = opts.maxTokens;
      } else {
        payload.max_tokens = opts.maxTokens;
      }
    }
    if (typeof opts.temperature === "number" && !(isOfficial && /^o[1-9]/i.test(m.name))) {
      payload.temperature = opts.temperature;
    }
    if (opts.reasoningEffort && (isOfficial || /o[1-9]|gpt-5|deepseek-r/i.test(m.name))) {
      payload.reasoning_effort = opts.reasoningEffort;
    }
    body = payload;
  }

  const send = () =>
    fetch(url.href, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
      redirect: "error",
      credentials: "omit",
    });

  let response = await send();
  if (response.status === 401 && auth?.refreshToken && !signal.aborted) {
    headers.Authorization =
      "Bearer " + (await refreshCodexAccessToken(auth.refreshToken, auth.authPath));
    response = await send();
  }
  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => "");
    throw new Error(errText ? `HTTP ${response.status}: ${errText.slice(0, 200)}` : `HTTP ${response.status}`);
  }
  return readStream(response.body, update);
}
