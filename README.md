> Note: This plugin is vibe coded.

[English](README.md) | [中文](README.zh-CN.md)

# Note Copilot

A theme-native Obsidian sidebar AI assistant integrated deeply into your note-taking, writing, PDF reading, Zotero, and knowledge management workflow.

## Introduction

`Note Copilot` embeds LLM capabilities directly inside Obsidian rather than acting as a disconnected chat window. It automatically harmonizes with your active Obsidian light/dark or custom theme and supports:

- Contextual Q&A over active notes, PDFs, images, folders, linked notes, or your entire vault
- Native PDF input with page-range control and clickable `[[paper.pdf#page=N]]` citations
- Multimodal image support (paste screenshots, drag-and-drop images, or attach embedded note images)
- Persistent hybrid Vault RAG search (BM25 + local Ollama or remote Embedding APIs)
- Local Zotero library search with notes & PDF annotations extraction
- Controlled Vault Agent tool calling (read-only search + visual Diff approval for writes)
- Inline editor AI rewriting with visual Diff preview and multi-turn refinement
- Structured write-back (insert at cursor, append under a heading, or extract YAML frontmatter for Obsidian Bases)
- Two-tier Provider → Models management with API Key and local `Codex Auth`

## Features

### Chat, Models & Reasoning
- **Theme-native sidebar UI**: Adapts to your Obsidian theme tokens and sidebar width via CSS container queries, with clean Lucide iconography and Chinese/English i18n (`Auto` / `中文` / `English`).
- **Live streaming & Thinking disclosure**: Throttled live Markdown rendering during streaming, plus collapsible Thinking blocks for reasoning models (DeepSeek `reasoning_content`, Anthropic `thinking`, Gemini `thought`, and Codex reasoning summaries).
- **Generation controls**: Configurable `maxTokens` (global + per-model override), `temperature`, `reasoningEffort`, timeout, retries, and backup fallback model.
- **Transparent task auto-routing**: Optionally routes translation, writing, and PDF/research queries to dedicated models with a pre-send banner and one-click override.
- **Personas & Quick Prompts**: Built-in personas (`Default`, `Paper Reader`, `Academic Editor`, `Knowledge Cards`) plus custom personas, 2×2 starter cards on empty chats, and `/` slash commands.
- **Message-level controls**: Edit & resend earlier prompts, regenerate latest response, delete individual turns, hover-preview/click internal `[[wikilinks]]` and PDF page links, and `/compact` long conversations.

### Context, PDF & Multimodal
- **Flexible context attachment**: Auto-include active file, `@` picker for Markdown/TXT/PDF/images, linked/backlinked notes, frontmatter `source` attachment, editor selection, or whole folders.
- **Smart PDF handling**: Configurable `auto` / `native` / `text` modes to avoid sending duplicate Base64 PDFs and extracted text. Supports detecting the **current PDF page** in Obsidian's PDF viewer and specifying custom page ranges (e.g., `1-10, 15`).
- **Vision & images**: Paste screenshots directly into the composer, drag-and-drop image files, or enable automatic attachment of embedded `![[image.png]]` files inside Markdown notes.

### Persistent Hybrid RAG & Zotero
- **Persistent Vault Search**: Heading-aware Markdown chunking stored locally in `vault-index.json` with automatic incremental updates on `modify` / `delete` / `rename`. Combines BM25 keyword scoring and normalized cosine similarity via Reciprocal Rank Fusion (RRF), with folder and tag filters.
- **Flexible Embeddings**: Works out of the box with pure BM25 (zero API calls), local Ollama (`127.0.0.1:11434`), or remote OpenAI / SiliconFlow / Gemini Embedding APIs.
- **Zotero integration (Desktop)**: Queries local Zotero API (`127.0.0.1:23119`), optionally pulls child Zotero notes and PDF highlights/annotations, and lets you cite them into chat or generate Bases-ready literature notes in one click.

### Controlled Vault Agent Tools
Toggle **Tools** in the composer footer to let supported models (OpenAI-compatible, Anthropic, Gemini) invoke local tools:
- **Read-only tools (automatic)**: `search_vault`, `read_note`, `get_linked_notes`, `list_folder`, `search_zotero`
- **Write tools (Diff approval required)**: `propose_note_edit`, `create_note`, `update_properties` — every vault modification opens a visual Diff approval modal before writing.

### Inline Diff Editing & Structured Write-Back
- **Inline editor editing**: Select text in any Markdown note to trigger the floating toolbar (can be toggled off in settings), right-click editor context menu, or command palette commands. Includes optional ±5 lines of surrounding context, a **Visual Diff / Clean Text** toggle, follow-up refinement inside the modal, and customizable edit tasks.
- **Smart Save menu**:
  - Insert at cursor
  - Append to end of current or associated PDF note
  - Insert under a chosen heading (`## ...`)
  - Extract & write YAML frontmatter properties (`summary`, `Category`, `aliases`, `tags`) with Diff approval for Obsidian Bases
  - Create a new note using configurable folders and filename templates (and configurable PDF inbox templates)

### Sharded Chat History & Global Search
- Automatically migrates legacy `llm-history.json` into sharded per-file storage under `history/`.
- History drawer supports searching **Current file** or **All vault** conversations, starring favorites, opening linked notes, exporting chats to notes, and deleting sessions.

## Installation

Place the plugin in:
```text
.obsidian/plugins/note-copilot
```

Required runtime files:
- `manifest.json`
- `main.js`
- `styles.css`

For local development:
```bash
npm install
npm run build
```

## Quick Start

1. Enable **Note Copilot** in **Settings → Community plugins**.
2. Open the chat panel via the ribbon icon or command palette (`Open chat view`).
3. Open **Settings → Note Copilot → Models & Providers**, add a provider preset, enter your API key (or select `Codex Auth`), fetch or add a model ID, and click **Test**.
4. Open a note, PDF, or image and start asking questions, or select text in the editor for inline Diff editing.

## Settings Overview

Settings are organized into four tabs:
1. **Models & Providers**: Two-tier collapsible provider cards (API URL, API Key, Auth Mode shared across models under that provider), **Fetch & add model**, **Test**, favorite pinning, capability labels (`PDF` / `Vision` / `Reasoning`), and per-model max tokens override.
2. **Chat & Search**: Interface language, auto-context, streaming, auto-routing, default Agent Tools toggle, max tokens, temperature, reasoning effort, timeout/retries, PDF strategy & page limit, embedded note images, task routing & backup model, and Vault RAG embedding settings.
3. **Writing & Saving**: Floating selection toolbar toggle, surrounding context toggle, new note & PDF note folders/templates, and customizable inline edit tasks.
4. **Personas & Prompts**: Default system prompt, custom personas (with optional bound model), and Quick Prompts.

### Supported Providers & Auth Modes

Built-in presets:
- OpenAI (`api.openai.com`)
- Codex (`chatgpt.com/backend-api/codex/responses`)
- Anthropic (`api.anthropic.com`)
- Google Gemini (`generativelanguage.googleapis.com`)
- DeepSeek
- OpenRouter
- Groq
- Moonshot
- SiliconFlow
- Ollama (`localhost:11434`)

#### `API Key`
Standard authentication for OpenAI-compatible, Anthropic, Gemini, and local Ollama endpoints (localhost endpoints do not require a key).

#### `Codex Auth` (Desktop)
Reuses local credentials from `~/.codex/auth.json` (with automatic token refresh):
1. Run `codex login` in your terminal.
2. Add the **Codex** provider preset in settings.
3. Enter a model ID available in your Codex account and click **Test**.

## Local Data Files

Stored inside `.obsidian/plugins/note-copilot/`:
- `data.json`: Plugin settings (providers, models, personas, templates, shortcuts).
- `history/`: Sharded chat history per file + `index.json` (auto-migrated from legacy `llm-history.json`).
- `vault-index.json`: Persistent local hybrid RAG index.

## Known Limitations

- `Codex Auth`, local Ollama (`127.0.0.1:11434`), and local Zotero API (`127.0.0.1:23119`) are desktop-only.
- Tool calling requires upstream model/endpoint support; unsupported endpoints automatically fall back to standard chat.
- Streaming uses `fetch()`; if a custom third-party proxy blocks browser CORS, turn off **Stream responses** in settings.
- Rate limits (`429`) and model availability depend on the upstream provider.

## Development

Key source modules:
- `src/main.ts`: Plugin lifecycle, settings migration, incremental RAG vault listeners
- `src/settings.ts` & `src/types.ts`: Settings schema, provider-model sync, shared types
- `src/api/`: `llm.ts`, `stream.ts`, `generate.ts`, `tools.ts`, `context.ts`, `search.ts`, `zotero.ts`, `history-store.ts`, `models.ts`, `codex.ts`
- `src/ui/`: `chat-view.ts`, `context.ts`, `edit.ts`, `writeback.ts`, `history.ts`, `settings-tab.ts`, `options.ts`
- `src/utils/`: `i18n.ts`, `diff.ts`, `modals.ts`
- `styles.css`: Theme-native Obsidian styling

Build command:
```bash
npm run build
```

## Credits

Special thanks to [`llm-for-zotero`](https://github.com/yilewang/llm-for-zotero) and its developers for providing the base template and inspiration for this vibe coding project.

## License

MIT
