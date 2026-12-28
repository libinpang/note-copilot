> 说明：这个插件是 vibe coded 的。

中文 | [English](README.md)

# Note Copilot

一个与 Obsidian 原生主题无缝融合的侧边栏 AI 助手，深度集成笔记问答、多模态理解、PDF 精读、行内 Diff 改稿、持久化知识库检索、Zotero 文献库与可控 Agent 工具流。

## 项目简介

`Note Copilot` 的目标不是做一个孤立的聊天窗口，而是把大模型能力直接嵌入 Obsidian 写作与科研工作流，并自动适配你的浅色、深色或自定义主题。

它适合：

- 围绕当前笔记、PDF、图片、双链笔记或整个知识库进行问答与整理
- 在编辑器内划词触发可视化 Diff 改稿与多轮微调
- 将回复精准写回光标处、指定标题下，或自动提取 YAML 属性对接 Obsidian Bases
- 结合本地持久化混合检索（BM25 + Embedding）与 Zotero 笔记/批注开展学术阅读
- 通过可控的 Vault 工具调用让模型自动查库、顺双链阅读并提议经审批的修改
- 按服务商分组管理多个模型，同时支持 API Key 与本地 `Codex Auth`

## 功能特性

### 对话、模型与推理体验
- **主题原生 UI**：采用 Obsidian 语义设计令牌与 CSS 容器查询，自动贴合当前主题配色与侧边栏宽度；内置中英文切换（`Auto` / `中文` / `English`）。
- **流式 Markdown 与思考过程折叠**：流式输出时节流渲染 Markdown，原生支持折叠展示推理模型的思考过程（DeepSeek `reasoning_content`、Anthropic `thinking`、Gemini `thought` 及 Codex 推理摘要）。
- **细粒度生成参数**：支持配置全局与单模型 `maxTokens`、`temperature`、`reasoningEffort`、超时时间、自动重试与备用回退模型。
- **可视化任务自动路由**：针对翻译、写作、PDF/研究问题自动路由至对应模型，发送前在输入框上方明确提示并支持一键切回当前模型。
- **角色预设与快捷指令**：内置 4 套角色（通用助手、论文精读、学术润色、知识卡片）且支持自定义；空白对话页提供 2×2 快捷启动卡片，输入 `/` 可带描述检索全部内置与自定义指令。
- **消息级操作**：支持编辑早期提问并重发、重新生成最后一条回复、删除单条消息、点击/悬停预览 `[[双链]]` 与 `[[paper.pdf#page=N]]`，以及 `/compact` 一键压缩长对话上下文。

### 上下文、PDF 与多模态输入
- **多源上下文附加**：自动附带当前文件，输入 `@` 引用 Markdown / TXT / PDF / 图片，或在附件菜单一键加入双链关联笔记、Frontmatter `source` 来源、编辑器选区及整个文件夹。
- **智能 PDF 策略**：支持 `auto` / `native` / `text` 三种模式，原生 PDF 模式避免重复提取文本导致双重 Token 消耗；支持自动识别 Obsidian PDF 阅读器的**当前页**，或点击 PDF 标签自定义页码范围（如 `1-10, 15`）。
- **视觉与图片理解**：支持在输入框直接**粘贴截图**、**拖拽图片**，并可在设置中开启自动附带笔记内嵌图片（`![[image.png]]`）。

### 持久化混合检索（RAG）与 Zotero 深度集成
- **持久化知识库检索**：按 Markdown 标题语义分块并持久化缓存至 `vault-index.json`，监听笔记 `modify` / `delete` / `rename` 增量更新；结合 BM25 与归一化余弦相似度（RRF 融合排序），支持按文件夹与标签过滤。
- **多服务商 Embedding**：不填模型即可零开销使用纯 BM25 检索，也支持本机 Ollama（`127.0.0.1:11434`）或远程 OpenAI / SiliconFlow / Gemini Embedding API。
- **Zotero 本地文献库（桌面端）**：通过本地 Zotero API（`127.0.0.1:23119`）检索文献，支持同步拉取条目的 **Zotero 笔记与 PDF 高亮批注**，一键引用到对话上下文或生成兼容 Obsidian Bases 的结构化文献笔记。

### 可控的 Vault Agent 工具调用
在输入框底部点击 **Tools** 按钮开启后，支持工具调用的模型（OpenAI-compatible、Anthropic、Gemini）可自主执行：
- **只读工具（自动执行）**：`search_vault`、`read_note`、`get_linked_notes`、`list_folder`、`search_zotero`
- **写入工具（强制审批）**：`propose_note_edit`、`create_note`、`update_properties`——任何修改或新建笔记前都会弹出可视化 Diff 审批窗口，经你批准后才落盘。

### 行内 Diff 改稿与结构化写回
- **编辑器行内改稿**：选中文本后可通过悬浮工具条（可在设置中关闭）、编辑器右键菜单或命令面板触发润色、扩写、翻译、纠错、解释、总结或自定义指令；支持携带上下 ±5 行语境、**Diff 对比 / 纯文本预览**切换以及弹窗内多轮追问微调。
- **智能保存菜单**：
  - 插入到编辑器光标位置
  - 追加到当前笔记或关联 PDF 笔记末尾
  - 插入到目标笔记的**指定标题（`## ...`）下**
  - 自动提取并审批写入 YAML Frontmatter 属性（`summary`、`Category`、`aliases`、`tags`，适配 Obsidian Bases）
  - 按自定义目录与文件名模板另存为新笔记（PDF 无关联笔记时按自定义目录和模板新建）

### 分片聊天历史与跨库全局搜索
- 自动将旧版 `llm-history.json` 无损迁移至 `history/` 按文件分片存储。
- 历史抽屉支持「当前文件 / 全部对话」双标签检索、星标收藏、快速跳转源笔记、导出为新笔记与删除会话。

## 安装方式

将插件放到：

```text
.obsidian/plugins/note-copilot
```

运行时至少需要：

- `manifest.json`
- `main.js`
- `styles.css`

本地开发可执行：

```bash
npm install
npm run build
```

## 快速开始

1. 在 Obsidian **设置 → 第三方插件** 中启用 **Note Copilot**。
2. 通过侧边栏图标或命令面板（`Open chat view`）打开聊天面板。
3. 进入 **设置 → Note Copilot → 模型与服务商**，添加服务商预设，填写 API Key（或选择 `Codex Auth`），获取或填写模型 ID 后点击 **Test** 验证。
4. 打开任意笔记、PDF 或图片开始提问，或在编辑器中选中文本体验 Diff 改稿。

## 设置页面结构

设置页分为 4 个清晰分页：
1. **模型与服务商（Models & Providers）**：可折叠的二层「服务商 → 多模型」卡片（同服务商共享 API URL、API Key 与鉴权模式），支持一键拉取模型列表、连通性测试、收藏置顶、能力标签（`PDF` / `Vision` / `Reasoning`）与单模型 `Max tokens` 覆盖。
2. **对话与检索（Chat & Search）**：界面语言、自动上下文、流式输出、任务自动路由、Agent 工具默认开关、生成参数、PDF 策略与页数上限、笔记内嵌图片、任务/备用模型映射以及知识库 RAG Embedding 配置。
3. **写作与归档（Writing & Saving）**：划词工具栏开关、上下文语境开关、新建笔记与 PDF 笔记目录/模板，以及自定义行内编辑任务列表。
4. **角色与指令（Personas & Prompts）**：默认系统提示词、自定义角色（可绑定专属模型）与快捷 Prompt 管理。

### 内置服务商预设与鉴权

内置预设包括：OpenAI、Codex、Anthropic、Google Gemini、DeepSeek、OpenRouter、Groq、Moonshot、SiliconFlow、Ollama。

#### `API Key` 模式
适用于绝大多数标准服务商与本机 Ollama（`localhost` / `127.0.0.1` 无需填写 Key）。

#### `Codex Auth` 模式（桌面端）
复用本地 `~/.codex/auth.json` 登录凭据（支持自动刷新 Token）：
1. 在终端执行 `codex login`。
2. 在插件设置中添加 **Codex** 预设。
3. 填写 Codex 账户可用的模型 ID，点击 **Test** 验证。

## 本地数据文件

插件在 `.obsidian/plugins/note-copilot/` 目录下保存以下本地数据：
- `data.json`：插件全部设置
- `history/`：按文件分片的聊天历史与 `index.json`（自动从旧版 `llm-history.json` 迁移）
- `vault-index.json`：持久化本地知识库检索索引

## 已知限制

- `Codex Auth`、本机 Ollama（`127.0.0.1:11434`）与本机 Zotero API（`127.0.0.1:23119`）仅支持桌面端。
- Agent 工具调用依赖上游模型支持 Function Calling；若所选模型不支持，将自动优雅回退到普通对话。
- 流式输出基于 `fetch()`；如第三方中转站存在浏览器 CORS 限制，可在设置中关闭 **Stream responses**。
- `429` 限流与额度由上游服务商决定。

## 开发说明

主要源码结构：
- `src/main.ts`：插件生命周期、配置迁移、Vault 增量索引监听
- `src/settings.ts`、`src/types.ts`：设置定义、服务商与模型同步逻辑、核心类型
- `src/api/`：`llm.ts`、`stream.ts`、`generate.ts`、`tools.ts`、`context.ts`、`search.ts`、`zotero.ts`、`history-store.ts`、`models.ts`、`codex.ts`
- `src/ui/`：`chat-view.ts`、`context.ts`、`edit.ts`、`writeback.ts`、`history.ts`、`settings-tab.ts`、`options.ts`
- `src/utils/`：`i18n.ts`、`diff.ts`、`modals.ts`
- `styles.css`：主题原生样式与容器查询布局

构建命令：

```bash
npm run build
```

## 致谢

感谢 [`llm-for-zotero`](https://github.com/yilewang/llm-for-zotero) 及其开发者，提供了这次 vibe coding 所基于的基础模板和灵感。

## License

MIT
