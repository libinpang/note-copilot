import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import LlmPlugin from "../main";
import { listModels } from "../api/models";
import { resolveModel } from "../api/generate";
import { testModelConnection, getApiUrlRiskWarning } from "../api/llm";
import { testCodexAuthState } from "../api/codex";
import { ModelConfig, ModelPreset, ProviderConfig } from "../types";
import { syncProvidersAndModels } from "../settings";
import { renderChatAndRagTab, renderPromptsTab, renderWritingTab } from "./options";
import { confirmDialog, FuzzyPicker } from "../utils/modals";
import { t } from "../utils/i18n";

const MODEL_PRESETS: ModelPreset[] = [
  { provider: "OpenAI", apiUrl: "https://api.openai.com/v1/chat/completions", authMode: "api_key" },
  { provider: "Codex", apiUrl: "https://chatgpt.com/backend-api/codex/responses", authMode: "codex_auth" },
  { provider: "Anthropic", apiUrl: "https://api.anthropic.com/v1/messages", authMode: "api_key" },
  { provider: "Google Gemini", apiUrl: "https://generativelanguage.googleapis.com", authMode: "api_key" },
  { provider: "DeepSeek", apiUrl: "https://api.deepseek.com/v1/chat/completions", authMode: "api_key" },
  { provider: "OpenRouter", apiUrl: "https://openrouter.ai/api/v1/chat/completions", authMode: "api_key" },
  { provider: "Groq", apiUrl: "https://api.groq.com/openai/v1/chat/completions", authMode: "api_key" },
  { provider: "Moonshot", apiUrl: "https://api.moonshot.cn/v1/chat/completions", authMode: "api_key" },
  { provider: "SiliconFlow", apiUrl: "https://api.siliconflow.cn/v1/chat/completions", authMode: "api_key" },
  { provider: "Ollama", apiUrl: "http://localhost:11434/v1/chat/completions", authMode: "api_key" },
];

type SettingsTabId = "models" | "chat" | "writing" | "prompts";

export class LlmSettingTab extends PluginSettingTab {
  plugin: LlmPlugin;
  saveTimer: number | null = null;
  selectedPresetIndex = 0;
  activeTab: SettingsTabId = "models";

  constructor(app: App, plugin: LlmPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("nc-settings-root");
    syncProvidersAndModels(this.plugin.settings);

    // Header + Clean Segmented Tab Bar
    const header = containerEl.createDiv({ cls: "nc-settings-header" });
    header.createEl("h2", { text: t("settingsTitle"), cls: "nc-settings-title" });

    const tabBar = containerEl.createDiv({ cls: "nc-settings-tabs" });
    const tabs: { id: SettingsTabId; label: string }[] = [
      { id: "models", label: t("tabModels") },
      { id: "chat", label: t("tabChatRag") },
      { id: "writing", label: t("tabWriting") },
      { id: "prompts", label: t("tabPrompts") },
    ];

    for (const tab of tabs) {
      const btn = tabBar.createEl("button", {
        text: tab.label,
        cls: `nc-settings-tab ${this.activeTab === tab.id ? "is-active" : ""}`,
      });
      btn.onclick = () => {
        if (this.activeTab === tab.id) return;
        this.activeTab = tab.id;
        this.display();
      };
    }

    const body = containerEl.createDiv({ cls: "nc-settings-body" });

    if (this.activeTab === "models") {
      this.renderModelsTab(body);
    } else if (this.activeTab === "chat") {
      renderChatAndRagTab(body, this.plugin, () => this.scheduleSave(), () => this.display());
    } else if (this.activeTab === "writing") {
      renderWritingTab(body, this.plugin, () => this.scheduleSave(), () => this.display());
    } else {
      renderPromptsTab(body, this.plugin, () => this.scheduleSave(), () => this.display());
    }
  }

  private renderModelsTab(containerEl: HTMLElement) {
    new Setting(containerEl)
      .setName("Add provider from preset")
      .setDesc("Configure credentials once per provider, then add or fetch multiple models under it.")
      .addDropdown((dropdown) => {
        MODEL_PRESETS.forEach((preset, index) => {
          dropdown.addOption(String(index), preset.provider);
        });
        dropdown.setValue(String(this.selectedPresetIndex));
        dropdown.onChange((value) => {
          this.selectedPresetIndex = Number(value);
        });
      })
      .addButton((btn) =>
        btn
          .setButtonText("Add Provider")
          .setCta()
          .onClick(async () => {
            const preset = MODEL_PRESETS[this.selectedPresetIndex];
            if (!preset) return;
            const id = `prov-${Date.now().toString(36)}`;
            const provider: ProviderConfig = {
              id,
              name: preset.provider,
              apiUrl: preset.apiUrl,
              apiKey: "",
              authMode: preset.authMode,
            };
            this.plugin.settings.providers.push(provider);
            this.plugin.settings.models.push({
              providerId: id,
              name: "",
              apiUrl: provider.apiUrl,
              apiKey: "",
              authMode: provider.authMode,
            });
            await this.plugin.saveSettings();
            this.display();
          })
      );

    for (const provider of this.plugin.settings.providers) {
      this.renderProviderCard(containerEl, provider);
    }
  }

  private renderProviderCard(containerEl: HTMLElement, provider: ProviderConfig) {
    const providerModels = this.plugin.settings.models.filter((m) => m.providerId === provider.id);
    const card = containerEl.createDiv({ cls: "model-config-box nc-provider-card" });

    const header = new Setting(card)
      .setName(`${provider.name} (${providerModels.filter((m) => m.name).length})`)
      .setDesc(provider.apiUrl)
      .setHeading();

    header.addButton((btn) =>
      btn.setButtonText(provider.collapsed ? "Expand" : "Collapse").onClick(async () => {
        provider.collapsed = !provider.collapsed;
        await this.plugin.saveSettings();
        this.display();
      })
    );

    header.addButton((btn) =>
      btn
        .setButtonText("Remove")
        .setWarning()
        .setDisabled(this.plugin.settings.providers.length <= 1)
        .onClick(async () => {
          if (this.plugin.settings.providers.length <= 1) return;
          const ok = await confirmDialog(
            this.app,
            `Remove provider "${provider.name}" and its ${providerModels.length} model(s)?`
          );
          if (!ok) return;
          this.plugin.settings.providers = this.plugin.settings.providers.filter(
            (p) => p.id !== provider.id
          );
          const removedNames = new Set(providerModels.map((m) => m.name));
          this.plugin.settings.models = this.plugin.settings.models.filter(
            (m) => m.providerId !== provider.id
          );
          for (const key of ["writing", "translation", "research", "fallback"] as const) {
            if (removedNames.has(this.plugin.settings[key])) this.plugin.settings[key] = "";
          }
          if (removedNames.has(this.plugin.settings.model)) {
            this.plugin.settings.model =
              this.plugin.settings.models.find((m) => m.name)?.name || "";
          }
          await this.plugin.saveSettings();
          this.display();
        })
    );

    if (provider.collapsed) return;

    new Setting(card).setName("Provider name").addText((inp) =>
      inp.setValue(provider.name).onChange((v) => {
        provider.name = v.trim() || "Provider";
        this.scheduleSave();
      })
    );

    new Setting(card)
      .setName("Auth Mode")
      .setDesc(
        provider.authMode === "codex_auth" && !Platform.isDesktop
          ? `Codex Auth ${t("desktopOnlyHint")}`
          : "API Key for standard providers, or Codex Auth for local ~/.codex/auth.json."
      )
      .addDropdown((dropdown) => {
        dropdown.addOption("api_key", "API Key");
        dropdown.addOption(
          "codex_auth",
          `Codex Auth ${Platform.isDesktop ? "" : t("desktopOnlyHint")}`
        );
        dropdown.setValue(provider.authMode);
        dropdown.onChange(async (value) => {
          provider.authMode = value === "codex_auth" ? "codex_auth" : "api_key";
          if (
            provider.authMode === "codex_auth" &&
            (!provider.apiUrl.trim() || provider.apiUrl.includes("/chat/completions"))
          ) {
            provider.apiUrl = "https://chatgpt.com/backend-api/codex/responses";
          }
          syncProvidersAndModels(this.plugin.settings);
          await this.plugin.saveSettings();
          this.display();
        });
      });

    new Setting(card).setName("API URL").addText((text) =>
      text
        .setPlaceholder("https://api.example.com/v1/chat/completions")
        .setValue(provider.apiUrl)
        .onChange((value) => {
          provider.apiUrl = value.trim();
          const warning = getApiUrlRiskWarning(value);
          if (warning) {
            new Notice(
              "Warning: custom API URL may expose your note content and API key to an untrusted service.",
              6000
            );
          }
          syncProvidersAndModels(this.plugin.settings);
          this.scheduleSave();
        })
    );

    new Setting(card)
      .setName("API Key")
      .setDesc(
        provider.authMode === "codex_auth"
          ? "Not needed in Codex Auth mode."
          : "Shared automatically by all models under this provider."
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.setDisabled(provider.authMode === "codex_auth");
        text.setValue(provider.apiKey).onChange((value) => {
          provider.apiKey = value;
          syncProvidersAndModels(this.plugin.settings);
          this.scheduleSave();
        });
      });

    const modelsWrap = card.createDiv({ cls: "nc-provider-models" });
    for (const m of providerModels) {
      this.renderModelRow(modelsWrap, provider, m);
    }

    const addRow = new Setting(card).setName("Models");
    addRow.addButton((btn) =>
      btn.setButtonText("+ Add model").onClick(async () => {
        this.plugin.settings.models.push({
          providerId: provider.id,
          name: "",
          apiUrl: provider.apiUrl,
          apiKey: provider.apiKey,
          authMode: provider.authMode,
        });
        await this.plugin.saveSettings();
        this.display();
      })
    );

    if (provider.authMode === "api_key") {
      addRow.addButton((btn) =>
        btn.setButtonText("Fetch & add model").onClick(async () => {
          const warning = getApiUrlRiskWarning(provider.apiUrl);
          if (
            warning &&
            !(await confirmDialog(this.app, `${warning}\nFetch models from this endpoint?`))
          ) {
            return;
          }
          btn.setDisabled(true).setButtonText("Fetching…");
          try {
            const ids = await listModels({
              name: "",
              apiUrl: provider.apiUrl,
              apiKey: provider.apiKey,
              authMode: provider.authMode,
            });
            new FuzzyPicker(
              this.app,
              ids,
              (id) => id,
              async (id) => {
                if (this.plugin.settings.models.some((other) => other.name === id)) {
                  new Notice("This model ID is already configured.");
                  return;
                }
                const emptySlot = providerModels.find((x) => !x.name);
                if (emptySlot) {
                  emptySlot.name = id;
                } else {
                  this.plugin.settings.models.push({
                    providerId: provider.id,
                    name: id,
                    apiUrl: provider.apiUrl,
                    apiKey: provider.apiKey,
                    authMode: provider.authMode,
                  });
                }
                if (!this.plugin.settings.model) this.plugin.settings.model = id;
                await this.plugin.saveSettings();
                this.display();
              },
              "Search for a chat model"
            ).open();
          } catch (error) {
            new Notice(error instanceof Error ? error.message : "Could not fetch models.");
          } finally {
            btn.setDisabled(false).setButtonText("Fetch & add model");
          }
        })
      );
    }
  }

  private renderModelRow(container: HTMLElement, provider: ProviderConfig, m: ModelConfig) {
    const row = container.createDiv({ cls: "nc-model-subcard" });

    const setModelName = (id: string) => {
      const settings = this.plugin.settings;
      if (settings.model === m.name || !settings.model) settings.model = id;
      if (m.name) {
        for (const key of ["writing", "translation", "research", "fallback"] as const) {
          if (settings[key] === m.name) settings[key] = id;
        }
      }
      m.name = id;
      this.scheduleSave();
    };

    new Setting(row)
      .setName("Model ID")
      .addText((text) => {
        text.setPlaceholder("e.g. gpt-4.1 / claude-sonnet-4-5");
        text.setValue(m.name);
        text.inputEl.onchange = () => {
          const id = text.getValue().trim();
          if (id && this.plugin.settings.models.some((x) => x !== m && x.name === id)) {
            text.setValue(m.name);
            new Notice("Use a unique model ID.");
            return;
          }
          setModelName(id);
          this.display();
        };
      })
      .addButton((btn) =>
        btn.setButtonText("Test").onClick(async () => {
          const modelName = m.name.trim();
          if (!modelName) {
            new Notice("Enter a model ID before testing.");
            return;
          }
          const warning = getApiUrlRiskWarning(provider.apiUrl);
          if (
            warning &&
            !(await confirmDialog(this.app, `${warning}\nTest this endpoint anyway?`))
          ) {
            return;
          }
          btn.setDisabled(true).setButtonText("Testing…");
          try {
            if (provider.authMode === "codex_auth") {
              const authRes = await testCodexAuthState();
              new Notice(`Codex auth OK (${authRes.tokenSource}).`, 4000);
            }
            const resolved = resolveModel(this.plugin.settings, modelName);
            const result = await testModelConnection({
              apiUrl: resolved.apiUrl,
              apiKey: resolved.apiKey,
              model: modelName,
              authMode: resolved.authMode,
            });
            new Notice(`Model test OK for ${modelName}: ${result.preview}`, 8000);
          } catch (error: unknown) {
            new Notice(
              `Model test failed for ${modelName}: ${error instanceof Error ? error.message : String(error)}`,
              10000
            );
          } finally {
            btn.setDisabled(false).setButtonText("Test");
          }
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText(m.favorite ? "★" : "☆")
          .setTooltip("Pin to top of model selector")
          .onClick(async () => {
            m.favorite = !m.favorite;
            await this.plugin.saveSettings();
            this.display();
          })
      )
      .addButton((btn) =>
        btn
          .setButtonText("×")
          .setWarning()
          .setDisabled(this.plugin.settings.models.length <= 1)
          .onClick(async () => {
            const idx = this.plugin.settings.models.indexOf(m);
            if (idx >= 0) this.plugin.settings.models.splice(idx, 1);
            for (const key of ["writing", "translation", "research", "fallback"] as const) {
              if (this.plugin.settings[key] === m.name) this.plugin.settings[key] = "";
            }
            if (this.plugin.settings.model === m.name) {
              this.plugin.settings.model =
                this.plugin.settings.models.find((x) => x.name)?.name || "";
            }
            await this.plugin.saveSettings();
            this.display();
          })
      );

    const meta = new Setting(row).setName("Capabilities & max tokens");
    for (const tag of ["PDF", "Vision", "Reasoning"]) {
      meta.addButton((b) =>
        b
          .setButtonText((m.capabilities?.includes(tag) ? "✓ " : "") + tag)
          .onClick(async () => {
            const set = new Set(m.capabilities || []);
            if (!set.delete(tag)) set.add(tag);
            m.capabilities = [...set];
            await this.plugin.saveSettings();
            this.display();
          })
      );
    }
    meta.addText((inp) => {
      inp.inputEl.style.width = "88px";
      inp
        .setPlaceholder("Max tok")
        .setValue(m.maxTokens ? String(m.maxTokens) : "")
        .onChange((val) => {
          const n = Number(val.trim());
          m.maxTokens = n > 0 ? Math.min(65536, Math.floor(n)) : undefined;
          this.scheduleSave();
        });
    });
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => {
      void this.plugin.saveSettings();
      this.saveTimer = null;
    }, 250);
  }
}
