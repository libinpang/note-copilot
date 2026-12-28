import { App, loadPdfJs, TFile } from "obsidian";
import type { ChatView } from "../ui/chat-view";
import type { Attachment } from "../types";

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function isSupportedImageExt(ext: string): boolean {
  return Boolean(IMAGE_MIME[ext.toLowerCase()]);
}

export function getImageMime(ext: string): string {
  return IMAGE_MIME[ext.toLowerCase()] || "image/png";
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 32768;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return window.btoa(binary);
}

export function parsePageRanges(spec: string, totalPages: number): number[] {
  const pages = new Set<number>();
  for (const part of spec.split(/[,，;；\s]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, Math.min(totalPages, Number(rangeMatch[1])));
      const end = Math.max(1, Math.min(totalPages, Number(rangeMatch[2])));
      const [lo, hi] = start <= end ? [start, end] : [end, start];
      for (let p = lo; p <= hi; p++) pages.add(p);
    } else if (/^\d+$/.test(trimmed)) {
      const p = Number(trimmed);
      if (p >= 1 && p <= totalPages) pages.add(p);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

export function detectCurrentPdfPage(app: App, pdfFile: TFile): number | null {
  try {
    const leaves = app.workspace.getLeavesOfType("pdf");
    for (const leaf of leaves) {
      const view = leaf.view as any;
      if (view?.file?.path !== pdfFile.path) continue;
      // Check Obsidian PDF viewer internal state or DOM page number input
      const pageFromViewer =
        view?.viewer?.child?.pdfViewer?.currentPageNumber ||
        view?.viewer?.pdfViewer?.currentPageNumber;
      if (typeof pageFromViewer === "number" && pageFromViewer >= 1) {
        return pageFromViewer;
      }
      const input = view?.containerEl?.querySelector(
        "input.pdf-page-input, input[type='number']"
      ) as HTMLInputElement | null;
      if (input && /^\d+$/.test(input.value.trim())) {
        return Number(input.value.trim());
      }
    }
  } catch {
    // Ignore PDF internal DOM lookup errors
  }
  return null;
}

function extractEmbeddedImagePaths(app: App, mdFile: TFile, content: string): TFile[] {
  const results: TFile[] = [];
  const seen = new Set<string>();
  const regex = /!\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]|!\[[^\]]*\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const rawTarget = (match[1] || match[2] || "").trim();
    if (!rawTarget || /^https?:\/\//i.test(rawTarget)) continue;
    const decoded = decodeURIComponent(rawTarget);
    const resolved = app.metadataCache.getFirstLinkpathDest(decoded, mdFile.path);
    if (resolved instanceof TFile && isSupportedImageExt(resolved.extension) && !seen.has(resolved.path)) {
      seen.add(resolved.path);
      results.push(resolved);
    }
  }
  return results;
}

export async function collect(
  v: ChatView,
  files: TFile[],
  signal: AbortSignal,
  nativePdfCapable: boolean
): Promise<{ text: string; attachments: Attachment[] }> {
  const settings = v.plugin.settings;
  const parts = [...v.context.extras].map(([key, text]) => `${key}\n${text}`);
  const attachments: Attachment[] = [...v.context.images];
  let size = parts.join("").length;

  const append = (s: string) => {
    size += s.length;
    if (size > 600000) throw new Error("上下文超过 60 万字符，请减少附件。");
    parts.push(s);
  };

  const totalBytes = files.reduce((n, f) => n + f.stat.size, 0);
  if (size > 600000 || totalBytes > 40 * 1024 * 1024) {
    throw new Error("附件过大，请分批发送或指定 PDF 页码范围。");
  }

  let embeddedImagesAdded = 0;

  for (const file of files) {
    if (signal.aborted) throw new Error("Stopped");
    const ext = file.extension.toLowerCase();

    if (ext === "pdf") {
      const buffer = await v.app.vault.readBinary(file);
      const customRange = v.context.pdfPageRanges.get(file.path)?.trim() || "";
      const pdfMode = settings.pdfMode || "auto";
      const maxPages = Math.max(1, Math.min(500, settings.maxPdfPages || 100));

      // Decide whether to send native PDF binary vs extract text (avoid duplicating both!)
      const shouldSendNative =
        !customRange &&
        nativePdfCapable &&
        (pdfMode === "native" || pdfMode === "auto");

      if (shouldSendNative) {
        attachments.push({
          name: file.name,
          mimeType: "application/pdf",
          data: arrayBufferToBase64(buffer),
          kind: "pdf",
        });
        // Add lightweight reference note without duplicating full PDF text
        append(`[[${file.path}]] (PDF binary attached natively; cite pages as [[${file.path}#page=N]])`);
        continue;
      }

      // Text extraction path (for custom page ranges, text mode, or non-native providers)
      const lib = await loadPdfJs();
      const pdf = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
      let found = false;
      try {
        const pagesToRead = customRange
          ? parsePageRanges(customRange, pdf.numPages)
          : Array.from({ length: Math.min(pdf.numPages, maxPages) }, (_, idx) => idx + 1);

        for (const pageNum of pagesToRead) {
          if (signal.aborted) throw new Error("Stopped");
          const page = await pdf.getPage(pageNum);
          const data = await page.getTextContent();
          const text = data.items
            .map((it: { str?: string }) => it.str || "")
            .join(" ")
            .trim();
          if (text) {
            found = true;
            append(`[[${file.path}#page=${pageNum}]]\n${text}`);
          }
        }
        if (!found) {
          if (nativePdfCapable) {
            attachments.push({
              name: file.name,
              mimeType: "application/pdf",
              data: arrayBufferToBase64(buffer),
              kind: "pdf",
            });
            append(`[[${file.path}]] (Scanned PDF attached natively)`);
          } else {
            throw new Error("无法提取 PDF 文字（可能为扫描版），请选择支持原生 PDF 的模型。");
          }
        } else if (!customRange && pdf.numPages > maxPages) {
          append(`（注：[[${file.path}]] 共 ${pdf.numPages} 页，当前仅提取前 ${maxPages} 页；可在附件菜单指定页码范围。）`);
        }
      } finally {
        await pdf.destroy();
      }
    } else if (isSupportedImageExt(ext)) {
      if (file.stat.size <= 10 * 1024 * 1024) {
        const buffer = await v.app.vault.readBinary(file);
        attachments.push({
          name: file.name,
          mimeType: getImageMime(ext),
          data: arrayBufferToBase64(buffer),
          kind: "image",
        });
        append(`![[${file.path}]] (Image attached)`);
      }
    } else if (ext === "md" || ext === "txt") {
      const mdContent = await v.app.vault.cachedRead(file);
      append(`[[${file.path}]]\n${mdContent}`);

      if (ext === "md" && settings.includeNoteImages && embeddedImagesAdded < 6) {
        const imgs = extractEmbeddedImagePaths(v.app, file, mdContent);
        for (const imgFile of imgs) {
          if (embeddedImagesAdded >= 6) break;
          if (imgFile.stat.size > 6 * 1024 * 1024) continue;
          const imgBuf = await v.app.vault.readBinary(imgFile);
          attachments.push({
            name: imgFile.name,
            mimeType: getImageMime(imgFile.extension),
            data: arrayBufferToBase64(imgBuf),
            kind: "image",
          });
          embeddedImagesAdded++;
        }
      }
    }
  }

  return { text: parts.join("\n\n"), attachments };
}
