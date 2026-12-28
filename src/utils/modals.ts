import { App, FuzzySuggestModal, Modal } from "obsidian";
import { renderDiff } from "./diff";
import { t } from "./i18n";

export class ConfirmModal extends Modal {
  private resolved = false;
  constructor(
    app: App,
    private titleText: string,
    private message: string,
    private onResult: (ok: boolean) => void,
    private confirmLabel = t("confirm"),
    private cancelLabel = t("cancel")
  ) {
    super(app);
  }

  onOpen() {
    this.setTitle(this.titleText);
    const lines = this.message.split("\n");
    for (const line of lines) {
      this.contentEl.createEl("p", { text: line, cls: "nc-modal-p" });
    }
    const btns = this.contentEl.createDiv({ cls: "llm-modal-btns" });
    btns.createEl("button", { text: this.cancelLabel }).onclick = () => {
      this.finish(false);
      this.close();
    };
    btns.createEl("button", { text: this.confirmLabel, cls: "mod-cta" }).onclick = () => {
      this.finish(true);
      this.close();
    };
  }

  private finish(ok: boolean) {
    if (this.resolved) return;
    this.resolved = true;
    this.onResult(ok);
  }

  onClose() {
    this.finish(false);
    this.contentEl.empty();
  }
}

export function confirmDialog(
  app: App,
  message: string,
  title = t("confirmAction"),
  confirmLabel = t("confirm")
): Promise<boolean> {
  return new Promise((resolve) => {
    new ConfirmModal(app, title, message, resolve, confirmLabel).open();
  });
}

export class InputModal extends Modal {
  private resolved = false;
  constructor(
    app: App,
    private titleText: string,
    private desc: string,
    private initialValue: string,
    private placeholder: string,
    private onResult: (value: string | null) => void
  ) {
    super(app);
  }

  onOpen() {
    this.setTitle(this.titleText);
    if (this.desc) {
      this.contentEl.createEl("p", { text: this.desc, cls: "nc-modal-p" });
    }
    const input = this.contentEl.createEl("input", {
      type: "text",
      cls: "nc-modal-input",
      value: this.initialValue,
      attr: { placeholder: this.placeholder },
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.finish(input.value);
        this.close();
      }
    });

    const btns = this.contentEl.createDiv({ cls: "llm-modal-btns" });
    btns.createEl("button", { text: t("cancel") }).onclick = () => {
      this.finish(null);
      this.close();
    };
    btns.createEl("button", { text: t("confirm"), cls: "mod-cta" }).onclick = () => {
      this.finish(input.value);
      this.close();
    };
    window.setTimeout(() => input.focus(), 10);
  }

  private finish(val: string | null) {
    if (this.resolved) return;
    this.resolved = true;
    this.onResult(val);
  }

  onClose() {
    this.finish(null);
    this.contentEl.empty();
  }
}

export function promptDialog(
  app: App,
  title: string,
  desc = "",
  initialValue = "",
  placeholder = ""
): Promise<string | null> {
  return new Promise((resolve) => {
    new InputModal(app, title, desc, initialValue, placeholder, resolve).open();
  });
}

export class DiffApprovalModal extends Modal {
  private resolved = false;
  constructor(
    app: App,
    private titleText: string,
    private summary: string,
    private oldText: string,
    private newText: string,
    private onResult: (approved: boolean) => void
  ) {
    super(app);
  }

  onOpen() {
    this.setTitle(this.titleText);
    if (this.summary) {
      this.contentEl.createEl("p", { text: this.summary, cls: "nc-modal-p" });
    }
    const diffBox = this.contentEl.createDiv({ cls: "nc-preview nc-diff-box" });
    renderDiff(diffBox, this.oldText, this.newText);

    const btns = this.contentEl.createDiv({ cls: "llm-modal-btns" });
    btns.createEl("button", { text: t("reject") }).onclick = () => {
      this.finish(false);
      this.close();
    };
    btns.createEl("button", { text: t("approve"), cls: "mod-cta" }).onclick = () => {
      this.finish(true);
      this.close();
    };
  }

  private finish(ok: boolean) {
    if (this.resolved) return;
    this.resolved = true;
    this.onResult(ok);
  }

  onClose() {
    this.finish(false);
    this.contentEl.empty();
  }
}

export function diffApprovalDialog(
  app: App,
  title: string,
  summary: string,
  oldText: string,
  newText: string
): Promise<boolean> {
  return new Promise((resolve) => {
    new DiffApprovalModal(app, title, summary, oldText, newText, resolve).open();
  });
}

export class FuzzyPicker<T> extends FuzzySuggestModal<T> {
  private picked = false;
  constructor(
    app: App,
    private items: T[],
    private label: (item: T) => string,
    private onChoose: (item: T) => void,
    placeholder?: string,
    private onCancel?: () => void,
    private subLabel?: (item: T) => string
  ) {
    super(app);
    if (placeholder) this.setPlaceholder(placeholder);
  }

  getItems(): T[] {
    return this.items;
  }

  getItemText(item: T): string {
    return this.label(item);
  }

  renderSuggestion(item: { item: T }, el: HTMLElement) {
    if (!this.subLabel) {
      super.renderSuggestion(item as any, el);
      return;
    }
    el.addClass("nc-suggest-item");
    el.createDiv({ cls: "nc-suggest-title", text: this.label(item.item) });
    const desc = this.subLabel(item.item);
    if (desc) {
      el.createDiv({ cls: "nc-suggest-desc", text: desc });
    }
  }

  onChooseItem(item: T) {
    this.picked = true;
    this.onChoose(item);
  }

  onClose() {
    super.onClose();
    if (!this.picked && this.onCancel) {
      this.onCancel();
    }
  }
}
