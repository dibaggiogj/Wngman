import {
  getResolvedAircraftCowlCards,
  type AircraftLotoItem,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import { getActiveEtopsAtaChapters } from "@entities/profile/company-pack-prefs";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { resolveTaskEtopsSignificant } from "@shared/lib/etops-rules";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createStatusSilhouette } from "@shared/ui/icons";

export const INTERNAL_LOTO_ETOPS_SIG_KEY = "_ETOPS_SIG" as const;
const ETOPS_SIG_PULSE_DURATION_MS = 2_400;

const pulseTimersByAircraftId = new Map<
  string,
  ReturnType<typeof setTimeout>
>();

export function isInternalLotoMetaKey(rawKey: string): boolean {
  return rawKey.trim().toUpperCase() === INTERNAL_LOTO_ETOPS_SIG_KEY;
}

export function stripInternalLotoCustomEntries(
  custom: Readonly<Record<string, string>> | undefined
): [string, string][] {
  if (!custom) return [];
  const out: [string, string][] = [];
  for (const [label, val] of Object.entries(custom)) {
    if (!val || isInternalLotoMetaKey(label)) continue;
    out.push([label, val]);
  }
  return out;
}

export function sanitizeVisibleLotoCustomMap(
  custom: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [label, val] of stripInternalLotoCustomEntries(custom)) {
    const cleanVal = String(val).trim().toUpperCase().slice(0, 48);
    if (cleanVal) out[label] = cleanVal;
  }
  return out;
}

export function isLotoItemEtopsSignificant(
  item: Pick<AircraftLotoItem, "custom"> & {
    readonly etopsSignificant?: boolean;
  }
): boolean {
  return Boolean(
    item.etopsSignificant ||
      item.custom?.[INTERNAL_LOTO_ETOPS_SIG_KEY] === "1"
  );
}

export function isTaskTemplateEtopsSignificant(
  template: Pick<
    TaskTemplateRecord,
    "ataChapter" | "etopsScope" | "etopsSignificantOverride"
  >
): boolean {
  return resolveTaskEtopsSignificant({
    etopsScope: template.etopsScope,
    etopsSignificantOverride: template.etopsSignificantOverride,
    ata: template.ataChapter,
    etopsAtaChapters: getActiveEtopsAtaChapters()
  }).effective;
}

export function hasActiveAircraftEtopsSignificantItems(
  ac:
    | (Pick<
        AircraftTabRecord,
        "etops" | "fleet" | "syncedDoors" | "cowlDoorStates" | "loto"
      > & {
        readonly cowlDoorMeta?: AircraftTabRecord["cowlDoorMeta"];
      })
    | null
    | undefined
): boolean {
  if (!ac || !ac.etops) return false;
  if (ac.loto.some((item) => !item.done && isLotoItemEtopsSignificant(item))) {
    return true;
  }
  const cowlViews = getResolvedAircraftCowlCards(ac);
  return cowlViews.some(
    (view) =>
      view.state === "open" && Boolean(view.attribution?.etopsSignificant)
  );
}

export function clearAircraftEtopsSignificantPulses(): void {
  for (const timer of pulseTimersByAircraftId.values()) {
    clearTimeout(timer);
  }
  pulseTimersByAircraftId.clear();
}

onAppEvent("storage_reset_pre_teardown", clearAircraftEtopsSignificantPulses);

export function triggerAircraftEtopsSignificantPulse(aircraftId: string): void {
  if (!aircraftId) return;
  const existing = pulseTimersByAircraftId.get(aircraftId);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    pulseTimersByAircraftId.delete(aircraftId);
    emitAppEvent("aircraft_changed", {
      activeAircraftId: aircraftId,
      reason: "etops_sig_pulse_settled"
    });
  }, ETOPS_SIG_PULSE_DURATION_MS);
  pulseTimersByAircraftId.set(aircraftId, timer);
}

export function isAircraftEtopsSignificantPulsing(
  aircraftId: string
): boolean {
  return pulseTimersByAircraftId.has(aircraftId);
}

export function createEtopsSignificantTagEl(
  extraClass = ""
): HTMLSpanElement {
  const tag = document.createElement("span");
  tag.className = extraClass
    ? `etops-significant-tag ${extraClass}`
    : "etops-significant-tag";
  const textSpan = document.createElement("span");
  textSpan.textContent = "ETOPS SIGNIFICANT";
  tag.append(createStatusSilhouette("caution"), textSpan);
  return tag;
}

export function createEtopsSignificantBannerEl(id: string): HTMLDivElement {
  const banner = document.createElement("div");
  banner.id = id;
  banner.className = "etops-significant-banner hidden";
  banner.setAttribute("role", "status");
  const textSpan = document.createElement("span");
  textSpan.className = "etops-significant-banner-text";
  textSpan.textContent = "ETOPS SIGNIFICANT";
  banner.append(createStatusSilhouette("caution"), textSpan);
  return banner;
}

export function syncEtopsSignificantBannerEl(
  bannerEl: HTMLElement,
  ac: AircraftTabRecord | null | undefined
): boolean {
  const active = hasActiveAircraftEtopsSignificantItems(ac);
  bannerEl.classList.toggle("hidden", !active);
  bannerEl.classList.toggle(
    "is-pulsing",
    Boolean(active && ac && isAircraftEtopsSignificantPulsing(ac.id))
  );
  return active;
}
