import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAircraftNote,
  getOpenAircraftTabs,
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  getProfile,
  hasCrewAccess,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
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
    resetManualSyncStateForTests();
    onlineFlag = true;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => onlineFlag
    });
    await initProfileStore();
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

  it("detects *.pages.dev preview hostnames without blocking wngman.app or staging.wngman.app", () => {
    expect(isPagesPreviewHostname("wngman.app")).toBe(false);
    expect(isPagesPreviewHostname("staging.wngman.app")).toBe(false);
    expect(isPagesPreviewHostname("localhost")).toBe(false);
    expect(isPagesPreviewHostname("127.0.0.1")).toBe(false);
    expect(isPagesPreviewHostname("preview-branch.wngman-pwa.pages.dev")).toBe(true);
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
});
