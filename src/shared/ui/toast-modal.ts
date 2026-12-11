import { setSterileModalStackActive } from "@shared/lib/sterile-cockpit";
import { createUiIcon } from "@shared/ui/icons";
import {
  appendAtomicCommaList,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export type ToastTone = "info" | "success" | "error";
export type ModalSize = "sm" | "md" | "lg" | "xl" | "fullscreen";
export type ConfirmTone = "primary" | "danger" | "success";

export const TOAST_CUE_MS = 2_500;
export const TOAST_NOTICE_MS = 4_000;

const BANNED_STANDALONE_CONFIRM_VERBS = new Set<string>([
  "", "OK", "YES", "NO", "SUBMIT", "CONFIRM"
]);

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
  readonly closeOnBack?: boolean;
  readonly pageScoped?: boolean;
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
  readonly boxEl: HTMLElement | null;
  readonly closeOnEscape: boolean;
  readonly closeOnBack: boolean;
  readonly pageScoped: boolean;
  readonly previousActiveEl: HTMLElement | null;
  readonly close: () => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let keyListenerBound = false;
let modalSeq = 0;
const modalStack: ActiveModalEntry[] = [];

const FOCUSABLE_SELECTOR = [
  "button:not(:disabled):not([tabindex='-1'])",
  "a[href]:not([tabindex='-1'])",
  "input:not(:disabled):not([type='hidden']):not([tabindex='-1'])",
  "select:not(:disabled):not([tabindex='-1'])",
  "textarea:not(:disabled):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

function getFocusableDescendants(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      !el.classList.contains("hidden") &&
      !el.classList.contains("is-boundary-hidden") &&
      el.getAttribute("aria-hidden") !== "true"
  );
}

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

function bindGlobalModalKeysOnce(): void {
  if (keyListenerBound || typeof window === "undefined") return;
  keyListenerBound = true;
  window.addEventListener("keydown", (event: KeyboardEvent) => {
    const top = modalStack[modalStack.length - 1];
    if (!top) return;

    if (event.key === "Escape") {
      if (!top.closeOnEscape) return;
      event.preventDefault();
      top.close();
      return;
    }

    if (event.key === "Tab" && top.boxEl && top.boxEl.isConnected) {
      const focusables = getFocusableDescendants(top.boxEl);
      if (focusables.length === 0) {
        event.preventDefault();
        top.boxEl.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active =
        typeof document !== "undefined" ? document.activeElement : null;

      if (event.shiftKey) {
        if (active === first || active === top.boxEl || !top.boxEl.contains(active)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (active === last || !top.boxEl.contains(active)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    }
  });
}

function syncBackgroundScrollLockAndSterileState(): void {
  const active = modalStack.length > 0;
  if (typeof document !== "undefined") {
    document
      .getElementById("main-scroll")
      ?.classList.toggle("is-modal-locked", active);
  }
  setSterileModalStackActive(active);
}

export function resolveDefaultToastDurationMs(
  message: string,
  tone: ToastTone
): number {
  if (tone === "error") return TOAST_NOTICE_MS;
  const upper = message.toUpperCase();
  if (
    upper.includes("MAX") || upper.includes("LIMIT") || upper.includes("OFFLINE") ||
    upper.includes("BLOCKED") || upper.includes("REQUIRED") || upper.includes("UNAVAILABLE") || upper.includes("FAILED")
  ) {
    return TOAST_NOTICE_MS;
  }
  return TOAST_CUE_MS;
}

export function showToast(
  message: string,
  tone: ToastTone = "info",
  durationMs?: number
): void {
  if (typeof document === "undefined") return;

  let toastEl = document.getElementById("wngman-toast");
  if (!toastEl) {
    toastEl = document.createElement("div");
    toastEl.id = "wngman-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    toastEl.addEventListener("click", () => {
      dismissToast();
    });
    document.body.appendChild(toastEl);
  }

  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  const trimmed = message.trim();
  const effectiveDuration =
    durationMs ?? resolveDefaultToastDurationMs(trimmed, tone);

  toastEl.className = "toast";
  toastEl.textContent = trimmed;

  if (tone === "success") {
    toastEl.classList.add("success");
  } else if (tone === "error") {
    toastEl.classList.add("error");
  }
  toastEl.classList.add("show");

  toastTimer = setTimeout(() => {
    toastEl?.classList.remove("show");
    toastTimer = null;
  }, effectiveDuration);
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

function restoreFocusAfterClose(previousActiveEl: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const nextTop = modalStack[modalStack.length - 1];
  if (nextTop?.boxEl && nextTop.boxEl.isConnected) {
    if (!nextTop.boxEl.contains(document.activeElement)) {
      try {
        nextTop.boxEl.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in detached synthetic DOM
      }
    }
    return;
  }
  if (previousActiveEl && previousActiveEl.isConnected) {
    try {
      previousActiveEl.focus({ preventScroll: true });
    } catch {
      // Ignore focus errors on hidden/disabled targets
    }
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
    syncBackgroundScrollLockAndSterileState();
  }
  return true;
}

export function requestBackDismissTopModal(): boolean {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  if (!top.closeOnBack) {
    // Consume Device Back when top modal explicitly blocks back dismissal
    return true;
  }
  return closeTopModal();
}

export function closePageScopedModals(): void {
  const snapshot = [...modalStack].reverse().filter((m) => m.pageScoped);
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
  syncBackgroundScrollLockAndSterileState();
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
  syncBackgroundScrollLockAndSterileState();
}

export function registerDismissibleOverlay(
  id: string,
  onDismiss: () => void,
  options?: {
    readonly closeOnEscape?: boolean;
    readonly closeOnBack?: boolean;
    readonly pageScoped?: boolean;
    readonly boxEl?: HTMLElement | null;
  }
): () => void {
  bindGlobalModalKeysOnce();
  closeExistingModalsWithId(id);

  const previousActiveEl =
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const closeOnEscape = options?.closeOnEscape ?? true;
  const closeOnBack = options?.closeOnBack ?? closeOnEscape;
  const pageScoped = options?.pageScoped ?? true;

  let dismissed = false;
  const entry: ActiveModalEntry = {
    id,
    boxEl: options?.boxEl ?? null,
    closeOnEscape,
    closeOnBack,
    pageScoped,
    previousActiveEl,
    close: () => {
      if (dismissed) return;
      dismissed = true;
      const idx = modalStack.indexOf(entry);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      syncBackgroundScrollLockAndSterileState();
      onDismiss();
      restoreFocusAfterClose(previousActiveEl);
    }
  };
  modalStack.push(entry);
  syncBackgroundScrollLockAndSterileState();

  return (): void => {
    const idx = modalStack.indexOf(entry);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
      syncBackgroundScrollLockAndSterileState();
      restoreFocusAfterClose(previousActiveEl);
    }
  };
}

export function openCustomModal(options: CustomModalOptions): ModalHandle {
  bindGlobalModalKeysOnce();
  const host = ensureModalHost();
  modalSeq += 1;
  const id = options.id ?? `modal_${modalSeq}`;
  const size = options.size ?? "md";
  const closeOnBackdrop = options.closeOnBackdrop ?? true;
  const closeOnEscape = options.closeOnEscape ?? true;
  const closeOnBack = options.closeOnBack ?? closeOnEscape;
  const pageScoped = options.pageScoped ?? true;

  if (options.id !== undefined) {
    closeExistingModalsWithId(id);
  }

  const previousActiveEl =
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const overlayEl = document.createElement("div");
  overlayEl.className =
    size === "fullscreen" ? "modal-overlay modal-overlay-fs" : "modal-overlay";
  overlayEl.dataset.modalId = id;

  const boxEl = document.createElement("div");
  boxEl.className = `modal-box modal-box-${size}`;
  boxEl.setAttribute("role", "dialog");
  boxEl.setAttribute("aria-modal", "true");
  boxEl.tabIndex = -1;
  if (options.ariaLabel ?? options.title) {
    boxEl.setAttribute("aria-label", (options.ariaLabel ?? options.title)!);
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
    syncBackgroundScrollLockAndSterileState();
    options.onClose?.();
    restoreFocusAfterClose(previousActiveEl);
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

  entryRef = {
    id,
    boxEl,
    closeOnEscape,
    closeOnBack,
    pageScoped,
    previousActiveEl,
    close
  };
  modalStack.push(entryRef);
  host.appendChild(overlayEl);
  syncBackgroundScrollLockAndSterileState();

  const handle: ModalHandle = { id, overlayEl, boxEl, bodyEl, close };
  options.render(bodyEl, handle);

  // Focus dialog container (tabIndex = -1) if render() did not explicitly focus a child;
  // NEVER auto-focuses text inputs so iPadOS/Android soft keyboards never pop unsolicited.
  if (typeof document !== "undefined" && !boxEl.contains(document.activeElement)) {
    try {
      boxEl.focus({ preventScroll: true });
    } catch {
      // Ignore synthetic environment focus errors
    }
  }

  return handle;
}

export function resolveExplicitConfirmVerb(
  confirmLabel: string | undefined,
  tone: ConfirmTone
): string {
  const normalized = (confirmLabel ?? "").trim().toUpperCase();
  if (!BANNED_STANDALONE_CONFIRM_VERBS.has(normalized)) {
    return normalized;
  }
  if (tone === "danger") return "DELETE";
  if (tone === "success") return "VERIFY";
  return "APPLY";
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

    const tone = options.tone ?? "danger";
    const resolvedConfirmLabel = resolveExplicitConfirmVerb(
      options.confirmLabel,
      tone
    );

    const handleRef = openCustomModal({
      hideHeader: true,
      ariaLabel: options.title ?? resolvedConfirmLabel,
      size: "sm",
      // Class 1 Safety & Destructive Confirmations block accidental backdrop dismissal by default
      closeOnBackdrop: options.closeOnBackdrop ?? false,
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
        confirmBtn.className =
          tone === "danger"
            ? "btn-danger"
            : tone === "success"
              ? "btn-success"
              : "btn-primary";
        confirmBtn.textContent = resolvedConfirmLabel;
        confirmBtn.addEventListener("click", () => finish(true, handle));

        // Blind-Reach Spatial Polarity: Safe CANCEL always Left, Action Verb always Right
        actionsEl.append(cancelBtn, confirmBtn);
        bodyEl.append(msgEl, actionsEl);
      }
    });
    handleRef.overlayEl.classList.add("is-top-confirm");
  });
}

export interface Class2BDirtyGuardHandle {
  readonly requestClose: () => void;
  readonly closeCleanly: () => void;
  readonly dispose: () => void;
}

export function attachClass2BDirtyGuard(
  handle: ModalHandle,
  isDirty: () => boolean,
  options?: { readonly message?: string; readonly keepLabel?: string; readonly discardLabel?: string }
): Class2BDirtyGuardHandle {
  let allowClose = false;
  let promptOpen = false;
  let unregister: (() => void) | null = null;

  const armInterceptor = (): void => {
    unregister?.();
    unregister = registerDismissibleOverlay(
      `${handle.id}__class2b_guard`,
      () => {
        if (allowClose || !handle.overlayEl.isConnected) return;
        if (isDirty()) armInterceptor();
        requestClose();
      },
      { boxEl: handle.boxEl }
    );
  };

  const dispose = (): void => {
    observer?.disconnect();
    unregister?.();
    unregister = null;
  };

  const closeCleanly = (): void => {
    allowClose = true;
    dispose();
    handle.close();
  };

  const requestClose = (): void => {
    if (allowClose || !isDirty()) return closeCleanly();
    if (promptOpen) return;
    promptOpen = true;
    void openConfirmModal({
      title: "DISCARD UNSAVED CHANGES",
      message: options?.message ?? "DISCARD UNSAVED CHANGES?",
      cancelLabel: options?.keepLabel ?? "KEEP EDITING",
      confirmLabel: options?.discardLabel ?? "DISCARD",
      tone: "danger",
      closeOnBackdrop: false
    }).then((discard) => {
      promptOpen = false;
      if (discard) closeCleanly();
    });
  };

  armInterceptor();
  handle.boxEl.querySelector(".modal-close-x")?.addEventListener(
    "click",
    (ev: Event) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      requestClose();
    },
    true
  );
  handle.overlayEl.addEventListener("click", (ev: MouseEvent) => {
    if (ev.target === handle.overlayEl && !isDirty()) closeCleanly();
  });
  const observer =
    typeof MutationObserver !== "undefined" && handle.overlayEl.parentElement
      ? new MutationObserver(() => {
          if (!handle.overlayEl.isConnected) dispose();
        })
      : null;
  if (observer && handle.overlayEl.parentElement) {
    observer.observe(handle.overlayEl.parentElement, { childList: true });
  }
  return { requestClose, closeCleanly, dispose };
}
