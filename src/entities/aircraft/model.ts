import {
  cleanMechanicCallsign,
  formatPassiveAttribution,
  formatTimerDisplay,
  formatUtcHhMmZ,
  getSuppressedTimerIdsForTail,
  hasOverdueAircraftTimer,
  nextSequentialTimerLabel,
  resolveLeftRailAlertTier,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  sortAircraftTimers,
  summarizeOpenPeerAttribution,
  validateAndParseTimerInput,
  type AircraftTimer,
  type LeftRailAlertTier,
  type OpenPeerAttributionSummary,
  type PeerAttributionCandidate,
  type SyncedItemAttribution
} from "@entities/aircraft/timers-attribution";
import {
  sortChecklistNotes,
  type ChecklistNoteItem,
  type LocalPhotoMeta
} from "@entities/home-workspace/store";
import {
  BOARD_STATUS_PRESET_REASONS,
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  type AircraftArea,
  type AircraftBoardStatus
} from "@entities/live-board/model";
import {
  getCowlAndDoorCardsForFleet,
  type ResolvedCowlDoorCard
} from "@entities/loto-config/store";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";

export {
  BOARD_STATUS_PRESET_REASONS,
  cleanMechanicCallsign,
  formatPassiveAttribution,
  formatTimerDisplay,
  formatUtcHhMmZ,
  hasOverdueAircraftTimer,
  nextSequentialTimerLabel,
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  resolveLeftRailAlertTier,
  sanitizeAircraftStatusReason,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  sortAircraftTimers,
  summarizeOpenPeerAttribution,
  validateAndParseTimerInput,
  type AircraftArea,
  type AircraftBoardStatus,
  type AircraftTimer,
  type LeftRailAlertTier,
  type OpenPeerAttributionSummary,
  type PeerAttributionCandidate,
  type SyncedItemAttribution
};

export type CowlDoorState = "untouched" | "open" | "latched";
export type OverviewSafetyVisualState = "untouched" | "open" | "verified";

export interface AircraftLotoItem {
  readonly id: string;
  readonly type: string;
  readonly location: string;
  readonly description: string;
  readonly panel?: string;
  readonly gridRow?: string;
  readonly gridCol?: string;
  readonly gridLoc?: string;
  readonly custom: Readonly<Record<string, string>>;
  readonly done: boolean;
  readonly pulledBy: string;
  readonly verifiedBy: string;
  readonly createdAt: number;
  readonly updatedAt?: number;
  readonly updatedBy?: string;
  readonly openedBy?: string;
}

export interface AircraftUndoEntry {
  readonly id: string;
  readonly taskTitle: string;
  readonly addedLotoIds: readonly string[];
  readonly addedNoteIds: readonly string[];
  readonly previousCowlStates: Readonly<Record<string, CowlDoorState>>;
  readonly previousCowlMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  readonly previousOpenedHistory: readonly string[];
  readonly createdAt: number;
}

export interface AircraftSyncedSnapshot {
  readonly turnId?: string;
  readonly tail: string;
  readonly stationIcao: string;
  readonly fleet: string;
  readonly etops: boolean;
  readonly area?: AircraftArea;
  readonly boardStatus?: AircraftBoardStatus;
  readonly statusReason?: string;
  readonly statusUpdatedBy?: string;
  readonly statusUpdatedAt?: number;
  readonly flight: string;
  readonly arrivalStation: string;
  readonly gate: string;
  readonly ron: string;
  readonly eta: string;
  readonly status: string;
  readonly timers?: readonly AircraftTimer[];
  readonly loto: readonly AircraftLotoItem[];
  readonly cowlDoorStates: Readonly<Record<string, CowlDoorState>>;
  readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  readonly openedHistory: readonly string[];
  readonly syncedDoors: readonly DoorCardDefinition[];
  readonly notes: readonly ChecklistNoteItem[];
  readonly lastActionAt?: number;
  readonly updatedAt: number;
}

export interface AircraftTabRecord extends AircraftSyncedSnapshot {
  readonly id: string;
  readonly timers: readonly AircraftTimer[];
  readonly cowlDoorMeta: Readonly<Record<string, SyncedItemAttribution>>;
  readonly photos: readonly LocalPhotoMeta[];
  readonly undoStack: readonly AircraftUndoEntry[];
  readonly lookingUp: boolean;
  readonly flightFetchedAt?: number;
  readonly hasUnreadComms: boolean;
  readonly createdAt: number;
}

export interface EffectiveCowlCardView {
  readonly card: ResolvedCowlDoorCard;
  readonly state: CowlDoorState;
  readonly lockedByCore: boolean;
  readonly attribution?: SyncedItemAttribution;
}

export function getResolvedAircraftCowlCards(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates"> & {
    readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  }
): EffectiveCowlCardView[] {
  const rawCards = getCowlAndDoorCardsForFleet(ac.fleet, ac.syncedDoors);
  return rawCards.map((card) => {
    const rawState = ac.cowlDoorStates[card.id] ?? "untouched";
    const peerState = card.coupledPeerId
      ? (ac.cowlDoorStates[card.coupledPeerId] ?? "untouched")
      : "untouched";
    const lockedByCore = card.cowlRole === "fan" && peerState === "open";
    const effectiveState: CowlDoorState = lockedByCore ? "untouched" : rawState;
    const meta = effectiveState !== "untouched" ? ac.cowlDoorMeta?.[card.id] : undefined;
    return {
      card,
      state: effectiveState,
      lockedByCore,
      ...(meta ? { attribution: meta } : {})
    };
  });
}

export function applyCowlDoorCardTap(
  ac: Pick<
    AircraftTabRecord,
    "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory"
  > & {
    readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  },
  cardId: string,
  actorRaw = "",
  nowMs = 0
): {
  readonly changed: boolean;
  readonly nextStates: Readonly<Record<string, CowlDoorState>>;
  readonly nextMeta: Readonly<Record<string, SyncedItemAttribution>>;
  readonly nextOpenedHistory: readonly string[];
  readonly lockedMessage?: string;
  readonly upgradedFromFan?: boolean;
} {
  const baseMeta = ac.cowlDoorMeta ?? {};
  const views = getResolvedAircraftCowlCards(ac);
  const target = views.find((v) => v.card.id === cardId);
  if (!target) {
    return {
      changed: false,
      nextStates: ac.cowlDoorStates,
      nextMeta: baseMeta,
      nextOpenedHistory: ac.openedHistory
    };
  }

  if (target.lockedByCore) {
    return {
      changed: false,
      nextStates: ac.cowlDoorStates,
      nextMeta: baseMeta,
      nextOpenedHistory: ac.openedHistory,
      lockedMessage: "FAN COWLS TRACKED UNDER OPEN FAN / CORE COWLS"
    };
  }

  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  const nextMeta: Record<string, SyncedItemAttribution> = { ...baseMeta };
  let history = [...ac.openedHistory];
  let upgradedFromFan = false;
  const actor = cleanMechanicCallsign(actorRaw);

  const stampOpened = (id: string): void => {
    if (nowMs <= 0) return;
    nextMeta[id] = {
      ...(actor ? { openedBy: actor, updatedBy: actor } : {}),
      updatedAt: nowMs
    };
  };

  const stampLatched = (id: string): void => {
    if (nowMs <= 0) return;
    const prev = nextMeta[id];
    const resolvedUpdatedBy = actor || prev?.updatedBy || "";
    nextMeta[id] = {
      ...(prev?.openedBy ? { openedBy: prev.openedBy } : {}),
      ...(resolvedUpdatedBy ? { updatedBy: resolvedUpdatedBy } : {}),
      updatedAt: nowMs
    };
  };

  if (target.card.cowlRole === "fan_core" && target.card.coupledPeerId) {
    const fanPeerView = views.find((v) => v.card.id === target.card.coupledPeerId);
    const fanState = nextStates[target.card.coupledPeerId] ?? "untouched";

    if (target.state === "untouched") {
      if (fanState === "open" || fanState === "latched") {
        upgradedFromFan = fanState === "open";
        nextStates[target.card.coupledPeerId] = "untouched";
        delete nextMeta[target.card.coupledPeerId];
        if (fanPeerView && fanState === "open") {
          history = history.filter((lbl) => lbl !== fanPeerView.card.fullLabel);
        }
      }
      nextStates[cardId] = "open";
      stampOpened(cardId);
      if (!history.includes(target.card.fullLabel)) {
        history.push(target.card.fullLabel);
      }
      return {
        changed: true,
        nextStates,
        nextMeta,
        nextOpenedHistory: history,
        upgradedFromFan
      };
    }

    if (target.state === "open") {
      nextStates[cardId] = "latched";
      stampLatched(cardId);
      return { changed: true, nextStates, nextMeta, nextOpenedHistory: history };
    }

    nextStates[target.card.coupledPeerId] = "untouched";
    delete nextMeta[target.card.coupledPeerId];
    nextStates[cardId] = "open";
    stampOpened(cardId);
    if (!history.includes(target.card.fullLabel)) {
      history.push(target.card.fullLabel);
    }
    return { changed: true, nextStates, nextMeta, nextOpenedHistory: history };
  }

  const nextState: CowlDoorState =
    target.state === "untouched"
      ? "open"
      : target.state === "open"
        ? "latched"
        : "open";

  nextStates[cardId] = nextState;
  if (nextState === "open") {
    stampOpened(cardId);
    if (!history.includes(target.card.fullLabel)) {
      history.push(target.card.fullLabel);
    }
  } else {
    stampLatched(cardId);
  }

  return {
    changed: true,
    nextStates,
    nextMeta,
    nextOpenedHistory: history
  };
}

export function applyCowlDoorCardReset(
  ac: Pick<
    AircraftTabRecord,
    "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory"
  > & {
    readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  },
  cardId: string
): {
  readonly nextStates: Readonly<Record<string, CowlDoorState>>;
  readonly nextMeta: Readonly<Record<string, SyncedItemAttribution>>;
  readonly nextOpenedHistory: readonly string[];
} {
  const views = getResolvedAircraftCowlCards(ac);
  const target = views.find((v) => v.card.id === cardId);
  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  const nextMeta: Record<string, SyncedItemAttribution> = {
    ...(ac.cowlDoorMeta ?? {})
  };
  delete nextStates[cardId];
  delete nextMeta[cardId];

  const nextOpenedHistory = target
    ? ac.openedHistory.filter((lbl) => lbl !== target.card.fullLabel)
    : [...ac.openedHistory];

  return { nextStates, nextMeta, nextOpenedHistory };
}

export function applyVerifyAllCowlsDoors(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates">
): Readonly<Record<string, CowlDoorState>> {
  const views = getResolvedAircraftCowlCards(ac);
  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  for (const view of views) {
    if (view.state === "open") {
      nextStates[view.card.id] = "latched";
    }
  }
  return nextStates;
}

export function applyVerifyAllCowlsDoorsWithMeta(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates"> & {
    readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  },
  actorRaw: string,
  nowMs: number
): {
  readonly nextStates: Readonly<Record<string, CowlDoorState>>;
  readonly nextMeta: Readonly<Record<string, SyncedItemAttribution>>;
} {
  const views = getResolvedAircraftCowlCards(ac);
  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  const nextMeta: Record<string, SyncedItemAttribution> = {
    ...(ac.cowlDoorMeta ?? {})
  };
  const actor = cleanMechanicCallsign(actorRaw);

  for (const view of views) {
    if (view.state === "open") {
      nextStates[view.card.id] = "latched";
      if (nowMs > 0) {
        const prev = nextMeta[view.card.id];
        const resolvedUpdatedBy = actor || prev?.updatedBy || "";
        nextMeta[view.card.id] = {
          ...(prev?.openedBy ? { openedBy: prev.openedBy } : {}),
          ...(resolvedUpdatedBy ? { updatedBy: resolvedUpdatedBy } : {}),
          updatedAt: nowMs
        };
      }
    }
  }
  return { nextStates, nextMeta };
}

export function summarizeAircraftOpenCowlPeers(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates"> & {
    readonly cowlDoorMeta?: Readonly<Record<string, SyncedItemAttribution>>;
  },
  currentMechanicName: string
): OpenPeerAttributionSummary {
  const views = getResolvedAircraftCowlCards(ac);
  return summarizeOpenPeerAttribution(
    views.map((v) => ({
      isOpen: v.state === "open",
      openedBy: ac.cowlDoorMeta?.[v.card.id]?.openedBy
    })),
    currentMechanicName
  );
}

export function computeAircraftSafetyCounts(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): {
  readonly openLotoCount: number;
  readonly verifiedLotoCount: number;
  readonly openCowlCount: number;
  readonly latchedCowlCount: number;
  readonly hasOpenSafetyItem: boolean;
} {
  const openLotoCount = ac.loto.filter((item) => !item.done).length;
  const verifiedLotoCount = ac.loto.length - openLotoCount;

  const views = getResolvedAircraftCowlCards(ac);
  let openCowlCount = 0;
  let latchedCowlCount = 0;
  for (const v of views) {
    if (v.state === "open") openCowlCount += 1;
    else if (v.state === "latched") latchedCowlCount += 1;
  }

  return {
    openLotoCount,
    verifiedLotoCount,
    openCowlCount,
    latchedCowlCount,
    hasOpenSafetyItem: openLotoCount > 0 || openCowlCount > 0
  };
}

export function computeLeftRailTabAlertTier(
  ac: Pick<
    AircraftTabRecord,
    "fleet" | "syncedDoors" | "cowlDoorStates" | "loto" | "hasUnreadComms"
  > & {
    readonly timers?: readonly AircraftTimer[];
  },
  nowMs = Date.now()
): LeftRailAlertTier {
  const safety = computeAircraftSafetyCounts(ac);
  return resolveLeftRailAlertTier(
    {
      hasOpenSafetyItem: safety.hasOpenSafetyItem,
      timers: ac.timers,
      hasUnreadComms: ac.hasUnreadComms
    },
    nowMs
  );
}

export function getLotoButtonVisual(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): { readonly state: OverviewSafetyVisualState; readonly label: string } {
  const { openLotoCount, verifiedLotoCount } = computeAircraftSafetyCounts(ac);
  if (openLotoCount > 0) {
    return { state: "open", label: `LOTO: ${openLotoCount} OPEN` };
  }
  if (verifiedLotoCount > 0) {
    return { state: "verified", label: "LOTO: VERIFIED ✓" };
  }
  return { state: "untouched", label: "LOTO: CLEAR" };
}

export function getCowlsButtonVisual(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): { readonly state: OverviewSafetyVisualState; readonly label: string } {
  const { openCowlCount, latchedCowlCount } = computeAircraftSafetyCounts(ac);
  if (openCowlCount > 0) {
    return { state: "open", label: `COWLS / DOORS: ${openCowlCount} OPEN` };
  }
  if (latchedCowlCount > 0) {
    return { state: "verified", label: "COWLS / DOORS: LATCHED ✓" };
  }
  return { state: "untouched", label: "COWLS / DOORS" };
}

export function buildCloseoutBlockedLabel(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): string {
  const { openLotoCount, openCowlCount } = computeAircraftSafetyCounts(ac);
  if (openLotoCount > 0 && openCowlCount > 0) {
    return `CLOSE OUT BLOCKED — ${openLotoCount} LOTO & ${openCowlCount} COWL/DOOR OPEN`;
  }
  if (openLotoCount > 0) {
    return `CLOSE OUT BLOCKED — ${openLotoCount} OPEN LOTO ITEM(S)`;
  }
  if (openCowlCount > 0) {
    return `CLOSE OUT BLOCKED — ${openCowlCount} OPEN COWL / DOOR ITEM(S)`;
  }
  return "CLOSE OUT & ARCHIVE LOCALLY";
}

export function buildCloseoutCowlWarning(openedHistory: readonly string[]): string {
  const items = Array.from(new Set(openedHistory.map((s) => s.trim()).filter(Boolean)));
  if (items.length === 0) return "";
  const verb = items.length === 1 ? "WAS OPENED" : "WERE OPENED";
  return `${items.join(", ")} ${verb} — CONFIRM ALL LATCHES SECURE`;
}

export function toSyncedAircraftSnapshot(ac: AircraftTabRecord): AircraftSyncedSnapshot {
  const boardStatus = normalizeAircraftBoardStatus(ac.boardStatus);
  return {
    ...(ac.turnId ? { turnId: ac.turnId } : {}),
    tail: ac.tail,
    stationIcao: ac.stationIcao,
    fleet: ac.fleet,
    etops: ac.etops,
    area: normalizeAircraftArea(ac.area),
    boardStatus,
    statusReason: sanitizeAircraftStatusReason(ac.statusReason, boardStatus),
    ...(ac.statusUpdatedBy ? { statusUpdatedBy: ac.statusUpdatedBy } : {}),
    ...(ac.statusUpdatedAt ? { statusUpdatedAt: ac.statusUpdatedAt } : {}),
    flight: ac.flight,
    arrivalStation: ac.arrivalStation,
    gate: ac.gate,
    ron: ac.ron,
    eta: ac.eta,
    status: ac.status,
    timers: sanitizeAircraftTimers(ac.timers),
    loto: ac.loto,
    cowlDoorStates: ac.cowlDoorStates,
    cowlDoorMeta: sanitizeCowlDoorMetaMap(ac.cowlDoorMeta),
    openedHistory: ac.openedHistory,
    syncedDoors: ac.syncedDoors,
    notes: ac.notes,
    ...(ac.lastActionAt ? { lastActionAt: ac.lastActionAt } : {}),
    updatedAt: ac.updatedAt
  };
}

export function mergeRemoteAircraftSnapshot(
  local: AircraftTabRecord,
  remote: Partial<AircraftSyncedSnapshot>
): AircraftTabRecord {
  const mergedOpened = Array.from(
    new Set([...local.openedHistory, ...(remote.openedHistory ?? [])])
  );

  const doorMap = new Map<string, DoorCardDefinition>();
  for (const d of local.syncedDoors) doorMap.set(d.id, d);
  for (const d of remote.syncedDoors ?? []) {
    if (d?.id && d?.label) doorMap.set(d.id, d);
  }

  const resolvedTurnId =
    typeof remote.turnId === "string" && remote.turnId.trim().length > 0
      ? remote.turnId.trim()
      : local.turnId;

  const resolvedArea =
    remote.area !== undefined
      ? normalizeAircraftArea(remote.area)
      : normalizeAircraftArea(local.area);
  const resolvedBoardStatus =
    remote.boardStatus !== undefined
      ? normalizeAircraftBoardStatus(remote.boardStatus)
      : normalizeAircraftBoardStatus(local.boardStatus);
  const resolvedStatusReason = sanitizeAircraftStatusReason(
    remote.statusReason !== undefined ? remote.statusReason : local.statusReason,
    resolvedBoardStatus
  );
  const resolvedLastActionAt =
    Math.max(
      Number(local.lastActionAt) || 0,
      Number(remote.lastActionAt) || 0
    ) || local.updatedAt;

  const suppressedTimers = getSuppressedTimerIdsForTail(local.tail);

  return {
    ...local,
    ...(resolvedTurnId ? { turnId: resolvedTurnId } : {}),
    fleet: remote.fleet !== undefined ? normalizeFleetCode(remote.fleet) : local.fleet,
    etops: remote.etops !== undefined ? Boolean(remote.etops) : local.etops,
    area: resolvedArea,
    boardStatus: resolvedBoardStatus,
    statusReason: resolvedStatusReason,
    statusUpdatedBy:
      remote.statusUpdatedBy !== undefined
        ? String(remote.statusUpdatedBy).toUpperCase()
        : local.statusUpdatedBy ?? "",
    statusUpdatedAt:
      remote.statusUpdatedAt !== undefined
        ? Number(remote.statusUpdatedAt) || 0
        : local.statusUpdatedAt ?? 0,
    flight: remote.flight !== undefined ? String(remote.flight).toUpperCase() : local.flight,
    arrivalStation:
      remote.arrivalStation !== undefined
        ? String(remote.arrivalStation).toUpperCase()
        : local.arrivalStation,
    gate: remote.gate !== undefined ? String(remote.gate).toUpperCase() : local.gate,
    ron: remote.ron !== undefined ? String(remote.ron).toUpperCase() : local.ron,
    eta: remote.eta !== undefined ? String(remote.eta).toUpperCase() : local.eta,
    status: remote.status !== undefined ? String(remote.status).toUpperCase() : local.status,
    timers: Array.isArray(remote.timers)
      ? sanitizeAircraftTimers(remote.timers, suppressedTimers)
      : sanitizeAircraftTimers(local.timers, suppressedTimers),
    loto: Array.isArray(remote.loto) ? remote.loto : local.loto,
    cowlDoorStates:
      remote.cowlDoorStates && typeof remote.cowlDoorStates === "object"
        ? remote.cowlDoorStates
        : local.cowlDoorStates,
    cowlDoorMeta:
      remote.cowlDoorMeta && typeof remote.cowlDoorMeta === "object"
        ? sanitizeCowlDoorMetaMap(remote.cowlDoorMeta)
        : sanitizeCowlDoorMetaMap(local.cowlDoorMeta),
    openedHistory: mergedOpened,
    syncedDoors: Array.from(doorMap.values()),
    notes: Array.isArray(remote.notes) ? sortChecklistNotes(remote.notes) : local.notes,
    lastActionAt: resolvedLastActionAt,
    updatedAt: Math.max(local.updatedAt, Number(remote.updatedAt) || Date.now())
  };
}
