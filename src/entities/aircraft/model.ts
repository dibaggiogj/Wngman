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
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  type AircraftArea,
  type AircraftBoardStatus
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
  readonly updatedAt: number;
}

export interface AircraftUndoEntry {
  readonly id: string;
  readonly taskTitle: string;
  readonly addedLotoIds: readonly string[];
  readonly addedNoteIds: readonly string[];
  readonly previousCowlStates: Readonly<Record<string, CowlDoorState>>;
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
  readonly loto: readonly AircraftLotoItem[];
  readonly cowlDoorStates: Readonly<Record<string, CowlDoorState>>;
  readonly openedHistory: readonly string[];
  readonly syncedDoors: readonly DoorCardDefinition[];
  readonly notes: readonly ChecklistNoteItem[];
  readonly lastActionAt?: number;
  readonly updatedAt: number;
}

export interface AircraftTabRecord extends AircraftSyncedSnapshot {
  readonly id: string;
  readonly photos: readonly LocalPhotoMeta[];
  readonly undoStack: readonly AircraftUndoEntry[];
  readonly lookingUp: boolean;
  readonly hasUnreadComms: boolean;
  readonly createdAt: number;
}

export interface EffectiveCowlCardView {
  readonly card: ResolvedCowlDoorCard;
  readonly state: CowlDoorState;
  readonly lockedByCore: boolean;
}

export function getResolvedAircraftCowlCards(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates">
): EffectiveCowlCardView[] {
  const rawCards = getCowlAndDoorCardsForFleet(ac.fleet, ac.syncedDoors);
  return rawCards.map((card) => {
    const rawState = ac.cowlDoorStates[card.id] ?? "untouched";
    const peerState = card.coupledPeerId
      ? (ac.cowlDoorStates[card.coupledPeerId] ?? "untouched")
      : "untouched";
    const lockedByCore = card.cowlRole === "fan" && peerState === "open";
    return {
      card,
      state: lockedByCore ? "untouched" : rawState,
      lockedByCore
    };
  });
}

export function applyCowlDoorCardTap(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory">,
  cardId: string
): {
  readonly changed: boolean;
  readonly nextStates: Readonly<Record<string, CowlDoorState>>;
  readonly nextOpenedHistory: readonly string[];
  readonly lockedMessage?: string;
  readonly upgradedFromFan?: boolean;
} {
  const views = getResolvedAircraftCowlCards(ac);
  const target = views.find((v) => v.card.id === cardId);
  if (!target) {
    return {
      changed: false,
      nextStates: ac.cowlDoorStates,
      nextOpenedHistory: ac.openedHistory
    };
  }

  if (target.lockedByCore) {
    return {
      changed: false,
      nextStates: ac.cowlDoorStates,
      nextOpenedHistory: ac.openedHistory,
      lockedMessage: "FAN COWLS TRACKED UNDER OPEN FAN / CORE COWLS"
    };
  }

  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  let history = [...ac.openedHistory];
  let upgradedFromFan = false;

  if (target.card.cowlRole === "fan_core" && target.card.coupledPeerId) {
    const fanPeerView = views.find((v) => v.card.id === target.card.coupledPeerId);
    const fanState = nextStates[target.card.coupledPeerId] ?? "untouched";

    if (target.state === "untouched") {
      if (fanState === "open" || fanState === "latched") {
        upgradedFromFan = fanState === "open";
        nextStates[target.card.coupledPeerId] = "untouched";
        if (fanPeerView && fanState === "open") {
          history = history.filter((lbl) => lbl !== fanPeerView.card.fullLabel);
        }
      }
      nextStates[cardId] = "open";
      if (!history.includes(target.card.fullLabel)) {
        history.push(target.card.fullLabel);
      }
      return {
        changed: true,
        nextStates,
        nextOpenedHistory: history,
        upgradedFromFan
      };
    }

    if (target.state === "open") {
      nextStates[cardId] = "latched";
      return { changed: true, nextStates, nextOpenedHistory: history };
    }

    // Re-opening latched FAN / CORE COWLS also locks any active FAN COWLS card
    nextStates[target.card.coupledPeerId] = "untouched";
    nextStates[cardId] = "open";
    if (!history.includes(target.card.fullLabel)) {
      history.push(target.card.fullLabel);
    }
    return { changed: true, nextStates, nextOpenedHistory: history };
  }

  const nextState: CowlDoorState =
    target.state === "untouched"
      ? "open"
      : target.state === "open"
        ? "latched"
        : "open";

  nextStates[cardId] = nextState;
  if (nextState === "open" && !history.includes(target.card.fullLabel)) {
    history.push(target.card.fullLabel);
  }

  return {
    changed: true,
    nextStates,
    nextOpenedHistory: history
  };
}

export function applyCowlDoorCardReset(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "openedHistory">,
  cardId: string
): {
  readonly nextStates: Readonly<Record<string, CowlDoorState>>;
  readonly nextOpenedHistory: readonly string[];
} {
  const views = getResolvedAircraftCowlCards(ac);
  const target = views.find((v) => v.card.id === cardId);
  const nextStates: Record<string, CowlDoorState> = { ...ac.cowlDoorStates };
  delete nextStates[cardId];

  const nextOpenedHistory = target
    ? ac.openedHistory.filter((lbl) => lbl !== target.card.fullLabel)
    : [...ac.openedHistory];

  return { nextStates, nextOpenedHistory };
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

export function getLotoButtonVisual(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors" | "cowlDoorStates" | "loto">
): { readonly state: OverviewSafetyVisualState; readonly label: string } {
  const { openLotoCount, verifiedLotoCount } = computeAircraftSafetyCounts(ac);
  if (openLotoCount > 0) {
    return { state: "open", label: `⚠ LOTO: ${openLotoCount} OPEN` };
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
    return { state: "open", label: `⚠ COWLS / DOORS: ${openCowlCount} OPEN` };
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
    loto: ac.loto,
    cowlDoorStates: ac.cowlDoorStates,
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
    loto: Array.isArray(remote.loto) ? remote.loto : local.loto,
    cowlDoorStates:
      remote.cowlDoorStates && typeof remote.cowlDoorStates === "object"
        ? remote.cowlDoorStates
        : local.cowlDoorStates,
    openedHistory: mergedOpened,
    syncedDoors: Array.from(doorMap.values()),
    notes: Array.isArray(remote.notes) ? sortChecklistNotes(remote.notes) : local.notes,
    lastActionAt: resolvedLastActionAt,
    updatedAt: Math.max(local.updatedAt, Number(remote.updatedAt) || Date.now())
  };
}
