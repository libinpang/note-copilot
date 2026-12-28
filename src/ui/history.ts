import { setIcon, setTooltip, TFile } from "obsidian";
import type { ChatView } from "./chat-view";
import type { ChatSession } from "../types";
import { createNewNote } from "./writeback";
import { confirmDialog } from "../utils/modals";
import { t } from "../utils/i18n";

export function historyExplorer(v: ChatView) {
  const currentPath = v.currentHistoryPath || "::chat";
  v.containerEl.querySelector(".llm-history-overlay")?.remove();

  const overlay = v.containerEl.createDiv({ cls: "llm-history-overlay" });

  // Top bar: title + close button
  const topBar = overlay.createDiv({ cls: "llm-history-overlay-header" });
  topBar.createSpan({ text: t("history"), cls: "llm-history-overlay-title" });
  const closeBtn = topBar.createEl("button", {
    cls: "clickable-icon nc-icon-btn llm-history-close-btn",
    attr: { "aria-label": t("close") },
  });
  setIcon(closeBtn, "x");
  setTooltip(closeBtn, t("close"));
  closeBtn.onclick = () => overlay.remove();

  // Search box with icon
  const searchWrap = overlay.createDiv({ cls: "nc-history-search-wrap" });
  const searchIcon = searchWrap.createSpan({ cls: "nc-history-search-icon" });
  setIcon(searchIcon, "search");
  const search = searchWrap.createEl("input", {
    type: "text",
    cls: "nc-history-search",
    attr: { placeholder: t("historySearchPlaceholder") },
  });

  // Segmented Tabs: Current File vs All Vault
  let scope: "current" | "all" = "current";
  const tabs = overlay.createDiv({ cls: "nc-history-tabs" });
  const currentTab = tabs.createEl("button", {
    text: t("historyCurrentFile"),
    cls: "nc-tab-btn is-active",
  });
  const allTab = tabs.createEl("button", {
    text: t("historyAllVault"),
    cls: "nc-tab-btn",
  });

  const list = overlay.createDiv({ cls: "llm-history-list" });

  const renderRows = (rows: { path: string; index: number; session: ChatSession }[]) => {
    list.empty();
    if (rows.length === 0) {
      const empty = list.createDiv({ cls: "nc-history-empty" });
      const emptyIcon = empty.createDiv({ cls: "nc-history-empty-icon" });
      setIcon(emptyIcon, "message-square-dashed");
      empty.createDiv({ text: t("historyEmpty") });
      return;
    }

    for (const { path, index, session } of rows) {
      const item = list.createDiv({ cls: "llm-history-item" });
      const title =
        session.messages.find((m) => m.role === "user")?.content.replace(/\s+/g, " ").slice(0, 64) ||
        t("newChat");
      const copy = item.createDiv({ cls: "llm-history-item-copy" });
      const meta = [
        new Date(session.timestamp).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
        scope === "all" && path !== "::chat" ? path : "",
      ]
        .filter(Boolean)
        .join(" · ");
      copy.createDiv({ cls: "llm-history-item-title", text: title });
      copy.createDiv({ cls: "llm-history-item-time", text: meta });

      copy.onclick = async () => {
        if (v.running) return;
        v.currentHistoryPath = path;
        v.activeSessionIndex = index;
        v.messages = [...session.messages];
        v.context.reset();
        v.attachedFiles = (session.attached || [])
          .map((p) => v.app.vault.getAbstractFileByPath(p))
          .filter((f): f is TFile => f instanceof TFile);
        v.renderHistory();
        v.renderAttachments();
        overlay.remove();
      };

      const actions = item.createDiv({ cls: "nc-history-item-actions" });
      const makeRowBtn = (icon: string, tip: string, extraCls: string, cb: () => void) => {
        const b = actions.createEl("button", {
          cls: `clickable-icon nc-icon-btn ${extraCls}`.trim(),
          attr: { "aria-label": tip },
        });
        setIcon(b, icon);
        setTooltip(b, tip);
        b.onclick = (e) => {
          e.stopPropagation();
          cb();
        };
        return b;
      };

      if (scope === "all" && path !== "::chat") {
        makeRowBtn("external-link", t("openSourceFile"), "", () => {
          const target = v.app.vault.getAbstractFileByPath(path);
          if (target instanceof TFile) {
            void v.app.workspace.getLeaf(false).openFile(target);
          }
        });
      }

      makeRowBtn(
        "star",
        t("favorite"),
        session.favorite ? "is-fav" : "",
        () => {
          void (async () => {
            session.favorite = !session.favorite;
            const allForPath = await v.plugin.historyStore.getSessions(path);
            if (allForPath[index]) {
              allForPath[index]!.favorite = session.favorite;
              await v.plugin.historyStore.saveSessions(path, allForPath);
            }
            void draw();
          })();
        }
      );

      makeRowBtn("file-output", t("exportNote"), "", () => {
        overlay.remove();
        const md =
          `# ${title}\n\n` +
          session.messages.map((m) => `## ${m.role}\n\n${m.content}`).join("\n\n");
        void createNewNote(v.app, v.plugin.settings, md, title.slice(0, 40));
      });

      makeRowBtn("trash-2", t("delete"), "is-danger", () => {
        void (async () => {
          if (v.running) return;
          const ok = await confirmDialog(v.app, t("deleteSessionConfirm"));
          if (!ok) return;
          const sessions = await v.plugin.historyStore.getSessions(path);
          sessions.splice(index, 1);
          await v.plugin.historyStore.saveSessions(path, sessions);
          if (path === v.currentHistoryPath) {
            if (v.activeSessionIndex === index) {
              await v.loadActiveSession(v.app.workspace.getActiveFile());
            } else if (v.activeSessionIndex !== null && v.activeSessionIndex > index) {
              v.activeSessionIndex--;
            }
          }
          void draw();
        })();
      });
    }
  };

  const draw = async () => {
    const q = search.value.trim().toLowerCase();
    if (scope === "current") {
      const sessions = await v.plugin.historyStore.getSessions(currentPath);
      const rows = sessions
        .map((session, index) => ({ path: currentPath, index, session }))
        .filter(
          ({ session }) =>
            !q || session.messages.some((m) => m.content.toLowerCase().includes(q))
        )
        .sort(
          (a, b) =>
            Number(!!b.session.favorite) - Number(!!a.session.favorite) || b.index - a.index
        );
      renderRows(rows);
    } else {
      const matches = await v.plugin.historyStore.searchAll(q);
      renderRows(
        matches.map((m) => ({
          path: m.path,
          index: m.sessionIndex,
          session: m.session,
        }))
      );
    }
  };

  currentTab.onclick = () => {
    scope = "current";
    currentTab.addClass("is-active");
    allTab.removeClass("is-active");
    void draw();
  };

  allTab.onclick = () => {
    scope = "all";
    allTab.addClass("is-active");
    currentTab.removeClass("is-active");
    void draw();
  };

  search.oninput = () => void draw();
  void draw();
  search.focus();
}
