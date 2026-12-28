import { Menu, Modal, Notice, Platform, setIcon, Setting, TFile, TFolder } from "obsidian";
import type { ChatView } from "./chat-view";
import type { Attachment, Shortcut } from "../types";
import { detectCurrentPdfPage, isSupportedImageExt } from "../api/context";
import {
  fetchZoteroItemChildren,
  formatZoteroContext,
  formatZoteroLiteratureNote,
  searchZoteroItems,
} from "../api/zotero";
import { createNewNote } from "./writeback";
import { confirmDialog, FuzzyPicker, promptDialog } from "../utils/modals";
import { t } from "../utils/i18n";

function getBuiltinCommands(): Shortcut[] {
  return [
    { label: t("cmdSummarize"), prompt: t("cmdSummarizePrompt") },
    { label: t("cmdTranslate"), prompt: t("cmdTranslatePrompt") },
    { label: t("cmdConnect"), prompt: t("cmdConnectPrompt") },
    { label: t("cmdTags"), prompt: t("cmdTagsPrompt") },
    { label: t("cmdOutline"), prompt: t("cmdOutlinePrompt") },
    { label: t("cmdFormat"), prompt: t("cmdFormatPrompt") },
    { label: t("cmdPaper"), prompt: t("cmdPaperPrompt") },
    { label: t("cmdCompare"), prompt: t("cmdComparePrompt") },
    { label: t("cmdCards"), prompt: t("cmdCardsPrompt") },
    { label: t("compact"), prompt: "/compact" },
  ];
}

class VaultSearchModal extends Modal {
  private stop = new AbortController();

  constructor(private view: ChatView) {
    super(view.app);
  }

  onClose() {
    this.stop.abort();
    this.contentEl.empty();
  }

  onOpen() {
    const el = this.contentEl;
    const v = this.view;
    const settings = v.plugin.settings;
    const embedModel = (settings.embedding || "").trim();

    this.setTitle(t("searchVaultTitle"));
    el.createEl("p", {
      cls: "nc-modal-p nc-modal-sub",
      text: embedModel
        ? `Hybrid BM25 + Embedding (${settings.embeddingProvider}: ${embedModel})`
        : "BM25 keyword index (configure an embedding model in settings for hybrid semantic search).",
    });

    let query = v.textarea.value.trim();
    let folder = "";
    let tag = "";

    const searchSetting = new Setting(el).setName(t("searchBtn"));
    const status = el.createDiv({ cls: "nc-search-status" });
    const results = el.createDiv({ cls: "nc-search-results" });

    let runSearch = async () => {};
    searchSetting
      .addText((inp) => {
        inp
          .setPlaceholder(t("searchPlaceholder"))
          .setValue(query)
          .onChange((val) => {
            query = val;
          });
        inp.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void runSearch();
          }
        });
      })
      .addButton((b) => {
        runSearch = async () => {
          const q = query.trim();
          if (!q) return;
          results.empty();
          status.setText(t("searching"));
          b.setDisabled(true);
          try {
            const found = await v.plugin.vaultIndex.search(
              q,
              settings,
              this.stop.signal,
              (msg) => status.setText(msg),
              { folder, tag, topK: 6 }
            );
            if (this.stop.signal.aborted) return;
            status.setText(found ? t("searchConfirmHint") : t("searchNoResults"));
            if (!found) return;
            const preview = results.createEl("textarea", { cls: "nc-excerpts" });
            preview.value = found;
            new Setting(results).addButton((btn) =>
              btn
                .setButtonText(t("addExcerpts"))
                .setCta()
                .onClick(() => {
                  if (!preview.value.trim()) return;
                  v.context.add(`RAG · ${q}`, preview.value);
                  if (!v.textarea.value.trim()) v.textarea.value = q;
                  this.close();
                })
            );
          } catch (e: unknown) {
            status.setText(e instanceof Error ? e.message : String(e));
          } finally {
            b.setDisabled(false);
          }
        };
        b.setButtonText(t("searchBtn")).setCta().onClick(() => void runSearch());
      })
      .addButton((b) =>
        b.setButtonText(t("clearIndex")).onClick(async () => {
          await v.plugin.vaultIndex.clear();
          new Notice(t("indexCleared"));
        })
      );

    new Setting(el).setName(t("folderFilter")).addText((inp) =>
      inp.setPlaceholder("e.g. Papers").onChange((val) => {
        folder = val;
      })
    );

    new Setting(el).setName(t("tagFilter")).addText((inp) =>
      inp.setPlaceholder("#paper").onChange((val) => {
        tag = val;
      })
    );
  }
}

class ZoteroSearchModal extends Modal {
  constructor(private view: ChatView) {
    super(view.app);
  }

  onClose() {
    this.contentEl.empty();
  }

  onOpen() {
    const el = this.contentEl;
    const v = this.view;
    this.setTitle(t("searchZoteroTitle"));
    if (!Platform.isDesktop) {
      el.createEl("p", { text: `Zotero API ${t("desktopOnlyHint")}`, cls: "nc-modal-p" });
      return;
    }

    let query = v.textarea.value.trim();
    let includeChildren = true;

    const status = el.createDiv({ cls: "nc-search-status" });
    const results = el.createDiv({ cls: "nc-search-results" });

    new Setting(el).setName(t("zoteroIncludeNotes")).addToggle((tog) =>
      tog.setValue(includeChildren).onChange((val) => {
        includeChildren = val;
      })
    );

    let runZoteroSearch = async () => {};
    new Setting(el)
      .setName(t("searchBtn"))
      .addText((inp) => {
        inp
          .setPlaceholder(t("searchPlaceholder"))
          .setValue(query)
          .onChange((val) => {
            query = val;
          });
        inp.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void runZoteroSearch();
          }
        });
      })
      .addButton((b) => {
        runZoteroSearch = async () => {
          const q = query.trim();
          if (!q) return;
          results.empty();
          status.setText(t("searching"));
          b.setDisabled(true);
          try {
            const items = await searchZoteroItems(q, 25);
            if (!items.length) {
              status.setText(t("zoteroNotFound"));
              return;
            }
            status.setText(`${items.length} items`);
            for (const item of items) {
              const desc = [item.authors, item.date, item.publication].filter(Boolean).join(" · ");
              new Setting(results)
                .setName(item.title)
                .setDesc(desc)
                .addButton((btn) =>
                  btn.setButtonText(t("zoteroCite")).onClick(async () => {
                    btn.setDisabled(true);
                    const children = includeChildren
                      ? await fetchZoteroItemChildren(item.key)
                      : undefined;
                    v.context.add(item.title, formatZoteroContext(item, children));
                    v.textarea.value += (v.textarea.value ? " " : "") + item.link;
                    this.close();
                  })
                )
                .addButton((btn) =>
                  btn.setButtonText(t("zoteroCreateNote")).onClick(async () => {
                    btn.setDisabled(true);
                    const children = includeChildren
                      ? await fetchZoteroItemChildren(item.key)
                      : undefined;
                    const md = formatZoteroLiteratureNote(item, children);
                    await createNewNote(v.app, v.plugin.settings, md, item.title);
                    this.close();
                  })
                );
            }
          } catch {
            status.setText(t("zoteroError"));
          } finally {
            b.setDisabled(false);
          }
        };
        b.setButtonText(t("searchBtn")).setCta().onClick(() => void runZoteroSearch());
      });
  }
}

export class Context {
  exclude = false;
  extras = new Map<string, string>();
  images: Attachment[] = [];
  pdfPageRanges = new Map<string, string>();

  constructor(private v: ChatView) {}

  reset() {
    this.exclude = false;
    this.extras.clear();
    this.images = [];
    this.pdfPageRanges.clear();
  }

  add(label: string, text: string) {
    this.extras.set(label, text);
    this.v.renderAttachments();
  }

  addImage(att: Attachment) {
    this.images.push({ ...att, kind: "image" });
    this.v.renderAttachments();
  }

  openVaultSearch() {
    new VaultSearchModal(this.v).open();
  }

  active(): TFile | null {
    const f = this.v.app.workspace.getActiveFile();
    return !this.exclude &&
      this.v.plugin.settings.autoContext &&
      f &&
      (/^(md|pdf|txt)$/i.test(f.extension) || isSupportedImageExt(f.extension))
      ? f
      : null;
  }

  draw() {
    const v = this.v;
    const chip = (icon: string, name: string, del: () => void, onClick?: () => void) => {
      const tag = v.attachmentsDiv.createDiv({ cls: "llm-attachment-tag" });
      const ic = tag.createSpan({ cls: "nc-chip-icon" });
      setIcon(ic, icon);
      const labelEl = tag.createSpan({
        text: name,
        cls: `nc-chip-text ${onClick ? "nc-chip-clickable" : ""}`.trim(),
      });
      if (onClick) labelEl.onclick = onClick;
      const rm = tag.createEl("button", {
        cls: "llm-attachment-remove",
        attr: { "aria-label": "Remove" },
      });
      setIcon(rm, "x");
      rm.onclick = (e) => {
        e.stopPropagation();
        del();
        v.renderAttachments();
      };
    };

    const activeFile = this.active();
    if (activeFile && !v.attachedFiles.includes(activeFile)) {
      const ext = activeFile.extension.toLowerCase();
      const range = this.pdfPageRanges.get(activeFile.path);
      const label =
        t("currentFileChip", { name: activeFile.name }) + (range ? ` · p.${range}` : "");
      const icon = ext === "pdf" ? "book-open" : isSupportedImageExt(ext) ? "image" : "file-text";
      chip(
        icon,
        label,
        () => {
          this.exclude = true;
          this.pdfPageRanges.delete(activeFile.path);
        },
        ext === "pdf" ? () => void this.promptPdfRange(activeFile) : undefined
      );
    }

    for (const name of this.extras.keys()) {
      chip("quote", name, () => this.extras.delete(name));
    }

    this.images.forEach((img, idx) => {
      chip("image", t("imageChip", { name: img.name }), () => {
        this.images.splice(idx, 1);
      });
    });
  }

  async promptPdfRange(pdfFile: TFile) {
    const curPage = detectCurrentPdfPage(this.v.app, pdfFile);
    const existing = this.pdfPageRanges.get(pdfFile.path) || (curPage ? String(curPage) : "");
    const value = await promptDialog(
      this.v.app,
      t("pdfPageRangeTitle"),
      t("pdfPageRangeDesc"),
      existing,
      curPage ? `${curPage} or 1-10` : "1-10, 15"
    );
    if (value === null) return;
    if (value.trim()) {
      this.pdfPageRanges.set(pdfFile.path, value.trim());
    } else {
      this.pdfPageRanges.delete(pdfFile.path);
    }
    this.v.renderAttachments();
  }

  attach(files: TFile[]) {
    for (const file of files) {
      if (!this.v.attachedFiles.includes(file)) {
        this.v.attachedFiles.push(file);
      }
    }
    this.v.renderAttachments();
  }

  pick() {
    const app = this.v.app;
    const files = app.vault
      .getFiles()
      .filter((f) => /^(md|pdf|txt)$/i.test(f.extension) || isSupportedImageExt(f.extension));
    new FuzzyPicker(app, files, (f) => f.path, (f) => this.attach([f])).open();
  }

  shortcuts() {
    const v = this.v;
    const seen = new Set<string>();
    const items: Shortcut[] = [];
    for (const s of [...getBuiltinCommands(), ...(v.plugin.settings.shortcuts || [])]) {
      const key = s.label.trim().toLowerCase();
      if (!key || !s.prompt || seen.has(key)) continue;
      seen.add(key);
      items.push(s);
    }

    new FuzzyPicker(
      v.app,
      items,
      (s) => `/${s.label}`,
      (s) => {
        if (s.prompt === "/compact") {
          void v.compactConversation();
          return;
        }
        v.textarea.value += (v.textarea.value ? "\n" : "") + s.prompt;
        v.textarea.focus();
        v.textarea.dispatchEvent(new Event("input"));
      },
      t("menuSlashCmd"),
      undefined,
      (s) => s.prompt
    ).open();
  }

  menu(event: MouseEvent) {
    const v = this.v;
    const app = v.app;
    const file = app.workspace.getActiveFile();
    const menu = new Menu();
    const item = (icon: string, title: string, action: () => void) =>
      menu.addItem((i) => i.setIcon(icon).setTitle(title).onClick(action));

    item("at-sign", t("menuCiteFile"), () => this.pick());
    item("slash", t("menuSlashCmd"), () => this.shortcuts());
    menu.addSeparator();

    if (file) {
      item("file-plus", t("menuCurrentFile"), () => this.attach([file]));
      if (file.extension.toLowerCase() === "pdf") {
        const curPage = detectCurrentPdfPage(app, file);
        if (curPage) {
          item("book-open", `${t("pdfCurrentPage")} (p.${curPage})`, () => {
            this.pdfPageRanges.set(file.path, String(curPage));
            this.attach([file]);
          });
        }
        item("sliders-horizontal", t("pdfPageRange"), () => void this.promptPdfRange(file));
      }
      item("link", t("menuRelatedNotes"), () => {
        const links = app.metadataCache.resolvedLinks;
        const related = app.vault
          .getMarkdownFiles()
          .filter((f) => links[file.path]?.[f.path] || links[f.path]?.[file.path]);
        if (!related.length) {
          new Notice(t("noRelatedNotes"));
          return;
        }
        new FuzzyPicker(app, related, (f) => f.path, (f) => this.attach([f])).open();
      });
      item("paperclip", t("menuSourceFile"), () => void v.handleAttachFile());
    }

    item("text-select", t("menuEditorSelection"), () => {
      const text = app.workspace.activeEditor?.editor?.getSelection();
      if (!text) {
        new Notice(t("selectTextFirst"));
        return;
      }
      this.exclude = true;
      this.add(t("selectionChip"), text);
    });

    item("folder", t("menuFolder"), () => {
      const folders = app.vault
        .getAllLoadedFiles()
        .filter((f): f is TFolder => f instanceof TFolder);
      new FuzzyPicker(app, folders, (f) => f.path || "/", async (folder) => {
        const files = app.vault
          .getMarkdownFiles()
          .filter((f) => folder.isRoot() || f.path.startsWith(folder.path + "/"));
        const ok = await confirmDialog(
          app,
          t("attachFolderConfirm", { folder: folder.path || "/", count: files.length })
        );
        if (ok) this.attach(files);
      }).open();
    });

    menu.addSeparator();
    item("search", t("searchVaultTitle"), () => new VaultSearchModal(v).open());
    if (Platform.isDesktop) {
      item("library", t("searchZoteroTitle"), () => new ZoteroSearchModal(v).open());
    }
    menu.addSeparator();
    item("x-circle", t("menuClearContext"), () => {
      this.reset();
      this.exclude = true;
      v.attachedFiles = [];
      v.renderAttachments();
    });

    menu.showAtMouseEvent(event);
  }
}
