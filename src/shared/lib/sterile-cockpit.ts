import { emitAppEvent, onAppEvent, type PageId } from "@shared/lib/events";

const STERILE_RAMP_PAGES = new Set<PageId>(["cowls", "loto"]);

let activePage: PageId = "home";
let modalStackOpen = false;
let voiceDictationOpen = false;
const activeOverlays = new Set<string>();
let activeVoiceProvider: (() => boolean) | null = null;
let boundOnce = false;
let lastComputedActive = false;

function recomputeAndNotify(): void {
  const next = isSterileCockpitActive();
  if (next !== lastComputedActive) {
    lastComputedActive = next;
    emitAppEvent("sterile_cockpit_changed", { active: next });
  }
}

function ensureLifecycleBound(): void {
  if (boundOnce) return;
  boundOnce = true;

  onAppEvent("navigate", ({ page }) => {
    activePage = page;
    recomputeAndNotify();
  });

  onAppEvent("voice_dictation_active", ({ active }) => {
    voiceDictationOpen = active;
    recomputeAndNotify();
  });
}

export function registerSterileVoiceStateProvider(
  provider: () => boolean
): void {
  ensureLifecycleBound();
  activeVoiceProvider = provider;
  recomputeAndNotify();
}

export function notifySterileVoiceStateMayHaveChanged(): void {
  ensureLifecycleBound();
  recomputeAndNotify();
}

export function setSterileModalStackActive(active: boolean): void {
  ensureLifecycleBound();
  if (modalStackOpen === active) return;
  modalStackOpen = active;
  recomputeAndNotify();
}

export function setSterileOverlayActive(
  overlayKey: string,
  active: boolean
): void {
  ensureLifecycleBound();
  const changed = active
    ? !activeOverlays.has(overlayKey) && Boolean(activeOverlays.add(overlayKey))
    : activeOverlays.delete(overlayKey);
  if (changed) {
    recomputeAndNotify();
  }
}

export function syncSterileActivePage(page: PageId): void {
  ensureLifecycleBound();
  if (activePage === page) return;
  activePage = page;
  recomputeAndNotify();
}

export function isSterileCockpitActive(): boolean {
  ensureLifecycleBound();
  if (STERILE_RAMP_PAGES.has(activePage)) return true;
  if (modalStackOpen || activeOverlays.size > 0) return true;
  if (voiceDictationOpen) return true;
  if (activeVoiceProvider?.()) return true;
  if (typeof document !== "undefined") {
    if (document.querySelector("#downlock-dictation-hud:not(.hidden)")) {
      return true;
    }
    if (document.querySelector("#downlock-pocket-lock:not(.hidden)")) {
      return true;
    }
  }
  return false;
}
