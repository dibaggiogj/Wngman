import { markDurableUnsavedChange } from "@entities/profile/storage-health";
import {
  CUSTOM_CALC_ANGLE_UNITS,
  CUSTOM_CALC_ICONS,
  CUSTOM_CALC_MODES,
  MAX_FORMULA_EXPR_LEN,
  MAX_FORMULA_VARS,
  parseEquationAst,
  stripCalcCtrl,
  type CustomCalcAngleUnit,
  type CustomCalcIconId,
  type CustomCalcMode
} from "@entities/toolkit/custom-calc-parser";
import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { makeId, normalizeSmartInputText } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export const CUSTOM_CALCS_IDB_KEY = "custom_calcs_v1" as const;
export const MAX_CUSTOM_CALCS = 32;
export const MAX_CUSTOM_CALC_NAME_LEN = 40;
export const MAX_CUSTOM_CALC_PURPOSE_LEN = 96;
export const MAX_CUSTOM_CALC_VAR_LABEL_LEN = 36;
export const MAX_CUSTOM_CALC_VAR_UNIT_LEN = 16;
export const MAX_CUSTOM_CALC_VAR_DEFAULT_LEN = 16;

export interface CustomCalcVariableMeta {
  readonly name: string;
  readonly label: string;
  readonly unit: string;
  readonly defaultValue?: string;
}

export interface CustomCalcDraft {
  readonly name: string;
  readonly purpose: string;
  readonly icon: CustomCalcIconId;
  readonly mode: CustomCalcMode;
  readonly angleUnit: CustomCalcAngleUnit;
  readonly expression: string;
  readonly vars: readonly CustomCalcVariableMeta[];
  readonly outputLabel?: string;
  readonly outputUnit?: string;
}

export interface CustomCalcRecord extends CustomCalcDraft {
  readonly id: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StoredCustomCalcsRecord {
  readonly key: typeof CUSTOM_CALCS_IDB_KEY;
  readonly items: readonly CustomCalcRecord[];
  readonly updatedAt: number;
}

const VALID_ICON_SET = new Set<string>(CUSTOM_CALC_ICONS);
const VALID_MODE_SET = new Set<string>(CUSTOM_CALC_MODES);
const VALID_ANGLE_SET = new Set<string>(CUSTOM_CALC_ANGLE_UNITS);

export function cleanToolkitUpper(raw: unknown, maxLen: number): string {
  return typeof raw === "string"
    ? normalizeSmartInputText(stripCalcCtrl(raw)).trim().toUpperCase().replace(/\s+/g, " ").slice(0, maxLen).trim()
    : "";
}

export function cleanToolkitRecordId(raw: unknown, prefix: string, seen: Set<string>): string {
  const s = typeof raw === "string" ? raw.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) : "";
  const id = !s || seen.has(s) ? makeId(prefix) : s;
  seen.add(id);
  return id;
}

const cleanUpper = cleanToolkitUpper;

const SYM_MAP: Readonly<Record<string, string>> = { "\u2212": "-", "\u00d7": "*", "\u00f7": "/", "\u03c0": "PI", "\u03a0": "PI" };
export function normalizeFormulaExpressionText(raw: unknown): string {
  return typeof raw === "string"
    ? normalizeSmartInputText(stripCalcCtrl(raw))
        .replace(/[\u2212\u00d7\u00f7\u03c0\u03a0]|\u221a\s*\(/g, (m) => SYM_MAP[m] ?? "SQRT(")
        .replace(/\s+/g, " ")
        .trim()
    : "";
}

const STRICT_DEFAULT_NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
function normalizeDefaultDecimal(raw: unknown): string | null {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return null;
  const t = normalizeSmartInputText(stripCalcCtrl(raw)).trim();
  if (!t) return "";
  if (t.length > MAX_CUSTOM_CALC_VAR_DEFAULT_LEN || !STRICT_DEFAULT_NUM_RE.test(t) || !Number.isFinite(Number(t))) {
    return null;
  }
  return t.replace(/^([+-]?)\.(\d)/, "$10.$2").replace(/^-0(?:\.0+)?$/, "0");
}

const fail = (error: string) => ({ ok: false as const, error });
const okStr = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length <= max;
const okOptStr = (v: unknown, max: number): boolean => v === undefined || okStr(v, max);
const okOptSet = (v: unknown, s: Set<string>): boolean => v === undefined || (typeof v === "string" && s.has(v));

export function validateAndSanitizeCustomCalcDraft(
  raw: Partial<CustomCalcDraft> | null | undefined,
  strictBounds = false
):
  | { readonly ok: true; readonly draft: CustomCalcDraft }
  | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object") return fail("INVALID FORMULA DATA");
  if (
    strictBounds && (
      !okStr(raw.name, MAX_CUSTOM_CALC_NAME_LEN) ||
      !okOptStr(raw.purpose, MAX_CUSTOM_CALC_PURPOSE_LEN) ||
      !okOptStr(raw.outputLabel, MAX_CUSTOM_CALC_VAR_LABEL_LEN) ||
      !okOptStr(raw.outputUnit, MAX_CUSTOM_CALC_VAR_UNIT_LEN) ||
      !okOptSet(raw.icon, VALID_ICON_SET) ||
      !okOptSet(raw.mode, VALID_MODE_SET) ||
      !okOptSet(raw.angleUnit, VALID_ANGLE_SET) ||
      (raw.vars !== undefined && (
        !Array.isArray(raw.vars) || raw.vars.length > MAX_FORMULA_VARS ||
        raw.vars.some((v) => !v || typeof v !== "object" || !okStr(v.name, 24) || !okStr(v.label, MAX_CUSTOM_CALC_VAR_LABEL_LEN) || !okOptStr(v.unit, MAX_CUSTOM_CALC_VAR_UNIT_LEN) || !okOptStr(v.defaultValue, MAX_CUSTOM_CALC_VAR_DEFAULT_LEN))
      ))
    )
  ) {
    return fail("INVALID FORMULA METADATA");
  }
  const name = cleanUpper(raw.name, MAX_CUSTOM_CALC_NAME_LEN);
  if (!name) return fail("ENTER A FORMULA NAME");
  const purpose = cleanUpper(raw.purpose, MAX_CUSTOM_CALC_PURPOSE_LEN);
  const icon = (okOptSet(raw.icon, VALID_ICON_SET) && raw.icon ? raw.icon : "fx") as CustomCalcIconId;
  const mode = (okOptSet(raw.mode, VALID_MODE_SET) && raw.mode ? raw.mode : "formula") as CustomCalcMode;
  const angleUnit = (okOptSet(raw.angleUnit, VALID_ANGLE_SET) && raw.angleUnit ? raw.angleUnit : "deg") as CustomCalcAngleUnit;
  const outputLabel = mode === "formula" ? cleanUpper(raw.outputLabel, MAX_CUSTOM_CALC_VAR_LABEL_LEN) : "";
  const outputUnit = mode === "formula" ? cleanUpper(raw.outputUnit, MAX_CUSTOM_CALC_VAR_UNIT_LEN) : "";

  const expression = normalizeFormulaExpressionText(raw.expression);
  if (!expression) return fail("ENTER A FORMULA EXPRESSION");
  if (expression.length > MAX_FORMULA_EXPR_LEN) return fail(`FORMULA EXCEEDS ${MAX_FORMULA_EXPR_LEN} CHARS`);

  const parsed = parseEquationAst(expression, mode);
  if (!parsed.ok) return parsed;

  const metaByVar = new Map<string, { label: string; unit: string; defaultValue: string }>();
  if (Array.isArray(raw.vars)) {
    for (const v of raw.vars) {
      if (!v || typeof v !== "object") continue;
      const pv = v as Partial<CustomCalcVariableMeta>;
      const vn = cleanUpper(pv.name, 24);
      if (vn) {
        const defVal = normalizeDefaultDecimal(pv.defaultValue);
        if (defVal === null) return fail(`ENTER A VALID NUMERIC DEFAULT FOR ${vn}`);
        metaByVar.set(vn, {
          label: cleanUpper(pv.label, MAX_CUSTOM_CALC_VAR_LABEL_LEN),
          unit: cleanUpper(pv.unit, MAX_CUSTOM_CALC_VAR_UNIT_LEN),
          defaultValue: defVal
        });
      }
    }
  }
  const vars: CustomCalcVariableMeta[] = parsed.variables.map((vn) => {
    const m = metaByVar.get(vn);
    const def = m?.defaultValue ?? "";
    return {
      name: vn,
      label: m?.label ?? "",
      unit: m?.unit ?? "",
      ...(def ? { defaultValue: def } : {})
    };
  });
  return {
    ok: true,
    draft: {
      name,
      purpose,
      icon,
      mode,
      angleUnit,
      expression,
      vars,
      ...(outputLabel ? { outputLabel } : {}),
      ...(outputUnit ? { outputUnit } : {})
    }
  };
}

export function sanitizeCustomCalcList(raw: unknown): CustomCalcRecord[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), out: CustomCalcRecord[] = [], now = Date.now();
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_CALCS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const v = validateAndSanitizeCustomCalcDraft(obj as Partial<CustomCalcDraft>, true);
    if (!v.ok) continue;
    const id = cleanToolkitRecordId(obj.id, "cc", seen);
    const createdAt = typeof obj.createdAt === "number" && obj.createdAt > 0 ? Math.floor(obj.createdAt) : now;
    const updatedAt = typeof obj.updatedAt === "number" && obj.updatedAt > 0 ? Math.floor(obj.updatedAt) : createdAt;
    out.push({ id, ...v.draft, createdAt, updatedAt });
  }
  return out;
}

let cachedItems: CustomCalcRecord[] = [];
let hydrated = false;
let initPromise: Promise<readonly CustomCalcRecord[]> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) { try { fn(); } catch { /* isolate */ } }
}

onAppEvent("storage_reset_pre_teardown", () => {
  cachedItems = [];
  hydrated = false;
  initPromise = null;
  notify();
});

onAppEvent("library_changed", ({ scope }) => {
  if (hydrated && (scope === "toolkit" || scope === "all")) void initCustomCalcsStore();
});

export function onCustomCalcsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export async function initCustomCalcsStore(): Promise<readonly CustomCalcRecord[]> {
  const stored = await idbGet<Partial<StoredCustomCalcsRecord>>(IDB_STORES.PROFILE_PREFS, CUSTOM_CALCS_IDB_KEY);
  cachedItems = stored?.items ? sanitizeCustomCalcList(stored.items) : [];
  hydrated = true;
  notify();
  return cachedItems;
}

export async function ensureCustomCalcsLoaded(): Promise<readonly CustomCalcRecord[]> {
  if (hydrated) return cachedItems;
  if (!initPromise) initPromise = initCustomCalcsStore().finally(() => { initPromise = null; });
  return initPromise;
}

export function getCustomCalcs(): readonly CustomCalcRecord[] { return cachedItems; }
export function getCustomCalcById(id: string): CustomCalcRecord | undefined { return cachedItems.find((c) => c.id === id); }

export function findCustomCalcByName(nameRaw: string): CustomCalcRecord | undefined {
  const t = cleanUpper(nameRaw, MAX_CUSTOM_CALC_NAME_LEN);
  return t ? cachedItems.find((c) => c.name.toUpperCase() === t) : undefined;
}

export function buildUniqueCustomCalcCopyName(baseRaw: string): string {
  const base = cleanUpper(baseRaw, MAX_CUSTOM_CALC_NAME_LEN) || "FORMULA";
  const taken = new Set(cachedItems.map((c) => c.name.toUpperCase()));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = ` (${n})`, cand = `${base.slice(0, MAX_CUSTOM_CALC_NAME_LEN - s.length).trim()}${s}`;
    if (!taken.has(cand)) return cand;
  }
}

async function persistItems(next: CustomCalcRecord[]): Promise<void> {
  await idbPut(IDB_STORES.PROFILE_PREFS, { key: CUSTOM_CALCS_IDB_KEY, items: next, updatedAt: Date.now() } satisfies StoredCustomCalcsRecord);
  cachedItems = next;
  hydrated = true;
  await markDurableUnsavedChange(1);
  notify();
  broadcastTabStoreMutation("toolkit");
}

export async function saveCustomCalc(
  rawDraft: Partial<CustomCalcDraft>,
  existingId?: string
): Promise<{ readonly ok: true; readonly record: CustomCalcRecord } | { readonly ok: false; readonly error: string }> {
  await ensureCustomCalcsLoaded();
  const v = validateAndSanitizeCustomCalcDraft(rawDraft);
  if (!v.ok) return v;
  const now = Date.now();
  if (existingId) {
    const idx = cachedItems.findIndex((c) => c.id === existingId);
    if (idx < 0) return fail("FORMULA NOT FOUND");
    const record: CustomCalcRecord = {
      id: cachedItems[idx]!.id,
      ...v.draft,
      createdAt: cachedItems[idx]!.createdAt,
      updatedAt: now
    };
    await persistItems(cachedItems.map((c, i) => (i === idx ? record : c)));
    return { ok: true, record };
  }
  if (cachedItems.length >= MAX_CUSTOM_CALCS) return fail(`MAX ${MAX_CUSTOM_CALCS} FORMULAS`);
  const record: CustomCalcRecord = { id: makeId("cc"), ...v.draft, createdAt: now, updatedAt: now };
  await persistItems([...cachedItems, record]);
  return { ok: true, record };
}

export async function importCustomCalcWithResolution(
  rawDraft: Partial<CustomCalcDraft>,
  resolution: "save_new" | "save_copy" | "replace"
): Promise<{ readonly ok: true; readonly record: CustomCalcRecord } | { readonly ok: false; readonly error: string }> {
  await ensureCustomCalcsLoaded();
  const collision = findCustomCalcByName(rawDraft.name ?? "");
  if (resolution === "replace" && collision) return saveCustomCalc(rawDraft, collision.id);
  const name = resolution === "save_copy" || collision ? buildUniqueCustomCalcCopyName(rawDraft.name ?? "") : (rawDraft.name ?? "");
  return saveCustomCalc({ ...rawDraft, name });
}

export async function deleteCustomCalc(id: string): Promise<boolean> {
  await ensureCustomCalcsLoaded();
  const next = cachedItems.filter((c) => c.id !== id);
  if (next.length === cachedItems.length) return false;
  await persistItems(next);
  return true;
}

export function exportCustomCalcsSnapshot(): CustomCalcRecord[] {
  return [...cachedItems];
}
