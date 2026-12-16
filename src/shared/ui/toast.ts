import { createDomEl } from "@shared/ui/dom";
import { createUiIcon } from "@shared/ui/icons";
import {
  appendAtomicCommaList,
  setNonDanglingText
} from "@shared/ui/two-display-text";

export type ToastTone = "info" | "success" | "error";
export type ConfirmTone = "primary" | "danger" | "success";

export const TOAST_CUE_MS = 2_500;
export const TOAST_NOTICE_MS = 4_000;

const BANNED_STANDALONE_CONFIRM_VERBS = new Set<string>([
  "",
  "OK",
  "YES",
  "NO",
  "SUBMIT",
  "CONFIRM"
]);

const FOCUSABLE_SELECTOR = [
  "button:not(:disabled):not([tabindex='-1'])",
  "a[href]:not([tabindex='-1'])",
  "input:not(:disabled):not([type='hidden']):not([tabindex='-1'])",
  "select:not(:disabled):not([tabindex='-1'])",
  "textarea:not(:disabled):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function getFocusableModalDescendants(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      !el.classList.contains("hidden") &&
      !el.classList.contains("is-boundary-hidden") &&
      el.getAttribute("aria-hidden") !== "true"
  );
}

export function ensureModalHost(): HTMLElement {
  let host = document.getElementById("downlock-modal-root");
  if (!host) {
    host = createDomEl("div", "modal-root", undefined, "downlock-modal-root");
    document.body.appendChild(host);
  }
  return host;
}

export function restoreModalFocusAfterClose(
  nextTopBoxEl: HTMLElement | null | undefined,
  previousActiveEl: HTMLElement | null
): void {
  if (typeof document === "undefined") return;
  if (nextTopBoxEl && nextTopBoxEl.isConnected) {
    if (!nextTopBoxEl.contains(document.activeElement)) {
      try {
        nextTopBoxEl.focus({ preventScroll: true });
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

export function resolveDefaultToastDurationMs(
  message: string,
  tone: ToastTone
): number {
  return tone === "error" ||
    /MAX|LIMIT|OFFLINE|BLOCKED|REQUIRED|UNAVAILABLE|FAILED/i.test(message)
    ? TOAST_NOTICE_MS
    : TOAST_CUE_MS;
}

export function showToast(
  message: string,
  tone: ToastTone = "info",
  durationMs?: number
): void {
  if (typeof document === "undefined") return;

  let toastEl = document.getElementById("downlock-toast");
  if (!toastEl) {
    toastEl = createDomEl("div", undefined, undefined, "downlock-toast");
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
    document.getElementById("downlock-toast")?.classList.remove("show");
  }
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

export function appendConfirmFlashingWarningBanner(
  bodyEl: HTMLElement,
  flashingWarningItems: readonly string[] | undefined,
  flashingWarningText: string | undefined
): void {
  const atomicWarnItems = flashingWarningItems
    ? Array.from(
        new Set(flashingWarningItems.map((s) => s.trim()).filter(Boolean))
      )
    : [];
  if (atomicWarnItems.length === 0 && !flashingWarningText) return;

  const warnBanner = createDomEl("div", "closeout-cowl-warning");
  const makeTri = (): HTMLSpanElement => {
    const tri = createDomEl("span", "flash-warn-tri");
    tri.appendChild(createUiIcon("warningOutline"));
    return tri;
  };

  const warnCopy = createDomEl("span", "closeout-cowl-warning-text");
  if (atomicWarnItems.length > 0) {
    appendAtomicCommaList(warnCopy, atomicWarnItems);
    warnCopy.appendChild(document.createTextNode(" "));
    const verbSpan = createDomEl(
      "span",
      "atomic-modal-item",
      atomicWarnItems.length === 1 ? "WAS OPENED" : "WERE OPENED"
    );
    const sepSpan = createDomEl("span", "td-head-sep", " — ");
    const secSpan = createDomEl(
      "span",
      "td-head-s",
      "CONFIRM ALL LATCHES SECURE"
    );
    warnCopy.append(verbSpan, sepSpan, secSpan);
  } else if (flashingWarningText) {
    setNonDanglingText(warnCopy, flashingWarningText);
  }

  warnBanner.append(makeTri(), warnCopy, makeTri());
  bodyEl.appendChild(warnBanner);
}
