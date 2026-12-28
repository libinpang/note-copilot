import { Platform, requestUrl } from "obsidian";

export interface ZoteroCreator {
  name?: string;
  firstName?: string;
  lastName?: string;
}

export interface ZoteroItem {
  key: string;
  title: string;
  authors: string;
  date: string;
  publication: string;
  doi: string;
  abstract: string;
  itemType: string;
  tags: string[];
  link: string;
}

export interface ZoteroChildDetails {
  notes: string[];
  annotations: { page: string; text: string; comment: string; color: string }[];
}

const ZOTERO_BASE = "http://127.0.0.1:23119/api/users/0";

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function searchZoteroItems(query: string, limit = 25): Promise<ZoteroItem[]> {
  if (!Platform.isDesktop) {
    throw new Error("Local Zotero API is only supported on desktop.");
  }
  const response = await requestUrl({
    url: `${ZOTERO_BASE}/items/top?limit=${limit}&q=${encodeURIComponent(query)}`,
    headers: { "Zotero-API-Version": "3" },
  });
  const rows = Array.isArray(response.json) ? response.json : [];
  return rows.map((item: any) => {
    const d = item.data || {};
    const creators: ZoteroCreator[] = Array.isArray(d.creators) ? d.creators : [];
    const authors = creators
      .map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.lastName || "")
      .filter(Boolean)
      .join(", ");
    const title = (d.title || item.key || "Untitled").trim();
    const tags = Array.isArray(d.tags)
      ? d.tags.map((t: { tag?: string }) => t.tag).filter(Boolean)
      : [];
    return {
      key: item.key,
      title,
      authors,
      date: d.date || "",
      publication: d.publicationTitle || d.conferenceName || d.bookTitle || "",
      doi: d.DOI || "",
      abstract: d.abstractNote || "",
      itemType: d.itemType || "",
      tags,
      link: `[${title}](zotero://select/library/items/${item.key})`,
    };
  });
}

export async function fetchZoteroItemChildren(itemKey: string): Promise<ZoteroChildDetails> {
  const result: ZoteroChildDetails = { notes: [], annotations: [] };
  if (!Platform.isDesktop) return result;

  try {
    const response = await requestUrl({
      url: `${ZOTERO_BASE}/items/${encodeURIComponent(itemKey)}/children?limit=100`,
      headers: { "Zotero-API-Version": "3" },
      throw: false,
    });
    if (response.status !== 200 || !Array.isArray(response.json)) return result;

    const attachmentKeys: string[] = [];
    for (const child of response.json) {
      const d = child?.data;
      if (!d) continue;
      if (d.itemType === "note" && typeof d.note === "string") {
        const clean = stripHtml(d.note);
        if (clean) result.notes.push(clean);
      } else if (d.itemType === "annotation") {
        result.annotations.push({
          page: d.annotationPageLabel || "",
          text: (d.annotationText || "").trim(),
          comment: (d.annotationComment || "").trim(),
          color: d.annotationColor || "",
        });
      } else if (d.itemType === "attachment" && child.key) {
        attachmentKeys.push(child.key);
      }
    }

    // Annotations in Zotero are often children of the PDF attachment item
    for (const attKey of attachmentKeys.slice(0, 3)) {
      const attRes = await requestUrl({
        url: `${ZOTERO_BASE}/items/${encodeURIComponent(attKey)}/children?limit=100`,
        headers: { "Zotero-API-Version": "3" },
        throw: false,
      });
      if (attRes.status !== 200 || !Array.isArray(attRes.json)) continue;
      for (const ann of attRes.json) {
        const d = ann?.data;
        if (d?.itemType === "annotation") {
          result.annotations.push({
            page: d.annotationPageLabel || "",
            text: (d.annotationText || "").trim(),
            comment: (d.annotationComment || "").trim(),
            color: d.annotationColor || "",
          });
        }
      }
    }
  } catch (e) {
    console.error("Failed to fetch Zotero children:", e);
  }
  return result;
}

export function formatZoteroContext(item: ZoteroItem, children?: ZoteroChildDetails): string {
  const parts: string[] = [];
  const header = [item.link, item.authors, item.date, item.publication, item.doi]
    .filter(Boolean)
    .join(" · ");
  parts.push(header);
  if (item.abstract) {
    parts.push(`Abstract:\n${item.abstract}`);
  }
  if (children?.notes.length) {
    parts.push(`Zotero Notes:\n${children.notes.join("\n---\n")}`);
  }
  if (children?.annotations.length) {
    const annLines = children.annotations
      .filter((a) => a.text || a.comment)
      .slice(0, 60)
      .map((a) => {
        const p = a.page ? `(p.${a.page}) ` : "";
        const quote = a.text ? `> ${a.text}` : "";
        const comment = a.comment ? `\n  Note: ${a.comment}` : "";
        return `${p}${quote}${comment}`;
      });
    if (annLines.length) {
      parts.push(`PDF Annotations:\n${annLines.join("\n")}`);
    }
  }
  return parts.join("\n\n");
}

export function formatZoteroLiteratureNote(
  item: ZoteroItem,
  children?: ZoteroChildDetails
): string {
  const safeYaml = (val: string) => JSON.stringify(val || "");
  const tagLines = ["literature", "zotero", ...item.tags.map((t) => t.replace(/\s+/g, "-"))]
    .filter(Boolean)
    .map((t) => `  - ${t}`)
    .join("\n");

  const lines: string[] = [
    "---",
    `title: ${safeYaml(item.title)}`,
    `authors: ${safeYaml(item.authors)}`,
    `date: ${safeYaml(item.date)}`,
    `publication: ${safeYaml(item.publication)}`,
    `doi: ${safeYaml(item.doi)}`,
    `zotero_key: ${safeYaml(item.key)}`,
    `source: ${safeYaml(`zotero://select/library/items/${item.key}`)}`,
    `base: "[[Inbox.base]]"`,
    `Category: Literature`,
    `tags:`,
    tagLines,
    "---",
    "",
    `# ${item.title}`,
    "",
    `- **Authors**: ${item.authors || "-"}`,
    `- **Date**: ${item.date || "-"}`,
    `- **Publication**: ${item.publication || "-"}`,
    `- **Zotero**: ${item.link}`,
    ...(item.doi ? [`- **DOI**: https://doi.org/${item.doi}`] : []),
    "",
  ];

  if (item.abstract) {
    lines.push("## Abstract", "", item.abstract, "");
  }
  if (children?.notes.length) {
    lines.push("## Zotero Notes", "");
    for (const note of children.notes) {
      lines.push(note, "", "---", "");
    }
  }
  if (children?.annotations.length) {
    lines.push("## PDF Highlights & Annotations", "");
    for (const ann of children.annotations) {
      if (!ann.text && !ann.comment) continue;
      const pageLabel = ann.page ? ` *(p.${ann.page})*` : "";
      if (ann.text) lines.push(`> ${ann.text}${pageLabel}`);
      if (ann.comment) lines.push(`- ${ann.comment}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}
