import { emitAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import {
  appendAtomicCommaList,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export type ToastTone = "info" | "success" | "error";
export type ModalSize = "sm" | "md" | "lg" | "xl" | "fullscreen";
export type ConfirmTone = "primary" | "danger" | "success";

export interface ModalHandle {
  readonly id: string;
  readonly overlayEl: HTMLElement;
  readonly boxEl: HTMLElement;
  readonly bodyEl: HTMLElement;
  readonly close: () => void;
}

export interface CustomModalOptions {
  readonly id?: string;
  readonly title?: string;
  readonly titlePrimary?: string;
  readonly titleSecondary?: string;
  readonly titleConnector?: string;
  readonly ariaLabel?: string;
  readonly size?: ModalSize;
  readonly hideHeader?: boolean;
  readonly closeOnBackdrop?: boolean;
  readonly closeOnEscape?: boolean;
  readonly render: (bodyEl: HTMLElement, handle: ModalHandle) => void;
  readonly onClose?: () => void;
}

export interface ConfirmModalOptions {
  readonly title?: string;
  readonly message: string;
  readonly renderMessage?: (msgEl: HTMLElement) => void;
  readonly flashingWarningText?: string;
  readonly flashingWarningItems?: readonly string[];
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly tone?: ConfirmTone;
  readonly closeOnBackdrop?: boolean;
}

interface ActiveModalEntry {
  readonly id: string;
  readonly closeOnEscape: boolean;
  readonly close: () => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let keyListenerBound = false;
let modalSeq = 0;
const modalStack: ActiveModalEntry[] = [];

function ensureModalHost(): HTMLElement {
  let host = document.getElementById("wngman-modal-root");
  if (!host) {
    host = document.createElement("div");
    host.id = "wngman-modal-root";
    host.className = "modal-root";
    document.body.appendChild(host);
  }
  return host;
}

function bindGlobalEscapeOnce(): void {
  if (keyListenerBound || typeof window === "undefined") return;
  keyListenerBound = true;
  window.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const top = modalStack[modalStack.length - 1];
    if (!top || !top.closeOnEscape) return;
    event.preventDefault();
    top.close();
  });
}

export function showToast(
  message: string,
  tone: ToastTone = "info",
  durationMs = 2_600
): void {
  if (typeof document === "undefined") return;

  let toastEl = document.getElementById("wngman-toast");
  if (!toastEl) {
    toastEl = document.createElement("div");
    toastEl.id = "wngman-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    document.body.appendChild(toastEl);
  }

  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  toastEl.className = "toast";
  toastEl.textContent = message.trim();

  if (tone === "success") {
    toastEl.classList.add("success");
  } else if (tone === "error") {
    toastEl.classList.add("error");
  }
  toastEl.classList.add("show");

  toastTimer = setTimeout(() => {
    toastEl?.classList.remove("show");
    toastTimer = null;
  }, durationMs);
}

export function dismissToast(): void {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (typeof document !== "undefined") {
    document.getElementById("wngman-toast")?.classList.remove("show");
  }
}

let lastEmittedModalActive = false;
function notifyModalStackTransition(): void {
  const active = modalStack.length > 0;
  if (active !== lastEmittedModalActive) {
    lastEmittedModalActive = active;
    emitAppEvent("sterile_cockpit_changed", { active });
  }
}

function closeExistingModalsWithId(targetId: string): void {
  const matches = modalStack.filter((m) => m.id === targetId);
  for (const existing of matches) {
    try {
      existing.close();
    } finally {
      const idx = modalStack.indexOf(existing);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
    }
  }
}

export function hasOpenModal(): boolean {
  return modalStack.length > 0;
}

export function closeTopModal(): boolean {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  try {
    top.close();
  } finally {
    const idx = modalStack.indexOf(top);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
    }
    notifyModalStackTransition();
  }
  return true;
}

export function closeAllModals(): void {
  const snapshot = [...modalStack].reverse();
  for (const entry of snapshot) {
    try {
      entry.close();
    } finally {
      const idx = modalStack.indexOf(entry);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
    }
  }
  modalStack.length = 0;
  notifyModalStackTransition();
}

export function registerDismissibleOverlay(
  id: string,
  onDismiss: () => void
): () => void {
  bindGlobalEscapeOnce();
  closeExistingModalsWithId(id);

  let dismissed = false;
  const entry: ActiveModalEntry = {
    id,
    closeOnEscape: true,
    close: () => {
      if (dismissed) return;
      dismissed = true;
      const idx = modalStack.indexOf(entry);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      notifyModalStackTransition();
      onDismiss();
    }
  };
  modalStack.push(entry);
  notifyModalStackTransition();

  return (): void => {
    const idx = modalStack.indexOf(entry);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
      notifyModalStackTransition();
    }
  };
}

export function openCustomModal(options: CustomModalOptions): ModalHandle {
  bindGlobalEscapeOnce();
  const host = ensureModalHost();
  modalSeq += 1;
  const id = options.id ?? `modal_${modalSeq}`;
  const size = options.size ?? "md";
  const closeOnBackdrop = options.closeOnBackdrop ?? true;
  const closeOnEscape = options.closeOnEscape ?? true;

  if (options.id !== undefined) {
    closeExistingModalsWithId(id);
  }

  const overlayEl = document.createElement("div");
  overlayEl.className =
    size === "fullscreen" ? "modal-overlay modal-overlay-fs" : "modal-overlay";
  overlayEl.dataset.modalId = id;

  const boxEl = document.createElement("div");
  boxEl.className = `modal-box modal-box-${size}`;
  boxEl.setAttribute("role", "dialog");
  boxEl.setAttribute("aria-modal", "true");
  if (options.ariaLabel) {
    boxEl.setAttribute("aria-label", options.ariaLabel);
  }

  const bodyEl = document.createElement("div");
  bodyEl.className = "modal-body";

  let closed = false;
  let entryRef: ActiveModalEntry | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (entryRef) {
      const idx = modalStack.indexOf(entryRef);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
    }
    overlayEl.remove();
    notifyModalStackTransition();
    options.onClose?.();
  };

  if (!options.hideHeader && options.title) {
    const headEl = document.createElement("div");
    headEl.className = "modal-head";

    const titleEl = document.createElement("h2");
    titleEl.className = "modal-title";
    if (options.titlePrimary && options.titleSecondary) {
      setTwoDisplayHeading(
        titleEl,
        options.titlePrimary,
        options.titleSecondary,
        options.titleConnector ?? " "
      );
    } else {
      setNonDanglingText(titleEl, options.title);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-secondary modal-close-x";
    closeBtn.setAttribute("aria-label", "CLOSE");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", close);

    headEl.append(titleEl, closeBtn);
    boxEl.appendChild(headEl);
  }

  boxEl.appendChild(bodyEl);
  overlayEl.appendChild(boxEl);

  if (closeOnBackdrop) {
    overlayEl.addEventListener("click", (ev: MouseEvent) => {
      if (ev.target === overlayEl) {
        close();
      }
    });
  }

  entryRef = { id, closeOnEscape, close };
  modalStack.push(entryRef);
  host.appendChild(overlayEl);
  notifyModalStackTransition();

  const handle: ModalHandle = { id, overlayEl, boxEl, bodyEl, close };
  options.render(bodyEl, handle);
  return handle;
}

export function openConfirmModal(options: ConfirmModalOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (accepted: boolean, handle?: ModalHandle): void => {
      if (settled) return;
      settled = true;
      handle?.close();
      resolve(accepted);
    };

    openCustomModal({
      hideHeader: true,
      ariaLabel: options.title ?? options.confirmLabel ?? "CONFIRMATION",
      size: "sm",
      closeOnBackdrop: options.closeOnBackdrop ?? true,
      onClose: () => finish(false),
      render: (bodyEl, handle) => {
        const atomicWarnItems = options.flashingWarningItems
          ? Array.from(
              new Set(
                options.flashingWarningItems.map((s) => s.trim()).filter(Boolean)
              )
            )
          : [];

        if (atomicWarnItems.length > 0 || options.flashingWarningText) {
          const warnBanner = document.createElement("div");
          warnBanner.className = "closeout-cowl-warning";

          const leftTri = document.createElement("span");
          leftTri.className = "flash-warn-tri";
          leftTri.appendChild(createUiIcon("warningOutline"));

          const warnCopy = document.createElement("span");
          warnCopy.className = "closeout-cowl-warning-text";
          if (atomicWarnItems.length > 0) {
            appendAtomicCommaList(warnCopy, atomicWarnItems);
            warnCopy.appendChild(document.createTextNode(" "));
            const verbSpan = document.createElement("span");
            verbSpan.className = "atomic-modal-item";
            verbSpan.textContent =
              atomicWarnItems.length === 1 ? "WAS OPENED" : "WERE OPENED";
            const sepSpan = document.createElement("span");
            sepSpan.className = "td-head-sep";
            sepSpan.textContent = " — ";
            const secSpan = document.createElement("span");
            secSpan.className = "td-head-s";
            secSpan.textContent = "CONFIRM ALL LATCHES SECURE";
            warnCopy.append(verbSpan, sepSpan, secSpan);
          } else if (options.flashingWarningText) {
            setNonDanglingText(warnCopy, options.flashingWarningText);
          }

          const rightTri = document.createElement("span");
          rightTri.className = "flash-warn-tri";
          rightTri.appendChild(createUiIcon("warningOutline"));

          warnBanner.append(leftTri, warnCopy, rightTri);
          bodyEl.appendChild(warnBanner);
        }

        const msgEl = document.createElement("div");
        msgEl.className = "modal-message";
        if (options.renderMessage) {
          options.renderMessage(msgEl);
        } else {
          setNonDanglingText(msgEl, options.message);
        }

        const actionsEl = document.createElement("div");
        actionsEl.className = "modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary";
        cancelBtn.textContent = options.cancelLabel ?? "CANCEL";
        cancelBtn.addEventListener("click", () => finish(false, handle));

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        const tone = options.tone ?? "danger";
        confirmBtn.className =
          tone === "danger"
            ? "btn-danger"
            : tone === "success"
              ? "btn-success"
              : "btn-primary";
        confirmBtn.textContent = options.confirmLabel ?? "CONFIRM";
        confirmBtn.addEventListener("click", () => finish(true, handle));

        actionsEl.append(cancelBtn, confirmBtn);
        bodyEl.append(msgEl, actionsEl);
      }
    });
  });
}
