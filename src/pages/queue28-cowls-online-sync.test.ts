import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasActiveAircraftEtopsSignificantItems } from "@entities/aircraft/etops-significant";
import {
  computeAircraftSafetyCounts,
  getResolvedAircraftCowlCards,
  mergeRemoteAircraftSnapshot
} from "@entities/aircraft/model";
import {
  clearAircraftOutboxMemory,
  getDurableOutboxEntry,
  getLocalTailMutationSeq,
  hasDirtyOutboxForTail
} from "@entities/aircraft/outbox-merge";
import { evaluateRailRemovePolicy } from "@entities/aircraft/rail-remove";
import {
  applyRemoteAircraftPatch,
  applyTaskTemplateToAircraft,
  detachAircraftTab,
  getAircraftById,
  getOpenAircraftTabs,
  initAircraftStore,
  openOrFocusAircraftTab,
  setAircraftFleet,
  stageAircraftCowlResetWithUndo,
  tapAircraftCowlDoorCard,
  verifyAllAircraftCowlsDoors
} from "@entities/aircraft/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  getActorStamp,
  getProfile,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import {
  bindAircraftSyncLifecycle,
  flushPendingAircraftPatches,
  resetAircraftSyncLiveBindings
} from "@features/crew-comms/ac-sync";
import {
  closeAircraftWatchSocket,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-watch-socket";
import { IDB_STORES } from "@shared/config/constants";
import * as idbMod from "@shared/storage/idb";
import { clearOutgoingTabAircraftOpsForTests } from "@shared/lib/tab-sync";
import {
  dismissGlobalUndoWithoutCommit,
  flushPendingGlobalUndo,
  triggerGlobalUndoRestore
} from "@shared/ui/undo-toast";

class MockWatchSocket {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;
  public static instances: MockWatchSocket[] = [];

  public readyState = MockWatchSocket.CONNECTING;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: (() => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;

  public constructor(_url: string) {
    MockWatchSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== MockWatchSocket.CONNECTING) return;
      this.readyState = MockWatchSocket.OPEN;
      this.onopen?.();
    });
  }

  public send(_data: string): void {}

  public emitServerFrame(payload: unknown): void {
    if (this.readyState !== MockWatchSocket.OPEN) return;
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  public close(code = 1000, reason = ""): void {
    this.readyState = MockWatchSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

describe("Build Queue #28 (Q28.1) — COWLS / DOORS Rapid-Tap Online Crew Sync Lost-Update Fix", () => {
  const origFetch = globalThis.fetch;
  const origWs = globalThis.WebSocket;

  beforeEach(async () => {
    MockWatchSocket.instances = [];
    dismissGlobalUndoWithoutCommit();
    clearOutgoingTabAircraftOpsForTests();
    clearAircraftOutboxMemory();
    resetAircraftSyncLiveBindings();
    for (const store of Object.values(IDB_STORES)) {
      await idbMod.idbClear(store);
    }
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true
    });
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWatchSocket;

    await initProfileStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initAircraftStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "KDAL",
      crewToken: "wng_q28_session.sig",
      crewGroupId: "GRP_Q28",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800", "747-400"]
      }
    });
  });

  afterEach(() => {
    closeAircraftWatchSocket();
    resetAircraftSyncLiveBindings();
    dismissGlobalUndoWithoutCommit();
    globalThis.fetch = origFetch;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    vi.restoreAllMocks();
  });

  it("preserves 100% of rapid alternating #1 ENG / #2 ENG cowl taps across concurrent IDB writes, delayed out-of-order /api/aircraft/update ACKs, and overlapping WS ac_update echoes", async () => {
    bindAircraftSyncLifecycle();

    const serverCowls: Record<string, "open" | "latched"> = {};
    const serverMeta: Record<string, Record<string, unknown>> = {};
    const serverTombCowls: Record<string, number> = {};
    const deferredUpdates: Array<() => void> = [];
    const seenUpdateOpIds: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};

      if (url.includes("/api/room/ws-ticket")) {
        return new Response(
          JSON.stringify({ ok: true, ticket: "GRP_Q28.ticket_0123456789abcdef" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/api/aircraft/join") || url.includes("/api/aircraft/sync")) {
        return new Response(
          JSON.stringify({
            aircraft: {
              turnId: (body.aircraft as { turnId?: string } | undefined)?.turnId ?? "",
              tail: "N8918Q",
              stationIcao: "KDAL",
              fleet: "737-800",
              cowlDoorStates: { ...serverCowls },
              cowlDoorMeta: { ...serverMeta },
              deletedIds: { loto: [], timers: [], notes: [], cowls: { ...serverTombCowls } }
            },
            crewCount: 2,
            reopened: false
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/api/aircraft/update")) {
        const opId = String(body.opId ?? "");
        seenUpdateOpIds.push(opId);
        const patch = (body.patch ?? {}) as {
          turnId?: string;
          cowlDoorStates?: Record<string, "open" | "latched" | "untouched">;
          cowlDoorMeta?: Record<string, Record<string, unknown>>;
          deletedIds?: { cowls?: Record<string, number> };
        };
        for (const [k, ts] of Object.entries(patch.deletedIds?.cowls ?? {})) {
          serverTombCowls[k] = Math.max(serverTombCowls[k] ?? 0, ts);
        }
        for (const [k, st] of Object.entries(patch.cowlDoorStates ?? {})) {
          if (st === "open" || st === "latched") {
            serverCowls[k] = st;
            if (patch.cowlDoorMeta?.[k]) serverMeta[k] = patch.cowlDoorMeta[k]!;
          }
        }
        for (const [k, resetTs] of Object.entries(serverTombCowls)) {
          const itemTs = Number(serverMeta[k]?.updatedAt) || 0;
          if (itemTs <= resetTs) {
            delete serverCowls[k];
            delete serverMeta[k];
          }
        }
        const snapAtSend = {
          turnId: patch.turnId ?? "",
          tail: "N8918Q",
          stationIcao: "KDAL",
          fleet: "737-800",
          cowlDoorStates: { ...serverCowls },
          cowlDoorMeta: { ...serverMeta },
          deletedIds: { loto: [], timers: [], notes: [], cowls: { ...serverTombCowls } },
          updatedAt: Date.now()
        };

        // Hold 1st update response in flight so rapid subsequent #2 ENG / #1 ENG taps overlap it!
        if (seenUpdateOpIds.length === 1) {
          await new Promise<void>((resolve) => {
            deferredUpdates.push(resolve);
          });
        }
        return new Response(JSON.stringify({ aircraft: snapAtSend, crewCount: 2 }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as typeof fetch;

    const opened = await openOrFocusAircraftTab("N8918Q", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;
    const turnId = opened.aircraft!.turnId!;
    await setAircraftFleet(acId, "737-800");

    syncPassiveAircraftWatchSocket();
    await vi.waitFor(() => expect(MockWatchSocket.instances.length).toBeGreaterThan(0));
    const ws = MockWatchSocket.instances[MockWatchSocket.instances.length - 1]!;

    // 1. Select #1 ENG FAN COWLS and start first sync flush (HTTP #1 pauses in flight)
    await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    const firstFlush = flushPendingAircraftPatches();
    await vi.waitFor(() => expect(seenUpdateOpIds.length).toBe(1));

    // 2. Rapid unawaited alternating taps across #2 ENG and #1 ENG while HTTP #1 is still in flight!
    await Promise.all([
      tapAircraftCowlDoorCard(acId, "eng_2_fan"),
      tapAircraftCowlDoorCard(acId, "eng_1_core"), // Upgrades #1 ENG from FAN -> FAN / CORE (tombstones eng_1_fan!)
      tapAircraftCowlDoorCard(acId, "eng_2_core") // Upgrades #2 ENG from FAN -> FAN / CORE (tombstones eng_2_fan!)
    ]);

    // 3. Inject delayed WebSocket ac_update self-echo for HTTP #1 (carrying ONLY eng_1_fan) + a peer partial echo omitting eng_1_core
    ws.emitServerFrame({
      type: "ac_update",
      opId: seenUpdateOpIds[0],
      senderDeviceId: getProfile().deviceId,
      aircraft: {
        turnId,
        tail: "N8918Q",
        stationIcao: "KDAL",
        fleet: "737-800",
        cowlDoorStates: { eng_1_fan: "open" },
        cowlDoorMeta: {
          eng_1_fan: { openedBy: "SMITH J", updatedBy: "SMITH J", updatedAt: 1 }
        }
      }
    });
    ws.emitServerFrame({
      type: "ac_update",
      opId: "acop_peer_other_device",
      senderDeviceId: "dev_peer_2",
      aircraft: {
        turnId,
        tail: "N8918Q",
        stationIcao: "KDAL",
        fleet: "737-800",
        boardStatus: "HELP",
        statusReason: "NEED B1 BORESCOPE",
        // Stale peer snapshot lacking eng_1_core & eng_2_core and carrying zero reset tombstones:
        cowlDoorStates: {},
        cowlDoorMeta: {}
      }
    });

    // 4. Release delayed HTTP #1 ACK and flush final pending patches
    for (const release of deferredUpdates) release();
    await firstFlush;
    await flushPendingAircraftPatches();

    const settled = getAircraftById(acId)!;
    expect(settled.cowlDoorStates.eng_1_core).toBe("open");
    expect(settled.cowlDoorStates.eng_2_core).toBe("open");
    expect(settled.cowlDoorStates.eng_1_fan).toBeUndefined();
    expect(settled.cowlDoorStates.eng_2_fan).toBeUndefined();
    expect(settled.cowlDoorMeta.eng_1_core?.openedBy).toBe("SMITH J");
    expect(settled.cowlDoorMeta.eng_2_core?.openedBy).toBe("SMITH J");
    expect(settled.boardStatus).toBe("HELP");
    expect(serverCowls).toEqual({ eng_1_core: "open", eng_2_core: "open" });
  });

  it("isolates 5s [ ↩ UNDO ] cowl reset flush-on-proceed from immediate sibling-engine taps and cancels stale reset when the same card is re-opened mid-window", async () => {
    const opened = await openOrFocusAircraftTab("N737SW", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;
    await setAircraftFleet(acId, "737-800");

    // Case A: Open #1 ENG -> tap [ ✕ ] reset -> immediately tap #2 ENG -> flush undo on proceed
    await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    const staged = await stageAircraftCowlResetWithUndo(acId, "eng_1_fan");
    expect(staged).toBe(true);

    await tapAircraftCowlDoorCard(acId, "eng_2_fan");
    await flushPendingGlobalUndo();

    const afterSiblingFlush = getAircraftById(acId)!;
    expect(afterSiblingFlush.cowlDoorStates.eng_1_fan).toBeUndefined();
    expect(afterSiblingFlush.cowlDoorStates.eng_2_fan).toBe("open");
    expect(afterSiblingFlush.cowlDoorMeta.eng_2_fan?.openedBy).toBe("SMITH J");
    expect(getDurableOutboxEntry("N737SW")?.deletedIds.cowls.eng_1_fan).toBeGreaterThan(0);

    // Case B: Tap [ ✕ ] on #2 ENG, then tap [ ↩ UNDO ] while #1 ENG was opened mid-window -> both stay open!
    await stageAircraftCowlResetWithUndo(acId, "eng_2_fan");
    await tapAircraftCowlDoorCard(acId, "eng_1_core");
    const undone = await triggerGlobalUndoRestore();
    expect(undone).toBe(true);
    const afterUndo = getAircraftById(acId)!;
    expect(afterUndo.cowlDoorStates.eng_1_core).toBe("open");
    expect(afterUndo.cowlDoorStates.eng_2_fan).toBe("open");

    // Case C: Tap [ ✕ ] on #1 ENG (eng_1_core), then re-tap #1 ENG within < 5s -> stale 5s commit MUST NOT erase re-opened #1 ENG!
    await stageAircraftCowlResetWithUndo(acId, "eng_1_core");
    await tapAircraftCowlDoorCard(acId, "eng_1_core");
    await flushPendingGlobalUndo();
    expect(getAircraftById(acId)?.cowlDoorStates.eng_1_core).toBe("open");
  });

  it("rolls back tabsCache + outbox on IDB QuotaExceededError without unhandled rejections, blocks removed-tab resurrection, and preserves Q25.5 / Q16C / Q27 safety invariants", async () => {
    const opened = await openOrFocusAircraftTab("N747PA", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;
    await setAircraftFleet(acId, "747-400");
    await tapAircraftCowlDoorCard(acId, "eng_3_core");

    const seqBeforeQuota = getLocalTailMutationSeq("N747PA");
    const putSpy = vi
      .spyOn(idbMod, "idbPut")
      .mockRejectedValueOnce(new DOMException("Disk full", "QuotaExceededError"));

    // 1. QuotaExceededError rolls tabsCache + localMutationSeq back cleanly with zero unhandled rejection
    await expect(tapAircraftCowlDoorCard(acId, "eng_1_fan")).resolves.toEqual({});
    expect(getAircraftById(acId)?.cowlDoorStates.eng_1_fan).toBeUndefined();
    expect(getAircraftById(acId)?.cowlDoorStates.eng_3_core).toBe("open");
    expect(getLocalTailMutationSeq("N747PA")).toBe(seqBeforeQuota);
    putSpy.mockRestore();

    // 2. Q27 open-safety policy: unsynced open cowl enforces HARD_BLOCK
    const unsyncedPolicy = evaluateRailRemovePolicy(getAircraftById(acId)!, {
      crewUnlocked: true,
      online: true,
      callsign: getActorStamp(),
      deviceId: getProfile().deviceId
    });
    expect(unsyncedPolicy.hasUnsyncedOutbox).toBe(true);
    expect(unsyncedPolicy.tier).toBe("HARD_BLOCK");

    // 3. UNLISTED / PREVIOUS FLEET orphaned cowl preserved alongside remote fleet change
    await applyRemoteAircraftPatch("N747PA", "KDAL", {
      turnId: opened.aircraft!.turnId,
      fleet: "737-800"
    });
    const unlisted = getResolvedAircraftCowlCards(getAircraftById(acId)!).filter(
      (c) => c.card.section === "UNLISTED"
    );
    expect(unlisted).toHaveLength(1);
    expect(unlisted[0]?.state).toBe("open");

    // 4. Q16C ETOPS SIGNIFICANT cowl-only task survives stripped echo & auto-clears on VERIFY ALL
    await updateProfile({
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    const etopsAc = (await openOrFocusAircraftTab("N801ET", { autoFetchFlight: false }))
      .aircraft!;
    await applyRemoteAircraftPatch("N801ET", "KDAL", {
      turnId: etopsAc.turnId,
      fleet: "737-800",
      etops: true
    });
    const cowlOnlyEtopsTask: TaskTemplateRecord = {
      id: "tsk_etops_cowl_only",
      title: "ENG #1 STARTER VALVE",
      ataChapter: "80 STARTING",
      etopsSignificantOverride: "on",
      allFleets: true,
      effectivity: [],
      lotoSteps: [],
      cowlSteps: [{ id: "cs1", cardId: "eng_1_core", label: "#1 ENG FAN/CORE COWLS" }],
      noteSteps: [],
      updatedAt: Date.now()
    };
    await applyTaskTemplateToAircraft(etopsAc.id, cowlOnlyEtopsTask);
    const withSig = getAircraftById(etopsAc.id)!;
    expect(withSig.cowlDoorMeta.eng_1_core?.etopsSignificant).toBe(true);
    expect(hasActiveAircraftEtopsSignificantItems(withSig)).toBe(true);

    // Caution-bias + absent-key + ETOPS echo preservation
    const mergedEcho = mergeRemoteAircraftSnapshot(withSig, {
      turnId: withSig.turnId,
      cowlDoorStates: {},
      cowlDoorMeta: {}
    });
    expect(mergedEcho.cowlDoorStates.eng_1_core).toBe("open");
    expect(mergedEcho.cowlDoorMeta.eng_1_core?.etopsSignificant).toBe(true);

    await verifyAllAircraftCowlsDoors(etopsAc.id);
    expect(computeAircraftSafetyCounts(getAircraftById(etopsAc.id)!).openCowlCount).toBe(0);
    expect(hasActiveAircraftEtopsSignificantItems(getAircraftById(etopsAc.id)!)).toBe(false);

    // 5. Anti-resurrection: detaching N801ET while a remote patch arrives refuses to resurrect it
    await detachAircraftTab(etopsAc.id);
    await applyRemoteAircraftPatch("N801ET", "KDAL", {
      turnId: etopsAc.turnId,
      cowlDoorStates: { eng_2_fan: "open" }
    });
    expect(getOpenAircraftTabs().some((t) => t.tail === "N801ET")).toBe(false);
    expect(hasDirtyOutboxForTail("N801ET")).toBe(false);
  });
});
