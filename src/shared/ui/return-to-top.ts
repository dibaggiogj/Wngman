import type { PageId } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";

export const RETURN_TO_TOP_SCROLL_THRESHOLD_PX = 320;

const RESTORABLE_SCROLL_PAGES = new Set<PageId>([
  "library",
  "weather",
  "lobbies",
  "profile"
]);

const savedScrollByPage = new Map<PageId, number>();
let btnEl: HTMLButtonElement | null = null;
let currentPage: PageId = "home";
let boundOnce = false;

export function savePageScrollPosition(page: PageId, scrollTop: number): void {
  if (RESTORABLE_SCROLL_PAGES.has(page)) {
    savedScrollByPage.set(page, Math.max(0, Math.floor(scrollTop)));
  }
}

export function resolveInitialScrollForNavigation(
  fromPage: PageId,
  toPage: PageId,
  currentScrollTop: number
): number {
  if (fromPage !== toPage) {
    savePageScrollPosition(fromPage, currentScrollTop);
  }
  // AIRCRAFT OVERVIEW always resets to 0 on tail switch and sub-page returns
  if (toPage === "overview") {
    return 0;
  }
  if (RESTORABLE_SCROLL_PAGES.has(toPage)) {
    return savedScrollByPage.get(toPage) ?? 0;
  }
  return 0;
}

export function resetSavedScrollPositions(): void {
  savedScrollByPage.clear();
}

function shouldShowReturnToTopButton(mainScroll: HTMLElement): boolean {
  return (
    currentPage !== "comms" &&
    mainScroll.scrollTop >= RETURN_TO_TOP_SCROLL_THRESHOLD_PX
  );
}

export function syncReturnToTopVisibility(activePage?: PageId): void {
  if (activePage) {
    currentPage = activePage;
  }
  if (typeof document === "undefined" || !btnEl) return;
  const mainScroll = document.getElementById("main-scroll");
  if (!mainScroll) {
    btnEl.classList.add("hidden");
    return;
  }
  const visible = shouldShowReturnToTopButton(mainScroll);
  btnEl.classList.toggle("hidden", !visible);
}

export function initReturnToTopControl(): void {
  if (boundOnce || typeof document === "undefined") return;
  const mainScroll = document.getElementById("main-scroll");
  if (!mainScroll) return;
  boundOnce = true;

  const existing = document.getElementById("btn-return-to-top");
  if (existing) existing.remove();

  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "btn-return-to-top";
  btn.className = "return-to-top-btn hidden";
  btn.title = "RETURN TO TOP";
  btn.setAttribute("aria-label", "RETURN TO TOP");
  btn.appendChild(createUiIcon("arrowToTop"));

  btn.addEventListener("click", () => {
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof mainScroll.scrollTo === "function") {
      mainScroll.scrollTo({
        top: 0,
        behavior: prefersReduced ? "auto" : "smooth"
      });
    } else {
      mainScroll.scrollTop = 0;
    }
    if (prefersReduced) {
      mainScroll.scrollTop = 0;
    }
    savePageScrollPosition(currentPage, 0);
    syncReturnToTopVisibility();
  });

  document.body.appendChild(btn);
  btnEl = btn;

  mainScroll.addEventListener(
    "scroll",
    () => {
      savePageScrollPosition(currentPage, mainScroll.scrollTop);
      syncReturnToTopVisibility();
    },
    { passive: true }
  );

  syncReturnToTopVisibility();
}
