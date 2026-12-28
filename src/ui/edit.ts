import { Editor, MarkdownView, Modal, Notice, Setting, TFile } from "obsidian";
import type LlmPlugin from "../main";
import type { EditTask, Message } from "../types";
import { generate } from "../api/generate";
import { renderDiff } from "../utils/diff";
import { t } from "../utils/i18n";

class EditPreviewModal extends Modal {
  private controller?: AbortController;

  constructor(
    private plugin: LlmPlugin,
    private editor: Editor,
    private file: TFile,
    private task: EditTask
  ) {
    super(plugin.app);
  }

  onOpen() {
    const { editor, contentEl: el, task, file, plugin } = this;
    const from = editor.getCursor("from");
    const to = editor.getCursor("to");
    const original = editor.getRange(from, to);
    if (!original) {
      this.close();
      return;
    }

    this.setTitle(`${task.label} · ${file.basename}`);

    // Extract surrounding context if enabled
    let surroundingBlock = "";
    if (plugin.settings.editWithSurroundingContext) {
      const startLine = Math.max(0, from.line - 5);
      const endLine = Math.min(editor.lineCount() - 1, to.line + 5);
      const before = editor.getRange({ line: startLine, ch: 0 }, from).trim();
      const after = editor.getRange(to, { line: endLine, ch: editor.getLine(endLine).length }).trim();
      if (before || after) {
        surroundingBlock = `\n\n[Surrounding context for tone & terminology consistency only — do NOT repeat it in your output]\nBefore:\n${before || "(none)"}\nAfter:\n${after || "(none)"}`;
      }
    }

    el.createEl("h4", { text: t("originalText") });
    el.createEl("pre", { text: original, cls: "nc-preview" });

    let prompt = task.prompt || "";
    if (!prompt) {
      new Setting(el).setName("指令 / Instruction").addTextArea((ta) => {
        ta.inputEl.style.width = "100%";
        ta.inputEl.rows = 2;
        ta.onChange((v) => {
          prompt = v;
        });
      });
    }

    const headerRow = el.createDiv({ cls: "nc-preview-header" });
    headerRow.createEl("h4", { text: t("resultPreview") });

    let diffMode = true;
    const toggleBtn = headerRow.createEl("button", {
      text: t("previewView"),
      cls: "nc-small-btn",
    });

    const outputBox = el.createDiv({ cls: "nc-preview nc-diff-box" });
    let result = "";
    let refinementHistory: Message[] = [];

    const renderOutput = () => {
      if (!result) return;
      if (diffMode) {
        renderDiff(outputBox, original, result);
        toggleBtn.setText(t("previewView"));
      } else {
        outputBox.empty();
        outputBox.setText(result);
        toggleBtn.setText(t("diffView"));
      }
    };

    toggleBtn.onclick = () => {
      diffMode = !diffMode;
      renderOutput();
    };

    // Multi-turn follow-up refinement bar
    const refineRow = el.createDiv({ cls: "nc-refine-row" });
    const refineInput = refineRow.createEl("input", {
      type: "text",
      cls: "nc-refine-input",
      attr: { placeholder: t("refinePlaceholder") },
    });
    const refineBtn = refineRow.createEl("button", { text: t("refineBtn") });
    refineRow.hide();

    const applySetting = new Setting(el);
    const write = (replace: boolean) => {
      if (
        plugin.app.workspace.activeEditor?.file !== file ||
        plugin.app.workspace.activeEditor?.editor !== editor ||
        editor.getRange(from, to) !== original
      ) {
        new Notice(t("editorChanged"));
        return false;
      }
      editor.replaceRange(replace ? result : "\n" + result, replace ? from : to, to);
      return true;
    };

    applySetting
      .addButton((b) =>
        b
          .setButtonText(t("replaceOriginal"))
          .setCta()
          .onClick(() => {
            if (write(true)) this.close();
          })
      )
      .addButton((b) =>
        b.setButtonText(t("insertBelow")).onClick(() => {
          if (write(false)) this.close();
        })
      )
      .addButton((b) =>
        b.setButtonText(t("copy")).onClick(() => {
          navigator.clipboard.writeText(result);
          new Notice(t("copied"));
        })
      );
    applySetting.settingEl.hide();

    const executeMessages = async (messages: Message[]) => {
      this.controller?.abort();
      const c = (this.controller = new AbortController());
      applySetting.settingEl.hide();
      refineRow.hide();
      outputBox.empty();
      outputBox.setText(t("generating"));

      const s = plugin.settings;
      const isTranslate = /翻译|translate/i.test(task.label + " " + task.id);
      const modelName = (isTranslate ? s.translation : s.writing) || s.model;

      try {
        const answer = await generate({
          app: plugin.app,
          settings: s,
          name: modelName,
          messages,
          files: [],
          stop: c.signal,
          update: (u) => {
            if (u.text) {
              outputBox.setText(u.text);
            }
          },
        });
        if (c.signal.aborted) return;
        result = answer.result;
        refinementHistory = [...messages, { role: "assistant", content: result }];
        renderOutput();
        applySetting.settingEl.show();
        refineRow.show();
      } catch (e: unknown) {
        if (!c.signal.aborted) {
          outputBox.setText(e instanceof Error ? e.message : String(e));
        }
      }
    };

    const runInitial = () => {
      if (!prompt.trim()) return;
      const messages: Message[] = [
        {
          role: "system",
          content:
            "Output ONLY the edited text without preamble or markdown fences. Strictly preserve Obsidian [[wikilinks]], LaTeX math ($...$), and Markdown formatting.",
        },
        {
          role: "user",
          content: `${prompt}\n\n${original}${surroundingBlock}`,
        },
      ];
      void executeMessages(messages);
    };

    const runRefine = () => {
      const req = refineInput.value.trim();
      if (!req || refinementHistory.length === 0) return;
      refineInput.value = "";
      void executeMessages([...refinementHistory, { role: "user", content: req }]);
    };

    refineBtn.onclick = runRefine;
    refineInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runRefine();
      }
    });

    new Setting(el)
      .addButton((b) => b.setButtonText(t("retry")).onClick(runInitial))
      .addButton((b) =>
        b.setButtonText(t("stop")).onClick(() => {
          this.controller?.abort();
          outputBox.setText(t("stopped"));
          applySetting.settingEl.hide();
        })
      );

    if (prompt) runInitial();
  }

  onClose() {
    this.controller?.abort();
    this.contentEl.empty();
  }
}

export function registerEditing(plugin: LlmPlugin) {
  let bar: HTMLElement | undefined;
  const clear = () => {
    bar?.remove();
    bar = undefined;
  };
  plugin.register(clear);
  plugin.registerDomEvent(document, "mousedown", clear);
  plugin.registerDomEvent(document, "keydown", clear);

  // Floating selection toolbar (toggleable via settings.showSelectionToolbar)
  plugin.registerDomEvent(document, "mouseup", (e) => {
    if (!plugin.settings.showSelectionToolbar) return;
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    if (!view || !file || !view.contentEl.contains(e.target as Node) || !view.editor.somethingSelected()) {
      return;
    }
    const tasks = plugin.settings.editTasks || [];
    if (!tasks.length) return;

    bar = document.body.createDiv({ cls: "nc-edit" });
    bar.style.left = `${Math.max(8, Math.min(window.innerWidth - 420, e.clientX - 100))}px`;
    bar.style.top = `${Math.max(8, e.clientY - 54)}px`;

    for (const task of tasks) {
      const button = bar.createEl("button", { text: task.label });
      button.onmousedown = (event) => {
        event.preventDefault();
        event.stopPropagation();
        clear();
        new EditPreviewModal(plugin, view.editor, file, task).open();
      };
    }
  });

  // Right-click editor context menu (works even when floating toolbar is turned off)
  plugin.registerEvent(
    plugin.app.workspace.on("editor-menu", (menu, editor, info) => {
      if (!editor.somethingSelected() || !info.file) return;
      const tasks = plugin.settings.editTasks || [];
      if (!tasks.length) return;

      menu.addSeparator();
      for (const task of tasks) {
        menu.addItem((item) =>
          item
            .setTitle(`Note Copilot · ${task.label}`)
            .setIcon("sparkles")
            .onClick(() => {
              if (info.file) {
                new EditPreviewModal(plugin, editor, info.file, task).open();
              }
            })
        );
      }
    })
  );

  // Register stable commands for standard tasks
  const coreIds = ["polish", "expand", "translate", "correct", "explain", "summarize", "custom"];
  for (const id of coreIds) {
    const fallbackTask = plugin.settings.editTasks.find((task) => task.id === id);
    if (!fallbackTask) continue;
    plugin.addCommand({
      id: `edit-selection-${id}`,
      name: `${fallbackTask.label}选中文本`,
      editorCallback: (editor, ctx) => {
        const current = plugin.settings.editTasks.find((task) => task.id === id) || fallbackTask;
        if (editor.somethingSelected() && ctx.file) {
          new EditPreviewModal(plugin, editor, ctx.file, current).open();
        } else {
          new Notice(t("selectTextFirst"));
        }
      },
    });
  }
}
