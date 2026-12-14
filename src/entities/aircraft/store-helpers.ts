import {
  INTERNAL_LOTO_ETOPS_SIG_KEY,
  isTaskTemplateEtopsSignificant,
  sanitizeVisibleLotoCustomMap,
  triggerAircraftEtopsSignificantPulse
} from "@entities/aircraft/etops-significant";
import {
  applyCowlDoorCardTap,
  cleanMechanicCallsign,
  type AircraftLotoItem,
  type AircraftTabRecord,
  type AircraftTimer,
  type AircraftUndoEntry,
  type CowlDoorState,
  type SyncedItemAttribution
} from "@entities/aircraft/model";
import {
  sortChecklistNotes,
  type ChecklistNoteItem,
  type LocalPhotoMeta
} from "@entities/home-workspace/store";
import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import {
  getCowlAndDoorCardsForFleet,
  getLotoConfig,
  getLotoTypeById
} from "@entities/loto-config/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";
import {
  makeId,
  normalizeSmartInputText,
  normalizeStation3
} from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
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

const AC_PHOTOS_ROOT = "downlock/ac-photos";

export function isCrewFlightAuthRejectedError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 401 || err.status === 403) &&
    /^CREW_(?:TOKEN_(?:REVOKED|INVALID|MISSING)|INVITE_NOT_SESSION|ACCESS_(?:REQUIRED|DENIED)|GROUP_SUSPENDED)$/.test(
      err.code
    )
  );
}

export function normalizeAircraftLaunchTail(tailRaw: string): string {
  const cleanTail = normalizeSmartInputText(tailRaw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!cleanTail) return "";
  // Preserve hyphenated foreign registrations (including digit-leading 9V-SMA, 9H-QAA, 4X-ECA)
  if (cleanTail.includes("-") && !cleanTail.startsWith("N-")) {
    return cleanTail.slice(0, 12);
  }
  const normalized = /^[0-9]/.test(cleanTail)
    ? `N${cleanTail.replace(/-/g, "")}`
    : cleanTail.startsWith("N")
      ? cleanTail.replace(/-/g, "")
      : cleanTail;
  return normalized.length >= 2 ? normalized : "";
}

export function buildAddedNoteRecord(
  text: string,
  actorRaw: string,
  now: number
): ChecklistNoteItem {
  const cleanActor = cleanMechanicCallsign(actorRaw);
  return {
    id: makeId("acnote"),
    text,
    done: false,
    by: actorRaw,
    doneBy: "",
    ...(cleanActor ? { openedBy: cleanActor, updatedBy: cleanActor } : {}),
    createdAt: now,
    updatedAt: now,
    doneAt: 0
  };
}

export function buildToggledNotesList(
  notes: readonly ChecklistNoteItem[],
  noteId: string,
  actorRaw: string,
  now: number
): ChecklistNoteItem[] {
  const cleanActor = cleanMechanicCallsign(actorRaw);
  return sortChecklistNotes(
    notes.map((n) => {
      if (n.id !== noteId) return n;
      const nextDone = !n.done;
      const preservedOpener = n.openedBy || cleanMechanicCallsign(n.by) || "";
      const nextOpenedBy = nextDone ? preservedOpener : cleanActor || preservedOpener;
      return {
        ...n,
        done: nextDone,
        doneBy: nextDone ? actorRaw : "",
        ...(nextOpenedBy ? { openedBy: nextOpenedBy } : {}),
        ...(cleanActor ? { updatedBy: cleanActor } : {}),
        updatedAt: now,
        doneAt: nextDone ? now : 0
      };
    })
  );
}

export interface RemoteCloseoutMatchOptions {
  readonly closedTurnId?: string;
  readonly closedAt?: number;
  readonly closedBy?: string;
  readonly isLiveEvent?: boolean;
  readonly wasSyncedToRoom?: boolean;
}

export function shouldAcceptRemoteAircraftCloseout(
  target: Pick<AircraftTabRecord, "turnId" | "createdAt">,
  options: RemoteCloseoutMatchOptions
): boolean {
  const localTurn = (target.turnId ?? "").trim();
  const remoteTurn = (options.closedTurnId ?? "").trim();
  if (localTurn && remoteTurn) {
    return localTurn === remoteTurn;
  }
  if (localTurn && !remoteTurn) {
    if (!options.isLiveEvent || !options.wasSyncedToRoom) return false;
    if (
      typeof options.closedAt === "number" &&
      options.closedAt > 0 &&
      target.createdAt > options.closedAt
    ) {
      return false;
    }
  }
  return true;
}

export function collectCustomDoorsForFleet(fleetRaw: string): DoorCardDefinition[] {
  const norm = normalizeFleetCode(fleetRaw);
  return getLotoConfig().doorDefinitions.filter(
    (d) => !d.isBuiltIn && (d.allFleets || (norm.length > 0 && d.fleets.includes(norm)))
  );
}

export function createInitialAircraftRecord(params: {
  readonly tail: string;
  readonly fleet: string;
  readonly etops: boolean;
  readonly stationIcao: string;
  readonly arrivalStation: string;
  readonly now: number;
}): AircraftTabRecord {
  return {
    id: makeId("ac"),
    turnId: makeId("turn"),
    tail: params.tail,
    stationIcao: params.stationIcao,
    fleet: params.fleet,
    etops: params.etops,
    area: "LINE",
    boardStatus: "GREEN",
    statusReason: "",
    statusUpdatedBy: "",
    statusUpdatedAt: 0,
    flight: "",
    arrivalStation: params.arrivalStation,
    gate: "",
    ron: "",
    eta: "",
    status: "",
    timers: [],
    loto: [],
    cowlDoorStates: {},
    cowlDoorMeta: {},
    openedHistory: [],
    syncedDoors: collectCustomDoorsForFleet(params.fleet),
    notes: [],
    photos: [],
    undoStack: [],
    lookingUp: false,
    hasUnreadComms: false,
    createdAt: params.now,
    lastActionAt: params.now,
    updatedAt: params.now
  };
}

export function mergeFlightResponseOntoTab(
  latest: AircraftTabRecord,
  data: FlightLookupResponse,
  now: number,
  bumpAction = true
): AircraftTabRecord {
  const nextFleet = latest.fleet || (data.fleet ? normalizeFleetCode(data.fleet) : "");
  const nextSta = data.arrivalStation
    ? normalizeStation3(data.arrivalStation)
    : latest.arrivalStation;
  const mergedDoors = new Map<string, DoorCardDefinition>();
  for (const d of latest.syncedDoors) mergedDoors.set(d.id, d);
  for (const d of collectCustomDoorsForFleet(nextFleet)) mergedDoors.set(d.id, d);
  return {
    ...latest,
    lookingUp: false,
    fleet: nextFleet,
    flight: data.flight ? data.flight.toUpperCase() : latest.flight,
    arrivalStation: nextSta || latest.arrivalStation,
    gate: data.gate ? data.gate.toUpperCase() : latest.gate,
    ron: latest.ron,
    eta: data.eta ? data.eta.toUpperCase() : latest.eta,
    status: data.status ? data.status.toUpperCase() : latest.status || "SCHEDULED",
    syncedDoors: Array.from(mergedDoors.values()),
    flightFetchedAt: now,
    lastActionAt: bumpAction ? now : (latest.lastActionAt ?? now),
    updatedAt: now
  };
}

export function applyFieldPatchToTab(
  ac: AircraftTabRecord,
  patch: Partial<Pick<AircraftTabRecord, "flight" | "gate" | "ron" | "eta">>,
  now: number
): AircraftTabRecord {
  return {
    ...ac,
    flight: patch.flight !== undefined ? patch.flight.trim().toUpperCase().slice(0, 16) : ac.flight,
    gate: patch.gate !== undefined ? patch.gate.trim().toUpperCase().slice(0, 10) : ac.gate,
    ron: patch.ron !== undefined ? patch.ron.trim().toUpperCase().slice(0, 16) : ac.ron,
    eta: patch.eta !== undefined ? patch.eta.trim().toUpperCase().slice(0, 12) : ac.eta,
    lastActionAt: now,
    updatedAt: now
  };
}

export function buildLotoItemRecord(
  input: {
    readonly type: string;
    readonly location: string;
    readonly description: string;
    readonly panel?: string;
    readonly gridRow?: string;
    readonly gridCol?: string;
    readonly gridLoc?: string;
    readonly custom?: Readonly<Record<string, string>>;
  },
  actor: string,
  now: number
): AircraftLotoItem | null {
  const rawLoc = input.location.trim().toUpperCase().slice(0, 32);
  const desc = input.description.trim().toUpperCase().slice(0, 80);
  if (!rawLoc && !desc && !input.panel && !input.gridLoc) return null;

  const typeId = input.type || "cb";
  const isCb = getLotoTypeById(typeId).category === "cb";
  const hasAnyCbLoc = Boolean(
    rawLoc ||
      (input.panel ?? "").trim() ||
      (input.gridLoc ?? "").trim() ||
      (input.gridRow ?? "").trim() ||
      (input.gridCol ?? "").trim()
  );
  const cbCoords =
    isCb && hasAnyCbLoc
      ? resolveStructuredCbFields({
          location: rawLoc,
          panel: input.panel,
          gridRow: input.gridRow,
          gridCol: input.gridCol,
          gridLoc: input.gridLoc
        })
      : null;
  const loc = (cbCoords ? cbCoords.canonicalLocation : rawLoc).slice(0, 32);

  const customClean = sanitizeVisibleLotoCustomMap(input.custom);
  const cleanActor = cleanMechanicCallsign(actor);
  return {
    id: makeId("loto"),
    type: typeId,
    location: loc,
    description: desc || loc,
    ...(cbCoords?.panel ? { panel: cbCoords.panel } : {}),
    ...(cbCoords?.gridRow ? { gridRow: cbCoords.gridRow } : {}),
    ...(cbCoords?.gridCol ? { gridCol: cbCoords.gridCol } : {}),
    ...(cbCoords?.gridLoc ? { gridLoc: cbCoords.gridLoc } : {}),
    custom: customClean,
    done: false,
    pulledBy: actor,
    verifiedBy: "",
    ...(cleanActor ? { openedBy: cleanActor, updatedBy: cleanActor } : {}),
    createdAt: now,
    updatedAt: now
  };
}

export function buildToggledLotoList(
  list: readonly AircraftLotoItem[],
  lotoId: string,
  actorRaw: string,
  now: number
): AircraftLotoItem[] {
  const cleanActor = cleanMechanicCallsign(actorRaw);
  return list.map((item) => {
    if (item.id !== lotoId) return item;
    const nextDone = !item.done;
    const preservedOpener =
      item.openedBy || cleanMechanicCallsign(item.pulledBy) || "";
    const nextOpenedBy = nextDone ? preservedOpener : cleanActor || preservedOpener;
    return {
      ...item,
      done: nextDone,
      verifiedBy: nextDone ? actorRaw : "",
      ...(nextOpenedBy ? { openedBy: nextOpenedBy } : {}),
      ...(cleanActor ? { updatedBy: cleanActor } : {}),
      updatedAt: now
    };
  });
}

export function buildVerifiedAllLotoList(
  list: readonly AircraftLotoItem[],
  actorRaw: string,
  now: number
): AircraftLotoItem[] {
  return list.map((item) =>
    item.done ? item : buildToggledLotoList([item], item.id, actorRaw, now)[0]!
  );
}

export function buildAddedTimerRecord(
  label: string,
  durationSec: number,
  actorRaw: string,
  now: number
): AircraftTimer {
  return {
    id: makeId("tmr"),
    label,
    endsAt: now + durationSec * 1_000,
    durationSec,
    createdBy: cleanMechanicCallsign(actorRaw) || "MECH"
  };
}

export { inspectTaskCowlLayoutCompatibility } from "@entities/aircraft/task-load";

export function buildTaskAppliedTab(
  ac: AircraftTabRecord,
  template: TaskTemplateRecord,
  actor: string,
  now: number,
  mappedCardIdsOverride?: readonly string[]
): AircraftTabRecord {
  const cleanActor = cleanMechanicCallsign(actor);
  const stampSig = ac.etops && isTaskTemplateEtopsSignificant(template);
  const addedLoto: AircraftLotoItem[] = template.lotoSteps.map((s) => {
    const cleanCustom = sanitizeVisibleLotoCustomMap(s.custom);
    return {
      id: makeId("loto"),
      type: s.type,
      location: s.location,
      description: s.description,
      ...(s.panel ? { panel: s.panel } : {}),
      ...(s.gridRow ? { gridRow: s.gridRow } : {}),
      ...(s.gridCol ? { gridCol: s.gridCol } : {}),
      ...(s.gridLoc ? { gridLoc: s.gridLoc } : {}),
      custom: stampSig ? { ...cleanCustom, [INTERNAL_LOTO_ETOPS_SIG_KEY]: "1" } : cleanCustom,
      ...(stampSig ? { etopsSignificant: true } : {}),
      done: false,
      pulledBy: actor,
      verifiedBy: "",
      ...(cleanActor ? { openedBy: cleanActor, updatedBy: cleanActor } : {}),
      createdAt: now,
      updatedAt: now
    };
  });

  const mappedCardIds = mappedCardIdsOverride ?? template.cowlSteps.map((s) => s.cardId);
  let workingStates: Readonly<Record<string, CowlDoorState>> = { ...ac.cowlDoorStates };
  let workingMeta: Readonly<Record<string, SyncedItemAttribution>> = { ...ac.cowlDoorMeta };
  let workingHistory: readonly string[] = [...ac.openedHistory];
  const modifiedCowlIds: string[] = [];

  for (const id of mappedCardIds) {
    if ((workingStates[id] ?? "untouched") !== "open") {
      const r = applyCowlDoorCardTap(
        {
          fleet: ac.fleet,
          syncedDoors: ac.syncedDoors,
          cowlDoorStates: workingStates,
          cowlDoorMeta: workingMeta,
          openedHistory: workingHistory
        },
        id,
        actor,
        now
      );
      if (r.changed) {
        modifiedCowlIds.push(id);
        workingStates = r.nextStates;
        workingMeta = r.nextMeta;
        workingHistory = r.nextOpenedHistory;
      }
    }
    if (stampSig && workingStates[id] === "open") {
      if (!modifiedCowlIds.includes(id)) modifiedCowlIds.push(id);
      workingMeta = { ...workingMeta, [id]: { ...workingMeta[id], etopsSignificant: true } };
    }
  }

  if (stampSig && (addedLoto.length > 0 || modifiedCowlIds.length > 0)) {
    triggerAircraftEtopsSignificantPulse(ac.id);
  }

  const addedNotes = template.noteSteps.map((n, idx) =>
    buildAddedNoteRecord(n.text, actor, now + idx)
  );

  const undoEntry: AircraftUndoEntry = {
    id: makeId("undo"),
    taskTitle: template.title,
    addedLotoIds: addedLoto.map((l) => l.id),
    addedNoteIds: addedNotes.map((n) => n.id),
    modifiedCowlIds,
    previousCowlStates: { ...ac.cowlDoorStates },
    previousCowlMeta: { ...ac.cowlDoorMeta },
    previousOpenedHistory: [...ac.openedHistory],
    createdAt: now
  };

  return {
    ...ac,
    loto: [...ac.loto, ...addedLoto],
    cowlDoorStates: workingStates,
    cowlDoorMeta: workingMeta,
    openedHistory: workingHistory,
    notes: sortChecklistNotes([...ac.notes, ...addedNotes]),
    undoStack: [...ac.undoStack, undoEntry],
    lastActionAt: now,
    updatedAt: now
  };
}

export function buildTaskUndoneTab(
  ac: AircraftTabRecord,
  now: number
): {
  readonly nextTab: AircraftTabRecord;
  readonly taskTitle: string;
  readonly revertedCowlIds: readonly string[];
} | null {
  if (ac.undoStack.length === 0) return null;
  const top = ac.undoStack[ac.undoStack.length - 1]!;
  const rmLoto = new Set(top.addedLotoIds);
  const rmNotes = new Set(top.addedNoteIds);

  const candidateCowlIds =
    top.modifiedCowlIds ??
    Object.keys(ac.cowlDoorStates).filter(
      (id) => (top.previousCowlStates[id] ?? "untouched") !== ac.cowlDoorStates[id]
    );

  const nextCowlStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  const nextCowlMeta: Record<string, SyncedItemAttribution> = {
    ...ac.cowlDoorMeta
  };
  const revertedLabels = new Set<string>();
  const revertedCowlIds: string[] = [];
  const cardById = new Map(
    getCowlAndDoorCardsForFleet(ac.fleet, ac.syncedDoors).map((c) => [c.id, c])
  );

  for (const cardId of candidateCowlIds) {
    // Only revert cowls/doors that are STILL task-opened ("open") — never overwrite unrelated or already-latched cards
    if (nextCowlStates[cardId] !== "open") continue;
    const prevState = top.previousCowlStates[cardId] ?? "untouched";
    if (prevState === "untouched") {
      delete nextCowlStates[cardId];
      delete nextCowlMeta[cardId];
      revertedCowlIds.push(cardId);
      const card = cardById.get(cardId);
      if (card && !top.previousOpenedHistory.includes(card.fullLabel)) {
        revertedLabels.add(card.fullLabel);
      }
    } else {
      nextCowlStates[cardId] = prevState;
      const prevMeta = top.previousCowlMeta?.[cardId];
      if (prevMeta) nextCowlMeta[cardId] = prevMeta;
      else delete nextCowlMeta[cardId];
    }
  }

  return {
    taskTitle: top.taskTitle,
    revertedCowlIds,
    nextTab: {
      ...ac,
      loto: ac.loto.filter((l) => !rmLoto.has(l.id)),
      notes: ac.notes.filter((n) => !rmNotes.has(n.id)),
      cowlDoorStates: nextCowlStates,
      cowlDoorMeta: nextCowlMeta,
      openedHistory:
        revertedLabels.size > 0
          ? ac.openedHistory.filter((lbl) => !revertedLabels.has(lbl))
          : [...ac.openedHistory],
      undoStack: ac.undoStack.slice(0, -1),
      lastActionAt: now,
      updatedAt: now
    }
  };
}

export async function executeAircraftFlightFetch(
  target: AircraftTabRecord,
  stationIcaoFallback: string,
  force: boolean
): Promise<FlightLookupResponse> {
  const qs = new URLSearchParams({
    tail: target.tail,
    station: target.stationIcao || stationIcaoFallback,
    ...(force ? { force: "1" } : {})
  });
  return apiFetchJson<FlightLookupResponse>(`/api/flight?${qs.toString()}`, {
    auth: "crew",
    diagnosticScope: "FLIGHT"
  });
}

const photoExt = (m: string): string =>
  m.includes("png") ? "png" : m.includes("jpg") || m.includes("jpeg") ? "jpg" : "webp";

export async function saveAircraftPhotoBinary(
  acId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType: string
): Promise<LocalPhotoMeta> {
  const id = makeId("acp");
  const opfsPath = `${AC_PHOTOS_ROOT}/${acId}/${id}.${photoExt(mimeType)}`;
  await writeLocalBinary(opfsPath, blob);
  const now = Date.now();
  return {
    id,
    opfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    createdAt: now,
    capturedAt: now
  };
}

export async function readAircraftPhotoBinaryBlob(meta: LocalPhotoMeta): Promise<Blob | null> {
  return readLocalBlob(meta.opfsPath, meta.mimeType);
}

export async function overwriteAircraftPhotoBinary(
  acId: string,
  existingMeta: LocalPhotoMeta,
  blob: Blob,
  width: number,
  height: number,
  mimeType: string
): Promise<LocalPhotoMeta> {
  const opfsPath = `${AC_PHOTOS_ROOT}/${acId}/${existingMeta.id}.${photoExt(mimeType)}`;
  await writeLocalBinary(opfsPath, blob);
  return {
    ...existingMeta,
    opfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height))
  };
}

export async function removeAircraftPhotoBinary(meta: LocalPhotoMeta): Promise<void> {
  await deleteLocalBinary(meta.opfsPath);
}

export async function purgeAircraftPhotosFolder(acId: string): Promise<void> {
  await deleteLocalPrefix(`${AC_PHOTOS_ROOT}/${acId}`);
}

export {
  buildAcRoomId,
  evaluateRailRemovePolicy,
  type RailRemovePolicyContext,
  type RailRemovePolicyResult,
  type RailRemoveTier
} from "@entities/aircraft/rail-remove";
