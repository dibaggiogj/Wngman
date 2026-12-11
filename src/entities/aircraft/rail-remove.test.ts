import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acknowledgeDurableOutboxPatchSent,
  clearAircraftOutboxMemory,
  getDurableOutboxEntry,
  hasPendingOutboxForTail
} from "@entities/aircraft/outbox-merge";
import {
  addAircraftLotoItem,
  addAircraftNote,
  addAircraftPhoto,
  addAircraftTimer,
  applyRemoteAircraftPatch,
  detachAircraftTab,
  getAircraftById,
  getOpenAircraftTabs,
  handleRemoteAircraftCloseout,
  initAircraftStore,
  markAircraftTabSyncedClean,
  openOrFocusAircraftTab,
  registerAircraftSyncHooks,
  stageAircraftRailRemoveWithUndo,
  tapAircraftCowlDoorCard
} from "@entities/aircraft/store";
import {
  buildAcRoomId,
  createInitialAircraftRecord,
  evaluateRailRemovePolicy
} from "@entities/aircraft/store-helpers";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  getActorStamp,
  getProfile,
  getWorkHistoryGroupedByDate,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { idbClear, idbGetAll } from "@shared/storage/idb";
import {
  dismissGlobalUndoWithoutCommit,
  flushPendingGlobalUndo,
  hasActiveGlobalUndo,
  triggerGlobalUndoRestore
} from "@shared/ui/undo-toast";

describe("Build Queue #27 — Q27.1 REMOVE FROM RAIL 3-Tier Interlocks, 5s UNDO & Local Detach Pipeline", () => {
  beforeEach(async () => {
    dismissGlobalUndoWithoutCommit();
    clearAircraftOutboxMemory();
    for (const store of Object.values(IDB_STORES)) {
      await idbClear(store);
    }
    await initProfileStore();
    await initLotoConfigStore();
    await initAircraftStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "KDAL",
      crewToken: "wng_test_session_token",
      crewGroupId: "GRP_Q27",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800", "A320"]
      }
    });
  });

  afterEach(() => {
    dismissGlobalUndoWithoutCommit();
    registerAircraftSyncHooks({
      onAircraftDetachedTeardown: undefined,
      onAircraftLeftTurn: undefined
    });
    vi.restoreAllMocks();
  });

  it("hard-blocks solo or offline tails whenever an open LOTO or open Cowl exists", () => {
    const base = createInitialAircraftRecord({
      tail: "N737SW",
      fleet: "737-800",
      etops: false,
      stationIcao: "KDAL",
      arrivalStation: "DAL",
      now: 1_700_000_000_000
    });

    const withOpenLoto = {
      ...base,
      loto: [
        {
          id: "loto_1",
          type: "cb",
          location: "P18-2 B5",
          description: "WX RADAR",
          custom: {},
          done: false,
          pulledBy: "SMITH, J.",
          verifiedBy: "",
          openedBy: "SMITH, J",
          createdAt: 1_700_000_000_000
        }
      ]
    };

    expect(
      evaluateRailRemovePolicy(withOpenLoto, {
        crewUnlocked: false,
        online: true,
        callsign: "SMITH, J."
      }).tier
    ).toBe("HARD_BLOCK");

    expect(
      evaluateRailRemovePolicy(withOpenLoto, {
        crewUnlocked: true,
        online: false,
        callsign: "SMITH, J."
      }).tier
    ).toBe("HARD_BLOCK");

    const withOpenCowl = {
      ...base,
      cowlDoorStates: { eng_1_fan: "open" as const },
      cowlDoorMeta: {
        eng_1_fan: { openedBy: "JONES, M", updatedAt: 1_700_000_000_100 }
      }
    };
    expect(
      evaluateRailRemovePolicy(withOpenCowl, {
        crewUnlocked: true,
        online: false,
        callsign: "SMITH, J."
      }).tier
    ).toBe("HARD_BLOCK");
  });

  it("hard-blocks crew-synced online tail when an unsynced open safety op is pending in ac_sync_outbox_v1", async () => {
    const opened = await openOrFocusAircraftTab("N8918Q", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;
    await addAircraftLotoItem(acId, {
      type: "cb",
      location: "P6-1 A2",
      description: "FUEL BOOST PUMP"
    });

    expect(hasPendingOutboxForTail(acId)).toBe(true);
    const ac = getAircraftById(acId)!;
    const res = evaluateRailRemovePolicy(ac, {
      crewUnlocked: true,
      online: true,
      callsign: getActorStamp(),
      deviceId: getProfile().deviceId
    });
    expect(res.hasUnsyncedOutbox).toBe(true);
    expect(res.tier).toBe("HARD_BLOCK");
  });

  it("allows TIER_2_UNDO for clean crew spectator even when coworkers have open LOTO or Cowls, and for clean solo/offline tails", async () => {
    const opened = await openOrFocusAircraftTab("N8918Q", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;

    await applyRemoteAircraftPatch("N8918Q", "KDAL", {
      turnId: opened.aircraft!.turnId,
      boardStatus: "OTS",
      statusReason: "HYD LEAK",
      cowlDoorStates: { eng_1_fan: "open" },
      cowlDoorMeta: {
        eng_1_fan: {
          openedBy: "JONES, M",
          updatedBy: "JONES, M",
          updatedAt: Date.now()
        }
      },
      loto: [
        {
          id: "loto_peer_1",
          type: "cb",
          location: "P18-2 C3",
          description: "HYD PUMP",
          custom: {},
          done: false,
          pulledBy: "JONES, M.",
          verifiedBy: "",
          openedBy: "JONES, M",
          createdAt: Date.now()
        }
      ]
    });

    const syncedPeerAc = getAircraftById(acId)!;
    const peerPolicy = evaluateRailRemovePolicy(syncedPeerAc, {
      crewUnlocked: true,
      online: true,
      callsign: "SMITH, J.",
      deviceId: getProfile().deviceId
    });
    expect(peerPolicy.hasOpenSafetyItem).toBe(true);
    expect(peerPolicy.selfOpenedSafetyCount).toBe(0);
    expect(peerPolicy.tier).toBe("TIER_2_UNDO");

    const cleanSolo = createInitialAircraftRecord({
      tail: "N100AA",
      fleet: "737-800",
      etops: false,
      stationIcao: "KDAL",
      arrivalStation: "DAL",
      now: Date.now()
    });
    expect(
      evaluateRailRemovePolicy(cleanSolo, {
        crewUnlocked: false,
        online: false,
        callsign: "SMITH, J."
      }).tier
    ).toBe("TIER_2_UNDO");
  });

  it("escalates to TIER_3_MODAL for self-opened synced safety items or local notes, OPFS photos, timers, or active voice", async () => {
    const opened = await openOrFocusAircraftTab("N737SW", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;

    await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    const outbox = getDurableOutboxEntry("N737SW")!;
    acknowledgeDurableOutboxPatchSent(
      "N737SW",
      outbox.mutationSeq,
      opened.aircraft!.turnId ?? ""
    );
    await markAircraftTabSyncedClean("N737SW", opened.aircraft!.turnId ?? "");

    const selfSafetyPolicy = evaluateRailRemovePolicy(getAircraftById(acId)!, {
      crewUnlocked: true,
      online: true,
      callsign: getActorStamp(),
      deviceId: getProfile().deviceId
    });
    expect(selfSafetyPolicy.hasUnsyncedOutbox).toBe(false);
    expect(selfSafetyPolicy.selfOpenedSafetyCount).toBe(1);
    expect(selfSafetyPolicy.tier).toBe("TIER_3_MODAL");

    // Clean safety items, add 2 notes + 1 photo + 1 timer + active voice
    const second = await openOrFocusAircraftTab("N320AA", {
      autoFetchFlight: false
    });
    const ac2Id = second.aircraft!.id;
    await addAircraftNote(ac2Id, "CHECK IDG OIL LEVEL");
    await addAircraftNote(ac2Id, "INSPECT NOSE TIRE");
    await addAircraftPhoto(
      ac2Id,
      new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
      100,
      100,
      "image/webp"
    );
    await addAircraftTimer(ac2Id, {
      hhRaw: "0",
      mmRaw: "15",
      descRaw: "SEALANT CURE"
    });
    const outbox2 = getDurableOutboxEntry("N320AA")!;
    acknowledgeDurableOutboxPatchSent(
      "N320AA",
      outbox2.mutationSeq,
      second.aircraft!.turnId ?? ""
    );
    await markAircraftTabSyncedClean("N320AA", second.aircraft!.turnId ?? "");

    const richPolicy = evaluateRailRemovePolicy(getAircraftById(ac2Id)!, {
      crewUnlocked: true,
      online: true,
      activeVoiceRoomId: buildAcRoomId("N320AA", "KDAL"),
      callsign: getActorStamp(),
      deviceId: getProfile().deviceId
    });
    expect(richPolicy.tier).toBe("TIER_3_MODAL");
    expect(richPolicy.localNoteCount).toBe(2);
    expect(richPolicy.localPhotoCount).toBe(1);
    expect(richPolicy.activeTimerCount).toBe(1);
    expect(richPolicy.isVoiceActiveOnTail).toBe(true);
  });

  it("detachAircraftTab removes tab from tabsCache synchronously BEFORE async awaits, never writes LOCAL WORK HISTORY, and permits clean re-attach", async () => {
    const opened = await openOrFocusAircraftTab("N8918Q", {
      autoFetchFlight: false
    });
    const ac = opened.aircraft!;
    await addAircraftNote(ac.id, "TEMP RAMP NOTE");

    let tabsSnapshotInsideAsyncHook: number = -1;
    let resolveTeardownGate: (() => void) | null = null;
    const teardownGate = new Promise<void>((resolve) => {
      resolveTeardownGate = resolve;
    });
    const leftCalls: { tail: string; station: string; turnId: string }[] = [];

    registerAircraftSyncHooks({
      onAircraftDetachedTeardown: async () => {
        tabsSnapshotInsideAsyncHook = getOpenAircraftTabs().length;
        await teardownGate;
      },
      onAircraftLeftTurn: (tail, station, turnId) => {
        leftCalls.push({ tail, station, turnId });
      }
    });

    const detachPromise = detachAircraftTab(ac.id);

    // Synchronously removed from tabsCache BEFORE awaiting teardown/IDB/OPFS
    expect(getOpenAircraftTabs()).toHaveLength(0);
    expect(tabsSnapshotInsideAsyncHook).toBe(0);

    // Concurrent remote patch during async teardown MUST NOT resurrect the detached tab
    await applyRemoteAircraftPatch("N8918Q", "KDAL", {
      turnId: ac.turnId,
      gate: "C12"
    });
    expect(getOpenAircraftTabs()).toHaveLength(0);

    resolveTeardownGate!();
    const res = await detachPromise;
    expect(res.ok).toBe(true);
    expect(hasPendingOutboxForTail(ac.id)).toBe(false);
    expect(getWorkHistoryGroupedByDate()).toHaveLength(0);
    expect(await idbGetAll(IDB_STORES.WORK_HISTORY)).toHaveLength(0);
    expect(leftCalls).toEqual([
      { tail: "N8918Q", station: "KDAL", turnId: ac.turnId ?? "" }
    ]);

    const storedRows = await idbGetAll(IDB_STORES.AIRCRAFT_TABS);
    expect(storedRows).toHaveLength(0);

    // Re-attaching the same tail later hydrates cleanly with removedTabIds cleared
    const reattached = await openOrFocusAircraftTab("N8918Q", {
      autoFetchFlight: false
    });
    expect(reattached.ok).toBe(true);
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual(["N8918Q"]);
  });

  it("preserves Tier 2 5s UNDO across HOME redirect, restores exact rail index on UNDO or re-open, and flushes on remote closeout", async () => {
    await openOrFocusAircraftTab("N101AA", { autoFetchFlight: false });
    const middle = await openOrFocusAircraftTab("N202BB", {
      autoFetchFlight: false
    });
    await openOrFocusAircraftTab("N303CC", { autoFetchFlight: false });
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual([
      "N101AA",
      "N202BB",
      "N303CC"
    ]);

    const stagedOk = await stageAircraftRailRemoveWithUndo(middle.aircraft!.id);
    expect(stagedOk).toBe(true);
    expect(hasActiveGlobalUndo()).toBe(true);
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual([
      "N101AA",
      "N303CC"
    ]);

    // Redundant navigate -> home MUST NOT flush the pending rail-remove undo toast
    emitAppEvent("navigate", { page: "home", pushHistory: false });
    expect(hasActiveGlobalUndo()).toBe(true);

    // Tapping UNDO restores N202BB in its exact middle rail slot (index 1)
    await triggerGlobalUndoRestore();
    expect(hasActiveGlobalUndo()).toBe(false);
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual([
      "N101AA",
      "N202BB",
      "N303CC"
    ]);

    // Stage again, then re-open same tail (as from LIVE BOARD / ADD AIRCRAFT) during 5s window
    await stageAircraftRailRemoveWithUndo(middle.aircraft!.id);
    expect(hasActiveGlobalUndo()).toBe(true);
    const reopened = await openOrFocusAircraftTab("N202BB", {
      autoFetchFlight: false
    });
    expect(reopened.ok).toBe(true);
    expect(reopened.aircraft!.id).toBe(middle.aircraft!.id);
    expect(hasActiveGlobalUndo()).toBe(false);
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual([
      "N101AA",
      "N202BB",
      "N303CC"
    ]);

    // Stage a third time and verify matching remote closeout flushes pending detach immediately
    await stageAircraftRailRemoveWithUndo(middle.aircraft!.id);
    const flushedByCloseout = await handleRemoteAircraftCloseout(
      "N202BB",
      "KDAL",
      { closedTurnId: middle.aircraft!.turnId }
    );
    expect(flushedByCloseout).toBe(true);
    await flushPendingGlobalUndo();
    expect(getOpenAircraftTabs().map((t) => t.tail)).toEqual([
      "N101AA",
      "N303CC"
    ]);
    expect(getWorkHistoryGroupedByDate()).toHaveLength(0);
    expect(await idbGetAll(IDB_STORES.WORK_HISTORY)).toHaveLength(0);
  });
});
