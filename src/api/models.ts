import { requestUrl } from "obsidian";
import type { ModelConfig } from "../types";

export async function listModels(config: ModelConfig): Promise<string[]> {
  if (config.authMode !== "api_key") throw new Error("Enter the model ID manually.");
  const url = new URL(config.apiUrl.trim());
  const google = url.hostname === "generativelanguage.googleapis.com";
  const anthropic = url.hostname === "api.anthropic.com";
  const key = config.apiKey.trim();
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Use HTTPS or enter the model ID manually.");
  }
  if (!key && !local) throw new Error("Enter your API key first.");

  const headers: Record<string, string> = {};
  if (google) {
    headers["x-goog-api-key"] = key;
    url.pathname = "/v1beta/models";
    url.searchParams.set("pageSize", "1000");
  } else if (anthropic) {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
    url.pathname = "/v1/models";
    url.searchParams.set("limit", "1000");
  } else {
    if (key) headers.Authorization = `Bearer ${key}`;
    url.pathname = url.pathname.replace(/\/$/, "").replace(/\/chat\/completions$/, "") + "/models";
  }

  const ids = new Set<string>();
  const cursors = new Set<string>();
  for (;;) {
    const response = await requestUrl({ url: url.href, method: "GET", headers, throw: false });
    if (response.status !== 200) {
      throw new Error(`Could not list models (HTTP ${response.status}). Enter the ID manually.`);
    }
    const page = response.json;
    const rows = google ? page?.models : page?.data;
    if (!Array.isArray(rows)) break;
    for (const row of rows) {
      if (google && !row?.supportedGenerationMethods?.includes("generateContent")) continue;
      const id = google ? row?.name : row?.id;
      if (typeof id !== "string") continue;
      const name = (google ? id.replace(/^models\//, "") : id).trim();
      if (name) ids.add(name);
    }
    const cursor = google ? page.nextPageToken : anthropic && page.has_more && page.last_id;
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor) || cursors.size >= 19) break;
    cursors.add(cursor);
    url.searchParams.set(google ? "pageToken" : "after_id", cursor);
  }
  if (!ids.size) throw new Error("No models found. Enter the ID manually.");
  return [...ids].sort();
}
