import { Notice, Platform, Setting } from "obsidian";
import type LlmPlugin from "../main";
import { DEFAULT_SETTINGS } from "../settings";
import type { EmbeddingProvider, PdfContextMode, ReasoningEffort } from "../types";
import { getPersonaDisplayName, LanguageSetting, setLanguage, t } from "../utils/i18n";

export function renderChatAndRagTab(
  el: HTMLElement,
  plugin: LlmPlugin,
  scheduleSave: () => void,
  refresh: () => void
) {
  const s = plugin.settings;

  // --- General & Generation ---
  new Setting(el).setName("General & Generation").setHeading();

  new Setting(el)
    .setName("Interface language")
    .setDesc("Auto-detect from Obsidian locale, or force Chinese / English.")
    .addDropdown((d) =>
      d
        .addOption("auto", "Auto")
        .addOption("zh", "中文")
        .addOption("en", "English")
        .setValue(s.language || "auto")
        .onChange(async (value) => {
          s.language = value as LanguageSetting;
          setLanguage(s.language);
          await plugin.saveSettings();
          refresh();
        })
    );

  const toggles: readonly [
    "autoContext" | "stream" | "enableAutoRouting" | "enableAgentTools",
    string,
    string
  ][] = [
    [
      "autoContext",
      "Include current file",
      "Automatically include the active note, PDF, or image with each question.",
    ],
    [
      "stream",
      "Stream responses",
      "Stream tokens with live Markdown rendering. Turn off if a custom endpoint blocks CORS.",
    ],
    [
      "enableAutoRouting",
      "Task-based auto-routing",
      "Route translation, writing, and PDF queries to dedicated task models with a visible override banner.",
    ],
    [
      "enableAgentTools",
      "Enable Vault Agent tools by default",
      "Allow models to call read-only vault/Zotero search and approval-gated write tools.",
    ],
  ];

  for (const [key, label, desc] of toggles) {
    new Setting(el)
      .setName(label)
      .setDesc(desc)
      .addToggle((tog) =>
        tog.setValue(Boolean(s[key])).onChange(async (value) => {
          s[key] = value;
          await plugin.saveSettings();
        })
      );
  }

  new Setting(el)
    .setName("Max output tokens")
    .setDesc("Default maximum output tokens per response (up to 32768).")
    .addSlider((slider) =>
      slider
        .setLimits(512, 32768, 512)
        .setDynamicTooltip()
        .setValue(s.maxTokens || 4096)
        .onChange(async (value) => {
          s.maxTokens = value;
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Temperature")
    .setDesc("Higher values produce more creative responses; lower values are more deterministic.")
    .addSlider((slider) =>
      slider
        .setLimits(0, 2, 0.1)
        .setDynamicTooltip()
        .setValue(typeof s.temperature === "number" ? s.temperature : 0.7)
        .onChange(async (value) => {
          s.temperature = Number(value.toFixed(1));
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Reasoning effort / Thinking budget")
    .setDesc("Applies to reasoning-capable models (OpenAI o-series/GPT-5, Anthropic extended thinking, Gemini thinking).")
    .addDropdown((d) =>
      d
        .addOption("", "Default / Off")
        .addOption("low", "Low")
        .addOption("medium", "Medium")
        .addOption("high", "High")
        .setValue(s.reasoningEffort || "")
        .onChange(async (value) => {
          s.reasoningEffort = value as ReasoningEffort;
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Timeout (seconds)")
    .addSlider((slider) =>
      slider
        .setLimits(5, 600, 5)
        .setDynamicTooltip()
        .setValue(s.timeout)
        .onChange(async (value) => {
          s.timeout = value;
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Retries")
    .setDesc("Automatic retries on 429 / 5xx / timeout errors.")
    .addSlider((slider) =>
      slider
        .setLimits(0, 3, 1)
        .setDynamicTooltip()
        .setValue(s.retries)
        .onChange(async (value) => {
          s.retries = value;
          await plugin.saveSettings();
        })
    );

  // --- PDF & Multimodal ---
  new Setting(el).setName("PDF & Multimodal").setHeading();

  new Setting(el)
    .setName("PDF context strategy")
    .setDesc("Auto sends native PDF binary to OpenAI/Anthropic/Gemini without duplicating full text.")
    .addDropdown((d) =>
      d
        .addOption("auto", "Auto (Native when supported)")
        .addOption("native", "Native PDF only")
        .addOption("text", "Extract text with PDF.js only")
        .setValue(s.pdfMode || "auto")
        .onChange(async (value) => {
          s.pdfMode = value as PdfContextMode;
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Max PDF pages (text extraction)")
    .addSlider((slider) =>
      slider
        .setLimits(10, 300, 10)
        .setDynamicTooltip()
        .setValue(s.maxPdfPages || 100)
        .onChange(async (value) => {
          s.maxPdfPages = value;
          await plugin.saveSettings();
        })
    );

  new Setting(el)
    .setName("Include embedded note images")
    .setDesc("Automatically attach ![[image.png]] files from attached Markdown notes (up to 6 images).")
    .addToggle((tog) =>
      tog.setValue(Boolean(s.includeNoteImages)).onChange(async (value) => {
        s.includeNoteImages = value;
        await plugin.saveSettings();
      })
    );

  // --- Task Routing & Backup ---
  new Setting(el).setName("Task Routing & Backup").setHeading();

  for (const [key, label] of [
    ["writing", "Writing & Editing model"],
    ["translation", "Translation model"],
    ["research", "PDF & Research model"],
    ["fallback", "Backup model (confirm before switching)"],
  ] as const) {
    new Setting(el).setName(label).addDropdown((d) => {
      d.addOption("", key === "fallback" ? "Off" : "Use selected model");
      for (const m of s.models) {
        if (m.name) d.addOption(m.name, m.name);
      }
      d.setValue(s[key] || "").onChange(async (value) => {
        s[key] = value;
        await plugin.saveSettings();
      });
    });
  }

  // --- Vault Search (RAG) ---
  new Setting(el).setName("Vault Search (Persistent Hybrid RAG)").setHeading();

  new Setting(el)
    .setName("Embedding provider")
    .setDesc(
      Platform.isDesktop
        ? "Use local Ollama (127.0.0.1:11434) or any OpenAI/Gemini-compatible Embedding API."
        : "Mobile uses remote Embedding API or keyword BM25 search."
    )
    .addDropdown((d) =>
      d
        .addOption("ollama", `Local Ollama ${Platform.isDesktop ? "" : t("desktopOnlyHint")}`)
        .addOption("api", "Remote Embedding API (OpenAI / SiliconFlow / Gemini)")
        .setValue(s.embeddingProvider || "ollama")
        .onChange(async (value) => {
          s.embeddingProvider = value as EmbeddingProvider;
          await plugin.saveSettings();
          refresh();
        })
    );

  new Setting(el)
    .setName("Embedding model ID")
    .setDesc("Leave blank for pure BM25 keyword search (fast, zero API calls).")
    .addText((inp) =>
      inp
        .setPlaceholder(s.embeddingProvider === "api" ? "text-embedding-3-small" : "nomic-embed-text")
        .setValue(s.embedding || "")
        .onChange((value) => {
          s.embedding = value.trim();
          scheduleSave();
        })
    )
    .addButton((b) =>
      b.setButtonText(t("clearIndex")).onClick(async () => {
        await plugin.vaultIndex.clear();
        new Notice(t("indexCleared"));
      })
    );

  if (s.embeddingProvider === "api") {
    new Setting(el).setName("Embedding API URL").addText((inp) =>
      inp
        .setPlaceholder("https://api.openai.com/v1/embeddings")
        .setValue(s.embeddingApiUrl || "")
        .onChange((value) => {
          s.embeddingApiUrl = value.trim();
          scheduleSave();
        })
    );

    new Setting(el).setName("Embedding API Key").addText((inp) => {
      inp.inputEl.type = "password";
      inp.setValue(s.embeddingApiKey || "").onChange((value) => {
        s.embeddingApiKey = value;
        scheduleSave();
      });
    });
  }
}

export function renderWritingTab(
  el: HTMLElement,
  plugin: LlmPlugin,
  scheduleSave: () => void,
  refresh: () => void
) {
  const s = plugin.settings;

  new Setting(el).setName("Inline Editing").setHeading();

  new Setting(el)
    .setName("Show floating toolbar on text selection")
    .setDesc("Turn off if you prefer right-click context menu or command palette.")
    .addToggle((tog) =>
      tog.setValue(s.showSelectionToolbar !== false).onChange(async (value) => {
        s.showSelectionToolbar = value;
        await plugin.saveSettings();
      })
    );

  new Setting(el)
    .setName("Include surrounding paragraph context")
    .setDesc("Sends ±5 surrounding lines as read-only reference to keep tone consistent.")
    .addToggle((tog) =>
      tog.setValue(s.editWithSurroundingContext !== false).onChange(async (value) => {
        s.editWithSurroundingContext = value;
        await plugin.saveSettings();
      })
    );

  new Setting(el).setName("Note Saving & Templates").setHeading();

  new Setting(el)
    .setName("New note folder")
    .setDesc("Folder for newly created Copilot & Zotero notes (blank for vault root).")
    .addText((inp) =>
      inp
        .setPlaceholder("inbox")
        .setValue(s.newNoteFolder || "")
        .onChange((value) => {
          s.newNoteFolder = value.trim();
          scheduleSave();
        })
    );

  new Setting(el)
    .setName("New note filename template")
    .setDesc("Placeholders: ${date}, ${time}, ${title}")
    .addText((inp) =>
      inp
        .setPlaceholder("Copilot ${date} ${time}")
        .setValue(s.newNoteNameTemplate || DEFAULT_SETTINGS.newNoteNameTemplate)
        .onChange((value) => {
          s.newNoteNameTemplate = value.trim() || DEFAULT_SETTINGS.newNoteNameTemplate;
          scheduleSave();
        })
    );

  new Setting(el)
    .setName("PDF note folder")
    .addText((inp) =>
      inp
        .setPlaceholder("inbox")
        .setValue(s.pdfNoteFolder || "inbox")
        .onChange((value) => {
          s.pdfNoteFolder = value.trim() || "inbox";
          scheduleSave();
        })
    );

  new Setting(el)
    .setName("PDF note template")
    .setDesc("Placeholders: ${sourceLink}, ${createdAt}, ${pdfName}, ${label}, ${content}")
    .addTextArea((text) => {
      text.inputEl.style.width = "100%";
      text.inputEl.rows = 7;
      text.setValue(s.pdfNoteTemplate || DEFAULT_SETTINGS.pdfNoteTemplate).onChange((value) => {
        s.pdfNoteTemplate = value.trim() || DEFAULT_SETTINGS.pdfNoteTemplate;
        scheduleSave();
      });
    });

  // Inline edit tasks
  new Setting(el).setName("Inline Edit Tasks").setHeading();
  (s.editTasks || []).forEach((task, idx) => {
    const box = el.createDiv({ cls: "model-config-box" });
    new Setting(box)
      .setName(`Task ${idx + 1}`)
      .addText((inp) =>
        inp.setValue(task.label).onChange((val) => {
          task.label = val.trim() || `Task ${idx + 1}`;
          scheduleSave();
        })
      )
      .addButton((b) =>
        b
          .setButtonText("Remove")
          .setWarning()
          .setDisabled(s.editTasks.length <= 1)
          .onClick(async () => {
            s.editTasks.splice(idx, 1);
            await plugin.saveSettings();
            refresh();
          })
      );
    new Setting(box).setName("Instruction").addTextArea((ta) => {
      ta.inputEl.style.width = "100%";
      ta.inputEl.rows = 2;
      ta.setPlaceholder("Leave empty to ask user for custom prompt each time.")
        .setValue(task.prompt)
        .onChange((val) => {
          task.prompt = val;
          scheduleSave();
        });
    });
  });

  new Setting(el).addButton((b) =>
    b.setButtonText("Add Inline Edit Task").onClick(async () => {
      s.editTasks.push({
        id: `custom-${Date.now().toString(36)}`,
        label: "Custom Task",
        prompt: "Rewrite the selected text clearly.",
      });
      await plugin.saveSettings();
      refresh();
    })
  );
}

export function renderPromptsTab(
  el: HTMLElement,
  plugin: LlmPlugin,
  scheduleSave: () => void,
  refresh: () => void
) {
  const s = plugin.settings;

  // --- Personas ---
  new Setting(el).setName("Personas & System Prompts").setHeading();

  new Setting(el)
    .setName("Default System Prompt")
    .setDesc("Used by the Default persona.")
    .addTextArea((text) => {
      text.inputEl.style.width = "100%";
      text.inputEl.rows = 4;
      text.setValue(s.systemPrompt || DEFAULT_SETTINGS.systemPrompt).onChange((value) => {
        s.systemPrompt = value.trim() || DEFAULT_SETTINGS.systemPrompt;
        const def = s.personas.find((p) => p.id === "default");
        if (def) def.systemPrompt = s.systemPrompt;
        scheduleSave();
      });
    });

  (s.personas || [])
    .filter((p) => p.id !== "default")
    .forEach((persona) => {
      const box = el.createDiv({ cls: "model-config-box" });
      new Setting(box)
        .setName(getPersonaDisplayName(persona.id, persona.name))
        .addText((inp) =>
          inp.setValue(persona.name).onChange((v) => {
            persona.name = v.trim() || "Persona";
            scheduleSave();
          })
        )
        .addDropdown((d) => {
          d.addOption("", "Default model");
          for (const m of s.models) {
            if (m.name) d.addOption(m.name, m.name);
          }
          d.setValue(persona.model || "").onChange(async (v) => {
            persona.model = v || undefined;
            await plugin.saveSettings();
          });
        })
        .addButton((b) =>
          b
            .setButtonText("Remove")
            .setWarning()
            .onClick(async () => {
              s.personas = s.personas.filter((x) => x.id !== persona.id);
              if (s.activePersonaId === persona.id) s.activePersonaId = "default";
              await plugin.saveSettings();
              refresh();
            })
        );
      new Setting(box).setName("System prompt").addTextArea((ta) => {
        ta.inputEl.style.width = "100%";
        ta.inputEl.rows = 3;
        ta.setValue(persona.systemPrompt).onChange((v) => {
          persona.systemPrompt = v;
          scheduleSave();
        });
      });
    });

  new Setting(el).addButton((b) =>
    b.setButtonText("Add Persona").onClick(async () => {
      s.personas.push({
        id: `persona-${Date.now().toString(36)}`,
        name: "Custom Persona",
        systemPrompt: "You are a specialized assistant inside Obsidian.",
      });
      await plugin.saveSettings();
      refresh();
    })
  );

  // --- Quick Prompts ---
  new Setting(el).setName("Quick Prompts").setHeading();
  el.createEl("p", {
    text: "Manage starter cards and quick-action chips shown in the chat panel.",
    cls: "setting-item-description",
  });

  s.shortcuts.forEach((shortcut, index) => {
    const div = el.createDiv({ cls: "model-config-box" });
    new Setting(div)
      .setName(`Quick Prompt ${index + 1}`)
      .addText((text) =>
        text
          .setPlaceholder("Button label")
          .setValue(shortcut.label)
          .onChange((value) => {
            shortcut.label = value.trim() || `Shortcut ${index + 1}`;
            scheduleSave();
          })
      )
      .addButton((btn) =>
        btn
          .setButtonText("Remove")
          .setWarning()
          .onClick(async () => {
            s.shortcuts.splice(index, 1);
            await plugin.saveSettings();
            refresh();
          })
      );

    new Setting(div).setName("Prompt").addTextArea((text) => {
      text.inputEl.style.width = "100%";
      text.inputEl.rows = 2;
      text.setValue(shortcut.prompt).onChange((value) => {
        shortcut.prompt = value.trim();
        scheduleSave();
      });
    });
  });

  new Setting(el).addButton((btn) =>
    btn
      .setButtonText("Add Quick Prompt")
      .setCta()
      .onClick(async () => {
        s.shortcuts.push({
          label: "New Prompt",
          prompt: "Write your prompt here.",
        });
        await plugin.saveSettings();
        refresh();
      })
  );
}
