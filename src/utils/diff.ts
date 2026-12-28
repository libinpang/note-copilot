export interface DiffSegment {
  type: "equal" | "insert" | "delete";
  text: string;
}

function tokenize(text: string): string[] {
  // Split into words, CJK chars, punctuation, and whitespace/newlines for readable granular diffs
  return text.match(/\r?\n|[ \t]+|[A-Za-z0-9_]+|[\u4e00-\u9fff]|[^\sA-Za-z0-9_\u4e00-\u9fff]/g) || [];
}

function lcsDiff(a: string[], b: string[]): DiffSegment[] {
  const m = a.length;
  const n = b.length;

  // Fallback to line-level diff if token count is very large to keep UI snappy
  if (m * n > 250000) {
    return lineDiff(a.join(""), b.join(""));
  }

  const dp: Uint32Array[] = [];
  for (let i = 0; i <= m; i++) {
    dp.push(new Uint32Array(n + 1));
  }

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    const ai = a[i];
    for (let j = n - 1; j >= 0; j--) {
      if (ai === b[j]) {
        row[j] = (nextRow[j + 1] || 0) + 1;
      } else {
        const down = nextRow[j] || 0;
        const right = row[j + 1] || 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const raw: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ type: "equal", text: a[i]! });
      i++;
      j++;
    } else if ((dp[i + 1]?.[j] || 0) >= (dp[i]?.[j + 1] || 0)) {
      raw.push({ type: "delete", text: a[i]! });
      i++;
    } else {
      raw.push({ type: "insert", text: b[j]! });
      j++;
    }
  }
  while (i < m) raw.push({ type: "delete", text: a[i++]! });
  while (j < n) raw.push({ type: "insert", text: b[j++]! });

  return mergeSegments(raw);
}

export function lineDiff(oldText: string, newText: string): DiffSegment[] {
  const a = oldText.split(/(\r?\n)/);
  const b = newText.split(/(\r?\n)/);
  if (a.length * b.length > 400000) {
    return [
      { type: "delete", text: oldText },
      { type: "insert", text: newText },
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= m; i++) dp.push(new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) row[j] = (nextRow[j + 1] || 0) + 1;
      else {
        const d = nextRow[j] || 0;
        const r = row[j + 1] || 0;
        row[j] = d >= r ? d : r;
      }
    }
  }
  const raw: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ type: "equal", text: a[i++]! });
      j++;
    } else if ((dp[i + 1]?.[j] || 0) >= (dp[i]?.[j + 1] || 0)) {
      raw.push({ type: "delete", text: a[i++]! });
    } else {
      raw.push({ type: "insert", text: b[j++]! });
    }
  }
  while (i < m) raw.push({ type: "delete", text: a[i++]! });
  while (j < n) raw.push({ type: "insert", text: b[j++]! });
  return mergeSegments(raw);
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.type === seg.type) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export function computeDiff(oldText: string, newText: string): DiffSegment[] {
  if (oldText === newText) return [{ type: "equal", text: newText }];
  if (!oldText) return [{ type: "insert", text: newText }];
  if (!newText) return [{ type: "delete", text: oldText }];
  return lcsDiff(tokenize(oldText), tokenize(newText));
}

export function renderDiff(container: HTMLElement, oldText: string, newText: string) {
  container.empty();
  const segments = computeDiff(oldText, newText);
  for (const seg of segments) {
    if (seg.type === "equal") {
      container.createSpan({ text: seg.text, cls: "nc-diff-eq" });
    } else if (seg.type === "insert") {
      container.createEl("ins", { text: seg.text, cls: "nc-diff-ins" });
    } else {
      container.createEl("del", { text: seg.text, cls: "nc-diff-del" });
    }
  }
}
