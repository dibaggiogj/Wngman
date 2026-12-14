import {
  cleanMechanicCallsign,
  computeAircraftSafetyCounts,
  getResolvedAircraftCowlCards,
  mergeRemoteAircraftSnapshot,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  clearDurableOutboxForTail,
  hasPendingOutboxForTail
} from "@entities/aircraft/outbox-merge";
import { clearAllStagedSuppressionsForTail } from "@entities/aircraft/staged-undo";
import { syncAircraftTimerTickLoop } from "@entities/aircraft/timers-attribution";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import {
  broadcastTabStoreMutation,
  recordOutgoingTabAircraftOp
} from "@shared/lib/tab-sync";
import { idbDelete } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";
import {
  dismissGlobalUndoWithoutCommit,
  flushPendingGlobalUndo,
  showGlobalUndoToast
} from "@shared/ui/undo-toast";

export type RailRemoveTier = "HARD_BLOCK" | "TIER_3_MODAL" | "TIER_2_UNDO";

export interface RailRemovePolicyContext {
  readonly crewUnlocked: boolean;
  readonly online: boolean;
  readonly tailSynced?: boolean;
  readonly activeVoiceRoomId?: string;
  readonly deviceId?: string;
  readonly callsign?: string;
  readonly hasUnsyncedOutboxOverride?: boolean;
}

export interface RailRemovePolicyResult {
  readonly tier: RailRemoveTier;
  readonly isCrewSynced: boolean;
  readonly hasUnsyncedOutbox: boolean;
  readonly hasOpenSafetyItem: boolean;
  readonly openSafetyCount: number;
  readonly selfOpenedSafetyCount: number;
  readonly localNoteCount: number;
  readonly localPhotoCount: number;
  readonly activeTimerCount: number;
  readonly isVoiceActiveOnTail: boolean;
}

export interface RailRemoveStoreAdapter {
  readonly getTabs: () => AircraftTabRecord[];
  readonly setTabs: (next: AircraftTabRecord[]) => void;
  readonly getActiveId: () => string | null;
  readonly setActiveId: (id: string | null) => void;
  readonly onTearDownComms: (
    tail: string,
    stationIcao: string,
    aircraftId: string
  ) => void | Promise<void>;
  readonly onNotifyLeaveTurn: (
    tail: string,
    stationIcao: string,
    turnId: string
  ) => void;
}

interface PendingRailRemoveEntry {
  tab: AircraftTabRecord;
  readonly index: number;
}

let adapter: RailRemoveStoreAdapter | null = null;
let pendingRailRemove: PendingRailRemoveEntry | null = null;
const removedTabIds = new Set<string>();
const removedIdsByTail = new Map<string, Set<string>>();

export function isAircraftTabRemoved(aircraftId: string): boolean {
  return removedTabIds.has(aircraftId);
}

export function markRemovedAircraftTab(aircraftId: string, tailRaw: string): void {
  removedTabIds.add(aircraftId);
  const tail = tailRaw.trim().toUpperCase();
  if (!tail) return;
  let set = removedIdsByTail.get(tail);
  if (!set) {
    set = new Set<string>();
    removedIdsByTail.set(tail, set);
  }
  set.add(aircraftId);
}

export function clearRemovedAircraftTabForTail(
  tailRaw: string,
  nextId?: string
): void {
  if (nextId) removedTabIds.delete(nextId);
  const tail = tailRaw.trim().toUpperCase();
  const prev = removedIdsByTail.get(tail);
  if (prev) {
    for (const oldId of prev) removedTabIds.delete(oldId);
    removedIdsByTail.delete(tail);
  }
}

export function resetRemovedAndPendingRailState(): void {
  removedTabIds.clear();
  removedIdsByTail.clear();
  pendingRailRemove = null;
}

export function bindRailRemoveStoreAdapter(next: RailRemoveStoreAdapter): void {
  adapter = next;
}

function getAdapter(): RailRemoveStoreAdapter {
  if (!adapter) {
    throw new Error("RAIL_REMOVE_ADAPTER_UNBOUND");
  }
  return adapter;
}

export function clearPendingRailRemoveMemory(): void {
  pendingRailRemove = null;
}

onAppEvent("storage_reset_pre_teardown", clearPendingRailRemoveMemory);

export function buildAcRoomId(tailRaw: string, stationIcaoRaw?: string): string {
  const tail = tailRaw.trim().toUpperCase();
  const station = (stationIcaoRaw ?? "").trim().toUpperCase();
  return station ? `ac:${station}:${tail}` : `ac:${tail}`;
}

function isVoiceRoomMatchingTail(
  activeVoiceRoomIdRaw: string | undefined,
  tailRaw: string,
  stationIcaoRaw?: string
): boolean {
  const active = (activeVoiceRoomIdRaw ?? "").trim().toUpperCase();
  const tail = tailRaw.trim().toUpperCase();
  if (!active || !tail) return false;
  if (active === `ac:${tail}`.toUpperCase()) return true;
  const station = (stationIcaoRaw ?? "").trim().toUpperCase();
  if (station && active === `ac:${station}:${tail}`) return true;
  return active.startsWith("AC:") && active.endsWith(`:${tail}`);
}

function isSafetyItemAttributedToSelf(params: {
  readonly openedBy?: string;
  readonly fallbackBy?: string;
  readonly itemDeviceId?: unknown;
  readonly selfDeviceId: string;
  readonly selfCallsign: string;
}): boolean {
  const itemDev =
    typeof params.itemDeviceId === "string" ? params.itemDeviceId.trim() : "";
  if (params.selfDeviceId && itemDev && itemDev === params.selfDeviceId) {
    return true;
  }
  const opener =
    cleanMechanicCallsign(params.openedBy) ||
    cleanMechanicCallsign(params.fallbackBy);
  if (
    params.selfCallsign &&
    params.selfCallsign !== "MECH" &&
    opener === params.selfCallsign
  ) {
    return true;
  }
  if (
    params.selfDeviceId &&
    opener &&
    opener === cleanMechanicCallsign(params.selfDeviceId)
  ) {
    return true;
  }
  return false;
}

export function evaluateRailRemovePolicy(
  ac: AircraftTabRecord,
  ctx: RailRemovePolicyContext
): RailRemovePolicyResult {
  const safety = computeAircraftSafetyCounts(ac);
  const openSafetyCount = safety.openLotoCount + safety.openCowlCount;
  const isCrewSynced = Boolean(
    ctx.crewUnlocked &&
      ctx.online &&
      (ac.turnId ?? "").trim().length > 0 &&
      (ctx.tailSynced ?? true)
  );
  const hasUnsyncedOutbox =
    ctx.hasUnsyncedOutboxOverride ??
    Boolean(
      ac.dirtySync ||
        hasPendingOutboxForTail(ac.id) ||
        hasPendingOutboxForTail(ac.tail)
    );

  const localNoteCount = (ac.notes ?? []).filter(
    (n) => !(n as { readonly deleted?: boolean }).deleted
  ).length;
  const localPhotoCount = (ac.photos ?? []).length;
  const activeTimerCount = (ac.timers ?? []).length;
  const isVoiceActiveOnTail = isVoiceRoomMatchingTail(
    ctx.activeVoiceRoomId,
    ac.tail,
    ac.stationIcao
  );

  const selfDeviceId = (ctx.deviceId ?? "").trim();
  const selfCallsign = cleanMechanicCallsign(ctx.callsign);

  let selfOpenedSafetyCount = 0;
  for (const item of ac.loto ?? []) {
    if (item.done) continue;
    const rawObj = item as {
      readonly deviceId?: unknown;
      readonly openedByDeviceId?: unknown;
    };
    if (
      isSafetyItemAttributedToSelf({
        openedBy: item.openedBy,
        fallbackBy: item.pulledBy,
        itemDeviceId: rawObj.openedByDeviceId ?? rawObj.deviceId,
        selfDeviceId,
        selfCallsign
      })
    ) {
      selfOpenedSafetyCount += 1;
    }
  }

  for (const view of getResolvedAircraftCowlCards(ac)) {
    if (view.state !== "open") continue;
    const meta = ac.cowlDoorMeta?.[view.card.id] as
      | ({
          readonly openedBy?: string;
          readonly updatedBy?: string;
          readonly deviceId?: unknown;
          readonly openedByDeviceId?: unknown;
        })
      | undefined;
    if (
      isSafetyItemAttributedToSelf({
        openedBy: meta?.openedBy,
        fallbackBy: meta?.updatedBy,
        itemDeviceId: meta?.openedByDeviceId ?? meta?.deviceId,
        selfDeviceId,
        selfCallsign
      })
    ) {
      selfOpenedSafetyCount += 1;
    }
  }

  let tier: RailRemoveTier;
  if (safety.hasOpenSafetyItem && (!isCrewSynced || hasUnsyncedOutbox)) {
    tier = "HARD_BLOCK";
  } else if (
    localNoteCount > 0 ||
    localPhotoCount > 0 ||
    activeTimerCount > 0 ||
    isVoiceActiveOnTail ||
    hasUnsyncedOutbox ||
    (safety.hasOpenSafetyItem && selfOpenedSafetyCount > 0)
  ) {
    tier = "TIER_3_MODAL";
  } else {
    tier = "TIER_2_UNDO";
  }

  return {
    tier,
    isCrewSynced,
    hasUnsyncedOutbox,
    hasOpenSafetyItem: safety.hasOpenSafetyItem,
    openSafetyCount,
    selfOpenedSafetyCount,
    localNoteCount,
    localPhotoCount,
    activeTimerCount,
    isVoiceActiveOnTail
  };
}

export function getPendingRailRemoveTab(
  tailOrId?: string
): AircraftTabRecord | null {
  if (!pendingRailRemove) return null;
  if (!tailOrId) return pendingRailRemove.tab;
  const clean = tailOrId.trim().toUpperCase();
  if (
    pendingRailRemove.tab.id === tailOrId ||
    pendingRailRemove.tab.tail.toUpperCase() === clean
  ) {
    return pendingRailRemove.tab;
  }
  return null;
}

export function applyRemotePatchToPendingRailRemove(
  tailRaw: string,
  stationIcao: string,
  remotePatch: Partial<AircraftSyncedSnapshot>
): boolean {
  if (!pendingRailRemove) return false;
  const tail = tailRaw.trim().toUpperCase();
  if (pendingRailRemove.tab.tail !== tail) return false;
  if (stationIcao && pendingRailRemove.tab.stationIcao !== stationIcao) {
    return false;
  }
  pendingRailRemove.tab = mergeRemoteAircraftSnapshot(
    pendingRailRemove.tab,
    remotePatch
  );
  return true;
}

export function restorePendingRailRemoveById(
  aircraftId: string
): AircraftTabRecord | null {
  if (!pendingRailRemove || pendingRailRemove.tab.id !== aircraftId) {
    return null;
  }
  const host = getAdapter();
  const entry = pendingRailRemove;
  pendingRailRemove = null;

  const currentTabs = host.getTabs();
  if (!currentTabs.some((t) => t.id === entry.tab.id)) {
    const nextTabs = [...currentTabs];
    const insertIdx = Math.min(Math.max(0, entry.index), nextTabs.length);
    nextTabs.splice(insertIdx, 0, entry.tab);
    host.setTabs(nextTabs);
  }
  host.setActiveId(entry.tab.id);
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", {
    activeAircraftId: entry.tab.id,
    reason: "rail_remove_undone"
  });
  return entry.tab;
}

export function cancelPendingRailRemoveForReopen(
  normalizedTail: string
): AircraftTabRecord | null {
  if (
    !pendingRailRemove ||
    pendingRailRemove.tab.tail.toUpperCase() !== normalizedTail.toUpperCase()
  ) {
    return null;
  }
  const targetId = pendingRailRemove.tab.id;
  dismissGlobalUndoWithoutCommit(targetId);
  return restorePendingRailRemoveById(targetId);
}

export async function stageAircraftRailRemoveWithUndo(
  aircraftId: string
): Promise<boolean> {
  await flushPendingGlobalUndo();
  const host = getAdapter();
  const tabs = host.getTabs();
  const idx = tabs.findIndex((t) => t.id === aircraftId);
  if (idx === -1) return false;

  const target = tabs[idx]!;
  pendingRailRemove = { tab: target, index: idx };

  const remaining = tabs.filter((t) => t.id !== target.id);
  host.setTabs(remaining);
  if (host.getActiveId() === target.id) {
    host.setActiveId(remaining[0]?.id ?? null);
  }
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", {
    activeAircraftId: host.getActiveId(),
    reason: "rail_remove_staged"
  });
  emitAppEvent("navigate", { page: "home", pushHistory: false });

  showGlobalUndoToast({
    actionLabel: "REMOVING",
    itemTitle: `${target.tail} — RAIL`,
    originTailId: target.id,
    exemptHomeRedirect: true,
    onCommit: async () => {
      await detachAircraftTab(target.id);
    },
    onUndo: () => {
      const restored = restorePendingRailRemoveById(target.id);
      if (restored) {
        emitAppEvent("navigate", { page: "overview", pushHistory: false });
      }
    }
  });
  return true;
}

export async function detachAircraftTab(
  aircraftId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const host = getAdapter();
  const tabs = host.getTabs();
  let target = tabs.find((t) => t.id === aircraftId);
  if (!target && pendingRailRemove?.tab.id === aircraftId) {
    target = pendingRailRemove.tab;
  }
  if (!target) {
    return { ok: false, error: "AIRCRAFT NOT FOUND" };
  }

  // 1. Remove from in-memory tabsCache FIRST (Q25.5 anti-resurrection invariant)
  if (pendingRailRemove?.tab.id === target.id) {
    pendingRailRemove = null;
  }
  markRemovedAircraftTab(target.id, target.tail);
  const nextTabs = host.getTabs().filter((t) => t.id !== target.id);
  host.setTabs(nextTabs);
  clearAllStagedSuppressionsForTail(target.tail);
  dismissGlobalUndoWithoutCommit(target.id);
  if (host.getActiveId() === target.id) {
    host.setActiveId(nextTabs[0]?.id ?? null);
  }
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", {
    activeAircraftId: host.getActiveId(),
    reason: "removed_from_rail"
  });

  // 2 & 3. Leave active aircraft voice channel (track.stop() + SFU close) & close watch socket
  await host.onTearDownComms(target.tail, target.stationIcao, target.id);

  // 4. Clear any pending outbox ops for ac.id / ac.tail in ac_sync_outbox_v1
  clearDurableOutboxForTail(target.id);
  clearDurableOutboxForTail(target.tail);

  // 5. Delete aircraft tab record from IndexedDB and purge ephemeral OPFS photos
  await idbDelete(IDB_STORES.AIRCRAFT_TABS, target.id);
  await deleteLocalPrefix(`downlock/ac-photos/${target.id}`);

  // 6. Broadcast tab removal over BroadcastChannel("downlock_tab_sync_v1") with echo suppression
  recordOutgoingTabAircraftOp({
    tail: target.tail,
    stationIcao: target.stationIcao,
    kind: "leave"
  });
  broadcastTabStoreMutation("aircraft");

  // 7. Fire best-effort POST /api/aircraft/leave (fire-and-forget; never writes LOCAL WORK HISTORY)
  host.onNotifyLeaveTurn(target.tail, target.stationIcao, target.turnId ?? "");

  return { ok: true };
}
