import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export const QUICK_PING_COLORS = ["neutral", "green", "amber", "red"] as const;
export type QuickPingColor = (typeof QUICK_PING_COLORS)[number];

export const QUICK_PING_MAX_CHARS = 18;
export const MIN_QUICK_PINGS = 1;
export const MAX_QUICK_PINGS = 10;
export const QUICK_PINGS_IDB_KEY = "quick_pings_v1" as const;

export interface QuickPingChip {
  readonly id: string;
  readonly label: string;
  readonly color: QuickPingColor;
}

export interface StoredQuickPingsRecord {
  readonly key: typeof QUICK_PINGS_IDB_KEY;
  readonly chips: readonly QuickPingChip[];
  readonly updatedAt: number;
}

const VALID_PING_COLOR_SET = new Set<string>(QUICK_PING_COLORS);
const BIDI_AND_CTRL_RE = /[\p{Cc}\p{Cf}]/gu;

/**
 * 7 carrier-agnostic starter Quick-Ping chips (strictly omitting `NEED HANDS`).
 */
export function createDefaultQuickPings(): QuickPingChip[] {
  return [
    { id: "qp_clear", label: "CLEAR", color: "green" },
    { id: "qp_copy", label: "COPY", color: "green" },
    { id: "qp_ready", label: "READY", color: "green" },
    { id: "qp_stand_by", label: "STAND BY", color: "amber" },
    { id: "qp_hold", label: "HOLD", color: "amber" },
    { id: "qp_on_my_way", label: "ON MY WAY", color: "amber" },
    { id: "qp_stop_abort", label: "STOP / ABORT", color: "red" }
  ];
}

export function isValidQuickPingColor(raw: unknown): raw is QuickPingColor {
  return typeof raw === "string" && VALID_PING_COLOR_SET.has(raw);
}

export function sanitizeQuickPingLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(BIDI_AND_CTRL_RE, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 /+&#.-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, QUICK_PING_MAX_CHARS)
    .trim();
}

export function sanitizeQuickPingList(raw: unknown, fallbackToDefaults = true): QuickPingChip[] {
  if (!Array.isArray(raw)) {
    return fallbackToDefaults ? createDefaultQuickPings() : [];
  }

  const seenIds = new Set<string>();
  const out: QuickPingChip[] = [];

  for (const entry of raw) {
    if (out.length >= MAX_QUICK_PINGS) break;
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as {
      readonly id?: unknown;
      readonly label?: unknown;
      readonly color?: unknown;
    };
    const label = sanitizeQuickPingLabel(obj.label);
    if (!label) continue;

    const rawId =
      typeof obj.id === "string"
        ? obj.id
            .trim()
            .replace(/[^A-Za-z0-9_-]/g, "")
            .slice(0, 48)
        : "";
    let id = rawId || makeId("qp");
    if (seenIds.has(id)) {
      id = makeId("qp");
    }
    seenIds.add(id);

    const color: QuickPingColor = isValidQuickPingColor(obj.color) ? obj.color : "neutral";

    out.push({ id, label, color });
  }

  if (out.length < MIN_QUICK_PINGS && fallbackToDefaults) {
    return createDefaultQuickPings();
  }
  return out;
}

let cachedChips: QuickPingChip[] = createDefaultQuickPings();
let hydratedOnce = false;
let initPromise: Promise<readonly QuickPingChip[]> | null = null;
const quickPingListeners = new Set<() => void>();

function notifyQuickPingListeners(): void {
  for (const fn of Array.from(quickPingListeners)) {
    try {
      fn();
    } catch {
      // Isolate listener errors
    }
  }
}

onAppEvent("storage_reset_pre_teardown", () => {
  cachedChips = createDefaultQuickPings();
  hydratedOnce = false;
  initPromise = null;
  notifyQuickPingListeners();
});

onAppEvent("profile_changed", () => {
  if (hydratedOnce) {
    void initQuickPingsStore();
  }
});

export function onQuickPingsChange(listener: () => void): () => void {
  quickPingListeners.add(listener);
  return (): void => {
    quickPingListeners.delete(listener);
  };
}

export async function initQuickPingsStore(): Promise<readonly QuickPingChip[]> {
  const stored = await idbGet<Partial<StoredQuickPingsRecord>>(
    IDB_STORES.PROFILE_PREFS,
    QUICK_PINGS_IDB_KEY
  );
  cachedChips = stored?.chips
    ? sanitizeQuickPingList(stored.chips, true)
    : createDefaultQuickPings();
  hydratedOnce = true;
  notifyQuickPingListeners();
  return cachedChips;
}

export async function ensureQuickPingsLoaded(): Promise<readonly QuickPingChip[]> {
  if (hydratedOnce) return cachedChips;
  if (!initPromise) {
    initPromise = initQuickPingsStore().finally(() => {
      initPromise = null;
    });
  }
  return initPromise;
}

export function getQuickPings(): readonly QuickPingChip[] {
  return cachedChips;
}

export async function saveQuickPings(
  nextRaw: readonly Partial<QuickPingChip>[]
): Promise<readonly QuickPingChip[]> {
  const clean = sanitizeQuickPingList(nextRaw, true);
  const record: StoredQuickPingsRecord = {
    key: QUICK_PINGS_IDB_KEY,
    chips: clean,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.PROFILE_PREFS, record);
  cachedChips = clean;
  hydratedOnce = true;
  notifyQuickPingListeners();
  broadcastTabStoreMutation("profile");
  return cachedChips;
}

export async function resetQuickPingsToDefaults(): Promise<readonly QuickPingChip[]> {
  return saveQuickPings(createDefaultQuickPings());
}

export function exportQuickPingsSnapshot(): QuickPingChip[] {
  return cachedChips.map((c) => ({ ...c }));
}
