import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatPassiveAttribution } from "@entities/aircraft/model";
import {
  addAircraftLotoItem,
  addAircraftNote,
  getOpenAircraftTabs,
  initAircraftStore,
  openOrFocusAircraftTab,
  refreshAircraftFlightData,
  setAircraftBoardStatus,
  tapAircraftCowlDoorCard,
  toggleAircraftArea
} from "@entities/aircraft/store";
import {
  addHomeNote,
  getHomeWorkspace,
  initHomeWorkspaceStore
} from "@entities/home-workspace/store";
import {
  LIVE_BOARD_INACTIVITY_MS,
  compareTailsNaturalNumeric,
  formatLiveBoardCrewSummary,
  formatUtcHhMmZ,
  loadCachedLiveBoardSnapshot,
  partitionAndSortLiveBoard,
  purgeCachedLiveBoards,
  sanitizeAircraftStatusReason,
  saveCachedLiveBoardSnapshot,
  type LiveBoardEntry
} from "@entities/live-board/model";
import {
  initProfileStore,
  isCrewUnlocked,
  isProfileCardLocked,
  updateProfile
} from "@entities/profile/store";
import { openAircraftStatusModal } from "@pages/aircraft/aircraft-status-modal";
import { formatQuickPingLocalTimestamp } from "@pages/comms/quick-pings-drawer";
import {
  formatLiveBoardLocalStamp,
  formatLiveBoardTelemetryCell,
  getLiveBoardColumnHeaders,
  isLiveBoardEtopsColumnVisible,
  resolveLiveBoardEntryEtops,
  stripLiveBoardRonPrefix
} from "@pages/home/live-board-format";
import {
  PROFILE_PADLOCK_HOLD_MS,
  createCollapsibleProfileCard
} from "@pages/profile/profile-card-lock";
import {
  createNotepadPhotosWidget,
  formatNotepadLocalAttribution
} from "@pages/shared/notepad-widget";
import { HOLD_CONFIRM_MS, IDB_STORES } from "@shared/config/constants";
import {
  formatDualClock,
  formatIsoDateTime24,
  formatTime24,
  formatTime24Seconds
} from "@shared/lib/format";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

function firePointer(
  target: EventTarget,
  type: string,
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {}
): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "button", { value: init.button ?? 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 40 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 40 });
  target.dispatchEvent(ev);
}

function makeBoardEntry(
  overrides: Partial<LiveBoardEntry> & { readonly tail: string }
): LiveBoardEntry {
  return {
    tail: overrides.tail,
    turnId: overrides.turnId ?? `turn_${overrides.tail}`,
    stationIcao: overrides.stationIcao ?? "KDAL",
    fleet: overrides.fleet ?? "737-800",
    area: overrides.area ?? "LINE",
    status: overrides.status ?? "GREEN",
    statusReason: overrides.statusReason ?? "",
    statusUpdatedBy: overrides.statusUpdatedBy ?? "SMITH J",
    statusUpdatedAt: overrides.statusUpdatedAt ?? 1_780_000_000_000,
    flight: overrides.flight ?? "",
    gate: overrides.gate ?? "C12",
    ron: overrides.ron ?? "",
    eta: overrides.eta ?? "18:30",
    crewNames: overrides.crewNames ?? ["SMITH J"],
    crewCount: overrides.crewCount ?? 1,
    lastActionAt: overrides.lastActionAt ?? 1_780_000_000_000
  };
}

describe("Build Queue #14 — Client LIVE BOARD Sorting, Cache Isolation, Status Auto-Clear & 700ms Profile Lock", () => {
  beforeEach(async () => {
    closeAllModals();
    document.body.innerHTML = "";
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await idbClear(IDB_STORES.AIRCRAFT_TABS);
    await idbClear(IDB_STORES.HOME_WORKSPACE);
    await initProfileStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    await initHomeWorkspaceStore();
    await initAircraftStore();
  });

  afterEach(() => {
    closeAllModals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("aligns PROFILE padlock hold duration strictly to global HOLD_CONFIRM_MS (700ms) with 12px drag cancel", async () => {
    vi.useFakeTimers();
    expect(HOLD_CONFIRM_MS).toBe(700);
    expect(PROFILE_PADLOCK_HOLD_MS).toBe(700);

    const card = createCollapsibleProfileCard({
      cardId: "display",
      title: "DISPLAY & APP EXPERIENCE"
    });
    document.body.appendChild(card.cardEl);
    const btn = card.cardEl.querySelector<HTMLButtonElement>(
      ".profile-card-lock-btn"
    )!;
    expect(isProfileCardLocked("display")).toBe(false);

    // 1. Short tap (< 700ms) MUST NOT lock card
    firePointer(btn, "pointerdown", { pointerId: 1, clientX: 40, clientY: 40 });
    vi.advanceTimersByTime(450);
    firePointer(window, "pointerup", { pointerId: 1, clientX: 40, clientY: 40 });
    expect(isProfileCardLocked("display")).toBe(false);

    // 2. Drag > 12px cancels active hold
    firePointer(btn, "pointerdown", { pointerId: 2, clientX: 40, clientY: 40 });
    firePointer(window, "pointermove", { pointerId: 2, clientX: 60, clientY: 40 });
    vi.advanceTimersByTime(800);
    expect(isProfileCardLocked("display")).toBe(false);

    // 3. Steady 700ms hold locks card cleanly
    firePointer(btn, "pointerdown", { pointerId: 3, clientX: 40, clientY: 40 });
    vi.advanceTimersByTime(700);
    await vi.runAllTimersAsync();
    expect(isProfileCardLocked("display")).toBe(true);
  });

  it("partitions LINE (top) and HGR (bottom), sorts OTS -> HELP -> GREEN + natural numeric tail order, and prunes > 6h entries", () => {
    const now = 1_780_050_000_000;
    expect(compareTailsNaturalNumeric("N702WN", "N1004WN")).toBeLessThan(0);
    expect(compareTailsNaturalNumeric("N89", "N702")).toBeLessThan(0);

    const entries: LiveBoardEntry[] = [
      makeBoardEntry({
        tail: "N1004WN",
        area: "LINE",
        status: "HELP",
        statusReason: "TUG / GSE",
        lastActionAt: now - 10_000
      }),
      makeBoardEntry({
        tail: "N950WN",
        area: "LINE",
        status: "GREEN",
        lastActionAt: now - 20_000
      }),
      makeBoardEntry({
        tail: "N702WN",
        area: "LINE",
        status: "HELP",
        statusReason: "HANDS",
        lastActionAt: now - 30_000
      }),
      makeBoardEntry({
        tail: "N801WN",
        area: "LINE",
        status: "OTS",
        statusReason: "PARTS",
        lastActionAt: now - 5_000
      }),
      makeBoardEntry({
        tail: "N220WN",
        area: "LINE",
        status: "OTS",
        statusReason: "INSP / RII",
        lastActionAt: now - 15_000
      }),
      makeBoardEntry({
        tail: "N500ST",
        area: "LINE",
        status: "OTS",
        lastActionAt: now - LIVE_BOARD_INACTIVITY_MS - 1_000
      }),
      makeBoardEntry({
        tail: "N918WN",
        area: "HGR",
        status: "GREEN",
        lastActionAt: now - 40_000
      }),
      makeBoardEntry({
        tail: "N304WN",
        area: "HGR",
        status: "OTS",
        statusReason: "AVIONICS",
        lastActionAt: now - 12_000
      })
    ];

    const { line, hgr } = partitionAndSortLiveBoard(entries, now);
    expect(line.map((e) => `${e.status}:${e.tail}`)).toEqual([
      "OTS:N220WN",
      "OTS:N801WN",
      "HELP:N702WN",
      "HELP:N1004WN",
      "GREEN:N950WN"
    ]);
    expect(hgr.map((e) => `${e.status}:${e.tail}`)).toEqual([
      "OTS:N304WN",
      "GREEN:N918WN"
    ]);

    expect(
      formatLiveBoardCrewSummary(
        ["BROWN J.", "JONES M.", "SMITH K.", "CLARK R."],
        6,
        2
      )
    ).toBe("BROWN J, JONES M (6)");
    expect(
      formatLiveBoardCrewSummary(["BROWN J.", "JONES M."], 2, 3)
    ).toBe("BROWN J, JONES M");
  });

  it("auto-clears statusReason when selecting GREEN / NORMAL in AIRCRAFT STATUS MODAL and toggles LINE <-> HGR cleanly", async () => {
    expect(sanitizeAircraftStatusReason("  tug / gse  ", "HELP")).toBe(
      "TUG / GSE"
    );
    expect(
      sanitizeAircraftStatusReason("12345678901234567890EXTRA", "OTS")
    ).toBe("12345678901234567890");
    expect(sanitizeAircraftStatusReason("PARTS", "GREEN")).toBe("");

    const added = await openOrFocusAircraftTab("N8712L", {
      autoFetchFlight: false
    });
    expect(added.ok).toBe(true);
    const acId = added.aircraft!.id;
    expect(added.aircraft!.area).toBe("LINE");
    expect(added.aircraft!.boardStatus).toBe("GREEN");

    // Toggle LINE -> HGR
    const nextArea = await toggleAircraftArea(acId);
    expect(nextArea).toBe("HGR");

    // Set HELP + reason via AIRCRAFT STATUS MODAL
    openAircraftStatusModal(acId);
    const helpBtn = document.querySelector<HTMLButtonElement>(
      '[data-status-choice="HELP"]'
    )!;
    const reasonInput = document.querySelector<HTMLInputElement>(
      "#inp-ac-status-reason"
    )!;
    const saveBtn = document.querySelector<HTMLButtonElement>(
      "#btn-ac-status-save"
    )!;

    helpBtn.click();
    reasonInput.value = "tug / gse";
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(reasonInput.value).toBe("TUG / GSE");
    saveBtn.click();

    await new Promise((r) => setTimeout(r, 15));
    await setAircraftBoardStatus(acId, "HELP", "TUG / GSE");

    // Reopen AIRCRAFT STATUS MODAL -> tapping GREEN / NORMAL immediately clears reason input
    openAircraftStatusModal(acId);
    const greenBtn = document.querySelector<HTMLButtonElement>(
      '[data-status-choice="GREEN"]'
    )!;
    const modalInput2 = document.querySelector<HTMLInputElement>(
      "#inp-ac-status-reason"
    )!;
    expect(modalInput2.value).toBe("TUG / GSE");
    greenBtn.click();
    expect(modalInput2.value).toBe("");
    expect(modalInput2.disabled).toBe(true);
    document
      .querySelector<HTMLButtonElement>("#btn-ac-status-save")!
      .click();
    await new Promise((r) => setTimeout(r, 15));

    const reopenedTabs = await initAircraftStore();
    expect(reopenedTabs[0]?.boardStatus).toBe("GREEN");
    expect(reopenedTabs[0]?.statusReason).toBe("");
    expect(reopenedTabs[0]?.area).toBe("HGR");
  });

  it("isolates IndexedDB offline LIVE BOARD snapshots by groupId+station and purges prior group caches without touching HOME NOTEPAD", async () => {
    await addHomeNote("KEEP SHIFT NOTE SAFE", "SMITH J.");
    await saveCachedLiveBoardSnapshot({
      groupId: "GRP_ALPHA",
      stationIcao: "KDAL",
      aircraft: [makeBoardEntry({ tail: "N702WN" })],
      fetchedAt: 1_780_000_100_000
    });
    await saveCachedLiveBoardSnapshot({
      groupId: "GRP_BRAVO",
      stationIcao: "KDAL",
      aircraft: [makeBoardEntry({ tail: "N999BB" })],
      fetchedAt: 1_780_000_200_000
    });

    const alpha = await loadCachedLiveBoardSnapshot("GRP_ALPHA", "KDAL");
    const bravo = await loadCachedLiveBoardSnapshot("GRP_BRAVO", "KDAL");
    const otherStation = await loadCachedLiveBoardSnapshot("GRP_ALPHA", "KDEN");
    expect(alpha?.aircraft.map((a) => a.tail)).toEqual(["N702WN"]);
    expect(bravo?.aircraft.map((a) => a.tail)).toEqual(["N999BB"]);
    expect(otherStation).toBeNull();

    // Switching to GRP_BRAVO purges GRP_ALPHA live_board:* entries while keeping HOME NOTEPAD untouched
    await purgeCachedLiveBoards("GRP_BRAVO");
    expect(await loadCachedLiveBoardSnapshot("GRP_ALPHA", "KDAL")).toBeNull();
    expect(
      (await loadCachedLiveBoardSnapshot("GRP_BRAVO", "KDAL"))?.aircraft[0]?.tail
    ).toBe("N999BB");
    expect(getHomeWorkspace().notes[0]?.text).toBe("KEEP SHIFT NOTE SAFE");
  });

  it("Q14.3: skips /api/flight when Crew-locked (0 network calls) and preserves all local aircraft data on 403 CREW_TOKEN_REVOKED", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Unauthenticated (!isCrewUnlocked): zero /api/flight requests on aircraft add or manual refresh call
    expect(isCrewUnlocked()).toBe(false);
    const added = await openOrFocusAircraftTab("N8712L");
    expect(added.ok).toBe(true);
    const flightCallsWhileLocked = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes("/api/flight")
    );
    expect(flightCallsWhileLocked).toHaveLength(0);

    const lockedRefresh = await refreshAircraftFlightData(
      added.aircraft!.id,
      true
    );
    expect(lockedRefresh.ok).toBe(false);
    expect(lockedRefresh.crewLocked).toBe(true);

    // 2. Add local LOTO, open cowl, and note, then simulate mid-shift 403 CREW_TOKEN_REVOKED on /api/flight
    const acId = added.aircraft!.id;
    await addAircraftLotoItem(acId, {
      type: "cb",
      location: "P6-1 A4",
      description: "FUEL BOOST PUMP"
    });
    await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    await addAircraftNote(acId, "CHECK IDG OIL LEVEL");

    await updateProfile({
      crewToken: "dl_revoked_test_token.sig",
      crewGroupId: "GRP_REV"
    });
    expect(isCrewUnlocked()).toBe(true);

    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("/api/flight")) {
        return new Response(
          JSON.stringify({
            error: "CREW QR ROTATED",
            code: "CREW_TOKEN_REVOKED"
          }),
          { status: 403, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const revokedRes = await refreshAircraftFlightData(acId, true);
    expect(revokedRes.ok).toBe(false);
    expect(revokedRes.revoked).toBe(true);
    expect(isCrewUnlocked()).toBe(false);

    // Local aircraft tab, LOTO item, open cowl state, and checklist note MUST remain 100% intact
    const tabsAfter = getOpenAircraftTabs();
    expect(tabsAfter).toHaveLength(1);
    expect(tabsAfter[0]?.loto).toHaveLength(1);
    expect(tabsAfter[0]?.cowlDoorStates["eng_1_fan"]).toBe("open");
    expect(tabsAfter[0]?.notes[0]?.text).toBe("CHECK IDG OIL LEVEL");
  });

  it("Q38.1: formats local 24h LIVE - HH:MM / OFFLINE - HH:MM stamps, strips RON code prefixes, and enforces 6-col vs 5-col ETOPS column visibility", () => {
    const fixedUtc = Date.UTC(2026, 11, 15, 15, 5, 0); // 09:05 CST (America/Chicago) / 15:05Z
    expect(
      formatLiveBoardLocalStamp({
        offline: false,
        fetchedAt: fixedUtc,
        stationRaw: "KDAL"
      })
    ).toBe("LIVE - 09:05");
    expect(
      formatLiveBoardLocalStamp({
        offline: true,
        fetchedAt: fixedUtc,
        stationRaw: "KDAL"
      })
    ).toBe("OFFLINE - 09:05");
    expect(
      formatLiveBoardLocalStamp({
        offline: false,
        fetchedAt: 0,
        stationRaw: "KDAL"
      })
    ).toBe("LIVE");
    expect(
      formatLiveBoardLocalStamp({
        offline: true,
        fetchedAt: 0,
        stationRaw: "KDAL"
      })
    ).toBe("OFFLINE - NO CACHED BOARD YET");

    // RON prefix stripping (only when followed by a code)
    expect(stripLiveBoardRonPrefix("RON 6C")).toBe("6C");
    expect(stripLiveBoardRonPrefix("ron   c2 ")).toBe("C2");
    expect(stripLiveBoardRonPrefix("RON 7A")).toBe("7A");
    expect(stripLiveBoardRonPrefix("RON")).toBe("RON");
    expect(stripLiveBoardRonPrefix("TURN")).toBe("TURN");
    expect(stripLiveBoardRonPrefix("A-CHK")).toBe("A-CHK");
    expect(stripLiveBoardRonPrefix("  ")).toBe("--");
    expect(formatLiveBoardTelemetryCell("")).toBe("--");
    expect(formatLiveBoardTelemetryCell("c19")).toBe("C19");

    // ETOPS column visibility: solo SHOW vs HIDE, and installed Company Pack by_tail vs none
    expect(
      isLiveBoardEtopsColumnVisible({
        etopsControl: "show",
        activePackId: null,
        etopsMode: "none"
      })
    ).toBe(true);
    expect(
      isLiveBoardEtopsColumnVisible({
        etopsControl: "hide",
        activePackId: null,
        etopsMode: "none"
      })
    ).toBe(false);
    expect(
      isLiveBoardEtopsColumnVisible({
        etopsControl: "show",
        activePackId: "swa-pack-v1",
        etopsMode: "by_tail"
      })
    ).toBe(true);
    expect(
      isLiveBoardEtopsColumnVisible({
        etopsControl: "show",
        activePackId: "regional-no-etops",
        etopsMode: "none"
      })
    ).toBe(false);

    expect(getLiveBoardColumnHeaders(true, true).map((c) => c.label)).toEqual([
      "A/C",
      "TYPE",
      "ET",
      "GT",
      "RON",
      "ETA"
    ]);
    expect(getLiveBoardColumnHeaders(false, true).map((c) => c.label)).toEqual([
      "A/C",
      "TYPE",
      "ETOPS",
      "GATE",
      "RON",
      "ETA"
    ]);
    expect(getLiveBoardColumnHeaders(true, false).map((c) => c.label)).toEqual([
      "A/C",
      "TYPE",
      "GT",
      "RON",
      "ETA"
    ]);
    expect(getLiveBoardColumnHeaders(false, false).map((c) => c.label)).toEqual([
      "A/C",
      "TYPE",
      "GATE",
      "RON",
      "ETA"
    ]);

    expect(
      resolveLiveBoardEntryEtops({
        openTabEtops: true,
        knownTailEtops: false,
        rosterEtops: false,
        companyEtopsMode: "by_tail"
      })
    ).toBe(true);
    expect(
      resolveLiveBoardEntryEtops({
        rosterEtops: true,
        companyEtopsMode: "none"
      })
    ).toBe(false);
    expect(
      resolveLiveBoardEntryEtops({
        rosterEtops: true,
        companyEtopsMode: "by_tail"
      })
    ).toBe(true);
  });

  it("Q38.2 / Q38B.1: formats NOTEPAD, COWLS, LOTO, QUICK-PINGS, and STAMP timestamps in 24-hour local time (hourCycle: h23, zero trailing Z, 00:xx midnight safe) while keeping RAIL CLOCK strictly in UTC", () => {
    // 2026-06-15T20:42:00Z -> KDAL (CDT, UTC-5) = 15:42; PHNL (HST, UTC-10) = 10:42
    const ts = Date.UTC(2026, 5, 15, 20, 42, 0);
    // 2026-12-15T06:05:09Z -> KDAL (CST, UTC-6) = 00:05:09 (midnight h23 check: never 24:05!)
    const midnightCst = Date.UTC(2026, 11, 15, 6, 5, 9);

    expect(formatTime24(midnightCst, "America/Chicago")).toBe("00:05");
    expect(formatTime24Seconds(midnightCst, "America/Chicago")).toBe("00:05:09");
    expect(formatIsoDateTime24(midnightCst, "America/Chicago")).toBe(
      "2026-12-15 00:05"
    );
    expect(formatQuickPingLocalTimestamp(midnightCst, "KDAL")).toBe("00:05:09");

    // Left Rail RAIL CLOCK preserves UTC MM/DD + HH:MMZ strictly
    expect(formatDualClock(midnightCst, "KDAL")).toEqual({
      utcDate: "12/15",
      utcTime: "06:05Z",
      localTime: "00:05",
      stationDisplay: "DAL"
    });
    expect(formatUtcHhMmZ(ts)).toBe("20:42Z");

    expect(
      formatNotepadLocalAttribution(
        { updatedBy: "SMITH J", updatedAt: ts },
        { allowCrewName: false, stationRaw: "KDAL" }
      )
    ).toBe("15:42");
    expect(
      formatNotepadLocalAttribution(
        { updatedBy: "SMITH J", updatedAt: ts },
        { allowCrewName: true, stationRaw: "KDAL" }
      )
    ).toBe("SMITH J • 15:42");
    expect(
      formatNotepadLocalAttribution(
        { updatedBy: "MECH", updatedAt: ts },
        { allowCrewName: true, stationRaw: "PHNL" }
      )
    ).toBe("10:42");
    expect(
      formatNotepadLocalAttribution(
        { updatedBy: "SMITH J", updatedAt: 0 },
        { allowCrewName: true, stationRaw: "KDAL" }
      )
    ).toBe("");

    // Q38B.1: COWLS / LOTO passive attribution also renders local 24h (zero trailing Z)
    expect(
      formatPassiveAttribution(
        { updatedBy: "SMITH J", updatedAt: ts },
        { allowCrewName: true, stationRaw: "KDAL" }
      )
    ).toBe("SMITH J • 15:42");
    expect(
      formatPassiveAttribution(
        { updatedBy: "SMITH J", updatedAt: midnightCst },
        { allowCrewName: false, stationRaw: "KDAL" }
      )
    ).toBe("00:05");

    // Full-bleed flat NOTEPAD DOM contract (zero .card outer box, secondary .note-meta local stamp)
    const widget = createNotepadPhotosWidget({
      titlePrefix: "HOME",
      stationForClock: () => "DAL",
      getNotes: () => [
        {
          id: "n1",
          text: "CHECK IDG #1 OIL FILTER BYPASS INDICATOR",
          done: false,
          by: "SMITH J",
          doneBy: "",
          createdAt: ts,
          updatedAt: ts,
          doneAt: 0,
          updatedBy: "SMITH J"
        }
      ],
      getPhotos: () => [],
      onAddNote: async () => {},
      onToggleNote: async () => {},
      onCapturePhoto: async () => {},
      onLoadPhotoBlob: async () => null,
      onDeletePhoto: async () => {},
      onClearAll: async () => {}
    });
    widget.refresh();
    expect(widget.cardEl.classList.contains("dl-full-bleed")).toBe(true);
    expect(widget.cardEl.classList.contains("card")).toBe(false);
    expect(
      widget.cardEl.querySelector(".note-row .note-meta")?.textContent
    ).toBe("15:42");
    widget.destroy();
  });
});
