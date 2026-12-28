import { App, Platform, requestUrl, TFile } from "obsidian";
import type { LlmSettings } from "../settings";

export interface SearchOptions {
  folder?: string;
  tag?: string;
  topK?: number;
}

export interface SearchHit {
  path: string;
  heading: string;
  excerpt: string;
  score: number;
}

interface IndexedChunk {
  heading: string;
  start: number;
  length: number;
  tf: Record<string, number>;
  tokenCount: number;
  vector?: number[];
}

interface IndexedFile {
  stamp: string;
  tags: string[];
  chunks: IndexedChunk[];
}

interface PersistedIndex {
  version: number;
  embedKey: string;
  files: Record<string, IndexedFile>;
}

const INDEX_VERSION = 2;

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const part of text.toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fff]+/g) || []) {
    if (/^[\u4e00-\u9fff]/.test(part) && part.length > 1) {
      for (let i = 1; i < part.length; i++) {
        tokens.push(part.slice(i - 1, i + 1));
      }
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

function buildTf(tokens: string[]): Record<string, number> {
  const tf: Record<string, number> = {};
  for (const tok of tokens) {
    tf[tok] = (tf[tok] || 0) + 1;
  }
  return tf;
}

function normalizeVector(vec: number[]): number[] {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] || 0;
    norm += v * v;
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

function dot(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += (a[i] || 0) * (b[i] || 0);
  }
  return sum;
}

interface RawChunk {
  heading: string;
  start: number;
  text: string;
}

function splitMarkdownByHeadings(text: string, title: string): RawChunk[] {
  const lines = text.split("\n");
  const stack: { level: number; text: string }[] = [];
  const sections: { heading: string; start: number; body: string }[] = [];

  let offset = 0;
  let currentHeading = title;
  let currentStart = 0;
  let buffer: string[] = [];

  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body) {
      sections.push({ heading: currentHeading, start: currentStart, body });
    }
    buffer = [];
  };

  for (const line of lines) {
    const m = line.match(/^(#{1,4})\s+(.+)$/);
    if (m) {
      flush();
      const level = m[1]!.length;
      const headingText = m[2]!.trim();
      while (stack.length && stack[stack.length - 1]!.level >= level) {
        stack.pop();
      }
      stack.push({ level, text: headingText });
      currentHeading = [title, ...stack.map((s) => s.text)].join(" > ");
      currentStart = offset;
      buffer.push(line);
    } else {
      buffer.push(line);
    }
    offset += line.length + 1;
  }
  flush();

  const chunks: RawChunk[] = [];
  const maxChunkLen = 1000;
  const step = 850;
  for (const sec of sections) {
    if (sec.body.length <= maxChunkLen) {
      chunks.push({ heading: sec.heading, start: sec.start, text: sec.body });
    } else {
      for (let i = 0; i < sec.body.length; i += step) {
        chunks.push({
          heading: sec.heading,
          start: sec.start + i,
          text: sec.body.slice(i, i + maxChunkLen),
        });
      }
    }
  }
  return chunks.slice(0, 80);
}

function getEmbedSignature(settings: LlmSettings): string {
  const model = (settings.embedding || "").trim();
  if (!model) return "lexical";
  return `${settings.embeddingProvider || "ollama"}::${settings.embeddingApiUrl || ""}::${model}`;
}

async function computeEmbeddings(settings: LlmSettings, inputs: string[]): Promise<number[][]> {
  const model = (settings.embedding || "").trim();
  if (!model || inputs.length === 0) return [];

  if (settings.embeddingProvider === "api") {
    const rawUrl = (settings.embeddingApiUrl || "https://api.openai.com/v1/embeddings").trim();
    const apiKey = (settings.embeddingApiKey || "").trim();
    const url = new URL(rawUrl);

    if (url.hostname.includes("generativelanguage.googleapis.com")) {
      const endpoint = `${url.origin}/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`;
      const response = await requestUrl({
        url: endpoint,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          requests: inputs.map((text) => ({
            model: `models/${model}`,
            content: { parts: [{ text }] },
          })),
        }),
      });
      const embeddings: { values?: number[] }[] = response.json?.embeddings || [];
      if (embeddings.length !== inputs.length) {
        throw new Error("Gemini embedding response count mismatch.");
      }
      return embeddings.map((e) => normalizeVector(e.values || []));
    }

    let endpoint = rawUrl.replace(/\/$/, "");
    if (!endpoint.endsWith("/embeddings")) {
      endpoint += "/embeddings";
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await requestUrl({
      url: endpoint,
      method: "POST",
      headers,
      body: JSON.stringify({ model, input: inputs }),
    });
    const rows: { embedding?: number[] }[] = response.json?.data || [];
    if (rows.length !== inputs.length) {
      throw new Error("Embedding API response count mismatch.");
    }
    return rows.map((r) => normalizeVector(r.embedding || []));
  }

  // Local Ollama
  if (!Platform.isDesktop) {
    throw new Error("Local Ollama embeddings are only available on desktop.");
  }
  const response = await requestUrl({
    url: "http://127.0.0.1:11434/api/embed",
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ model, input: inputs }),
  });
  const vectors: number[][] = response.json?.embeddings || [];
  if (vectors.length !== inputs.length) {
    throw new Error("Check local Ollama embedding model.");
  }
  return vectors.map((v) => normalizeVector(v));
}

function getFileTags(app: App, file: TFile): string[] {
  const cache = app.metadataCache.getFileCache(file);
  const tags = new Set<string>();
  if (cache?.tags) {
    for (const t of cache.tags) tags.add(t.tag.toLowerCase());
  }
  const fmTags = cache?.frontmatter?.tags;
  if (Array.isArray(fmTags)) {
    for (const t of fmTags) {
      if (typeof t === "string") {
        tags.add(t.startsWith("#") ? t.toLowerCase() : `#${t.toLowerCase()}`);
      }
    }
  } else if (typeof fmTags === "string") {
    for (const part of fmTags.split(/[,\s]+/)) {
      if (part.trim()) {
        tags.add(part.startsWith("#") ? part.toLowerCase() : `#${part.toLowerCase()}`);
      }
    }
  }
  return [...tags];
}

export class VaultIndex {
  private cache = new Map<string, IndexedFile>();
  private embedKey = "";
  private loaded = false;
  private persistTimer: number | null = null;

  constructor(private app: App, private indexPath: string) {}

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (await this.app.vault.adapter.exists(this.indexPath)) {
        const raw = await this.app.vault.adapter.read(this.indexPath);
        const parsed = JSON.parse(raw) as PersistedIndex;
        if (parsed?.version === INDEX_VERSION && parsed.files) {
          this.embedKey = parsed.embedKey || "";
          this.cache = new Map(Object.entries(parsed.files));
        }
      }
    } catch (e) {
      console.error("Failed to load vault index:", e);
    }
  }

  private schedulePersist() {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
    }
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      void this.persist();
    }, 800);
  }

  async persist() {
    try {
      const payload: PersistedIndex = {
        version: INDEX_VERSION,
        embedKey: this.embedKey,
        files: Object.fromEntries(this.cache.entries()),
      };
      await this.app.vault.adapter.write(this.indexPath, JSON.stringify(payload));
    } catch (e) {
      console.error("Failed to persist vault index:", e);
    }
  }

  invalidate(path: string) {
    if (this.cache.delete(path)) {
      this.schedulePersist();
    }
  }

  rename(oldPath: string, newPath: string) {
    const entry = this.cache.get(oldPath);
    if (entry) {
      this.cache.delete(oldPath);
      this.cache.set(newPath, entry);
      this.schedulePersist();
    }
  }

  async clear() {
    this.cache.clear();
    this.embedKey = "";
    try {
      if (await this.app.vault.adapter.exists(this.indexPath)) {
        await this.app.vault.adapter.remove(this.indexPath);
      }
    } catch {
      // Ignore removal error
    }
  }

  async searchHits(
    query: string,
    settings: LlmSettings,
    signal: AbortSignal,
    progress: (status: string) => void = () => {},
    options: SearchOptions = {}
  ): Promise<SearchHit[]> {
    await this.load();

    const sig = getEmbedSignature(settings);
    if (this.embedKey && this.embedKey !== sig) {
      this.cache.clear();
    }
    this.embedKey = sig;

    const folderFilter = (options.folder || "").trim().replace(/^\/+|\/+$/g, "");
    const rawTag = (options.tag || "").trim().toLowerCase();
    const tagFilter = rawTag ? (rawTag.startsWith("#") ? rawTag : `#${rawTag}`) : "";
    const topK = options.topK || 6;

    const allFiles = this.app.vault.getMarkdownFiles();
    const existingPaths = new Set(allFiles.map((f) => f.path));
    for (const cachedPath of this.cache.keys()) {
      if (!existingPaths.has(cachedPath)) this.cache.delete(cachedPath);
    }

    const files = allFiles.filter((file) => {
      if (folderFilter && !(file.path === folderFilter || file.path.startsWith(folderFilter + "/"))) {
        return false;
      }
      if (tagFilter) {
        const tags = getFileTags(this.app, file);
        if (!tags.some((t) => t === tagFilter || t.startsWith(tagFilter + "/"))) {
          return false;
        }
      }
      return true;
    });

    if (files.length === 0) return [];

    const queryTokens = [...new Set(tokenize(query))];
    const useVector = Boolean((settings.embedding || "").trim());
    const queryVec = useVector ? (await computeEmbeddings(settings, [query]))[0] : undefined;

    let dirty = false;
    let processed = 0;

    for (const file of files) {
      if (signal.aborted) return [];
      if (processed++ % 15 === 0) {
        progress(`索引 ${processed}/${files.length}`);
        await new Promise((r) => window.setTimeout(r, 0));
      }

      const stamp = `${file.stat.mtime}/${file.stat.size}/${sig}`;
      const existing = this.cache.get(file.path);
      if (existing && existing.stamp === stamp) continue;

      const rawText = await this.app.vault.cachedRead(file);
      const text = rawText.replace(/\r\n/g, "\n");
      const rawChunks = splitMarkdownByHeadings(text, file.basename);
      const indexedChunks: IndexedChunk[] = [];

      for (let i = 0; i < rawChunks.length; i += 8) {
        if (signal.aborted) return [];
        const batch = rawChunks.slice(i, i + 8);
        const vectors = useVector
          ? await computeEmbeddings(
              settings,
              batch.map((b) => `${b.heading}\n${b.text}`)
            )
          : [];
        batch.forEach((b, idx) => {
          const toks = tokenize(`${b.heading}\n${b.text}`);
          indexedChunks.push({
            heading: b.heading,
            start: b.start,
            length: b.text.length,
            tf: buildTf(toks),
            tokenCount: toks.length || 1,
            vector: vectors[idx],
          });
        });
      }

      this.cache.set(file.path, {
        stamp,
        tags: getFileTags(this.app, file),
        chunks: indexedChunks,
      });
      dirty = true;
    }

    if (dirty) {
      this.schedulePersist();
    }

    // Compute corpus stats for BM25
    const docFreq: Record<string, number> = {};
    let totalChunks = 0;
    let totalLen = 0;
    for (const file of files) {
      const entry = this.cache.get(file.path);
      if (!entry) continue;
      for (const ch of entry.chunks) {
        totalChunks++;
        totalLen += ch.tokenCount;
        for (const qt of queryTokens) {
          if (ch.tf[qt]) docFreq[qt] = (docFreq[qt] || 0) + 1;
        }
      }
    }
    const avgDl = totalLen / Math.max(1, totalChunks);

    interface ScoredCandidate {
      file: TFile;
      chunk: IndexedChunk;
      bm25: number;
      cosine: number;
    }

    const candidates: ScoredCandidate[] = [];
    const k1 = 1.5;
    const b = 0.75;

    for (const file of files) {
      const entry = this.cache.get(file.path);
      if (!entry) continue;
      for (const chunk of entry.chunks) {
        let bm25 = 0;
        for (const qt of queryTokens) {
          const f = chunk.tf[qt] || 0;
          if (!f) continue;
          const df = docFreq[qt] || 0;
          const idf = Math.log(1 + (totalChunks - df + 0.5) / (df + 0.5));
          bm25 += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * chunk.tokenCount) / avgDl)));
        }
        const cosine =
          queryVec && chunk.vector && chunk.vector.length === queryVec.length
            ? dot(queryVec, chunk.vector)
            : 0;
        if (bm25 > 0 || cosine > 0.2) {
          candidates.push({ file, chunk, bm25, cosine });
        }
      }
    }

    if (candidates.length === 0) return [];

    // Reciprocal Rank Fusion (RRF) between BM25 and Cosine rankings
    const bm25Order = [...candidates].sort((a, b) => b.bm25 - a.bm25);
    const vecOrder = useVector ? [...candidates].sort((a, b) => b.cosine - a.cosine) : [];
    const rrfScores = new Map<ScoredCandidate, number>();
    const rrfK = 60;

    bm25Order.forEach((cand, rank) => {
      if (cand.bm25 > 0) {
        rrfScores.set(cand, (rrfScores.get(cand) || 0) + 1 / (rrfK + rank + 1));
      }
    });
    vecOrder.forEach((cand, rank) => {
      if (cand.cosine > 0.2) {
        rrfScores.set(cand, (rrfScores.get(cand) || 0) + 1.2 / (rrfK + rank + 1));
      }
    });

    const ranked = [...rrfScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK * 2);

    // Deduplicate to at most 2 chunks per file
    const perFile = new Map<string, number>();
    const hits: SearchHit[] = [];

    for (const [cand, score] of ranked) {
      const count = perFile.get(cand.file.path) || 0;
      if (count >= 2) continue;
      perFile.set(cand.file.path, count + 1);

      const content = (await this.app.vault.cachedRead(cand.file)).replace(/\r\n/g, "\n");
      const excerpt = content
        .slice(cand.chunk.start, cand.chunk.start + Math.max(cand.chunk.length, 900))
        .trim();
      hits.push({
        path: cand.file.path,
        heading: cand.chunk.heading,
        excerpt,
        score,
      });
      if (hits.length >= topK) break;
    }

    return hits;
  }

  async search(
    query: string,
    settings: LlmSettings,
    signal: AbortSignal,
    progress: (status: string) => void = () => {},
    options: SearchOptions = {}
  ): Promise<string> {
    const hits = await this.searchHits(query, settings, signal, progress, options);
    return hits
      .map((h) => `[[${h.path}]] (${h.heading})\n${h.excerpt}`)
      .join("\n\n---\n\n");
  }
}
