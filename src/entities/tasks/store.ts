import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import { getLotoTypeById } from "@entities/loto-config/store";
import { ATA_CHAPTERS, IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import {
  doesEtopsScopeMatchAircraft,
  isDefaultAllEtopsScope,
  normalizeItemEtopsScope,
  type EtopsScopeValue,
  type EtopsSignificantOverrideMode
} from "@shared/lib/etops-rules";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, sanitizeOptionalPackId, sanitizeOptionalPackItemId } from "@shared/lib/format";
import { assertNotCompanyPackOwned } from "@shared/lib/pack-ownership";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbDelete, idbGetAll, idbPut } from "@shared/storage/idb";

export interface TaskLotoStep {
  readonly id: string;
  readonly type: string;
  readonly location: string;
  readonly description: string;
  readonly panel?: string;
  readonly gridRow?: string;
  readonly gridCol?: string;
  readonly gridLoc?: string;
  readonly custom: Readonly<Record<string, string>>;
}

export interface TaskCowlDoorStep {
  readonly id: string;
  readonly cardId: string;
  readonly label: string;
}

export interface TaskNoteStep {
  readonly id: string;
  readonly text: string;
}

export interface TaskTemplateRecord {
  readonly id: string;
  readonly title: string;
  readonly ataChapter: string;
  readonly allFleets: boolean;
  readonly effectivity: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly etopsSignificantOverride?: EtopsSignificantOverrideMode;
  readonly lotoSteps: readonly TaskLotoStep[];
  readonly cowlSteps: readonly TaskCowlDoorStep[];
  readonly noteSteps: readonly TaskNoteStep[];
  readonly packId?: string;
  readonly packItemId?: string;
  readonly packBaselineFingerprint?: string;
  readonly updatedAt: number;
}

let tasksCache: TaskTemplateRecord[] = [];

function normalizeAtaChapter(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (ATA_CHAPTERS.includes(upper)) return upper;
  return upper.slice(0, 36) || "GENERAL";
}

const upStr = (raw: unknown, max: number): string =>
  String(raw ?? "")
    .trim()
    .toUpperCase()
    .slice(0, max);

export function sanitizeTaskRecord(
  input: Partial<TaskTemplateRecord> & { readonly title: string }
): TaskTemplateRecord | null {
  const title = upStr(input.title, 72);
  if (!title) return null;

  const effectivity = Array.from(
    new Set((input.effectivity ?? []).map((f) => normalizeFleetCode(f)).filter(Boolean))
  );
  const allFleets =
    input.allFleets !== undefined ? Boolean(input.allFleets) : effectivity.length === 0;

  const lotoSteps: TaskLotoStep[] = [];
  for (const s of input.lotoSteps ?? []) {
    const rawLoc = upStr(s?.location, 32);
    const desc = upStr(s?.description, 80);
    if (!rawLoc && !desc && !s?.panel && !s?.gridLoc) continue;

    const typeId = String(s?.type || "cb");
    const cbCoords =
      getLotoTypeById(typeId).category === "cb"
        ? resolveStructuredCbFields({
            location: rawLoc,
            panel: s?.panel,
            gridRow: s?.gridRow,
            gridCol: s?.gridCol,
            gridLoc: s?.gridLoc
          })
        : null;
    const loc = (cbCoords ? cbCoords.canonicalLocation : rawLoc).slice(0, 32) || "GENERAL";

    const customMap: Record<string, string> = {};
    if (s?.custom && typeof s.custom === "object") {
      for (const [k, v] of Object.entries(s.custom)) {
        if (upStr(k, 32) === "_ETOPS_SIG") continue;
        const cleanVal = upStr(v, 48);
        if (cleanVal) customMap[k] = cleanVal;
      }
    }
    lotoSteps.push({
      id: s?.id || makeId("tloto"),
      type: typeId,
      location: loc,
      description: desc || loc,
      ...(cbCoords?.panel ? { panel: cbCoords.panel } : {}),
      ...(cbCoords?.gridRow ? { gridRow: cbCoords.gridRow } : {}),
      ...(cbCoords?.gridCol ? { gridCol: cbCoords.gridCol } : {}),
      ...(cbCoords?.gridLoc ? { gridLoc: cbCoords.gridLoc } : {}),
      custom: customMap
    });
  }

  const cowlSteps: TaskCowlDoorStep[] = [];
  for (const c of input.cowlSteps ?? []) {
    const cardId = String(c?.cardId ?? "").trim();
    const label = upStr(c?.label, 48);
    if (cardId && label && !cowlSteps.some((ex) => ex.cardId === cardId)) {
      cowlSteps.push({ id: c?.id || makeId("tcowl"), cardId, label });
    }
  }

  const noteSteps: TaskNoteStep[] = [];
  for (const n of input.noteSteps ?? []) {
    const text = String(n?.text ?? "")
      .replace(/\r\n/g, "\n")
      .trim()
      .toUpperCase()
      .slice(0, 400);
    if (text) noteSteps.push({ id: n?.id || makeId("tnote"), text });
  }

  const packId = sanitizeOptionalPackId(input.packId);
  const packItemId = sanitizeOptionalPackItemId(input.packItemId);
  const rawFp =
    typeof input.packBaselineFingerprint === "string" ? input.packBaselineFingerprint.trim() : "";
  const packBaselineFingerprint = rawFp && rawFp.length <= 65_536 ? rawFp : undefined;

  const resolvedScope =
    input.etopsScope && !isDefaultAllEtopsScope(input.etopsScope)
      ? normalizeItemEtopsScope(input.etopsScope)
      : undefined;
  const rawOverride = input.etopsSignificantOverride;
  const resolvedOverride: EtopsSignificantOverrideMode | undefined =
    rawOverride === "on" || rawOverride === "off" ? rawOverride : undefined;

  return {
    id: input.id || makeId("task"),
    title,
    ataChapter: normalizeAtaChapter(input.ataChapter ?? "GENERAL"),
    allFleets,
    effectivity: allFleets ? [] : effectivity,
    ...(resolvedScope ? { etopsScope: resolvedScope } : {}),
    ...(resolvedOverride ? { etopsSignificantOverride: resolvedOverride } : {}),
    lotoSteps,
    cowlSteps,
    noteSteps,
    ...(packId ? { packId } : {}),
    ...(packItemId ? { packItemId } : {}),
    ...(packBaselineFingerprint ? { packBaselineFingerprint } : {}),
    updatedAt: Number.isFinite(input.updatedAt) ? Number(input.updatedAt) : Date.now()
  };
}

export async function initTasksStore(): Promise<readonly TaskTemplateRecord[]> {
  const stored = await idbGetAll<TaskTemplateRecord>(IDB_STORES.TASK_TEMPLATES);
  tasksCache = stored
    .map((item) => sanitizeTaskRecord(item))
    .filter((item): item is TaskTemplateRecord => item !== null)
    .sort((a, b) => a.title.localeCompare(b.title));
  return tasksCache;
}

export function getAllTaskTemplates(): readonly TaskTemplateRecord[] {
  return [...tasksCache].sort((a, b) => a.title.localeCompare(b.title));
}

export function getTaskTemplateById(taskId: string): TaskTemplateRecord | undefined {
  return tasksCache.find((t) => t.id === taskId);
}

export function hasAnyEtopsScopedTasks(): boolean {
  return tasksCache.some((t) => !isDefaultAllEtopsScope(t.etopsScope));
}

function matchesTaskSearch(t: TaskTemplateRecord, q: string): boolean {
  return (
    !q ||
    t.title.includes(q) ||
    t.ataChapter.includes(q) ||
    t.lotoSteps.some((s) => s.location.includes(q) || s.description.includes(q)) ||
    t.cowlSteps.some((c) => c.label.includes(q)) ||
    t.noteSteps.some((n) => n.text.includes(q))
  );
}

export function getTasksForAircraftFleet(
  fleetRaw: string,
  searchQuery = "",
  isAircraftEtops?: boolean
): TaskTemplateRecord[] {
  const fleet = normalizeFleetCode(fleetRaw);
  const q = searchQuery.trim().toUpperCase();

  return tasksCache
    .filter(
      (t) =>
        (fleet ? t.allFleets || t.effectivity.includes(fleet) : t.allFleets) &&
        (isAircraftEtops === undefined ||
          doesEtopsScopeMatchAircraft(t.etopsScope, isAircraftEtops)) &&
        matchesTaskSearch(t, q)
    )
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function countFleetSpecificTasksHiddenWhenUnset(searchQuery = ""): number {
  const q = searchQuery.trim().toUpperCase();
  return tasksCache.filter((t) => !t.allFleets && matchesTaskSearch(t, q)).length;
}

function notifyTasksMutated(): void {
  emitAppEvent("library_changed", { scope: "tasks" });
  broadcastTabStoreMutation("tasks");
}

export async function saveTaskTemplate(
  draft: Omit<TaskTemplateRecord, "id" | "updatedAt"> & { readonly id?: string }
): Promise<TaskTemplateRecord | null> {
  const prev = draft.id ? getTaskTemplateById(draft.id) : undefined;
  assertNotCompanyPackOwned(prev, "TASK");
  const { packId: _a, packItemId: _b, packBaselineFingerprint: _c, ...personalDraft } = draft;
  const record = sanitizeTaskRecord({
    ...(prev?.etopsScope ? { etopsScope: prev.etopsScope } : {}),
    ...(prev?.etopsSignificantOverride
      ? { etopsSignificantOverride: prev.etopsSignificantOverride }
      : {}),
    ...personalDraft,
    updatedAt: Date.now()
  });
  if (!record) return null;

  await idbPut(IDB_STORES.TASK_TEMPLATES, record);
  tasksCache = [...tasksCache.filter((t) => t.id !== record.id), record];
  notifyTasksMutated();
  return record;
}

export async function deleteTaskTemplate(taskId: string): Promise<void> {
  assertNotCompanyPackOwned(getTaskTemplateById(taskId), "TASK");
  await idbDelete(IDB_STORES.TASK_TEMPLATES, taskId);
  tasksCache = tasksCache.filter((t) => t.id !== taskId);
  notifyTasksMutated();
}

export function exportTaskTemplatesSnapshot(): readonly TaskTemplateRecord[] {
  return [...tasksCache];
}

export type TaskConflictResolution = "keep_both" | "overwrite";
