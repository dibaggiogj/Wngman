import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import { getLotoTypeById } from "@entities/loto-config/store";
import { ATA_CHAPTERS, IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import {
  idbClear,
  idbDelete,
  idbGetAll,
  idbPut,
  idbPutMany
} from "@shared/storage/idb";

export interface TaskLotoStep {
  readonly id: string;
  readonly type: string;
  readonly location: string;
  readonly description: string;
  readonly componentId?: string;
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
  readonly lotoSteps: readonly TaskLotoStep[];
  readonly cowlSteps: readonly TaskCowlDoorStep[];
  readonly noteSteps: readonly TaskNoteStep[];
  readonly updatedAt: number;
}

let tasksCache: TaskTemplateRecord[] = [];

function normalizeAtaChapter(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (ATA_CHAPTERS.includes(upper)) return upper;
  return upper.slice(0, 36) || "GENERAL";
}

function sanitizeTaskRecord(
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
    const compId = String(s?.componentId ?? "").trim().toUpperCase().slice(0, 24);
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
        const cleanVal = String(v ?? "").trim().toUpperCase().slice(0, 48);
        if (cleanVal) customMap[k] = cleanVal;
      }
    }
    lotoSteps.push({
      id: s?.id || makeId("tloto"),
      type: typeId,
      location: loc,
      description: desc || loc,
      ...(compId ? { componentId: compId } : {}),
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

  return {
    id: input.id || makeId("task"),
    title,
    ataChapter: normalizeAtaChapter(input.ataChapter ?? "GENERAL"),
    allFleets,
    effectivity: allFleets ? [] : effectivity,
    lotoSteps,
    cowlSteps,
    noteSteps,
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

export function getTasksForAircraftFleet(
  fleetRaw: string,
  searchQuery = ""
): TaskTemplateRecord[] {
  const fleet = normalizeFleetCode(fleetRaw);
  const q = searchQuery.trim().toUpperCase();

  return tasksCache
    .filter((t) => {
      const fleetMatch =
        t.allFleets || !fleet || t.effectivity.includes(fleet);
      if (!fleetMatch) return false;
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

export async function saveTaskTemplate(
  draft: Omit<TaskTemplateRecord, "id" | "updatedAt"> & { readonly id?: string }
): Promise<TaskTemplateRecord | null> {
  const record = sanitizeTaskRecord({
    ...draft,
    updatedAt: Date.now()
  });
  if (!record) return null;

  const existingIdx = tasksCache.findIndex((t) => t.id === record.id);
  if (existingIdx !== -1) {
    tasksCache = tasksCache.map((t, idx) => (idx === existingIdx ? record : t));
  } else {
    tasksCache = [...tasksCache, record];
  }

  await idbPut(IDB_STORES.TASK_TEMPLATES, record);
  emitAppEvent("library_changed", { scope: "tasks" });
  return record;
}

export async function deleteTaskTemplate(taskId: string): Promise<void> {
  tasksCache = tasksCache.filter((t) => t.id !== taskId);
  await idbDelete(IDB_STORES.TASK_TEMPLATES, taskId);
  emitAppEvent("library_changed", { scope: "tasks" });
}

export function exportTaskTemplatesSnapshot(): readonly TaskTemplateRecord[] {
  return [...tasksCache];
}

export async function importTaskTemplatesSnapshot(
  incoming: readonly Partial<TaskTemplateRecord>[],
  merge = true
): Promise<number> {
  const map = new Map<string, TaskTemplateRecord>();
  if (merge) {
    for (const t of tasksCache) {
      map.set(t.id, t);
    }
  } else {
    await idbClear(IDB_STORES.TASK_TEMPLATES);
  }

  let importedCount = 0;
  for (const raw of incoming) {
    if (!raw?.title) continue;
    const clean = sanitizeTaskRecord({
      ...raw,
      title: raw.title
    });
    if (!clean) continue;
    map.set(clean.id, clean);
    importedCount += 1;
  }

  tasksCache = Array.from(map.values()).sort((a, b) =>
    a.title.localeCompare(b.title)
  );
  await idbPutMany(IDB_STORES.TASK_TEMPLATES, tasksCache);
  emitAppEvent("library_changed", { scope: "tasks" });
  return importedCount;
}
