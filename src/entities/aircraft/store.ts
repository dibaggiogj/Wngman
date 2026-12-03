import {
  applyCowlDoorCardReset,
  applyCowlDoorCardTap,
  applyVerifyAllCowlsDoors,
  computeAircraftSafetyCounts,
  mergeRemoteAircraftSnapshot,
  toSyncedAircraftSnapshot,
  type AircraftLotoItem,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord,
  type AircraftUndoEntry,
  type CowlDoorState
} from "@entities/aircraft/model";
import {
  sortChecklistNotes,
  type ChecklistNoteItem,
  type LocalPhotoMeta
} from "@entities/home-workspace/store";
import {
  resolveTailMetadata,
  saveKnownTailPreferences
} from "@entities/known-tails/store";
import { getLotoConfig } from "@entities/loto-config/store";
import {
  addWorkHistoryEntry,
  getActorStamp,
  getHomeStation3,
  getHomeStationIcao
} from "@entities/profile/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, normalizeStation3 } from "@shared/lib/format";
import { apiFetchJson } from "@shared/lib/http";
import {
  idbClear,
  idbDelete,
  idbGetAll,
  idbPut,
  idbPutMany
} from "@shared/storage/idb";
import {
  deleteLocalBinary,
  deleteLocalPrefix,
  readLocalBlob,
  writeLocalBinary
} from "@shared/storage/opfs";

export interface FlightLookupResponse {
  readonly tail?: string;
  readonly flight?: string;
  readonly arrivalStation?: string;
  readonly gate?: string;
  readonly eta?: string;
  readonly status?: string;
  readonly fleet?: string;
}

export interface AircraftSyncHooks {
  readonly onAircraftMutated?: (snapshot: AircraftSyncedSnapshot) => void;
  readonly onAircraftClosedOut?: (tail: string, stationIcao: string) => void;
}

const ACTIVE_AC_STORAGE_KEY = "wngman_active_ac_id_v2";
const AC_PHOTOS_ROOT = "wngman/ac-photos";

let tabsCache: AircraftTabRecord[] = [];
let activeAircraftId: string | null = null;
let syncHooks: AircraftSyncHooks = {};

export function registerAircraftSyncHooks(hooks: AircraftSyncHooks): void {
  syncHooks = { ...syncHooks, ...hooks };
}

function saveActiveIdToLocal(id: string | null): void {
  activeAircraftId = id;
  if (typeof localStorage !== "undefined") {
    if (id) localStorage.setItem(ACTIVE_AC_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_AC_STORAGE_KEY);
  }
}

function collectCustomDoorsForFleet(fleetRaw: string): DoorCardDefinition[] {
  const norm = normalizeFleetCode(fleetRaw);
  return getLotoConfig().doorDefinitions.filter(
    (d) => !d.isBuiltIn && (d.allFleets || (norm.length > 0 && d.fleets.includes(norm)))
  );
}

async function persistTab(
  updated: AircraftTabRecord,
  reason: string,
  broadcastSync = true
): Promise<AircraftTabRecord> {
  const idx = tabsCache.findIndex((t) => t.id === updated.id);
  if (idx !== -1) {
    tabsCache = tabsCache.map((t, i) => (i === idx ? updated : t));
  } else {
    tabsCache = [...tabsCache, updated];
  }
  await idbPut(IDB_STORES.AIRCRAFT_TABS, updated);
  emitAppEvent("aircraft_changed", { activeAircraftId, reason });
  if (broadcastSync) {
    syncHooks.onAircraftMutated?.(toSyncedAircraftSnapshot(updated));
  }
  return updated;
}

export async function initAircraftStore(): Promise<readonly AircraftTabRecord[]> {
  const stored = await idbGetAll<AircraftTabRecord>(IDB_STORES.AIRCRAFT_TABS);
  tabsCache = stored
    .filter((t) => Boolean(t?.id && t?.tail))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((t) => ({ ...t, lookingUp: false }));

  const savedActive =
    typeof localStorage !== "undefined"
      ? localStorage.getItem(ACTIVE_AC_STORAGE_KEY)
      : null;

  if (savedActive && tabsCache.some((t) => t.id === savedActive)) {
    activeAircraftId = savedActive;
  } else {
    saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  }

  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "init" });
  return tabsCache;
}

export function getOpenAircraftTabs(): readonly AircraftTabRecord[] {
  return [...tabsCache];
}

export function getActiveAircraftId(): string | null {
  return activeAircraftId;
}

export function getActiveAircraft(): AircraftTabRecord | null {
  if (!activeAircraftId) return null;
  return tabsCache.find((t) => t.id === activeAircraftId) ?? null;
}

export function getAircraftById(aircraftId: string): AircraftTabRecord | undefined {
  return tabsCache.find((t) => t.id === aircraftId);
}

export function setActiveAircraft(aircraftId: string | null): void {
  if (aircraftId && !tabsCache.some((t) => t.id === aircraftId)) return;
  saveActiveIdToLocal(aircraftId);
  if (aircraftId) {
    const found = tabsCache.find((t) => t.id === aircraftId);
    if (found?.hasUnreadComms) {
      void persistTab({ ...found, hasUnreadComms: false }, "clear_unread", false);
      return;
    }
  }
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "focus" });
}

export async function openOrFocusAircraftTab(
  tailRaw: string,
  options: { readonly autoFetchFlight?: boolean } = {}
): Promise<{
  readonly ok: boolean;
  readonly aircraft?: AircraftTabRecord;
  readonly error?: string;
}> {
  const cleanTail = tailRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const normalizedTail = cleanTail.startsWith("N") ? cleanTail : `N${cleanTail}`;
  if (normalizedTail.length < 2) {
    return { ok: false, error: "ENTER A VALID TAIL NUMBER" };
  }

  const existing = tabsCache.find((t) => t.tail === normalizedTail);
  if (existing) {
    setActiveAircraft(existing.id);
    return { ok: true, aircraft: existing };
  }

  if (tabsCache.length >= LIMITS.MAX_OPEN_AIRCRAFT) {
    return {
      ok: false,
      error: `MAXIMUM ${LIMITS.MAX_OPEN_AIRCRAFT} OPEN AIRCRAFT TABS REACHED`
    };
  }

  const meta = await resolveTailMetadata(normalizedTail);
  const now = Date.now();
  const stationIcao = getHomeStationIcao() || "KDAL";
  const arrivalSta3 = getHomeStation3() || normalizeStation3(stationIcao);

  const created: AircraftTabRecord = {
    id: makeId("ac"),
    tail: meta.tail,
    stationIcao,
    fleet: meta.fleet,
    etops: meta.etops,
    flight: "",
    arrivalStation: arrivalSta3,
    gate: "",
    ron: "",
    eta: "",
    status: "",
    loto: [],
    cowlDoorStates: {},
    openedHistory: [],
    syncedDoors: collectCustomDoorsForFleet(meta.fleet),
    notes: [],
    photos: [],
    undoStack: [],
    lookingUp: false,
    hasUnreadComms: false,
    createdAt: now,
    updatedAt: now
  };

  saveActiveIdToLocal(created.id);
  await persistTab(created, "added", true);

  if (options.autoFetchFlight !== false) {
    void refreshAircraftFlightData(created.id, false);
  }

  return { ok: true, aircraft: created };
}

export async function refreshAircraftFlightData(
  aircraftId: string,
  force = true
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const target = getAircraftById(aircraftId);
  if (!target) return { ok: false, error: "AIRCRAFT NOT FOUND" };

  await persistTab({ ...target, lookingUp: true }, "flight_lookup_start", false);

  try {
    const qs = new URLSearchParams({
      tail: target.tail,
      station: target.stationIcao || getHomeStationIcao(),
      ...(force ? { force: "1" } : {})
    });
    const data = await apiFetchJson<FlightLookupResponse>(
      `/api/flight?${qs.toString()}`,
      { auth: "public", diagnosticScope: "FLIGHT" }
    );

    const latest = getAircraftById(aircraftId);
    if (!latest) return { ok: false };

    const nextFleet =
      latest.fleet || (data.fleet ? normalizeFleetCode(data.fleet) : "");
    const nextSta = data.arrivalStation
      ? normalizeStation3(data.arrivalStation)
      : latest.arrivalStation;

    const merged: AircraftTabRecord = {
      ...latest,
      lookingUp: false,
      fleet: nextFleet,
      flight: data.flight ? data.flight.toUpperCase() : latest.flight,
      arrivalStation: nextSta || latest.arrivalStation,
      gate: data.gate ? data.gate.toUpperCase() : latest.gate,
      // Never overwrite manual RON pad entry
      ron: latest.ron,
      eta: data.eta ? data.eta.toUpperCase() : latest.eta,
      status: data.status ? data.status.toUpperCase() : latest.status || "SCHEDULED",
      syncedDoors: collectCustomDoorsForFleet(nextFleet),
      updatedAt: Date.now()
    };

    await persistTab(merged, "flight_lookup_ok", true);
    return { ok: true };
  } catch (err: unknown) {
    const latest = getAircraftById(aircraftId);
    if (latest) {
      await persistTab(
        {
          ...latest,
          lookingUp: false,
          status: latest.status || "OFFLINE / MANUAL"
        },
        "flight_lookup_offline",
        false
      );
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "FLIGHT DATA UNAVAILABLE"
    };
  }
}

export async function toggleAircraftEtops(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const nextEtops = !ac.etops;
  await saveKnownTailPreferences(ac.tail, { etops: nextEtops });
  await persistTab(
    { ...ac, etops: nextEtops, updatedAt: Date.now() },
    "etops_toggled",
    true
  );
}

export async function setAircraftFleet(
  aircraftId: string,
  fleetRaw: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const fleet = normalizeFleetCode(fleetRaw);
  await saveKnownTailPreferences(ac.tail, { fleetOverride: fleet });

  const mergedDoors = new Map<string, DoorCardDefinition>();
  for (const d of ac.syncedDoors) mergedDoors.set(d.id, d);
  for (const d of collectCustomDoorsForFleet(fleet)) mergedDoors.set(d.id, d);

  await persistTab(
    {
      ...ac,
      fleet,
      syncedDoors: Array.from(mergedDoors.values()),
      updatedAt: Date.now()
    },
    "fleet_changed",
    true
  );
}

export async function updateAircraftFields(
  aircraftId: string,
  patch: Partial<Pick<AircraftTabRecord, "flight" | "gate" | "ron" | "eta">>
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  await persistTab(
    {
      ...ac,
      flight:
        patch.flight !== undefined
          ? patch.flight.trim().toUpperCase().slice(0, 16)
          : ac.flight,
      gate:
        patch.gate !== undefined
          ? patch.gate.trim().toUpperCase().slice(0, 10)
          : ac.gate,
      ron:
        patch.ron !== undefined
          ? patch.ron.trim().toUpperCase().slice(0, 16)
          : ac.ron,
      eta:
        patch.eta !== undefined
          ? patch.eta.trim().toUpperCase().slice(0, 12)
          : ac.eta,
      updatedAt: Date.now()
    },
    "fields_updated",
    true
  );
}

export async function addAircraftLotoItem(
  aircraftId: string,
  input: {
    readonly type: string;
    readonly location: string;
    readonly description: string;
    readonly custom?: Readonly<Record<string, string>>;
  }
): Promise<AircraftLotoItem | null> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return null;
  const loc = input.location.trim().toUpperCase().slice(0, 32);
  const desc = input.description.trim().toUpperCase().slice(0, 80);
  if (!loc && !desc) return null;

  const customClean: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.custom ?? {})) {
    const val = String(v ?? "").trim().toUpperCase().slice(0, 48);
    if (val) customClean[k] = val;
  }

  const now = Date.now();
  const item: AircraftLotoItem = {
    id: makeId("loto"),
    type: input.type || "cb",
    location: loc || "GENERAL",
    description: desc || loc,
    custom: customClean,
    done: false,
    pulledBy: getActorStamp(),
    verifiedBy: "",
    createdAt: now,
    updatedAt: now
  };

  await persistTab(
    { ...ac, loto: [...ac.loto, item], updatedAt: now },
    "loto_added",
    true
  );
  return item;
}

export async function toggleAircraftLotoItem(
  aircraftId: string,
  lotoId: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const actor = getActorStamp();
  const nextLoto = ac.loto.map((item) => {
    if (item.id !== lotoId) return item;
    const nextDone = !item.done;
    return {
      ...item,
      done: nextDone,
      verifiedBy: nextDone ? actor : "",
      updatedAt: now
    };
  });
  await persistTab({ ...ac, loto: nextLoto, updatedAt: now }, "loto_toggled", true);
}

export async function deleteAircraftLotoItem(
  aircraftId: string,
  lotoId: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  await persistTab(
    {
      ...ac,
      loto: ac.loto.filter((item) => item.id !== lotoId),
      updatedAt: Date.now()
    },
    "loto_deleted",
    true
  );
}

export async function verifyAllAircraftLoto(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const actor = getActorStamp();
  const nextLoto = ac.loto.map((item) =>
    item.done ? item : { ...item, done: true, verifiedBy: actor, updatedAt: now }
  );
  await persistTab(
    { ...ac, loto: nextLoto, updatedAt: now },
    "loto_verified_all",
    true
  );
}

export async function tapAircraftCowlDoorCard(
  aircraftId: string,
  cardId: string
): Promise<{ readonly lockedMessage?: string }> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return {};
  const result = applyCowlDoorCardTap(ac, cardId);
  if (!result.changed) {
    return result.lockedMessage ? { lockedMessage: result.lockedMessage } : {};
  }
  await persistTab(
    {
      ...ac,
      cowlDoorStates: result.nextStates,
      openedHistory: result.nextOpenedHistory,
      updatedAt: Date.now()
    },
    "cowl_tapped",
    true
  );
  return {};
}

export async function resetAircraftCowlDoorCard(
  aircraftId: string,
  cardId: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const { nextStates, nextOpenedHistory } = applyCowlDoorCardReset(ac, cardId);
  await persistTab(
    {
      ...ac,
      cowlDoorStates: nextStates,
      openedHistory: nextOpenedHistory,
      updatedAt: Date.now()
    },
    "cowl_reset",
    true
  );
}

export async function verifyAllAircraftCowlsDoors(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const nextStates = applyVerifyAllCowlsDoors(ac);
  await persistTab(
    { ...ac, cowlDoorStates: nextStates, updatedAt: Date.now() },
    "cowl_verified_all",
    true
  );
}

export async function applyTaskTemplateToAircraft(
  aircraftId: string,
  template: TaskTemplateRecord
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;

  const now = Date.now();
  const actor = getActorStamp();
  const addedLoto: AircraftLotoItem[] = template.lotoSteps.map((s) => ({
    id: makeId("loto"),
    type: s.type,
    location: s.location,
    description: s.description,
    custom: { ...s.custom },
    done: false,
    pulledBy: actor,
    verifiedBy: "",
    createdAt: now,
    updatedAt: now
  }));

  let workingStates: Readonly<Record<string, CowlDoorState>> = {
    ...ac.cowlDoorStates
  };
  let workingHistory: readonly string[] = [...ac.openedHistory];

  for (const cStep of template.cowlSteps) {
    const currentState = workingStates[cStep.cardId] ?? "untouched";
    if (currentState !== "open") {
      const stepRes = applyCowlDoorCardTap(
        {
          fleet: ac.fleet,
          syncedDoors: ac.syncedDoors,
          cowlDoorStates: workingStates,
          openedHistory: workingHistory
        },
        cStep.cardId
      );
      if (stepRes.changed) {
        workingStates = stepRes.nextStates;
        workingHistory = stepRes.nextOpenedHistory;
      }
    }
  }

  const addedNotes: ChecklistNoteItem[] = template.noteSteps.map((n, idx) => ({
    id: makeId("acnote"),
    text: n.text,
    done: false,
    by: actor,
    doneBy: "",
    createdAt: now + idx,
    updatedAt: now + idx,
    doneAt: 0
  }));

  const undoEntry: AircraftUndoEntry = {
    id: makeId("undo"),
    taskTitle: template.title,
    addedLotoIds: addedLoto.map((l) => l.id),
    addedNoteIds: addedNotes.map((n) => n.id),
    previousCowlStates: { ...ac.cowlDoorStates },
    previousOpenedHistory: [...ac.openedHistory],
    createdAt: now
  };

  await persistTab(
    {
      ...ac,
      loto: [...ac.loto, ...addedLoto],
      cowlDoorStates: workingStates,
      openedHistory: workingHistory,
      notes: sortChecklistNotes([...ac.notes, ...addedNotes]),
      undoStack: [...ac.undoStack, undoEntry],
      updatedAt: now
    },
    "task_applied",
    true
  );
}

export async function undoLastAircraftTask(
  aircraftId: string
): Promise<string | null> {
  const ac = getAircraftById(aircraftId);
  if (!ac || ac.undoStack.length === 0) return null;

  const top = ac.undoStack[ac.undoStack.length - 1]!;
  const removeLotoSet = new Set(top.addedLotoIds);
  const removeNoteSet = new Set(top.addedNoteIds);

  await persistTab(
    {
      ...ac,
      loto: ac.loto.filter((l) => !removeLotoSet.has(l.id)),
      notes: ac.notes.filter((n) => !removeNoteSet.has(n.id)),
      cowlDoorStates: { ...top.previousCowlStates },
      openedHistory: [...top.previousOpenedHistory],
      undoStack: ac.undoStack.slice(0, -1),
      updatedAt: Date.now()
    },
    "task_undone",
    true
  );
  return top.taskTitle;
}

export async function addAircraftNote(
  aircraftId: string,
  rawText: string
): Promise<ChecklistNoteItem | null> {
  const ac = getAircraftById(aircraftId);
  const text = rawText.trim().toUpperCase();
  if (!ac || !text) return null;

  const now = Date.now();
  const note: ChecklistNoteItem = {
    id: makeId("acnote"),
    text,
    done: false,
    by: getActorStamp(),
    doneBy: "",
    createdAt: now,
    updatedAt: now,
    doneAt: 0
  };
  await persistTab(
    { ...ac, notes: sortChecklistNotes([...ac.notes, note]), updatedAt: now },
    "ac_note_added",
    true
  );
  return note;
}

export async function toggleAircraftNote(
  aircraftId: string,
  noteId: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const actor = getActorStamp();
  const nextNotes = ac.notes.map((n) => {
    if (n.id !== noteId) return n;
    const nextDone = !n.done;
    return {
      ...n,
      done: nextDone,
      doneBy: nextDone ? actor : "",
      updatedAt: now,
      doneAt: nextDone ? now : 0
    };
  });
  await persistTab(
    { ...ac, notes: sortChecklistNotes(nextNotes), updatedAt: now },
    "ac_note_toggled",
    true
  );
}

export async function addAircraftPhoto(
  aircraftId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta | null> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return null;
  const photoId = makeId("acp");
  const ext = mimeType.includes("png") ? "png" : mimeType.includes("jpg") || mimeType.includes("jpeg") ? "jpg" : "webp";
  const opfsPath = `${AC_PHOTOS_ROOT}/${ac.id}/${photoId}.${ext}`;
  await writeLocalBinary(opfsPath, blob);

  const meta: LocalPhotoMeta = {
    id: photoId,
    opfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    createdAt: Date.now()
  };

  await persistTab(
    { ...ac, photos: [...ac.photos, meta], updatedAt: Date.now() },
    "ac_photo_added",
    false
  );
  return meta;
}

export async function readAircraftPhotoBlob(
  aircraftId: string,
  photoId: string
): Promise<Blob | null> {
  const ac = getAircraftById(aircraftId);
  const meta = ac?.photos.find((p) => p.id === photoId);
  if (!meta) return null;
  return readLocalBlob(meta.opfsPath, meta.mimeType);
}

export async function deleteAircraftPhoto(
  aircraftId: string,
  photoId: string
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  const meta = ac?.photos.find((p) => p.id === photoId);
  if (!ac || !meta) return;
  await deleteLocalBinary(meta.opfsPath);
  await persistTab(
    {
      ...ac,
      photos: ac.photos.filter((p) => p.id !== photoId),
      updatedAt: Date.now()
    },
    "ac_photo_deleted",
    false
  );
}

export async function clearAircraftNotepadAndPhotos(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  await deleteLocalPrefix(`${AC_PHOTOS_ROOT}/${ac.id}`);
  await persistTab(
    { ...ac, notes: [], photos: [], updatedAt: Date.now() },
    "ac_notepad_cleared",
    true
  );
}

export async function closeOutAircraftTab(
  aircraftId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return { ok: false, error: "AIRCRAFT NOT FOUND" };

  const safety = computeAircraftSafetyCounts(ac);
  if (safety.hasOpenSafetyItem) {
    return {
      ok: false,
      error: "CLOSE OUT BLOCKED — RESOLVE OPEN LOTO OR COWLS / DOORS FIRST"
    };
  }

  await addWorkHistoryEntry(
    ac.tail,
    ac.arrivalStation || getHomeStation3() || ac.stationIcao
  );
  await deleteLocalPrefix(`${AC_PHOTOS_ROOT}/${ac.id}`);
  await idbDelete(IDB_STORES.AIRCRAFT_TABS, ac.id);

  tabsCache = tabsCache.filter((t) => t.id !== ac.id);
  if (activeAircraftId === ac.id) {
    saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  }

  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "closed_out" });
  syncHooks.onAircraftClosedOut?.(ac.tail, ac.stationIcao);
  return { ok: true };
}

export async function handleRemoteAircraftCloseout(
  tailRaw: string,
  stationIcao: string
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find(
    (t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao)
  );
  if (!target) return;

  await addWorkHistoryEntry(
    target.tail,
    target.arrivalStation || getHomeStation3() || target.stationIcao
  );
  await deleteLocalPrefix(`${AC_PHOTOS_ROOT}/${target.id}`);
  await idbDelete(IDB_STORES.AIRCRAFT_TABS, target.id);

  tabsCache = tabsCache.filter((t) => t.id !== target.id);
  if (activeAircraftId === target.id) {
    saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  }
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "remote_closeout" });
}

export async function applyRemoteAircraftPatch(
  tailRaw: string,
  stationIcao: string,
  remotePatch: Partial<AircraftSyncedSnapshot>,
  markUnread = false
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find(
    (t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao)
  );
  if (!target) return;

  const merged = mergeRemoteAircraftSnapshot(target, remotePatch);
  const nextUnread =
    markUnread && activeAircraftId !== target.id
      ? true
      : target.hasUnreadComms;

  await persistTab(
    { ...merged, hasUnreadComms: nextUnread },
    "remote_patch",
    false
  );
}

export async function setAircraftUnreadComms(
  tailRaw: string,
  hasUnread: boolean
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find((t) => t.tail === tail);
  if (!target || target.hasUnreadComms === hasUnread) return;
  await persistTab({ ...target, hasUnreadComms: hasUnread }, "unread_comms", false);
}

export function exportOpenAircraftSnapshot(): readonly AircraftSyncedSnapshot[] {
  return tabsCache.map((ac) => toSyncedAircraftSnapshot(ac));
}

export async function importOpenAircraftSnapshot(
  snapshots: readonly AircraftSyncedSnapshot[]
): Promise<void> {
  await idbClear(IDB_STORES.AIRCRAFT_TABS);
  const now = Date.now();
  tabsCache = snapshots.slice(0, LIMITS.MAX_OPEN_AIRCRAFT).map((s, idx) => ({
    ...s,
    id: makeId("ac"),
    photos: [],
    undoStack: [],
    lookingUp: false,
    hasUnreadComms: false,
    createdAt: now + idx,
    updatedAt: s.updatedAt || now
  }));
  await idbPutMany(IDB_STORES.AIRCRAFT_TABS, tabsCache);
  saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "imported" });
}
