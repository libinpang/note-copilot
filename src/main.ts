import { Plugin, TFile } from "obsidian";
import {
  DEFAULT_EDIT_TASKS,
  DEFAULT_PERSONAS,
  DEFAULT_SETTINGS,
  LlmSettings,
  syncProvidersAndModels,
} from "./settings";
import { CHAT_VIEW_TYPE, ChatView } from "./ui/chat-view";
import { LlmSettingTab } from "./ui/settings-tab";
import { registerEditing } from "./ui/edit";
import { VaultIndex } from "./api/search";
import { HistoryStore } from "./api/history-store";
import { setLanguage } from "./utils/i18n";

export default class LlmPlugin extends Plugin {
  settings!: LlmSettings;
  vaultIndex!: VaultIndex;
  historyStore!: HistoryStore;

  async onload() {
    await this.loadSettings();

    const pluginDir = this.manifest.dir || `.obsidian/plugins/${this.manifest.id}`;
    this.vaultIndex = new VaultIndex(this.app, `${pluginDir}/vault-index.json`);
    this.historyStore = new HistoryStore(this.app, pluginDir);

    // Keep persistent RAG index incrementally synced with vault edits
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && file.extension === "md") {
          this.vaultIndex.invalidate(file.path);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile && file.extension === "md") {
          this.vaultIndex.invalidate(file.path);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile && file.extension === "md") {
          this.vaultIndex.rename(oldPath, file.path);
        }
      })
    );

    registerEditing(this);

    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));

    this.addRibbonIcon("bot", "Note Copilot", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-llm-chat-view",
      name: "Open chat view",
      callback: () => {
        void this.activateView();
      },
    });

    this.addSettingTab(new LlmSettingTab(this.app, this));
  }

  async onunload() {}

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0];

    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({ type: CHAT_VIEW_TYPE, active: true });
      }
    }

    if (leaf) {
      workspace.revealLeaf(leaf);
    }
  }

  async loadSettings() {
    const raw = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, raw) as LlmSettings;

    setLanguage(this.settings.language || "auto");

    this.settings.timeout = Math.min(600, Math.max(5, Number(this.settings.timeout) || 120));
    this.settings.retries = Math.min(3, Math.max(0, Math.floor(Number(this.settings.retries) || 0)));
    this.settings.maxTokens = Math.min(65536, Math.max(256, Number(this.settings.maxTokens) || 4096));
    this.settings.temperature = Math.min(
      2,
      Math.max(0, typeof this.settings.temperature === "number" ? this.settings.temperature : 0.7)
    );
    this.settings.maxPdfPages = Math.min(500, Math.max(1, Number(this.settings.maxPdfPages) || 100));

    // Normalize shortcuts
    this.settings.shortcuts =
      Array.isArray(this.settings.shortcuts) && this.settings.shortcuts.length > 0
        ? this.settings.shortcuts.map((shortcut, index) => ({
            label: (shortcut?.label || "").trim() || `Shortcut ${index + 1}`,
            prompt: (shortcut?.prompt || "").trim() || "",
          }))
        : DEFAULT_SETTINGS.shortcuts.map((shortcut) => ({ ...shortcut }));

    // Normalize personas
    if (!Array.isArray(this.settings.personas) || this.settings.personas.length === 0) {
      this.settings.personas = DEFAULT_PERSONAS.map((p) => ({ ...p }));
    }
    if (!this.settings.personas.some((p) => p.id === "default")) {
      this.settings.personas.unshift({
        ...DEFAULT_PERSONAS[0]!,
        systemPrompt: this.settings.systemPrompt || DEFAULT_PERSONAS[0]!.systemPrompt,
      });
    }
    if (!this.settings.personas.some((p) => p.id === this.settings.activePersonaId)) {
      this.settings.activePersonaId = "default";
    }

    // Normalize inline edit tasks
    if (!Array.isArray(this.settings.editTasks) || this.settings.editTasks.length === 0) {
      this.settings.editTasks = DEFAULT_EDIT_TASKS.map((task) => ({ ...task }));
    }

    // Migrate legacy single/comma model fields if present
    if (!Array.isArray(this.settings.models) || this.settings.models.length === 0) {
      this.settings.models = [];
      if (Array.isArray(raw.addedModels) && raw.addedModels.length > 0) {
        raw.addedModels.forEach((m: string) => {
          this.settings.models.push({
            name: m,
            apiUrl: raw.apiUrl || "https://api.openai.com/v1/chat/completions",
            apiKey: raw.apiKey || "",
            authMode: "api_key",
          });
        });
      } else if (typeof raw.model === "string" && raw.model.includes(",")) {
        const names = raw.model
          .split(",")
          .map((s: string) => s.trim())
          .filter(Boolean);
        names.forEach((m: string) => {
          this.settings.models.push({
            name: m,
            apiUrl: raw.apiUrl || "https://api.openai.com/v1/chat/completions",
            apiKey: raw.apiKey || "",
            authMode: "api_key",
          });
        });
        this.settings.model = names[0] || DEFAULT_SETTINGS.model;
      } else if (typeof raw.model === "string" && raw.model.trim()) {
        this.settings.models.push({
          name: raw.model.trim(),
          apiUrl: raw.apiUrl || "https://api.openai.com/v1/chat/completions",
          apiKey: raw.apiKey || "",
          authMode: "api_key",
        });
      } else {
        this.settings.models = DEFAULT_SETTINGS.models.map((m) => ({ ...m }));
      }
    }

    // Group & sync providers <-> models (backward compatible with legacy data.json)
    if (!Array.isArray(raw.providers)) {
      this.settings.providers = [];
    }
    syncProvidersAndModels(this.settings);

    if (
      !this.settings.model ||
      !this.settings.models.find((model) => model.name === this.settings.model)
    ) {
      this.settings.model =
        this.settings.models.find((model) => model.name)?.name || DEFAULT_SETTINGS.model;
    }
  }

  async saveSettings() {
    setLanguage(this.settings.language || "auto");
    syncProvidersAndModels(this.settings);
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof ChatView) leaf.view.refreshModels();
    }
    await this.saveData(this.settings);
  }
}
