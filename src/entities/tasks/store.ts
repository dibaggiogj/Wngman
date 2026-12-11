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
import {
  makeId,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId
} from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import {
  idbDelete,
  idbGetAll,
  idbPut,
  idbRunReadwriteTransaction
} from "@shared/storage/idb";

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

export function sanitizeTaskRecord(
  input: Partial<TaskTemplateRecord> & { readonly title: string }
): TaskTemplateRecord | null {
  const title = input.title.trim().toUpperCase().slice(0, 72);
  if (!title) return null;

  const effectivity = Array.from(
    new Set(
      (input.effectivity ?? []).map((f) => normalizeFleetCode(f)).filter(Boolean)
    )
  );
  const allFleets =
    input.allFleets !== undefined ? Boolean(input.allFleets) : effectivity.length === 0;

  const lotoSteps: TaskLotoStep[] = [];
  for (const s of input.lotoSteps ?? []) {
    const rawLoc = String(s?.location ?? "").trim().toUpperCase().slice(0, 32);
    const desc = String(s?.description ?? "").trim().toUpperCase().slice(0, 80);
    if (!rawLoc && !desc && !s?.panel && !s?.gridLoc) continue;

    const typeId = String(s?.type || "cb");
    const isCb = getLotoTypeById(typeId).category === "cb";
    const cbCoords = isCb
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
        if (k.trim().toUpperCase() === "_ETOPS_SIG") continue;
        const cleanVal = String(v ?? "").trim().toUpperCase().slice(0, 48);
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
    const label = String(c?.label ?? "").trim().toUpperCase().slice(0, 48);
    if (!cardId || !label) continue;
    if (cowlSteps.some((existing) => existing.cardId === cardId)) continue;
    cowlSteps.push({
      id: c?.id || makeId("tcowl"),
      cardId,
      label
    });
  }

  const noteSteps: TaskNoteStep[] = [];
  for (const n of input.noteSteps ?? []) {
    // Preserve intentional multi-line note text as a single checkable checklist row
    const text = String(n?.text ?? "")
      .replace(/\r\n/g, "\n")
      .trim()
      .toUpperCase()
      .slice(0, 400);
    if (!text) continue;
    noteSteps.push({
      id: n?.id || makeId("tnote"),
      text
    });
  }

  const packId = sanitizeOptionalPackId(input.packId);
  const packItemId = sanitizeOptionalPackItemId(input.packItemId);
  const packBaselineFingerprint =
    typeof input.packBaselineFingerprint === "string" &&
    input.packBaselineFingerprint.trim().length > 0 &&
    input.packBaselineFingerprint.length <= 65_536
      ? input.packBaselineFingerprint.trim()
      : undefined;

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

export function getTasksForAircraftFleet(
  fleetRaw: string,
  searchQuery = "",
  isAircraftEtops?: boolean
): TaskTemplateRecord[] {
  const fleet = normalizeFleetCode(fleetRaw);
  const q = searchQuery.trim().toUpperCase();

  return tasksCache
    .filter((t) => {
      // When aircraft fleet is unset, restrict 1-tap TASKS strictly to allFleets templates
      const fleetMatch = fleet
        ? t.allFleets || t.effectivity.includes(fleet)
        : t.allFleets;
      if (!fleetMatch) return false;
      if (
        isAircraftEtops !== undefined &&
        !doesEtopsScopeMatchAircraft(t.etopsScope, isAircraftEtops)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        t.title.includes(q) ||
        t.ataChapter.includes(q) ||
        t.lotoSteps.some((s) => s.location.includes(q) || s.description.includes(q)) ||
        t.cowlSteps.some((c) => c.label.includes(q)) ||
        t.noteSteps.some((n) => n.text.includes(q))
      );
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function countFleetSpecificTasksHiddenWhenUnset(
  searchQuery = ""
): number {
  const q = searchQuery.trim().toUpperCase();
  return tasksCache.filter((t) => {
    if (t.allFleets) return false;
    if (!q) return true;
    return (
      t.title.includes(q) ||
      t.ataChapter.includes(q) ||
      t.lotoSteps.some((s) => s.location.includes(q) || s.description.includes(q)) ||
      t.cowlSteps.some((c) => c.label.includes(q)) ||
      t.noteSteps.some((n) => n.text.includes(q))
    );
  }).length;
}

export async function saveTaskTemplate(
  draft: Omit<TaskTemplateRecord, "id" | "updatedAt"> & { readonly id?: string }
): Promise<TaskTemplateRecord | null> {
  const prev = draft.id ? tasksCache.find((t) => t.id === draft.id) : undefined;
  const record = sanitizeTaskRecord({
    ...(prev?.packId ? { packId: prev.packId } : {}),
    ...(prev?.packItemId ? { packItemId: prev.packItemId } : {}),
    ...(prev?.packBaselineFingerprint
      ? { packBaselineFingerprint: prev.packBaselineFingerprint }
      : {}),
    ...(prev?.etopsScope ? { etopsScope: prev.etopsScope } : {}),
    ...(prev?.etopsSignificantOverride
      ? { etopsSignificantOverride: prev.etopsSignificantOverride }
      : {}),
    ...draft,
    updatedAt: Date.now()
  });
  if (!record) return null;

  await idbPut(IDB_STORES.TASK_TEMPLATES, record);
  const existingIdx = tasksCache.findIndex((t) => t.id === record.id);
  if (existingIdx !== -1) {
    tasksCache = tasksCache.map((t, idx) => (idx === existingIdx ? record : t));
  } else {
    tasksCache = [...tasksCache, record];
  }
  emitAppEvent("library_changed", { scope: "tasks" });
  broadcastTabStoreMutation("tasks");
  return record;
}

export async function deleteTaskTemplate(taskId: string): Promise<void> {
  await idbDelete(IDB_STORES.TASK_TEMPLATES, taskId);
  tasksCache = tasksCache.filter((t) => t.id !== taskId);
  emitAppEvent("library_changed", { scope: "tasks" });
  broadcastTabStoreMutation("tasks");
}

export function exportTaskTemplatesSnapshot(): readonly TaskTemplateRecord[] {
  return [...tasksCache];
}

export function computeCanonicalTaskFingerprint(task: TaskTemplateRecord): string {
  const scope = normalizeItemEtopsScope(task.etopsScope);
  const override = task.etopsSignificantOverride ?? "auto";
  return JSON.stringify({
    title: task.title,
    ataChapter: task.ataChapter,
    allFleets: task.allFleets,
    effectivity: [...task.effectivity].sort(),
    ...(scope.etops && scope.nonEtops ? {} : { etopsScope: scope }),
    ...(override !== "auto" ? { etopsSignificantOverride: override } : {}),
    lotoSteps: task.lotoSteps.map((s) => ({
      type: s.type,
      location: s.location,
      description: s.description,
      panel: s.panel ?? "",
      gridRow: s.gridRow ?? "",
      gridCol: s.gridCol ?? "",
      gridLoc: s.gridLoc ?? "",
      custom: Object.keys(s.custom)
        .filter((k) => k.trim().toUpperCase() !== "_ETOPS_SIG")
        .sort()
        .map((k) => [k, s.custom[k]])
    })),
    cowlSteps: task.cowlSteps.map((c) => [c.cardId, c.label]),
    noteSteps: task.noteSteps.map((n) => n.text)
  });
}

export type TaskConflictResolution = "keep_both" | "overwrite";

export interface PlannedTasksRestore {
  readonly nextTasks: readonly TaskTemplateRecord[];
  readonly importedCount: number;
  readonly autoMergedIdenticalCount: number;
  readonly conflictingTitles: readonly string[];
}

export function planTaskTemplatesRestore(
  incoming: readonly Partial<TaskTemplateRecord>[],
  existing: readonly TaskTemplateRecord[],
  resolution: TaskConflictResolution = "keep_both"
): PlannedTasksRestore {
  const byId = new Map<string, TaskTemplateRecord>();
  const byTitle = new Map<string, TaskTemplateRecord>();
  for (const loc of existing) {
    byId.set(loc.id, loc);
    if (!byTitle.has(loc.title)) byTitle.set(loc.title, loc);
  }

  let importedCount = 0;
  let autoMergedIdenticalCount = 0;
  const conflictingTitles: string[] = [];

  for (const raw of incoming) {
    if (!raw || typeof raw.title !== "string" || !raw.title.trim()) continue;
    const clean = sanitizeTaskRecord({
      ...raw,
      title: raw.title
    });
    if (!clean) continue;

    const localMatch = byId.get(clean.id) ?? byTitle.get(clean.title);
    if (!localMatch) {
      byId.set(clean.id, clean);
      byTitle.set(clean.title, clean);
      importedCount += 1;
      continue;
    }

    const sameContent =
      computeCanonicalTaskFingerprint(localMatch) ===
      computeCanonicalTaskFingerprint(clean);
    if (sameContent) {
      autoMergedIdenticalCount += 1;
      continue;
    }

    conflictingTitles.push(localMatch.title);
    if (resolution === "overwrite") {
      const overwritten: TaskTemplateRecord = { ...clean, id: localMatch.id };
      byId.set(localMatch.id, overwritten);
      byTitle.set(overwritten.title, overwritten);
      importedCount += 1;
    } else {
      let freshId = makeId("task");
      while (byId.has(freshId)) freshId = makeId("task");
      const preservedCopy: TaskTemplateRecord = { ...clean, id: freshId };
      byId.set(freshId, preservedCopy);
      importedCount += 1;
    }
  }

  const nextTasks = Array.from(byId.values()).sort((a, b) =>
    a.title.localeCompare(b.title)
  );
  return {
    nextTasks,
    importedCount,
    autoMergedIdenticalCount,
    conflictingTitles: Array.from(new Set(conflictingTitles))
  };
}

export async function importTaskTemplatesSnapshot(
  incoming: readonly Partial<TaskTemplateRecord>[],
  merge = true,
  resolution: TaskConflictResolution = "keep_both"
): Promise<number> {
  const base = merge ? tasksCache : [];
  const planned = planTaskTemplatesRestore(incoming, base, resolution);
  await idbRunReadwriteTransaction([IDB_STORES.TASK_TEMPLATES], (tx) => {
    const store = tx.objectStore(IDB_STORES.TASK_TEMPLATES);
    store.clear();
    for (const item of planned.nextTasks) {
      store.put(item);
    }
  });
  tasksCache = [...planned.nextTasks];
  emitAppEvent("library_changed", { scope: "tasks" });
  broadcastTabStoreMutation("tasks");
  return planned.importedCount;
}
