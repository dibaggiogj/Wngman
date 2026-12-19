import {
  cleanMechanicCallsign,
  formatPassiveAttribution,
  formatTimerDisplay,
  formatUtcHhMmZ,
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
  mergeClientSnapshotWithCautionBias,
  synthesizeOrphanedCowlTitle,
  type AircraftDeletedIdsInput
} from "@entities/aircraft/outbox-merge";
import { type ChecklistNoteItem, type LocalPhotoMeta } from "@entities/home-workspace/store";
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
import type { DoorCardDefinition } from "@shared/config/fleets";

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
  readonly etopsSignificant?: boolean;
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
  readonly modifiedCowlIds?: readonly string[];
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
  readonly deletedIds?: AircraftDeletedIdsInput;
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
  readonly dirtySync?: boolean;
  readonly remoteClosedBy?: string;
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
  const knownIds = new Set(rawCards.map((c) => c.id));
  const mkView = (
    card: ResolvedCowlDoorCard,
    state: CowlDoorState,
    lockedByCore: boolean
  ): EffectiveCowlCardView => {
    const meta = state !== "untouched" ? ac.cowlDoorMeta?.[card.id] : undefined;
    return { card, state, lockedByCore, ...(meta ? { attribution: meta } : {}) };
  };
  const views: EffectiveCowlCardView[] = rawCards.map((card) => {
    const rawState = ac.cowlDoorStates[card.id] ?? "untouched";
    const peerState = card.coupledPeerId
      ? (ac.cowlDoorStates[card.coupledPeerId] ?? "untouched")
      : "untouched";
    const lockedByCore = card.cowlRole === "fan" && peerState === "open";
    return mkView(card, lockedByCore ? "untouched" : rawState, lockedByCore);
  });

  for (const [cardId, rawState] of Object.entries(ac.cowlDoorStates)) {
    if (knownIds.has(cardId) || (rawState !== "open" && rawState !== "latched")) continue;
    const title = synthesizeOrphanedCowlTitle(cardId, ac.syncedDoors);
    views.push(
      mkView(
        {
          id: cardId,
          section: "UNLISTED",
          groupLabel: "UNLISTED / PREVIOUS FLEET",
          title,
          fullLabel: title
        },
        rawState,
        false
      )
    );
  }

  return views;
}

function applyLatchedMeta(
  nextMeta: Record<string, SyncedItemAttribution>,
  id: string,
  actor: string,
  nowMs: number
): void {
  const prev = nextMeta[id];
  if (nowMs > 0) {
    const updatedBy = actor || prev?.updatedBy || "";
    nextMeta[id] = {
      ...(prev?.openedBy ? { openedBy: prev.openedBy } : {}),
      ...(updatedBy ? { updatedBy } : {}),
      updatedAt: nowMs
    };
  } else if (prev?.etopsSignificant) {
    const copy: { -readonly [K in keyof SyncedItemAttribution]?: SyncedItemAttribution[K] } = {
      ...prev
    };
    delete copy.etopsSignificant;
    if (Object.keys(copy).length > 0) nextMeta[id] = copy;
    else delete nextMeta[id];
  }
}

export function applyCowlDoorCardTap(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory"> & {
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
  readonly clearedCoupledCardId?: string;
} {
  const baseMeta = ac.cowlDoorMeta ?? {};
  const views = getResolvedAircraftCowlCards(ac);
  const target = views.find((v) => v.card.id === cardId);
  if (!target || target.lockedByCore) {
    return {
      changed: false,
      nextStates: ac.cowlDoorStates,
      nextMeta: baseMeta,
      nextOpenedHistory: ac.openedHistory,
      ...(target?.lockedByCore
        ? { lockedMessage: "FAN COWLS TRACKED UNDER OPEN FAN / CORE COWLS" }
        : {})
    };
  }

  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  const nextMeta: Record<string, SyncedItemAttribution> = { ...baseMeta };
  let history = [...ac.openedHistory];
  const actor = cleanMechanicCallsign(actorRaw);

  const stampOpened = (): void => {
    nextStates[cardId] = "open";
    if (nowMs > 0) {
      nextMeta[cardId] = {
        ...(actor ? { openedBy: actor, updatedBy: actor } : {}),
        updatedAt: nowMs
      };
    }
    if (!history.includes(target.card.fullLabel)) history.push(target.card.fullLabel);
  };

  if (target.card.cowlRole === "fan_core" && target.card.coupledPeerId) {
    if (target.state === "open") {
      nextStates[cardId] = "latched";
      applyLatchedMeta(nextMeta, cardId, actor, nowMs);
      return { changed: true, nextStates, nextMeta, nextOpenedHistory: history };
    }
    const peerId = target.card.coupledPeerId;
    const fanState = nextStates[peerId] ?? "untouched";
    const hadFan = fanState === "open" || fanState === "latched";
    const upgradedFromFan = target.state === "untouched" && fanState === "open";
    delete nextStates[peerId];
    delete nextMeta[peerId];
    if (upgradedFromFan) {
      const fanPeerView = views.find((v) => v.card.id === peerId);
      if (fanPeerView) history = history.filter((lbl) => lbl !== fanPeerView.card.fullLabel);
    }
    stampOpened();
    return {
      changed: true,
      nextStates,
      nextMeta,
      nextOpenedHistory: history,
      ...(target.state === "untouched" ? { upgradedFromFan } : {}),
      ...(hadFan ? { clearedCoupledCardId: peerId } : {})
    };
  }

  if (target.state === "open") {
    nextStates[cardId] = "latched";
    applyLatchedMeta(nextMeta, cardId, actor, nowMs);
  } else {
    stampOpened();
  }

  return { changed: true, nextStates, nextMeta, nextOpenedHistory: history };
}

export function applyCowlDoorCardReset(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory"> & {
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
      applyLatchedMeta(nextMeta, view.card.id, actor, nowMs);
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
  return summarizeOpenPeerAttribution(
    getResolvedAircraftCowlCards(ac).map((v) => ({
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
  let openCowlCount = 0;
  let latchedCowlCount = 0;
  for (const v of getResolvedAircraftCowlCards(ac)) {
    if (v.state === "open") openCowlCount += 1;
    else if (v.state === "latched") latchedCowlCount += 1;
  }
  return {
    openLotoCount,
    verifiedLotoCount: ac.loto.length - openLotoCount,
    openCowlCount,
    latchedCowlCount,
    hasOpenSafetyItem: openLotoCount > 0 || openCowlCount > 0
  };
}

export function computeLeftRailTabAlertTier(
  ac: Pick<
    AircraftTabRecord,
    "fleet" | "syncedDoors" | "cowlDoorStates" | "loto" | "hasUnreadComms"
  > & { readonly timers?: readonly AircraftTimer[] },
  nowMs = Date.now()
): LeftRailAlertTier {
  return resolveLeftRailAlertTier(
    {
      hasOpenSafetyItem: computeAircraftSafetyCounts(ac).hasOpenSafetyItem,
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
  return openLotoCount > 0
    ? { state: "open", label: `LOTO • ${openLotoCount} OPEN` }
    : verifiedLotoCount > 0
      ? { state: "verified", label: "LOTO • VERIFIED ✓" }
      : { state: "untouched", label: "LOTO • CLEAR" };
}

export function getCowlsButtonVisual(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): { readonly state: OverviewSafetyVisualState; readonly label: string } {
  const { openCowlCount, latchedCowlCount } = computeAircraftSafetyCounts(ac);
  return openCowlCount > 0
    ? { state: "open", label: `COWLS / DOORS • ${openCowlCount} OPEN` }
    : latchedCowlCount > 0
      ? { state: "verified", label: "COWLS / DOORS • LATCHED ✓" }
      : { state: "untouched", label: "COWLS / DOORS" };
}

export function buildCloseoutBlockedLabel(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): string {
  const { openLotoCount: l, openCowlCount: c } = computeAircraftSafetyCounts(ac);
  if (l > 0 && c > 0) {
    return `CLOSE OUT BLOCKED — ${l} LOTO & ${c} ${c === 1 ? "COWL/DOOR" : "COWLS/DOORS"} OPEN`;
  }
  if (l > 0) {
    return `CLOSE OUT BLOCKED — ${l} OPEN LOTO ${l === 1 ? "ITEM" : "ITEMS"}`;
  }
  if (c > 0) {
    return `CLOSE OUT BLOCKED — ${c} OPEN ${c === 1 ? "COWL / DOOR" : "COWLS / DOORS"}`;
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
  return mergeClientSnapshotWithCautionBias(local, remote);
}
