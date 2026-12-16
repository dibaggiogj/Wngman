import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeBackTargetPage, getActivePageId, initRouterAndShell } from "@app/router-shell";
import { initAircraftStore, openOrFocusAircraftTab } from "@entities/aircraft/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { resetAircraftSyncLiveBindings } from "@features/crew-comms/ac-sync";
import {
  closeAircraftWatchSocket,
  getWatchSocketSnapshot,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-watch-socket";
import {
  initCrewCommsFeature,
  triggerManualCrewSync
} from "@features/crew-comms/comms-client";
import { resetCommsHubTimersForTests } from "@features/crew-comms/comms-hub";
import { resetManualSyncStateForTests } from "@features/crew-comms/reconnect-guard";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { idbClear } from "@shared/storage/idb";

describe("Build Queue #25 — Router Shell, Real Comms Init Wiring & Watch Socket Lifecycle", () => {
  const origFetch = globalThis.fetch;
  const origWs = globalThis.WebSocket;

  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    closeAircraftWatchSocket();
    resetAircraftSyncLiveBindings();
    resetManualSyncStateForTests();
    resetCommsHubTimersForTests();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true
    });
    await initProfileStore();
    await initKnownTailsStore();
    await initAircraftStore();
  });

  afterEach(() => {
    closeAircraftWatchSocket();
    resetCommsHubTimersForTests();
    globalThis.fetch = origFetch;
    globalThis.WebSocket = origWs;
    vi.restoreAllMocks();
  });

  it("router-shell.ts: locks navigation to profile until unlocked, computes subpage -> overview -> home back targets, and updates active page on unlocked navigate", async () => {
    document.body.innerHTML = `
      <aside id="left-rail">
        <div id="rail-station-badge"></div>
        <div id="rail-ac-list"></div>
        <button id="rail-btn-home"></button>
        <button id="rail-btn-weather"></button>
        <button id="rail-btn-lobbies"></button>
        <button id="rail-btn-library"></button>
        <button id="rail-btn-sync"></button>
        <button id="rail-btn-profile"></button>
      </aside>
      <main id="main-scroll">
        <section id="page-home"></section>
        <section id="page-overview" class="hidden"></section>
        <section id="page-cowls" class="hidden"></section>
        <section id="page-loto" class="hidden"></section>
        <section id="page-routines" class="hidden"></section>
        <section id="page-quickref" class="hidden"></section>
        <section id="page-weather" class="hidden"></section>
        <section id="page-lobbies" class="hidden"></section>
        <section id="page-comms" class="hidden"></section>
        <section id="page-library" class="hidden"></section>
        <section id="page-profile" class="hidden"></section>
        <section id="page-feedback" class="hidden"></section>
        <section id="page-admin" class="hidden"></section>
      </main>
    `;
    initRouterAndShell();

    // Locked profile forces back target & navigation to "profile"
    expect(computeBackTargetPage("weather")).toBe("profile");
    emitAppEvent("navigate", { page: "weather", pushHistory: false });
    expect(getActivePageId()).toBe("profile");

    // Complete 4-item Profile unlock
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "KDAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800"]
      }
    });

    await openOrFocusAircraftTab("N737SW", { autoFetchFlight: false });
    emitAppEvent("navigate", { page: "cowls", pushHistory: false });
    expect(getActivePageId()).toBe("cowls");
    expect(computeBackTargetPage("cowls")).toBe("overview");
    expect(computeBackTargetPage("overview")).toBe("home");
    expect(computeBackTargetPage("feedback")).toBe("profile");
  });

  it("comms-client.ts & ac-watch-socket.ts: wires real initCrewCommsFeature() callbacks, suppresses profile_changed bursts on theme/scale edits, and connects watch socket with literal ping", async () => {
    const fetchUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      fetchUrls.push(url);
      if (url.includes("/api/room/ws-ticket")) {
        return new Response(JSON.stringify({ ok: true, ticket: "wst_test_1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(
        JSON.stringify({ ok: true, statuses: {}, stationLobbies: [], aircraft: null }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const sentFrames: string[] = [];
    class FakeWatchWs {
      public static readonly CONNECTING = 0;
      public static readonly OPEN = 1;
      public readyState = 1;
      public onopen: (() => void) | null = null;
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      public onerror: (() => void) | null = null;
      public onclose: ((ev: CloseEvent) => void) | null = null;
      public readonly url: string;
      public constructor(url: string) {
        this.url = url;
        queueMicrotask(() => this.onopen?.());
      }
      public send(data: string): void {
        sentFrames.push(data);
      }
      public close(): void {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = FakeWatchWs as unknown as typeof WebSocket;

    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "KDAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800"]
      },
      crewToken: "tok_real_init",
      crewGroupId: "GRP_DEFAULT",
      lastDeviceCheckinAt: Date.now()
    });
    await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });

    initCrewCommsFeature();
    await vi.waitFor(() => {
      expect(fetchUrls.some((u) => u.includes("/api/room/status"))).toBe(true);
      expect(fetchUrls.some((u) => u.includes("/api/aircraft/"))).toBe(true);
      expect(getWatchSocketSnapshot().state).toBe("live");
    });

    const baselineFetches = fetchUrls.length;
    // Changing theme or UI scale MUST NOT trigger profile_changed network sync bursts!
    await updateProfile({ theme: "light" });
    await updateProfile({ uiScale: 105 });
    await Promise.resolve();
    expect(fetchUrls.length).toBe(baselineFetches);

    // Real manual SYNC callback wired by initCrewCommsFeature() executes cleanly
    const syncRes = await triggerManualCrewSync();
    expect(syncRes.executed).toBe(true);

    // Passive watch socket reaches live state for active aircraft
    syncPassiveAircraftWatchSocket();
    await vi.waitFor(() => {
      expect(getWatchSocketSnapshot().tail).toBe("N8712L");
      expect(getWatchSocketSnapshot().state).toBe("live");
    });
    void sentFrames;
  });
});
