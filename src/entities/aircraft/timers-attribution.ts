import { getHomeStation3 } from "@entities/profile/store";
import { LIMITS } from "@shared/config/constants";
import { formatTime24, getStationTimezone } from "@shared/lib/format";

export interface AircraftTimer {
  readonly id: string;
  readonly label: string;
  readonly endsAt: number;
  readonly durationSec: number;
  readonly createdBy: string;
}

export interface SyncedItemAttribution {
  readonly updatedBy?: string;
  readonly updatedAt?: number;
  readonly openedBy?: string;
  readonly etopsSignificant?: boolean;
}

export type LeftRailAlertTier = "red" | "amber" | "blue" | "nominal";

export interface PeerAttributionCandidate {
  readonly openedBy?: string;
  readonly done?: boolean;
  readonly isOpen?: boolean;
}

export interface OpenPeerAttributionSummary {
  readonly openCount: number;
  readonly peerOpenCount: number;
  readonly peerNames: readonly string[];
}

export function cleanMechanicCallsign(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\.+$/g, "")
    .replace(/[^A-Z0-9 /'-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 22)
    .trim();
}

export function formatUtcHhMmZ(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}Z`;
}

export function sanitizeItemAttribution(
  raw: unknown
): SyncedItemAttribution | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as {
    readonly updatedBy?: unknown;
    readonly updatedAt?: unknown;
    readonly openedBy?: unknown;
    readonly etopsSignificant?: unknown;
  };
  const updatedBy = cleanMechanicCallsign(obj.updatedBy);
  const openedBy = cleanMechanicCallsign(obj.openedBy);
  const tsNum = Number(obj.updatedAt);
  const updatedAt =
    Number.isFinite(tsNum) && tsNum > 0 ? Math.floor(tsNum) : undefined;
  const etopsSignificant = obj.etopsSignificant === true;

  if (!updatedBy && !openedBy && updatedAt === undefined && !etopsSignificant) {
    return null;
  }
  return {
    ...(updatedBy ? { updatedBy } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(openedBy ? { openedBy } : {}),
    ...(etopsSignificant ? { etopsSignificant: true } : {})
  };
}

export function sanitizeCowlDoorMetaMap(
  raw: unknown
): Readonly<Record<string, SyncedItemAttribution>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SyncedItemAttribution> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 64) break;
    const cleanKey = key.trim().slice(0, 48);
    if (
      !cleanKey ||
      cleanKey === "__proto__" ||
      cleanKey === "constructor" ||
      cleanKey === "prototype"
    ) {
      continue;
    }
    const attr = sanitizeItemAttribution(val);
    if (attr) {
      out[cleanKey] = attr;
      count += 1;
    }
  }
  return out;
}

export function formatPassiveAttribution(
  item:
    | {
        readonly updatedBy?: string;
        readonly updatedAt?: number;
      }
    | null
    | undefined,
  options: { readonly allowCrewName: boolean; readonly stationRaw?: string }
): string {
  if (
    !item ||
    typeof item.updatedAt !== "number" ||
    !Number.isFinite(item.updatedAt) ||
    item.updatedAt <= 0
  ) {
    return "";
  }
  const tz = getStationTimezone(options.stationRaw || getHomeStation3());
  const local = formatTime24(item.updatedAt, tz);
  if (options.allowCrewName) {
    const name = cleanMechanicCallsign(item.updatedBy);
    if (name && name !== "MECH") {
      return `${name} • ${local}`;
    }
  }
  return local;
}

export function summarizeOpenPeerAttribution(
  items: readonly PeerAttributionCandidate[],
  currentMechanicName: string
): OpenPeerAttributionSummary {
  const self = cleanMechanicCallsign(currentMechanicName);
  let openCount = 0;
  let peerOpenCount = 0;
  const peerSet = new Set<string>();

  for (const item of items) {
    if (!item) continue;
    const isOpen =
      typeof item.isOpen === "boolean"
        ? item.isOpen
        : typeof item.done === "boolean"
          ? !item.done
          : true;
    if (!isOpen) continue;

    openCount += 1;
    const opener = cleanMechanicCallsign(item.openedBy);
    if (opener && opener !== "MECH" && opener !== self) {
      peerOpenCount += 1;
      peerSet.add(opener);
    }
  }

  return {
    openCount,
    peerOpenCount,
    peerNames: Array.from(peerSet)
  };
}

export function sortAircraftTimers(
  timers: readonly AircraftTimer[]
): AircraftTimer[] {
  return [...timers].sort(
    (a, b) => a.endsAt - b.endsAt || a.id.localeCompare(b.id)
  );
}

export function sanitizeAircraftTimers(
  raw: unknown,
  suppressedIds?: ReadonlySet<string>
): AircraftTimer[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: AircraftTimer[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    if (!id || seen.has(id) || suppressedIds?.has(id)) continue;

    const endsAtNum = Number(obj.endsAt);
    const durNum = Number(obj.durationSec);
    if (!Number.isFinite(endsAtNum) || endsAtNum <= 0) continue;
    if (!Number.isFinite(durNum) || durNum < 1) continue;

    const label =
      String(obj.label ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, " ")
        .slice(0, 40) || "TIMER";
    const createdBy = cleanMechanicCallsign(obj.createdBy) || "MECH";

    seen.add(id);
    valid.push({
      id,
      label,
      endsAt: Math.floor(endsAtNum),
      durationSec: Math.min(359_940, Math.max(1, Math.floor(durNum))),
      createdBy
    });
  }

  return sortAircraftTimers(valid).slice(0, LIMITS.MAX_AIRCRAFT_TIMERS);
}

export function nextSequentialTimerLabel(
  existingTimers: readonly Pick<AircraftTimer, "label">[]
): string {
  const used = new Set(
    existingTimers.map((t) => t.label.trim().toUpperCase())
  );
  for (let n = 1; n <= 99; n += 1) {
    const candidate = `TIMER ${n}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  return `TIMER ${existingTimers.length + 1}`;
}

export function validateAndParseTimerInput(
  rawHh: string,
  rawMm: string,
  rawDesc: string,
  existingTimers: readonly AircraftTimer[]
):
  | { readonly ok: true; readonly durationSec: number; readonly label: string }
  | { readonly ok: false; readonly error: string } {
  if (existingTimers.length >= LIMITS.MAX_AIRCRAFT_TIMERS) {
    return { ok: false, error: "MAXIMUM 5 TIMERS PER AIRCRAFT" };
  }

  const hhTrim = rawHh.trim();
  const mmTrim = rawMm.trim();
  if (!/^\d{0,2}$/.test(hhTrim) || !/^\d{0,2}$/.test(mmTrim)) {
    return { ok: false, error: "ENTER HOURS OR MINUTES" };
  }

  const hh = hhTrim ? Number(hhTrim) : 0;
  const mm = mmTrim ? Number(mmTrim) : 0;

  if (mm > 59) {
    return { ok: false, error: "ENTER MINUTES 00–59 (USE HH FOR HOURS)" };
  }
  if (hh < 0 || hh > 99) {
    return { ok: false, error: "ENTER HOURS 00–99" };
  }

  const durationSec = hh * 3_600 + mm * 60;
  if (durationSec <= 0) {
    return { ok: false, error: "ENTER HOURS OR MINUTES" };
  }

  const cleanDesc = rawDesc
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ")
    .slice(0, 40);
  const label = cleanDesc || nextSequentialTimerLabel(existingTimers);

  return { ok: true, durationSec, label };
}

function formatHmsFromSeconds(totalSeconds: number): string {
  const clamped = Math.min(359_999, Math.max(0, Math.floor(totalSeconds)));
  const hh = Math.floor(clamped / 3_600);
  const mm = Math.floor((clamped % 3_600) / 60);
  const ss = clamped % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function formatTimerDisplay(
  endsAt: number,
  nowMs = Date.now()
): { readonly text: string; readonly isOverdue: boolean } {
  if (nowMs < endsAt) {
    const remSec = Math.max(1, Math.ceil((endsAt - nowMs) / 1_000));
    return { text: formatHmsFromSeconds(remSec), isOverdue: false };
  }
  const overSec = Math.max(0, Math.floor((nowMs - endsAt) / 1_000));
  return { text: `+${formatHmsFromSeconds(overSec)}`, isOverdue: true };
}

export function hasOverdueAircraftTimer(
  timers: readonly AircraftTimer[] | undefined,
  nowMs = Date.now()
): boolean {
  return Boolean(timers && timers.some((t) => nowMs >= t.endsAt));
}

export function resolveLeftRailAlertTier(
  params: {
    readonly hasOpenSafetyItem: boolean;
    readonly timers?: readonly AircraftTimer[];
    readonly hasUnreadComms: boolean;
  },
  nowMs = Date.now()
): LeftRailAlertTier {
  if (params.hasOpenSafetyItem) return "red";
  if (hasOverdueAircraftTimer(params.timers, nowMs)) return "amber";
  if (params.hasUnreadComms) return "blue";
  return "nominal";
}

// Ephemeral suppression set for locally staged 5s undo deletes so unrelated peer syncs never resurrect mid-countdown
const suppressedTimersByTail = new Map<string, Set<string>>();

export function stageSuppressedTimerId(tailRaw: string, timerId: string): void {
  const tail = tailRaw.trim().toUpperCase();
  if (!tail || !timerId) return;
  let bucket = suppressedTimersByTail.get(tail);
  if (!bucket) {
    bucket = new Set<string>();
    suppressedTimersByTail.set(tail, bucket);
  }
  bucket.add(timerId);
}

export function unstageSuppressedTimerId(tailRaw: string, timerId: string): void {
  const tail = tailRaw.trim().toUpperCase();
  const bucket = suppressedTimersByTail.get(tail);
  if (!bucket) return;
  bucket.delete(timerId);
  if (bucket.size === 0) {
    suppressedTimersByTail.delete(tail);
  }
}

export function clearSuppressedTimersForTail(tailRaw: string): void {
  suppressedTimersByTail.delete(tailRaw.trim().toUpperCase());
}

export function getSuppressedTimerIdsForTail(
  tailRaw: string
): ReadonlySet<string> | undefined {
  return suppressedTimersByTail.get(tailRaw.trim().toUpperCase());
}

// Lightweight 1-second UI tick coordinator (0% idle CPU when 0 timers exist; zero IDB/network writes)
type TimerTickListener = (nowMs: number) => void;

const tickListeners = new Set<TimerTickListener>();
let activeTimerCountProvider: (() => number) | null = null;
let tickIntervalId: ReturnType<typeof setInterval> | null = null;
let visibilityBound = false;

function notifyTickListeners(nowMs = Date.now()): void {
  for (const fn of Array.from(tickListeners)) {
    try {
      fn(nowMs);
    } catch {
      // Isolate listener exceptions
    }
  }
}

export function registerActiveTimerCountProvider(provider: () => number): void {
  activeTimerCountProvider = provider;
  syncAircraftTimerTickLoop();
}

export function syncAircraftTimerTickLoop(): void {
  const totalTimers = activeTimerCountProvider ? activeTimerCountProvider() : 0;
  const shouldRun = tickListeners.size > 0 && totalTimers > 0;

  if (shouldRun && !tickIntervalId) {
    tickIntervalId = setInterval(() => {
      const latestTotal = activeTimerCountProvider ? activeTimerCountProvider() : 0;
      if (latestTotal <= 0 || tickListeners.size === 0) {
        syncAircraftTimerTickLoop();
        return;
      }
      notifyTickListeners(Date.now());
    }, 1_000);
  } else if (!shouldRun && tickIntervalId) {
    clearInterval(tickIntervalId);
    tickIntervalId = null;
  }

  if (!visibilityBound && typeof document !== "undefined") {
    visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && tickListeners.size > 0) {
        const latestTotal = activeTimerCountProvider ? activeTimerCountProvider() : 0;
        if (latestTotal > 0) {
          notifyTickListeners(Date.now());
        }
      }
    });
  }
}

export function subscribeAircraftTimerTicks(
  listener: TimerTickListener
): () => void {
  tickListeners.add(listener);
  syncAircraftTimerTickLoop();
  return (): void => {
    tickListeners.delete(listener);
    syncAircraftTimerTickLoop();
  };
}
