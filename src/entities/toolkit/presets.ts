import { markDurableUnsavedChange } from "@entities/profile/storage-health";
import { stripCalcCtrl } from "@entities/toolkit/custom-calc-parser";
import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { makeId, normalizeSmartInputText } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export const TOOL_PRESETS_IDB_KEY = "tool_presets_v1" as const;
export const MAX_TOOL_PRESETS_PER_KIND = 24;
export const MAX_TOOL_PRESET_NAME_LEN = 32;
export const MAX_TOOL_AXIS_LABEL_LEN = 16;

export type TorquePresetLengthUnit = "IN" | "MM";
export type TorquePresetUnit = "IN-LBS" | "FT-LBS" | "N·M";
export type MixPresetWeightUnit = "G" | "OZ" | "LBS" | "KG";

export interface InterpolatorPreset {
  readonly id: string;
  readonly name: string;
  readonly xLabel?: string;
  readonly yLabel?: string;
  readonly x1?: number;
  readonly y1?: number;
  readonly x2?: number;
  readonly y2?: number;
}

export interface TorquePreset {
  readonly id: string;
  readonly name: string;
  readonly lengthL: number;
  readonly lengthUnit: TorquePresetLengthUnit;
  readonly torqueUnit?: TorquePresetUnit;
}

export interface MixRatioPreset {
  readonly id: string;
  readonly name: string;
  readonly ratioA: number;
  readonly ratioB: number;
  readonly unit?: MixPresetWeightUnit;
}

export interface ElectricalPreset {
  readonly id: string;
  readonly name: string;
  readonly voltage: number;
  readonly ac?: boolean;
}

export interface TorqueLastState {
  readonly activePresetId?: string;
  readonly lengthL?: string;
  readonly lengthUnit: TorquePresetLengthUnit;
  readonly torqueUnit: TorquePresetUnit;
  readonly mode?: "set_wrench" | "check_applied";
}

export interface MixRatioLastState {
  readonly activePresetId?: string;
  readonly ratioA: string;
  readonly ratioB: string;
  readonly unit: MixPresetWeightUnit;
  readonly mode?: "target_total" | "given_part_a";
}

export interface ToolPresetsSnapshot {
  readonly interpolator: readonly InterpolatorPreset[];
  readonly torque: readonly TorquePreset[];
  readonly mixRatio: readonly MixRatioPreset[];
  readonly electrical: readonly ElectricalPreset[];
  readonly torqueLast?: TorqueLastState;
  readonly mixLast?: MixRatioLastState;
}

export interface StoredToolPresetsRecord extends ToolPresetsSnapshot {
  readonly key: typeof TOOL_PRESETS_IDB_KEY;
  readonly updatedAt: number;
}

export type ToolPresetKind = "interpolator" | "torque" | "mixRatio" | "electrical";

export const STARTER_MIX_PRESETS: readonly MixRatioPreset[] = (
  [
    [100, 10],
    [100, 12],
    [1, 1],
    [2, 1],
    [4, 1],
    [10, 1]
  ] as const
).map(([a, b]) => ({ id: `mix_${a}_${b}`, name: `${a}:${b}`, ratioA: a, ratioB: b }));

export const STARTER_ELECTRICAL_PRESETS: readonly ElectricalPreset[] = [
  { id: "elec_28v_dc", name: "28V DC", voltage: 28 },
  { id: "elec_115v_ac", name: "115V AC", voltage: 115, ac: true }
];

const TORQUE_LEN_UNITS = new Set<string>(["IN", "MM"]);
const TORQUE_UNITS = new Set<string>(["IN-LBS", "FT-LBS", "N·M"]);
const MIX_UNITS = new Set<string>(["G", "OZ", "LBS", "KG"]);

export function cleanToolkitUpper(raw: unknown, maxLen: number): string {
  return typeof raw === "string"
    ? normalizeSmartInputText(stripCalcCtrl(raw))
        .trim()
        .toUpperCase()
        .replace(/\s+/g, " ")
        .slice(0, maxLen)
        .trim()
    : "";
}

export function cleanToolkitRecordId(raw: unknown, prefix: string, seen: Set<string>): string {
  const s =
    typeof raw === "string"
      ? raw
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 48)
      : "";
  const id = !s || seen.has(s) ? makeId(prefix) : s;
  seen.add(id);
  return id;
}

const cleanUp = cleanToolkitUpper;

const fin = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : null;

const rnd4 = (n: number): number => Number(n.toFixed(4));

function sanitizeList<T>(
  raw: unknown,
  prefix: string,
  fallback: readonly T[] | null,
  mapObj: (o: Record<string, unknown>, id: string, name: string) => T | null
): T[] {
  if (!Array.isArray(raw)) return fallback ? [...fallback] : [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of raw) {
    if (out.length >= MAX_TOOL_PRESETS_PER_KIND) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const name = cleanUp(o.name, MAX_TOOL_PRESET_NAME_LEN);
    if (!name) continue;
    const built = mapObj(o, cleanToolkitRecordId(o.id, prefix, seen), name);
    if (built) out.push(built);
  }
  return out;
}

export const createDefaultToolPresetsSnapshot = (): ToolPresetsSnapshot => ({
  interpolator: [],
  torque: [],
  mixRatio: [...STARTER_MIX_PRESETS],
  electrical: [...STARTER_ELECTRICAL_PRESETS]
});

export const sanitizeInterpolatorPresets = (raw: unknown): InterpolatorPreset[] =>
  sanitizeList<InterpolatorPreset>(raw, "ip", null, (o, id, name) => {
    const xLabel = cleanUp(o.xLabel, MAX_TOOL_AXIS_LABEL_LEN);
    const yLabel = cleanUp(o.yLabel, MAX_TOOL_AXIS_LABEL_LEN);
    const pts = [fin(o.x1), fin(o.y1), fin(o.x2), fin(o.y2)];
    const anyPt =
      o.x1 !== undefined || o.y1 !== undefined || o.x2 !== undefined || o.y2 !== undefined;
    const allPt = pts.every((v): v is number => v !== null);
    if (anyPt && !allPt) return null;
    return {
      id,
      name,
      ...(xLabel ? { xLabel } : {}),
      ...(yLabel ? { yLabel } : {}),
      ...(allPt ? { x1: pts[0]!, y1: pts[1]!, x2: pts[2]!, y2: pts[3]! } : {})
    };
  });

export const sanitizeTorquePresets = (raw: unknown): TorquePreset[] =>
  sanitizeList<TorquePreset>(raw, "tq", null, (o, id, name) => {
    const lengthL = fin(o.lengthL);
    const lu = cleanUp(o.lengthUnit, 8);
    if (lengthL === null || lengthL <= 0 || lengthL > 10_000 || !TORQUE_LEN_UNITS.has(lu))
      return null;
    const tu = cleanUp(o.torqueUnit, 12);
    return {
      id,
      name,
      lengthL: rnd4(lengthL),
      lengthUnit: lu as TorquePresetLengthUnit,
      ...(TORQUE_UNITS.has(tu) ? { torqueUnit: tu as TorquePresetUnit } : {})
    };
  });

export const sanitizeMixRatioPresets = (raw: unknown, fb: boolean): MixRatioPreset[] =>
  sanitizeList<MixRatioPreset>(raw, "mx", fb ? STARTER_MIX_PRESETS : null, (o, id, name) => {
    const a = fin(o.ratioA);
    const b = fin(o.ratioB);
    if (a === null || b === null || a <= 0 || b <= 0 || a > 100_000 || b > 100_000) return null;
    const u = cleanUp(o.unit, 8);
    return {
      id,
      name,
      ratioA: rnd4(a),
      ratioB: rnd4(b),
      ...(MIX_UNITS.has(u) ? { unit: u as MixPresetWeightUnit } : {})
    };
  });

export const sanitizeElectricalPresets = (raw: unknown, fb: boolean): ElectricalPreset[] =>
  sanitizeList<ElectricalPreset>(
    raw,
    "el",
    fb ? STARTER_ELECTRICAL_PRESETS : null,
    (o, id, name) => {
      const v = fin(o.voltage);
      if (v === null || v <= 0 || v > 1_000_000) return null;
      return { id, name, voltage: rnd4(v), ...(o.ac === true ? { ac: true } : {}) };
    }
  );

function sanitizeTorqueLast(raw: unknown): TorqueLastState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const lu = cleanUp(o.lengthUnit, 8);
  const tu = cleanUp(o.torqueUnit, 12);
  const lengthL = cleanUp(o.lengthL, 16);
  const pid = typeof o.activePresetId === "string" ? o.activePresetId.trim().slice(0, 48) : "";
  const mode = o.mode === "check_applied" || o.mode === "set_wrench" ? o.mode : undefined;
  return {
    lengthUnit: (TORQUE_LEN_UNITS.has(lu) ? lu : "IN") as TorquePresetLengthUnit,
    torqueUnit: (TORQUE_UNITS.has(tu) ? tu : "IN-LBS") as TorquePresetUnit,
    ...(lengthL ? { lengthL } : {}),
    ...(pid ? { activePresetId: pid } : {}),
    ...(mode ? { mode } : {})
  };
}

function sanitizeMixLast(raw: unknown): MixRatioLastState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const u = cleanUp(o.unit, 8);
  const pid = typeof o.activePresetId === "string" ? o.activePresetId.trim().slice(0, 48) : "";
  const mode = o.mode === "given_part_a" || o.mode === "target_total" ? o.mode : undefined;
  return {
    ratioA: cleanUp(o.ratioA, 16) || "100",
    ratioB: cleanUp(o.ratioB, 16) || "10",
    unit: (MIX_UNITS.has(u) ? u : "G") as MixPresetWeightUnit,
    ...(pid ? { activePresetId: pid } : {}),
    ...(mode ? { mode } : {})
  };
}

export function sanitizeToolPresetsSnapshot(
  raw: unknown,
  fallbackStarters = true
): ToolPresetsSnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return createDefaultToolPresetsSnapshot();
  const o = raw as Record<string, unknown>;
  const torqueLast = sanitizeTorqueLast(o.torqueLast);
  const mixLast = sanitizeMixLast(o.mixLast);
  return {
    interpolator: sanitizeInterpolatorPresets(o.interpolator),
    torque: sanitizeTorquePresets(o.torque),
    mixRatio: sanitizeMixRatioPresets(o.mixRatio, fallbackStarters),
    electrical: sanitizeElectricalPresets(o.electrical, fallbackStarters),
    ...(torqueLast ? { torqueLast } : {}),
    ...(mixLast ? { mixLast } : {})
  };
}

export interface ToolkitPrefsStoreHandle<TVal> {
  readonly get: () => TVal;
  readonly hasRecord: () => boolean;
  readonly onChange: (fn: () => void) => () => void;
  readonly init: () => Promise<TVal>;
  readonly ensure: () => Promise<TVal>;
  readonly persist: (next: TVal, bumpUnsaved?: boolean) => Promise<void>;
}

export function createToolkitPrefsStore<TRec extends { readonly key: string }, TVal>(
  idbKey: TRec["key"],
  createEmpty: () => TVal,
  fromStored: (stored: Partial<TRec>) => TVal,
  toStored: (val: TVal, now: number) => TRec
): ToolkitPrefsStoreHandle<TVal> {
  let cached = createEmpty();
  let hydrated = false;
  let persisted = false;
  let inflight: Promise<TVal> | null = null;
  const subs = new Set<() => void>();
  const notify = (): void => {
    for (const fn of [...subs]) {
      try {
        fn();
      } catch {
        /* isolate */
      }
    }
  };

  onAppEvent("storage_reset_pre_teardown", () => {
    cached = createEmpty();
    hydrated = persisted = false;
    inflight = null;
    notify();
  });
  onAppEvent("library_changed", ({ scope }) => {
    if (hydrated && (scope === "toolkit" || scope === "all")) void init();
  });

  const init = async (): Promise<TVal> => {
    const stored = await idbGet<Partial<TRec>>(IDB_STORES.PROFILE_PREFS, idbKey);
    persisted = Boolean(stored);
    cached = stored ? fromStored(stored) : createEmpty();
    hydrated = true;
    notify();
    return cached;
  };

  return {
    get: () => cached,
    hasRecord: () => persisted,
    onChange: (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    init,
    ensure: () =>
      hydrated
        ? Promise.resolve(cached)
        : (inflight ??= init().finally(() => {
            inflight = null;
          })),
    persist: async (next, bumpUnsaved = true) => {
      await idbPut(IDB_STORES.PROFILE_PREFS, toStored(next, Date.now()));
      cached = next;
      hydrated = persisted = true;
      if (bumpUnsaved) await markDurableUnsavedChange(1);
      notify();
      broadcastTabStoreMutation("toolkit");
    }
  };
}

const presetsStore = createToolkitPrefsStore<StoredToolPresetsRecord, ToolPresetsSnapshot>(
  TOOL_PRESETS_IDB_KEY,
  createDefaultToolPresetsSnapshot,
  (stored) =>
    sanitizeToolPresetsSnapshot(
      stored,
      stored.mixRatio === undefined && stored.electrical === undefined
    ),
  (val, updatedAt) => ({ key: TOOL_PRESETS_IDB_KEY, ...val, updatedAt })
);

export const onToolPresetsChange = presetsStore.onChange;
export const initToolPresetsStore = presetsStore.init;
export const ensureToolPresetsLoaded = presetsStore.ensure;
export const getToolPresetsSnapshot = presetsStore.get;
export const exportToolPresetsForBackup = (): ToolPresetsSnapshot | undefined =>
  presetsStore.hasRecord() ? presetsStore.get() : undefined;

async function persistPresets(next: ToolPresetsSnapshot, bumpUnsaved: boolean): Promise<void> {
  await presetsStore.persist(sanitizeToolPresetsSnapshot(next, false), bumpUnsaved);
}

export async function saveTorqueLastState(state: TorqueLastState): Promise<void> {
  await ensureToolPresetsLoaded();
  await persistPresets({ ...presetsStore.get(), torqueLast: sanitizeTorqueLast(state) }, false);
}

export async function saveMixRatioLastState(state: MixRatioLastState): Promise<void> {
  await ensureToolPresetsLoaded();
  await persistPresets({ ...presetsStore.get(), mixLast: sanitizeMixLast(state) }, false);
}

export async function upsertToolPreset<K extends ToolPresetKind>(
  kind: K,
  draft: Omit<ToolPresetsSnapshot[K][number], "id">,
  existingId?: string
): Promise<
  | { readonly ok: true; readonly preset: ToolPresetsSnapshot[K][number] }
  | { readonly ok: false; readonly error: string }
> {
  const snap = await ensureToolPresetsLoaded();
  const list = [...snap[kind]] as ToolPresetsSnapshot[K][number][];
  const raw = [{ ...draft, id: existingId || makeId(kind.slice(0, 2)) }];
  const valid = (
    kind === "interpolator"
      ? sanitizeInterpolatorPresets(raw)
      : kind === "torque"
        ? sanitizeTorquePresets(raw)
        : kind === "mixRatio"
          ? sanitizeMixRatioPresets(raw, false)
          : sanitizeElectricalPresets(raw, false)
  )[0] as ToolPresetsSnapshot[K][number] | undefined;
  if (!valid) return { ok: false, error: "CHECK PRESET NAME & NUMERIC VALUES" };

  if (existingId) {
    const idx = list.findIndex((p) => p.id === existingId);
    if (idx < 0) return { ok: false, error: "PRESET NOT FOUND" };
    list[idx] = valid;
  } else {
    if (list.length >= MAX_TOOL_PRESETS_PER_KIND)
      return { ok: false, error: `MAX ${MAX_TOOL_PRESETS_PER_KIND} PRESETS` };
    list.push(valid);
  }
  await persistPresets({ ...snap, [kind]: list }, true);
  return { ok: true, preset: valid };
}

export async function deleteToolPresetWithUndo<K extends ToolPresetKind>(
  kind: K,
  id: string
): Promise<{ readonly name: string; readonly restore: () => Promise<void> } | null> {
  const snap = await ensureToolPresetsLoaded();
  const list = [...snap[kind]] as ToolPresetsSnapshot[K][number][];
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const removed = list[idx]!;
  list.splice(idx, 1);
  await persistPresets({ ...snap, [kind]: list }, true);
  return {
    name: removed.name,
    restore: async () => {
      const latest = await ensureToolPresetsLoaded();
      const cur = [...latest[kind]] as ToolPresetsSnapshot[K][number][];
      if (cur.some((p) => p.id === removed.id)) return;
      cur.splice(Math.min(idx, cur.length), 0, removed);
      await persistPresets({ ...latest, [kind]: cur }, true);
    }
  };
}
