import { App, Menu, normalizePath, Notice, TFile } from "obsidian";
import type LlmPlugin from "../main";
import { DEFAULT_SETTINGS, LlmSettings } from "../settings";
import { generate } from "../api/generate";
import { confirmDialog, diffApprovalDialog, FuzzyPicker } from "../utils/modals";
import { t } from "../utils/i18n";

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim() || "Note";
}

function formatDateParts(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return { date, time };
}

export async function getAvailableNotePath(app: App, basePath: string): Promise<string> {
  const normalized = normalizePath(basePath);
  if (!(await app.vault.adapter.exists(normalized))) return normalized;
  const baseWithoutExt = normalized.replace(/\.md$/i, "");
  let counter = 2;
  while (await app.vault.adapter.exists(`${baseWithoutExt} ${counter}.md`)) {
    counter += 1;
  }
  return `${baseWithoutExt} ${counter}.md`;
}

export async function ensureFolderExists(app: App, folder: string): Promise<void> {
  const clean = normalizePath(folder.trim().replace(/^\/+|\/+$/g, ""));
  if (!clean) return;
  if (!(await app.vault.adapter.exists(clean))) {
    await app.vault.createFolder(clean);
  }
}

export async function createNewNote(
  app: App,
  settings: LlmSettings,
  content: string,
  customTitle?: string
): Promise<TFile | null> {
  try {
    const folder = (settings.newNoteFolder || "").trim().replace(/^\/+|\/+$/g, "");
    if (folder) await ensureFolderExists(app, folder);

    const { date, time } = formatDateParts();
    const rawName = customTitle
      ? sanitizeFileName(customTitle)
      : sanitizeFileName(
          (settings.newNoteNameTemplate || DEFAULT_SETTINGS.newNoteNameTemplate)
            .replace(/\$\{date\}/g, date)
            .replace(/\$\{time\}/g, time)
            .replace(/\$\{title\}/g, "Note")
        );

    const target = folder ? `${folder}/${rawName}.md` : `${rawName}.md`;
    const available = await getAvailableNotePath(app, target);
    const file = await app.vault.create(available, content);
    await app.workspace.getLeaf(true).openFile(file);
    new Notice(t("createdNote", { name: file.path }));
    return file;
  } catch (e: unknown) {
    new Notice(`Could not create note: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export function buildPdfNotePath(settings: LlmSettings, pdfFile: TFile): string {
  const folder = (settings.pdfNoteFolder || "inbox").trim().replace(/^\/+|\/+$/g, "");
  const baseName = sanitizeFileName(pdfFile.basename) || "PDF Note";
  return folder ? `${folder}/${baseName}.md` : `${baseName}.md`;
}

export async function createAssociatedNoteForPdf(
  app: App,
  settings: LlmSettings,
  pdfFile: TFile,
  content: string,
  label: string
): Promise<TFile> {
  const folder = (settings.pdfNoteFolder || "inbox").trim().replace(/^\/+|\/+$/g, "");
  if (folder) await ensureFolderExists(app, folder);

  const sourceLink = `"[[${pdfFile.path}]]"`;
  const notePath = await getAvailableNotePath(app, buildPdfNotePath(settings, pdfFile));
  const createdAt = new Date().toISOString();
  const pdfName = pdfFile.basename;
  const template = settings.pdfNoteTemplate || DEFAULT_SETTINGS.pdfNoteTemplate;

  const noteContent = template
    .replace(/\$\{sourceLink\}/g, sourceLink)
    .replace(/\$\{createdAt\}/g, createdAt)
    .replace(/\$\{pdfName\}/g, pdfName)
    .replace(/\$\{label\}/g, label)
    .replace(/\$\{content\}/g, content);

  const note = await app.vault.create(notePath, noteContent);
  await app.workspace.getLeaf(true).openFile(note);
  return note;
}

export function resolveTargetCandidates(
  app: App,
  settings: LlmSettings,
  currentHistoryPath: string | null,
  attachedFiles: TFile[]
): { activeFile: TFile | null; candidates: TFile[] } {
  const candidates: TFile[] = [];
  let activeFile: TFile | null = null;

  const abst = currentHistoryPath ? app.vault.getAbstractFileByPath(currentHistoryPath) : null;
  if (abst instanceof TFile) activeFile = abst;
  if (!activeFile && attachedFiles.length > 0) activeFile = attachedFiles[0] || null;

  if (activeFile instanceof TFile) {
    if (activeFile.extension === "md") {
      candidates.push(activeFile);
    } else if (activeFile.extension === "pdf") {
      const metadataCache = app.metadataCache;
      const backlinks = (metadataCache as any).getBacklinksForFile?.(activeFile);
      if (backlinks?.data) {
        for (const path of Object.keys(backlinks.data)) {
          const f = app.vault.getAbstractFileByPath(path);
          if (f instanceof TFile) candidates.push(f);
        }
      }

      const cleanPath = activeFile.path.replace(/\\/g, "/").trim();
      const cleanName = activeFile.name.trim();
      const cleanBase = activeFile.basename.trim();
      const cleanPathNoExt = cleanPath.replace(/\.[^/.]+$/, "");

      for (const mdFile of app.vault.getMarkdownFiles()) {
        const source = metadataCache.getFileCache(mdFile)?.frontmatter?.source;
        if (typeof source === "string" && source.trim()) {
          const cleanSource = (source.replace(/[\[\]"']/g, "").split("|")[0] || "")
            .trim()
            .replace(/\\/g, "/");
          if (
            cleanSource === cleanPath ||
            cleanSource === cleanName ||
            cleanSource === cleanBase ||
            cleanSource === cleanPathNoExt ||
            cleanSource === currentHistoryPath
          ) {
            candidates.push(mdFile);
          }
        }
      }

      const defaultPath = buildPdfNotePath(settings, activeFile);
      const defFile = app.vault.getAbstractFileByPath(defaultPath);
      if (defFile instanceof TFile) candidates.push(defFile);
    }
  }

  const seen = new Set<string>();
  const unique: TFile[] = [];
  for (const f of candidates) {
    const key = f.path.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(f);
    }
  }
  return { activeFile, candidates: unique };
}

async function pickMarkdownTarget(
  app: App,
  settings: LlmSettings,
  currentHistoryPath: string | null,
  attachedFiles: TFile[],
  allowCreatePdfNote: boolean,
  contentForNewPdfNote?: string,
  label?: string
): Promise<TFile | null> {
  const { activeFile, candidates } = resolveTargetCandidates(
    app,
    settings,
    currentHistoryPath,
    attachedFiles
  );

  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length > 1) {
    return await new Promise<TFile | null>((resolve) => {
      new FuzzyPicker(
        app,
        candidates,
        (f) => f.path,
        (f) => resolve(f),
        "Choose a note",
        () => resolve(null)
      ).open();
    });
  }

  if (allowCreatePdfNote && activeFile instanceof TFile && activeFile.extension === "pdf") {
    const ok = await confirmDialog(
      app,
      `No associated note found for "${activeFile.name}". Create a new note in ${settings.pdfNoteFolder || "inbox"}?`
    );
    if (ok && contentForNewPdfNote !== undefined) {
      const created = await createAssociatedNoteForPdf(
        app,
        settings,
        activeFile,
        contentForNewPdfNote,
        label || "Response"
      );
      new Notice(t("createdNote", { name: created.path }));
      return null; // Already created with content
    }
    return null;
  }

  new Notice(t("noActiveFileToSave"));
  return null;
}

export async function appendToAssociatedNote(
  app: App,
  settings: LlmSettings,
  content: string,
  label: string,
  currentHistoryPath: string | null,
  attachedFiles: TFile[]
): Promise<void> {
  const target = await pickMarkdownTarget(
    app,
    settings,
    currentHistoryPath,
    attachedFiles,
    true,
    content,
    label
  );
  if (!target) return;
  const oldContent = await app.vault.read(target);
  const newContent = `${oldContent}\n\n--- LLM ${label} ---\n${content}\n`;
  await app.vault.modify(target, newContent);
  new Notice(t("appendedTo", { name: target.name }));
}

export async function insertUnderSelectedHeading(
  app: App,
  settings: LlmSettings,
  content: string,
  currentHistoryPath: string | null,
  attachedFiles: TFile[]
): Promise<void> {
  const target = await pickMarkdownTarget(
    app,
    settings,
    currentHistoryPath,
    attachedFiles,
    false
  );
  if (!target) return;

  const headings = app.metadataCache.getFileCache(target)?.headings || [];
  if (headings.length === 0) {
    await appendToAssociatedNote(app, settings, content, "Response", target.path, [target]);
    return;
  }

  new FuzzyPicker(
    app,
    headings,
    (h) => `${"#".repeat(h.level)} ${h.heading}`,
    async (chosen) => {
      const raw = await app.vault.read(target);
      const lines = raw.split("\n");
      const chosenIdx = headings.indexOf(chosen);
      // Find end line of this heading section (before next heading of same or higher level)
      let insertLine = lines.length;
      for (let i = chosenIdx + 1; i < headings.length; i++) {
        const next = headings[i]!;
        if (next.level <= chosen.level) {
          insertLine = next.position.start.line;
          break;
        }
      }
      lines.splice(insertLine, 0, "", content, "");
      await app.vault.modify(target, lines.join("\n"));
      new Notice(t("insertedUnderHeading", { name: target.name, heading: chosen.heading }));
    },
    "Select target heading"
  ).open();
}

export async function extractAndWriteFrontmatter(
  app: App,
  plugin: LlmPlugin,
  content: string,
  currentHistoryPath: string | null,
  attachedFiles: TFile[]
): Promise<void> {
  const target = await pickMarkdownTarget(
    app,
    plugin.settings,
    currentHistoryPath,
    attachedFiles,
    false
  );
  if (!target) return;

  new Notice(t("generating"));
  const controller = new AbortController();
  try {
    const modelName = plugin.settings.writing || plugin.settings.model;
    const { result } = await generate({
      app,
      settings: plugin.settings,
      name: modelName,
      messages: [
        {
          role: "system",
          content:
            "Extract concise Obsidian YAML frontmatter metadata as pure valid JSON (no markdown fences). Allowed keys: summary (1-2 sentence string), Category (short string), aliases (string array, up to 3), tags (string array without # prefix, 2-5 concise tags).",
        },
        {
          role: "user",
          content: `Note title: ${target.basename}\n\nContent:\n${content.slice(0, 8000)}`,
        },
      ],
      files: [],
      stop: controller.signal,
      update: () => {},
    });

    const jsonMatch = result.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("Model did not return valid JSON.");
    const extracted = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

    const currentFm = { ...(app.metadataCache.getFileCache(target)?.frontmatter || {}) };
    delete (currentFm as any).position;

    // Merge tags cleanly instead of clobbering existing tags
    const existingTags = Array.isArray(currentFm.tags)
      ? currentFm.tags.map(String)
      : typeof currentFm.tags === "string"
        ? [currentFm.tags]
        : [];
    const newTags = Array.isArray(extracted.tags)
      ? extracted.tags.map((x) => String(x).replace(/^#/, "").trim()).filter(Boolean)
      : [];
    if (newTags.length) {
      extracted.tags = [...new Set([...existingTags, ...newTags])];
    }

    const merged = { ...currentFm, ...extracted };
    const approved = await diffApprovalDialog(
      app,
      t("toolApprovePropsTitle", { path: target.path }),
      "YAML Frontmatter (Obsidian Bases)",
      JSON.stringify(currentFm, null, 2),
      JSON.stringify(merged, null, 2)
    );
    if (!approved) return;

    await app.fileManager.processFrontMatter(target, (fm) => {
      for (const [k, v] of Object.entries(extracted)) {
        fm[k] = v;
      }
    });
    new Notice(t("updatedProps", { name: target.name }));
  } catch (e: unknown) {
    new Notice(`Failed to extract properties: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function showSmartSaveMenu(
  app: App,
  plugin: LlmPlugin,
  event: MouseEvent,
  content: string,
  label: string,
  currentHistoryPath: string | null,
  attachedFiles: TFile[]
) {
  const menu = new Menu();
  menu.addItem((item) =>
    item.setTitle(t("saveToEnd")).onClick(() => {
      void appendToAssociatedNote(
        app,
        plugin.settings,
        content,
        label,
        currentHistoryPath,
        attachedFiles
      );
    })
  );
  menu.addItem((item) =>
    item.setTitle(t("saveUnderHeading")).onClick(() => {
      void insertUnderSelectedHeading(
        app,
        plugin.settings,
        content,
        currentHistoryPath,
        attachedFiles
      );
    })
  );
  menu.addItem((item) =>
    item.setTitle(t("saveExtractProps")).onClick(() => {
      void extractAndWriteFrontmatter(
        app,
        plugin,
        content,
        currentHistoryPath,
        attachedFiles
      );
    })
  );
  menu.addItem((item) =>
    item.setTitle(t("saveCreateNew")).onClick(() => {
      void createNewNote(app, plugin.settings, content);
    })
  );
  menu.showAtMouseEvent(event);
}
