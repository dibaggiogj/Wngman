const SOFT_KEYBOARD_MIN_INSET_PX = 80;

let boundOnce = false;
let focusScrollRafId: number | null = null;

function isLiftableFormControl(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
    return false;
  }
  if (tag === "INPUT") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    if (
      type === "checkbox" ||
      type === "radio" ||
      type === "range" ||
      type === "file" ||
      type === "button" ||
      type === "hidden"
    ) {
      return false;
    }
  }
  return Boolean(el.closest("#page-comms, .modal-box, .dictation-hud-card"));
}

function scheduleFocusedControlIntoView(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (focusScrollRafId !== null) {
    window.cancelAnimationFrame(focusScrollRafId);
  }
  focusScrollRafId = window.requestAnimationFrame(() => {
    focusScrollRafId = null;
    const active = document.activeElement;
    if (!isLiftableFormControl(active)) return;
    if (typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}

export function syncVisualViewportVars(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const root = document.documentElement;
  const vv = window.visualViewport;
  const layoutH =
    window.innerHeight || root.clientHeight || (vv ? vv.height : 0);
  if (!vv || !(vv.height > 0)) {
    if (layoutH > 0) {
      root.style.setProperty("--vvh", `${Math.round(layoutH)}px`);
    } else {
      root.style.removeProperty("--vvh");
    }
    root.style.setProperty("--vv-kb-inset", "0px");
    root.classList.remove("is-soft-kb-open");
    return;
  }

  const vvhPx = Math.max(120, Math.round(vv.height));
  const kbInsetPx = Math.max(
    0,
    Math.round(layoutH - vv.height - (vv.offsetTop || 0))
  );
  const kbOpen = kbInsetPx >= SOFT_KEYBOARD_MIN_INSET_PX;
  root.style.setProperty("--vvh", `${vvhPx}px`);
  root.style.setProperty("--vv-kb-inset", `${kbInsetPx}px`);
  root.classList.toggle("is-soft-kb-open", kbOpen);
  if (kbOpen) {
    scheduleFocusedControlIntoView();
  }
}

export function initViewportKeyboardLift(): void {
  if (boundOnce || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  boundOnce = true;
  syncVisualViewportVars();

  const onViewportChange = (): void => {
    syncVisualViewportVars();
  };

  window.addEventListener("resize", onViewportChange, { passive: true });
  window.visualViewport?.addEventListener("resize", onViewportChange, {
    passive: true
  });
  window.visualViewport?.addEventListener("scroll", onViewportChange, {
    passive: true
  });

  document.addEventListener("focusin", (ev: FocusEvent) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!isLiftableFormControl(target)) return;
    scheduleFocusedControlIntoView();
  });
}
