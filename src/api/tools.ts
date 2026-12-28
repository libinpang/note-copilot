import { App, normalizePath, requestUrl, TFile, TFolder } from "obsidian";
import type { LlmSettings } from "../settings";
import type { Attachment, LlmResult, Message, ModelConfig, StreamUpdate, ToolCall, ToolDefinition } from "../types";
import { diffApprovalDialog } from "../utils/modals";
import { t } from "../utils/i18n";
import { VaultIndex } from "./search";
import { fetchZoteroItemChildren, formatZoteroContext, searchZoteroItems } from "./zotero";
import { buildAnthropicMessages, buildGeminiContents, buildOpenAiChatMessages, CallLlmOptions, isImageAttachment, isOfficialOpenAiApiUrl } from "./llm";

export const VAULT_TOOLS: ToolDefinition[] = [
  {
    name: "search_vault",
    description: "Search notes across the user's Obsidian vault using hybrid keyword + semantic search. Returns matching excerpts with file paths.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query or keywords" },
        folder: { type: "string", description: "Optional folder path filter" },
        tag: { type: "string", description: "Optional tag filter, e.g. #paper" },
      },
      required: ["query"],
    },
  },
  {
    name: "read_note",
    description: "Read the content of a specific Markdown or text note in the vault by its path.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Vault-relative path, e.g. inbox/paper.md" },
        maxChars: { type: "number", description: "Optional max characters to read (default 12000)" },
      },
      required: ["path"],
    },
  },
  {
    name: "get_linked_notes",
    description: "Get outgoing links and incoming backlinks for a note path to explore connected knowledge.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Vault-relative path of the note" },
      },
      required: ["path"],
    },
  },
  {
    name: "list_folder",
    description: "List files and subfolders in a vault folder (use empty string for vault root).",
    parameters: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Folder path, or empty string for root" },
      },
      required: [],
    },
  },
  {
    name: "search_zotero",
    description: "Search the user's local Zotero library (desktop only) for papers, abstracts, and highlights.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Paper title, author, or topic" },
      },
      required: ["query"],
    },
  },
  {
    name: "propose_note_edit",
    description: "Propose replacing the full content of an existing Markdown note. The user will see a visual Diff and must approve before writing.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Existing note path" },
        newContent: { type: "string", description: "Full proposed Markdown content" },
        summary: { type: "string", description: "Brief explanation of changes" },
      },
      required: ["path", "newContent"],
    },
  },
  {
    name: "create_note",
    description: "Propose creating a new Markdown note. The user will preview and approve before creation.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Vault-relative path ending in .md" },
        content: { type: "string", description: "Markdown content for the new note" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "update_properties",
    description: "Propose updating YAML frontmatter properties (e.g. tags, aliases, Category, summary) on a Markdown note. Requires user approval.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Existing Markdown note path" },
        properties: {
          type: "object",
          description: "Key-value map of frontmatter properties to set or update",
        },
      },
      required: ["path", "properties"],
    },
  },
];

function sanitizeVaultPath(raw: string): string {
  const cleaned = normalizePath((raw || "").trim().replace(/^\/+/, ""));
  if (!cleaned || cleaned.includes("..")) {
    throw new Error("Invalid vault path.");
  }
  return cleaned;
}

export async function executeVaultTool(
  app: App,
  settings: LlmSettings,
  index: VaultIndex,
  call: ToolCall,
  signal: AbortSignal
): Promise<string> {
  const args = call.arguments || {};

  switch (call.name) {
    case "search_vault": {
      const query = String(args.query || "").trim();
      if (!query) return "Error: query is empty.";
      const folder = typeof args.folder === "string" ? args.folder : undefined;
      const tag = typeof args.tag === "string" ? args.tag : undefined;
      const res = await index.search(query, settings, signal, () => {}, { folder, tag, topK: 6 });
      return res || "No matching notes found.";
    }

    case "read_note": {
      const path = sanitizeVaultPath(String(args.path || ""));
      let file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        file = app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/i, ""), "");
      }
      if (!(file instanceof TFile)) return `Error: File not found: ${path}`;
      if (!/^(md|txt)$/i.test(file.extension)) return `Error: Only markdown/text files can be read directly.`;
      const text = await app.vault.cachedRead(file);
      const maxChars = Math.min(30000, Math.max(500, Number(args.maxChars) || 12000));
      return text.length > maxChars
        ? `${text.slice(0, maxChars)}\n\n...(truncated, total ${text.length} chars)`
        : text;
    }

    case "get_linked_notes": {
      const path = sanitizeVaultPath(String(args.path || ""));
      const resolved = app.metadataCache.resolvedLinks;
      const outgoing = Object.keys(resolved[path] || {});
      const incoming: string[] = [];
      for (const [src, targets] of Object.entries(resolved)) {
        if (targets && targets[path]) incoming.push(src);
      }
      return JSON.stringify({ path, outgoing, incoming }, null, 2);
    }

    case "list_folder": {
      const folderPath = normalizePath(String(args.folder || "").trim());
      const abstract = folderPath ? app.vault.getAbstractFileByPath(folderPath) : app.vault.getRoot();
      if (!(abstract instanceof TFolder)) return `Error: Folder not found: ${folderPath}`;
      const entries = abstract.children.slice(0, 120).map((child) => ({
        path: child.path,
        type: child instanceof TFolder ? "folder" : "file",
      }));
      return JSON.stringify(entries, null, 2);
    }

    case "search_zotero": {
      const query = String(args.query || "").trim();
      if (!query) return "Error: query is empty.";
      try {
        const items = await searchZoteroItems(query, 8);
        if (!items.length) return "No matching Zotero items found.";
        const top = items.slice(0, 3);
        const blocks: string[] = [];
        for (const item of top) {
          const children = await fetchZoteroItemChildren(item.key);
          blocks.push(formatZoteroContext(item, children));
        }
        return blocks.join("\n\n===\n\n");
      } catch (e: unknown) {
        return `Zotero error: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    case "propose_note_edit": {
      const path = sanitizeVaultPath(String(args.path || ""));
      const newContent = String(args.newContent ?? "");
      const summary = String(args.summary || "");
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return `Error: File not found: ${path}`;
      const oldContent = await app.vault.read(file);
      const approved = await diffApprovalDialog(
        app,
        t("toolApproveEditTitle", { path: file.path }),
        summary,
        oldContent,
        newContent
      );
      if (!approved) return "User rejected the proposed edit.";
      await app.vault.modify(file, newContent);
      return `Successfully updated ${file.path}.`;
    }

    case "create_note": {
      let path = sanitizeVaultPath(String(args.path || ""));
      if (!path.endsWith(".md")) path += ".md";
      const content = String(args.content ?? "");
      if (await app.vault.adapter.exists(path)) {
        return `Error: File already exists: ${path}. Use propose_note_edit instead.`;
      }
      const approved = await diffApprovalDialog(
        app,
        t("toolApproveCreateTitle", { path }),
        "",
        "",
        content
      );
      if (!approved) return "User rejected creating the note.";
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (dir && !(await app.vault.adapter.exists(dir))) {
        await app.vault.createFolder(dir);
      }
      const created = await app.vault.create(path, content);
      await app.workspace.getLeaf(true).openFile(created);
      return `Created note: ${created.path}`;
    }

    case "update_properties": {
      const path = sanitizeVaultPath(String(args.path || ""));
      const props = args.properties as Record<string, unknown> | undefined;
      if (!props || typeof props !== "object") return "Error: properties must be an object.";
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return `Error: File not found: ${path}`;
      const currentFm = app.metadataCache.getFileCache(file)?.frontmatter || {};
      const cleanedCurrent = { ...currentFm };
      delete (cleanedCurrent as any).position;
      const merged = { ...cleanedCurrent, ...props };
      const approved = await diffApprovalDialog(
        app,
        t("toolApprovePropsTitle", { path: file.path }),
        "YAML Frontmatter",
        JSON.stringify(cleanedCurrent, null, 2),
        JSON.stringify(merged, null, 2)
      );
      if (!approved) return "User rejected updating properties.";
      await app.fileManager.processFrontMatter(file, (fm) => {
        for (const [k, v] of Object.entries(props)) {
          fm[k] = v;
        }
      });
      return `Updated YAML properties on ${file.path}.`;
    }

    default:
      return `Unknown tool: ${call.name}`;
  }
}

export async function runToolAgentLoop(
  app: App,
  settings: LlmSettings,
  index: VaultIndex,
  model: ModelConfig,
  messages: Message[],
  attachments: Attachment[],
  signal: AbortSignal,
  opts: CallLlmOptions,
  update: (u: StreamUpdate) => void
): Promise<LlmResult> {
  const url = model.apiUrl.trim();
  const isAnthropic = url.includes("api.anthropic.com");
  const isGemini = url.includes("generativelanguage.googleapis.com");
  const isOfficialOpenAI = isOfficialOpenAiApiUrl(url);

  if (isAnthropic) {
    return runAnthropicToolLoop(app, settings, index, model, messages, attachments, signal, opts, update);
  }
  if (isGemini) {
    return runGeminiToolLoop(app, settings, index, model, messages, attachments, signal, opts, update);
  }
  return runOpenAiToolLoop(
    app,
    settings,
    index,
    model,
    messages,
    attachments,
    isOfficialOpenAI,
    signal,
    opts,
    update
  );
}

async function runOpenAiToolLoop(
  app: App,
  settings: LlmSettings,
  index: VaultIndex,
  model: ModelConfig,
  messages: Message[],
  attachments: Attachment[],
  isOfficialOpenAI: boolean,
  signal: AbortSignal,
  opts: CallLlmOptions,
  update: (u: StreamUpdate) => void
): Promise<LlmResult> {
  let finalUrl = model.apiUrl.trim();
  if (!finalUrl.endsWith("/chat/completions")) {
    finalUrl = finalUrl.replace(/\/$/, "") + "/chat/completions";
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(model.apiKey ? { Authorization: `Bearer ${model.apiKey}` } : {}),
  };
  const allowedAtt = isOfficialOpenAI ? attachments : attachments.filter(isImageAttachment);
  const conversation: any[] = buildOpenAiChatMessages(messages, allowedAtt, isOfficialOpenAI);
  const toolsPayload = VAULT_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));

  const thoughts: string[] = [];

  for (let step = 0; step < 6; step++) {
    if (signal.aborted) throw new Error(t("stopped"));

    const payload: Record<string, unknown> = {
      model: model.name,
      messages: conversation,
      tools: toolsPayload,
      tool_choice: "auto",
    };
    if (opts.maxTokens) payload.max_tokens = opts.maxTokens;
    if (typeof opts.temperature === "number") payload.temperature = opts.temperature;

    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      throw: true,
    });

    const msg = response.json?.choices?.[0]?.message;
    if (!msg) throw new Error("Invalid tool response from API");
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content) {
      thoughts.push(msg.reasoning_content);
    }

    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (toolCalls.length === 0) {
      return {
        text: msg.content || "",
        thinking: thoughts.join("\n\n") || undefined,
      };
    }

    conversation.push(msg);

    for (const tc of toolCalls) {
      if (signal.aborted) throw new Error(t("stopped"));
      const fnName = tc?.function?.name || "";
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc?.function?.arguments || "{}");
      } catch {
        parsedArgs = {};
      }
      update({ text: "", thinking: thoughts.join("\n\n") || undefined, status: t("toolRunning", { name: fnName }) });
      const output = await executeVaultTool(
        app,
        settings,
        index,
        { id: tc.id || fnName, name: fnName, arguments: parsedArgs },
        signal
      );
      conversation.push({
        role: "tool",
        tool_call_id: tc.id,
        content: output,
      });
    }
  }

  throw new Error("Tool loop exceeded maximum steps.");
}

async function runAnthropicToolLoop(
  app: App,
  settings: LlmSettings,
  index: VaultIndex,
  model: ModelConfig,
  messages: Message[],
  attachments: Attachment[],
  signal: AbortSignal,
  opts: CallLlmOptions,
  update: (u: StreamUpdate) => void
): Promise<LlmResult> {
  let finalUrl = model.apiUrl.trim();
  if (!finalUrl.endsWith("/v1/messages")) {
    finalUrl = finalUrl.replace(/\/$/, "") + "/v1/messages";
  }
  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const conversation: any[] = buildAnthropicMessages(messages, attachments);
  const toolsPayload = VAULT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));

  const thoughts: string[] = [];

  for (let step = 0; step < 6; step++) {
    if (signal.aborted) throw new Error(t("stopped"));

    const payload: Record<string, unknown> = {
      model: model.name,
      messages: conversation,
      max_tokens: opts.maxTokens ?? 4096,
      tools: toolsPayload,
      ...(systemText ? { system: systemText } : {}),
    };

    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": model.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(payload),
      throw: true,
    });

    const blocks: any[] = Array.isArray(response.json?.content) ? response.json.content : [];
    for (const b of blocks) {
      if (b.type === "thinking" && typeof b.thinking === "string") thoughts.push(b.thinking);
    }

    const toolUses = blocks.filter((b) => b.type === "tool_use");
    if (toolUses.length === 0) {
      const text = blocks
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("");
      return { text, thinking: thoughts.join("\n\n") || undefined };
    }

    conversation.push({ role: "assistant", content: blocks });
    const toolResults: any[] = [];
    for (const tu of toolUses) {
      if (signal.aborted) throw new Error(t("stopped"));
      update({ text: "", thinking: thoughts.join("\n\n") || undefined, status: t("toolRunning", { name: tu.name }) });
      const output = await executeVaultTool(
        app,
        settings,
        index,
        { id: tu.id, name: tu.name, arguments: tu.input || {} },
        signal
      );
      toolResults.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: output,
      });
    }
    conversation.push({ role: "user", content: toolResults });
  }

  throw new Error("Tool loop exceeded maximum steps.");
}

async function runGeminiToolLoop(
  app: App,
  settings: LlmSettings,
  index: VaultIndex,
  model: ModelConfig,
  messages: Message[],
  attachments: Attachment[],
  signal: AbortSignal,
  opts: CallLlmOptions,
  update: (u: StreamUpdate) => void
): Promise<LlmResult> {
  let finalUrl = model.apiUrl.trim().replace(/\/$/, "");
  if (!finalUrl.includes("/models/")) {
    finalUrl += `/v1beta/models/${encodeURIComponent(model.name)}:generateContent`;
  }
  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const contents: any[] = buildGeminiContents(messages, attachments);
  const toolsPayload = [
    {
      functionDeclarations: VAULT_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    },
  ];

  const thoughts: string[] = [];

  for (let step = 0; step < 6; step++) {
    if (signal.aborted) throw new Error(t("stopped"));

    const payload: Record<string, unknown> = {
      contents,
      tools: toolsPayload,
      generationConfig: {
        temperature: opts.temperature ?? 0.7,
        maxOutputTokens: opts.maxTokens ?? 4096,
      },
      ...(systemText ? { system_instruction: { parts: [{ text: systemText }] } } : {}),
    };

    const response = await requestUrl({
      url: finalUrl,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": model.apiKey,
      },
      body: JSON.stringify(payload),
      throw: true,
    });

    const modelContent = response.json?.candidates?.[0]?.content;
    const parts: any[] = Array.isArray(modelContent?.parts) ? modelContent.parts : [];
    const fnCalls = parts.filter((p) => p.functionCall);

    for (const p of parts) {
      if (p.thought && typeof p.text === "string") thoughts.push(p.text);
    }

    if (fnCalls.length === 0) {
      const text = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
      return { text, thinking: thoughts.join("\n\n") || undefined };
    }

    contents.push(modelContent);
    const responseParts: any[] = [];
    for (const fc of fnCalls) {
      if (signal.aborted) throw new Error(t("stopped"));
      const fnName = fc.functionCall.name;
      update({ text: "", thinking: thoughts.join("\n\n") || undefined, status: t("toolRunning", { name: fnName }) });
      const output = await executeVaultTool(
        app,
        settings,
        index,
        { id: fnName, name: fnName, arguments: fc.functionCall.args || {} },
        signal
      );
      responseParts.push({
        functionResponse: {
          name: fnName,
          response: { result: output },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  throw new Error("Tool loop exceeded maximum steps.");
}
