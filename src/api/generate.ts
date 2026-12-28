import { App, Notice } from "obsidian";
import type { LlmSettings } from "../settings";
import type { Attachment, LlmResult, Message, ModelConfig, StreamUpdate } from "../types";
import { confirmDialog } from "../utils/modals";
import { t } from "../utils/i18n";
import {
  callLlmApi,
  CallLlmOptions,
  getApiUrlRiskWarning,
  isImageAttachment,
  isNativePdfHost,
} from "./llm";
import { streamChat } from "./stream";
import { runToolAgentLoop } from "./tools";
import type { VaultIndex } from "./search";

export function resolveModel(settings: LlmSettings, name: string): ModelConfig {
  const matches = settings.models.filter((m) => m.name === name);
  const m = matches[0];
  if (!name || !m || matches.length !== 1) {
    throw new Error("Set a unique model ID in settings.");
  }

  // Prefer linked provider credentials if present
  if (m.providerId && Array.isArray(settings.providers)) {
    const provider = settings.providers.find((p) => p.id === m.providerId);
    if (provider) {
      return {
        ...m,
        apiUrl: provider.apiUrl,
        apiKey: provider.apiKey,
        authMode: provider.authMode,
      };
    }
  }

  if (!m.keyFrom) return { ...m };
  const source = settings.models.filter((x) => x.name === m.keyFrom && !x.keyFrom);
  const owner = source[0];
  if (!owner || source.length !== 1 || owner.apiUrl !== m.apiUrl || owner.authMode !== "api_key") {
    throw new Error("Check the shared key and API URL in settings.");
  }
  return { ...m, apiKey: owner.apiKey };
}

export function estimate(text: string): number {
  return Math.ceil(text.replace(/[^\x00-\x7f]/g, "xxxx").length / 4);
}

export interface GenerateOptions {
  app: App;
  settings: LlmSettings;
  name: string;
  messages: Message[];
  files: Attachment[];
  stop: AbortSignal;
  update: (u: StreamUpdate) => void;
  enableTools?: boolean;
  vaultIndex?: VaultIndex;
}

export async function generate(
  opts: GenerateOptions
): Promise<{ result: string; thinking?: string; id: string }> {
  const { app, settings, name, messages, files, stop, update, enableTools, vaultIndex } = opts;
  const candidates = [...new Set([name, settings.fallback].filter(Boolean))];

  for (const id of candidates) {
    if (stop.aborted) throw new Error(t("stopped"));
    const model = resolveModel(settings, id);
    const warning = getApiUrlRiskWarning(model.apiUrl);
    if (
      warning &&
      !(await confirmDialog(app, t("untrustedEndpointConfirm", { url: model.apiUrl })))
    ) {
      throw new Error(t("cancelled"));
    }

    const host = new URL(model.apiUrl).hostname;
    if (
      model.authMode !== "codex_auth" &&
      !model.apiKey &&
      !["localhost", "127.0.0.1"].includes(host)
    ) {
      throw new Error("Enter an API key in settings.");
    }

    // Native PDFs only go to native PDF hosts; images go to all endpoints (OpenAI-compat/Anthropic/Gemini/Codex)
    const attachments = isNativePdfHost(model.apiUrl)
      ? files
      : files.filter(isImageAttachment);

    const callOpts: CallLlmOptions = {
      maxTokens: model.maxTokens || settings.maxTokens || 4096,
      temperature: typeof model.temperature === "number" ? model.temperature : settings.temperature,
      reasoningEffort: settings.reasoningEffort || "",
    };

    let partial = false;
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      stop.addEventListener("abort", cancel);
      const timer = window.setTimeout(cancel, settings.timeout * 1000);
      try {
        const exec = async (): Promise<LlmResult> => {
          if (enableTools && vaultIndex && model.authMode !== "codex_auth") {
            try {
              return await runToolAgentLoop(
                app,
                settings,
                vaultIndex,
                model,
                messages,
                attachments,
                controller.signal,
                callOpts,
                (u) => {
                  if (!controller.signal.aborted) update(u);
                }
              );
            } catch (toolErr: unknown) {
              if (controller.signal.aborted) throw toolErr;
              const msg = toolErr instanceof Error ? toolErr.message : String(toolErr);
              // Fallback gracefully when model/endpoint doesn't support tool calling
              if (/tool|function|400|unsupported/i.test(msg)) {
                new Notice("Current model does not support tool calling; falling back to standard chat.");
              } else {
                throw toolErr;
              }
            }
          }

          if (settings.stream) {
            return await streamChat(
              model,
              messages,
              attachments,
              controller.signal,
              (u) => {
                if (!controller.signal.aborted) {
                  partial = true;
                  update(u);
                }
              },
              callOpts
            );
          }

          return await callLlmApi(
            model.apiUrl,
            model.apiKey,
            id,
            messages,
            attachments,
            model.authMode,
            callOpts
          );
        };

        const out = await Promise.race([
          exec(),
          new Promise<never>((_, reject) =>
            controller.signal.addEventListener(
              "abort",
              () => reject(new Error(stop.aborted ? t("stopped") : "Request timed out")),
              { once: true }
            )
          ),
        ]);

        if (!out.text?.trim()) throw new Error("Empty response");
        return { result: out.text, thinking: out.thinking, id };
      } catch (error) {
        if (stop.aborted || partial) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        if (attempt < settings.retries && /429|5\d\d|timed out|network/i.test(reason)) {
          await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
          if (stop.aborted) throw error;
          continue;
        }
        if (/404|model.not.found|deprecat|retired/i.test(reason)) {
          new Notice("Model may be unavailable. Fetch models in settings.");
        }
        if (id !== name || !settings.fallback || settings.fallback === name) throw error;
        const backup = resolveModel(settings, settings.fallback);
        const ok = await confirmDialog(
          app,
          t("backupSwitchConfirm", {
            model: backup.name,
            host: new URL(backup.apiUrl).host,
          })
        );
        if (!ok) throw error;
        break;
      } finally {
        window.clearTimeout(timer);
        stop.removeEventListener("abort", cancel);
      }
    }
  }
  throw new Error("No available model");
}
