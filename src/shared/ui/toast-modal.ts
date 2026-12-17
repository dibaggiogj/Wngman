import {
  recordBreadcrumb,
  setDiagnosticsActiveModal
} from "@shared/lib/diagnostics";
import { setSterileModalStackActive } from "@shared/lib/sterile-cockpit";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  TOAST_CUE_MS,
  TOAST_NOTICE_MS,
  appendConfirmFlashingWarningBanner,
  dismissToast,
  ensureModalHost,
  getFocusableModalDescendants,
  resolveDefaultToastDurationMs,
  resolveExplicitConfirmVerb,
  restoreModalFocusAfterClose,
  showToast,
  type ConfirmTone,
  type ToastTone
} from "@shared/ui/toast";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export {
  TOAST_CUE_MS,
  TOAST_NOTICE_MS,
  dismissToast,
  resolveDefaultToastDurationMs,
  resolveExplicitConfirmVerb,
  showToast,
  type ConfirmTone,
  type ToastTone
};

export type ModalSize = "sm" | "md" | "lg" | "xl" | "fullscreen";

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
  readonly titleMeta?: string;
  readonly ariaLabel?: string;
  readonly size?: ModalSize;
  readonly hideHeader?: boolean;
  readonly confirmHeaderTitle?: string;
  readonly headerActionsEl?: HTMLElement;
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

let keyListenerBound = false;
let modalSeq = 0;
const modalStack: ActiveModalEntry[] = [];

function bindGlobalModalKeysOnce(): void {
  if (keyListenerBound || typeof window === "undefined") return;
  keyListenerBound = true;
  window.addEventListener("keydown", (event: KeyboardEvent) => {
    const top = modalStack[modalStack.length - 1];
    if (!top) return;

    if (event.key === "Escape") {
      if (!top.closeOnEscape || event.repeat) return;
      event.preventDefault();
      top.close();
      return;
    }

    if (event.key === "Tab" && top.boxEl && top.boxEl.isConnected) {
      const focusables = getFocusableModalDescendants(top.boxEl);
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
  const top = modalStack[modalStack.length - 1];
  setDiagnosticsActiveModal(top ? top.id : null);
  if (typeof document !== "undefined") {
    document
      .getElementById("main-scroll")
      ?.classList.toggle("is-modal-locked", active);
  }
  setSterileModalStackActive(active);
}

function restoreFocusFromTop(previousActiveEl: HTMLElement | null): void {
  restoreModalFocusAfterClose(
    modalStack[modalStack.length - 1]?.boxEl,
    previousActiveEl
  );
}

function closeEntriesFromStack(entries: readonly ActiveModalEntry[], sync = true): void {
  for (const entry of entries) {
    try {
      entry.close();
    } finally {
      const idx = modalStack.indexOf(entry);
      if (idx !== -1) modalStack.splice(idx, 1);
    }
  }
  if (sync) syncBackgroundScrollLockAndSterileState();
}

function closeExistingModalsWithId(targetId: string): void {
  closeEntriesFromStack(
    modalStack.filter((m) => m.id === targetId),
    false
  );
}

export function hasOpenModal(): boolean {
  return modalStack.length > 0;
}

export function closeTopModal(): boolean {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  closeEntriesFromStack([top]);
  return true;
}

export function requestBackDismissTopModal(): boolean {
  const top = modalStack[modalStack.length - 1];
  if (!top) return false;
  return !top.closeOnBack ? true : closeTopModal();
}

export function closePageScopedModals(): void {
  closeEntriesFromStack([...modalStack].reverse().filter((m) => m.pageScoped));
}

export function closeAllModals(): void {
  closeEntriesFromStack([...modalStack].reverse());
  modalStack.length = 0;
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
      restoreFocusFromTop(previousActiveEl);
    }
  };
  modalStack.push(entry);
  recordBreadcrumb(`MODAL:open:${id}`);
  syncBackgroundScrollLockAndSterileState();

  return (): void => {
    const idx = modalStack.indexOf(entry);
    if (idx !== -1) {
      modalStack.splice(idx, 1);
      syncBackgroundScrollLockAndSterileState();
      restoreFocusFromTop(previousActiveEl);
    }
  };
}

const PROMOTABLE_FOOTER_SELECTOR =
  ".modal-actions, .ac-status-modal-actions, .lib-blind-reach-actions";

function promoteModalStickyFooter(boxEl: HTMLElement, bodyEl: HTMLElement): void {
  if (
    typeof document !== "undefined" &&
    document.body.classList.contains("studio-mode-active")
  ) {
    return;
  }
  if (bodyEl.childElementCount === 0) {
    boxEl.querySelector(':scope > [data-promoted-modal-footer="true"]')?.remove();
    return;
  }
  const last = bodyEl.lastElementChild;
  if (!(last instanceof HTMLElement) || !last.matches(PROMOTABLE_FOOTER_SELECTOR)) {
    return;
  }
  boxEl.querySelector(':scope > [data-promoted-modal-footer="true"]')?.remove();
  last.classList.add("modal-footer");
  last.dataset.promotedModalFooter = "true";
  boxEl.appendChild(last);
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

  const overlayEl = createDomEl(
    "div",
    size === "fullscreen" ? "modal-overlay modal-overlay-fs" : "modal-overlay"
  );
  overlayEl.dataset.modalId = id;

  const boxEl = createDomEl("div", `modal-box modal-box-${size}`);
  boxEl.setAttribute("role", "dialog");
  boxEl.setAttribute("aria-modal", "true");
  boxEl.tabIndex = -1;
  if (options.ariaLabel ?? options.title) {
    boxEl.setAttribute("aria-label", (options.ariaLabel ?? options.title)!);
  }

  const bodyEl = createDomEl("div", "modal-body");

  let closed = false;
  let entryRef: ActiveModalEntry | null = null;
  let footerObserver: MutationObserver | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    footerObserver?.disconnect();
    footerObserver = null;
    if (entryRef) {
      const idx = modalStack.indexOf(entryRef);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
    }
    overlayEl.remove();
    syncBackgroundScrollLockAndSterileState();
    options.onClose?.();
    restoreFocusFromTop(previousActiveEl);
  };

  const headerTitle =
    !options.hideHeader && options.title
      ? options.title
      : options.confirmHeaderTitle;
  if (headerTitle) {
    const isConfirmHeader = Boolean(options.hideHeader && options.confirmHeaderTitle);
    const headEl = createDomEl(
      "div",
      isConfirmHeader
        ? "modal-confirm-head"
        : options.headerActionsEl
          ? "modal-head modal-head-archetype-c"
          : "modal-head"
    );
    const titleEl = createDomEl("h2", "modal-title");
    if (!isConfirmHeader && options.titlePrimary && options.titleSecondary) {
      setTwoDisplayHeading(
        titleEl,
        options.titlePrimary,
        options.titleSecondary,
        options.titleConnector ?? " "
      );
    } else {
      setNonDanglingText(titleEl, headerTitle);
    }

    const metaEl =
      !isConfirmHeader && options.titleMeta
        ? createDomEl("span", "modal-title-meta slashed-nums", options.titleMeta)
        : null;
    const closeBtn = createDomBtn(
      "btn-secondary modal-close-x",
      "✕",
      close,
      undefined,
      "CLOSE"
    );
    if (!isConfirmHeader && options.headerActionsEl) {
      options.headerActionsEl.classList.add("modal-head-util-slot");
      headEl.append(
        titleEl,
        ...(metaEl ? [metaEl] : []),
        options.headerActionsEl,
        closeBtn
      );
    } else {
      headEl.append(titleEl, ...(metaEl ? [metaEl] : []), closeBtn);
    }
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
  recordBreadcrumb(`MODAL:open:${id}`);
  host.appendChild(overlayEl);
  syncBackgroundScrollLockAndSterileState();

  const handle: ModalHandle = { id, overlayEl, boxEl, bodyEl, close };
  options.render(bodyEl, handle);
  if (size !== "fullscreen") {
    promoteModalStickyFooter(boxEl, bodyEl);
    if (typeof MutationObserver !== "undefined") {
      footerObserver = new MutationObserver(() => {
        if (!closed) promoteModalStickyFooter(boxEl, bodyEl);
      });
      footerObserver.observe(bodyEl, { childList: true });
    }
  }

  if (typeof document !== "undefined" && !boxEl.contains(document.activeElement)) {
    try {
      boxEl.focus({ preventScroll: true });
    } catch {
      // Ignore synthetic environment focus errors
    }
  }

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

    const tone = options.tone ?? "danger";
    const resolvedConfirmLabel = resolveExplicitConfirmVerb(
      options.confirmLabel,
      tone
    );

    const confirmTitle = options.title ?? resolvedConfirmLabel;
    const handleRef = openCustomModal({
      hideHeader: true,
      confirmHeaderTitle: confirmTitle,
      ariaLabel: confirmTitle,
      size: "sm",
      closeOnBackdrop: options.closeOnBackdrop ?? false,
      onClose: () => finish(false),
      render: (bodyEl, handle) => {
        appendConfirmFlashingWarningBanner(
          bodyEl,
          options.flashingWarningItems,
          options.flashingWarningText
        );

        const msgEl = createDomEl("div", "modal-message");
        if (options.renderMessage) {
          options.renderMessage(msgEl);
        } else {
          setNonDanglingText(msgEl, options.message);
        }

        const actionsEl = createDomEl("div", "modal-actions");
        const cancelBtn = createDomBtn(
          "btn-secondary",
          options.cancelLabel ?? "CANCEL",
          () => finish(false, handle)
        );
        const confirmBtn = createDomBtn(
          tone === "danger"
            ? "btn-danger"
            : tone === "success"
              ? "btn-success"
              : "btn-primary",
          resolvedConfirmLabel,
          () => finish(true, handle)
        );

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
