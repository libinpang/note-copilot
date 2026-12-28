import { App } from "obsidian";
import type { ChatSession, HistoryIndexEntry } from "../types";

function hashPath(path: string): string {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export interface GlobalSessionMatch {
  path: string;
  sessionIndex: number;
  session: ChatSession;
}

export class HistoryStore {
  private dir: string;
  private indexFile: string;
  private legacyFile: string;
  private index = new Map<string, HistoryIndexEntry>();
  private cache = new Map<string, ChatSession[]>();
  private initialized = false;

  constructor(private app: App, pluginDir: string) {
    this.dir = `${pluginDir}/history`;
    this.indexFile = `${this.dir}/index.json`;
    this.legacyFile = `${pluginDir}/llm-history.json`;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const adapter = this.app.vault.adapter;
    try {
      if (!(await adapter.exists(this.dir))) {
        await adapter.mkdir(this.dir);
      }
      if (await adapter.exists(this.indexFile)) {
        const raw = await adapter.read(this.indexFile);
        const parsed = JSON.parse(raw) as Record<string, HistoryIndexEntry>;
        if (parsed && typeof parsed === "object") {
          for (const [p, entry] of Object.entries(parsed)) {
            this.index.set(p, entry);
          }
        }
      } else if (await adapter.exists(this.legacyFile)) {
        await this.migrateLegacyFile();
      }
    } catch (e) {
      console.error("Failed to initialize history store:", e);
    }
  }

  private async migrateLegacyFile(): Promise<void> {
    const adapter = this.app.vault.adapter;
    try {
      const raw = await adapter.read(this.legacyFile);
      const parsed = JSON.parse(raw) as Record<string, ChatSession[]>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [path, sessions] of Object.entries(parsed)) {
        if (!Array.isArray(sessions) || sessions.length === 0) continue;
        this.cache.set(path, sessions);
        await this.writeShard(path, sessions);
      }
      await this.writeIndex();
    } catch (e) {
      console.error("Failed to migrate legacy llm-history.json:", e);
    }
  }

  private shardPath(path: string): string {
    return `${this.dir}/${hashPath(path)}.json`;
  }

  private async writeShard(path: string, sessions: ChatSession[]): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(this.dir))) {
      await adapter.mkdir(this.dir);
    }
    const nonEmpty = sessions.filter((s) => s && Array.isArray(s.messages));
    const filePath = this.shardPath(path);
    if (nonEmpty.length === 0) {
      this.index.delete(path);
      if (await adapter.exists(filePath)) {
        await adapter.remove(filePath).catch(() => {});
      }
      return;
    }
    await adapter.write(filePath, JSON.stringify({ path, sessions: nonEmpty }, null, 2));
    const latest = nonEmpty[nonEmpty.length - 1]!;
    const firstUser = latest.messages.find((m) => m.role === "user")?.content || "";
    this.index.set(path, {
      path,
      hash: hashPath(path),
      sessionCount: nonEmpty.length,
      lastTimestamp: latest.timestamp || Date.now(),
      preview: firstUser.replace(/\s+/g, " ").slice(0, 80),
    });
  }

  private async writeIndex(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(this.dir))) {
      await adapter.mkdir(this.dir);
    }
    await adapter.write(
      this.indexFile,
      JSON.stringify(Object.fromEntries(this.index.entries()), null, 2)
    );
  }

  async getSessions(path: string): Promise<ChatSession[]> {
    await this.init();
    const cached = this.cache.get(path);
    if (cached) return cached;

    const shard = this.shardPath(path);
    try {
      if (await this.app.vault.adapter.exists(shard)) {
        const raw = await this.app.vault.adapter.read(shard);
        const parsed = JSON.parse(raw);
        const sessions: ChatSession[] = Array.isArray(parsed?.sessions)
          ? parsed.sessions
          : Array.isArray(parsed)
            ? parsed
            : [];
        this.cache.set(path, sessions);
        return sessions;
      }
    } catch (e) {
      console.error("Failed to read history shard:", path, e);
    }

    const empty: ChatSession[] = [];
    this.cache.set(path, empty);
    return empty;
  }

  async saveSessions(path: string, sessions: ChatSession[]): Promise<void> {
    await this.init();
    this.cache.set(path, sessions);
    await this.writeShard(path, sessions);
    await this.writeIndex();
  }

  async searchAll(query: string): Promise<GlobalSessionMatch[]> {
    await this.init();
    const q = query.trim().toLowerCase();
    const matches: GlobalSessionMatch[] = [];

    for (const entry of this.index.values()) {
      const sessions = await this.getSessions(entry.path);
      sessions.forEach((session, idx) => {
        if (!session.messages.length) return;
        if (
          !q ||
          entry.path.toLowerCase().includes(q) ||
          session.messages.some((m) => m.content.toLowerCase().includes(q))
        ) {
          matches.push({ path: entry.path, sessionIndex: idx, session });
        }
      });
    }

    matches.sort(
      (a, b) =>
        Number(!!b.session.favorite) - Number(!!a.session.favorite) ||
        (b.session.timestamp || 0) - (a.session.timestamp || 0)
    );
    return matches;
  }
}
