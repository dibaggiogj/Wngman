import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAircraftNote,
  addAircraftPhoto,
  closeOutAircraftTab,
  getOpenAircraftTabs,
  handleRemoteAircraftCloseout,
  initAircraftStore,
  openOrFocusAircraftTab,
  toggleAircraftEtops
} from "@entities/aircraft/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import {
  getProfile,
  getWorkHistoryGroupedByDate,
  hasCrewAccess,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import {
  bindAircraftSyncLifecycle,
  flushPendingAircraftPatches,
  joinOrSyncAllOpenAircraft,
  resetAircraftSyncLiveBindings
} from "@features/crew-comms/ac-sync";
import { initCrewCommsFeature } from "@features/crew-comms/comms-client";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear, idbPut } from "@shared/storage/idb";
import {
  evaluateWebSocketCloseRetry,
  getConsecutive1006Count,
  isPagesPreviewHostname,
  isReconnectHaltedByProbe,
  MANUAL_SYNC_COOLDOWN_MS,
  recordWebSocketOpened,
  registerManualSyncCallbacks,
  resetManualSyncStateForTests,
  setHostnameOverrideForTests,
  triggerManualCrewSync
} from "@features/crew-comms/reconnect-guard";

describe("Q6.3 — Contextual Left Rail SYNC & WebSocket Reconnect Guardrails", () => {
  const origFetch = globalThis.fetch;
  let onlineFlag = true;

  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    resetAircraftSyncLiveBindings();
    resetManualSyncStateForTests();
    onlineFlag = true;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => onlineFlag
    });
    await initProfileStore();
    await initKnownTailsStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] },
      crewToken: "",
      crewGroupId: "",
      crewGraceExpiresAt: null
    });
    await initAircraftStore();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    resetManualSyncStateForTests();
    vi.restoreAllMocks();
  });

  it("detects *.pages.dev preview hostnames without blocking downlockhud.app, staging.downlockhud.app, wngman.app, or staging.wngman.app", () => {
    expect(isPagesPreviewHostname("downlockhud.app")).toBe(false);
    expect(isPagesPreviewHostname("staging.downlockhud.app")).toBe(false);
    expect(isPagesPreviewHostname("wngman.app")).toBe(false);
    expect(isPagesPreviewHostname("staging.wngman.app")).toBe(false);
    expect(isPagesPreviewHostname("localhost")).toBe(false);
    expect(isPagesPreviewHostname("127.0.0.1")).toBe(false);
    expect(isPagesPreviewHostname("preview-branch.downlock-hud.pages.dev")).toBe(true);
    expect(isPagesPreviewHostname("wngman.pages.dev")).toBe(true);
  });

  it("blocks manual SYNC while Crew-locked, enforces 3s cooldown when unlocked, and fires ZERO Flight or Weather requests", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      return new Response(JSON.stringify({ ok: true, statuses: {}, stationLobbies: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as typeof fetch;

    let flushed = 0;
    let syncedAc = 0;
    let polledHub = 0;
    let reconnected = 0;

    registerManualSyncCallbacks({
      flushPatches: async () => {
        flushed += 1;
      },
      syncOpenAircraft: async () => {
        syncedAc += 1;
      },
      pollRoomStatuses: async () => {
        polledHub += 1;
        await fetch("/api/room/status?station=KDAL", {
          headers: { Accept: "application/json" }
        });
      },
      reconnectSockets: () => {
        reconnected += 1;
      },
      onRevokedTeardown: () => {},
      hasPendingIndicator: () => false
    });

    // Locked: must not execute
    expect(hasCrewAccess()).toBe(false);
    const lockedRes = await triggerManualCrewSync({ nowMs: 10_000, instantSpinStop: true });
    expect(lockedRes).toEqual({ executed: false, reason: "locked" });
    expect(flushed).toBe(0);

    // Unlock Crew Access
    await updateProfile({
      crewToken: "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
      crewGroupId: "KR9X2P4M"
    });
    expect(hasCrewAccess()).toBe(true);

    // First tap executes all 4 Crew sync actions
    const okRes = await triggerManualCrewSync({ nowMs: 20_000, instantSpinStop: true });
    expect(okRes).toEqual({ executed: true, offline: false });
    expect(flushed).toBe(1);
    expect(syncedAc).toBe(1);
    expect(polledHub).toBe(1);
    expect(reconnected).toBe(1);

    // Double-tap within 3,000ms cooldown is suppressed
    const cdRes = await triggerManualCrewSync({
      nowMs: 20_000 + MANUAL_SYNC_COOLDOWN_MS - 200,
      instantSpinStop: true
    });
    expect(cdRes).toEqual({ executed: false, reason: "cooldown" });
    expect(flushed).toBe(1);

    // Tap after 3s cooldown runs again; offline tap shows calm offline safety without spinning
    onlineFlag = false;
    const offRes = await triggerManualCrewSync({
      nowMs: 20_000 + MANUAL_SYNC_COOLDOWN_MS + 100,
      instantSpinStop: true
    });
    expect(offRes).toEqual({ executed: true, offline: true });
    expect(document.getElementById("wngman-toast")?.textContent).toBe(
      "OFFLINE — LOCAL DATA SAFE"
    );

    // Strictly zero flight or weather API fetches occurred
    expect(requestedUrls.some((u) => u.includes("/api/flight"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/weather"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/tiles"))).toBe(false);
  });

  it("runs a station-valid HTTP probe after 2 consecutive 1006 WS drops, tearing down revoked tokens while keeping 100% of local data", async () => {
    await updateProfile({
      crewToken: "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjF9.sig",
      crewGroupId: "KR9X2P4M"
    });
    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    expect(opened.ok).toBe(true);
    await addAircraftNote(opened.aircraft!.id, "CHECK IDG OIL LEVEL");

    const probedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      probedUrls.push(url);
      return new Response(
        JSON.stringify({ error: "CREW TOKEN REVOKED", code: "CREW_TOKEN_REVOKED" }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    let toreDown = false;
    registerManualSyncCallbacks({
      flushPatches: async () => {},
      syncOpenAircraft: async () => {},
      pollRoomStatuses: async () => {},
      reconnectSockets: () => {},
      onRevokedTeardown: () => {
        toreDown = true;
      },
      hasPendingIndicator: () => false
    });

    // 1st 1006 pre-open drop allows backoff retry without probing yet
    const first = await evaluateWebSocketCloseRetry(1006, false);
    expect(first.shouldScheduleRetry).toBe(true);
    expect(getConsecutive1006Count()).toBe(1);
    expect(probedUrls).toHaveLength(0);

    // 2nd consecutive 1006 triggers GET /api/room/status?station=KDAL -> 403 -> halts & clears Crew token
    const second = await evaluateWebSocketCloseRetry(1006, false);
    expect(second.shouldScheduleRetry).toBe(false);
    expect(isReconnectHaltedByProbe()).toBe(true);
    expect(toreDown).toBe(true);
    expect(probedUrls).toEqual(["/api/room/status?station=KDAL"]);
    expect(getProfile().crewToken).toBe("");

    // Local offline aircraft & notes remain 100% intact
    const tabs = getOpenAircraftTabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.notes[0]?.text).toBe("CHECK IDG OIL LEVEL");
  });

  it("halts infinite 1006 loops on captive-portal HTML or *.pages.dev preview hosts and recovers on socket open", async () => {
    await updateProfile({
      crewToken: "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
      crewGroupId: "KR9X2P4M"
    });

    globalThis.fetch = vi.fn(async () => {
      return new Response("<html><body>Hotel Wi-Fi Login</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" }
      });
    }) as typeof fetch;

    await evaluateWebSocketCloseRetry(1006, false);
    const captiveDecision = await evaluateWebSocketCloseRetry(1006, false);
    expect(captiveDecision.shouldScheduleRetry).toBe(false);
    expect(isReconnectHaltedByProbe()).toBe(true);
    // Token is NOT wiped on captive portal!
    expect(getProfile().crewToken).not.toBe("");

    // Successful socket open clears halted state
    recordWebSocketOpened();
    expect(isReconnectHaltedByProbe()).toBe(false);
    expect(getConsecutive1006Count()).toBe(0);

    // Preview host suppresses WS retry immediately
    setHostnameOverrideForTests("branch.wngman.pages.dev");
    const previewDecision = await evaluateWebSocketCloseRetry(1006, false);
    expect(previewDecision.shouldScheduleRetry).toBe(false);
  });

  it("Q9.1: closing out and immediately re-adding the same tail keeps tab open, preserves work history & ETOPS memory, leaks zero photos, and handles legacy missing-turnId peer closeouts", async () => {
    bindAircraftSyncLifecycle();
    await updateProfile({
      crewToken: "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
      crewGroupId: "KR9X2P4M"
    });

    // Simulate CrewRoomDO server state across closeout -> immediate re-add
    const serverBox: { state: Record<string, unknown> | null } = { state: null };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const bodyObj =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};

      if (url.includes("/api/aircraft/join")) {
        if (!serverBox.state || serverBox.state.closed) {
          serverBox.state = {
            ...(bodyObj.aircraft as Record<string, unknown>),
            closed: false,
            updatedAt: Date.now()
          };
        }
        return new Response(
          JSON.stringify({ aircraft: serverBox.state, crewCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/api/aircraft/sync")) {
        return new Response(
          JSON.stringify({ aircraft: serverBox.state, crewCount: 1 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/api/aircraft/update")) {
        const patch = (bodyObj.patch ?? {}) as Record<string, unknown>;
        if (
          serverBox.state?.closed &&
          (!patch.turnId || patch.turnId === serverBox.state.turnId)
        ) {
          return new Response(
            JSON.stringify({ aircraft: serverBox.state, closed: true }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        serverBox.state = {
          ...(serverBox.state?.closed ? {} : serverBox.state),
          ...patch,
          closed: false,
          updatedAt: Date.now()
        };
        return new Response(JSON.stringify({ aircraft: serverBox.state }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (url.includes("/api/aircraft/close")) {
        serverBox.state = {
          ...(serverBox.state ?? {}),
          turnId:
            (serverBox.state?.turnId as string | undefined) ||
            (bodyObj.turnId as string | undefined) ||
            "",
          closed: true,
          closedBy: "SMITH J.",
          closedAt: Date.now()
        };
        return new Response(
          JSON.stringify({ ok: true, aircraft: serverBox.state }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as typeof fetch;

    // 1. Open N737SW, toggle ETOPS on, attach a local photo, and close out
    const opened1 = await openOrFocusAircraftTab("N737SW", {
      autoFetchFlight: false
    });
    expect(opened1.ok).toBe(true);
    const turn1 = opened1.aircraft!;
    expect(turn1.turnId).toBeTruthy();

    await toggleAircraftEtops(turn1.id);
    await addAircraftPhoto(
      turn1.id,
      new Blob(["turn-1-photo"], { type: "image/webp" }),
      100,
      100
    );
    await flushPendingAircraftPatches();
    expect(serverBox.state?.closed).toBe(false);
    expect(serverBox.state?.turnId).toBe(turn1.turnId);

    const closedRes = await closeOutAircraftTab(turn1.id);
    expect(closedRes.ok).toBe(true);
    expect(getOpenAircraftTabs()).toHaveLength(0);

    // 2. Immediately re-add N737SW while stale closed tombstone from turn1 is on server
    const opened2 = await openOrFocusAircraftTab("N737SW", {
      autoFetchFlight: false
    });
    expect(opened2.ok).toBe(true);
    const turn2 = opened2.aircraft!;
    expect(turn2.turnId).toBeTruthy();
    expect(turn2.turnId).not.toBe(turn1.turnId);
    expect(turn2.etops).toBe(true);
    expect(turn2.photos).toEqual([]);

    // Stale closeout notification for turn1 (or legacy tombstone lacking turnId) MUST NOT close turn2
    const staleByTurn = await handleRemoteAircraftCloseout("N737SW", "KDAL", {
      closedTurnId: turn1.turnId,
      isLiveEvent: false,
      wasSyncedToRoom: false
    });
    expect(staleByTurn).toBe(false);

    const staleLegacyTombstone = await handleRemoteAircraftCloseout(
      "N737SW",
      "KDAL",
      {
        closedAt: Date.now() - 1000,
        isLiveEvent: false,
        wasSyncedToRoom: false
      }
    );
    expect(staleLegacyTombstone).toBe(false);

    // Full sync cycle + patch flush keeps turn2 open and flips server state back to closed: false
    await joinOrSyncAllOpenAircraft();
    await addAircraftNote(turn2.id, "FRESH TURN NOTE");
    await flushPendingAircraftPatches();

    expect(getOpenAircraftTabs()).toHaveLength(1);
    expect(getOpenAircraftTabs()[0]?.turnId).toBe(turn2.turnId);
    expect(getOpenAircraftTabs()[0]?.photos).toEqual([]);
    expect(serverBox.state?.closed).toBe(false);
    expect(serverBox.state?.turnId).toBe(turn2.turnId);

    // Prior closeout entry remains preserved in 30-day LOCAL WORK HISTORY
    const historyGroups = getWorkHistoryGroupedByDate();
    expect(historyGroups[0]?.entries.some((e) => e.tail === "N737SW")).toBe(
      true
    );

    // Active peer closeout matching turn2.turnId DOES close turn2 cleanly
    const peerCloseTurn2 = await handleRemoteAircraftCloseout("N737SW", "KDAL", {
      closedTurnId: turn2.turnId,
      isLiveEvent: true,
      wasSyncedToRoom: true
    });
    expect(peerCloseTurn2).toBe(true);
    expect(getOpenAircraftTabs()).toHaveLength(0);

    // 3. Guardrail #1: Legacy pre-Q9.1 stored tab lacking turnId adopts server turnId and closes on peer closeout
    await idbPut(IDB_STORES.AIRCRAFT_TABS, {
      ...turn1,
      id: "ac_legacy_1",
      turnId: undefined,
      tail: "N8712L"
    });
    await initAircraftStore();
    expect(getOpenAircraftTabs()[0]?.tail).toBe("N8712L");

    const legacyClosed = await handleRemoteAircraftCloseout("N8712L", "KDAL", {
      isLiveEvent: true,
      wasSyncedToRoom: true
    });
    expect(legacyClosed).toBe(true);
    expect(getOpenAircraftTabs()).toHaveLength(0);
  });

  it("Q25.6.5: wires real initCrewCommsFeature() manual sync & durable outbox flush callbacks end-to-end", async () => {
    const calledPaths: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      calledPaths.push(url);
      return new Response(
        JSON.stringify({ ok: true, statuses: {}, stationLobbies: [], aircraft: null }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    await updateProfile({
      crewToken: "tok_real_wiring",
      crewGroupId: "GRP_DEFAULT"
    });
    initCrewCommsFeature();

    const opened = await openOrFocusAircraftTab("N737SW", {
      autoFetchFlight: false
    });
    await addAircraftNote(opened.aircraft!.id, "CHECK APU OIL");

    const manual = await triggerManualCrewSync();
    expect(manual.executed).toBe(true);
    expect(calledPaths.some((u) => u.includes("/api/room/status"))).toBe(true);
    expect(calledPaths.some((u) => u.includes("/api/aircraft/update"))).toBe(true);
  });
});
