import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeLeftRailTabAlertTier,
  formatPassiveAttribution,
  formatTimerDisplay,
  getResolvedAircraftCowlCards,
  summarizeAircraftOpenCowlPeers,
  summarizeOpenPeerAttribution,
  validateAndParseTimerInput,
  type AircraftSyncedSnapshot
} from "@entities/aircraft/model";
import {
  addAircraftLotoItem,
  addAircraftNote,
  addAircraftTimer,
  applyRemoteAircraftPatch,
  closeOutAircraftTab,
  commitStagedAircraftTimerDelete,
  getAircraftById,
  handleRemoteAircraftCloseout,
  initAircraftStore,
  openOrFocusAircraftTab,
  registerAircraftSyncHooks,
  restoreStagedAircraftTimer,
  setActiveAircraft,
  setAircraftFleet,
  setAircraftUnreadComms,
  stageAircraftTimerDelete,
  tapAircraftCowlDoorCard,
  toggleAircraftLotoItem,
  toggleAircraftNote,
  verifyAllAircraftCowlsDoors,
  verifyAllAircraftLoto
} from "@entities/aircraft/store";
import { subscribeAircraftTimerTicks } from "@entities/aircraft/timers-attribution";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { idbClear } from "@shared/storage/idb";
import { showToast } from "@shared/ui/toast-modal";
import {
  dismissGlobalUndoWithoutCommit,
  flushPendingGlobalUndo,
  hasActiveGlobalUndo,
  showGlobalUndoToast,
  triggerGlobalUndoRestore
} from "@shared/ui/undo-toast";

describe("Build Queue #15 — Quick Ramp & Cure Timers, Global 5s Undo Toast & Passive Crew Attribution", () => {
  const syncedMutations: AircraftSyncedSnapshot[] = [];

  beforeEach(async () => {
    syncedMutations.length = 0;
    dismissGlobalUndoWithoutCommit();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "KDAL",
      myFleets: { fleets: ["737-800"], commercialEnabled: true, gaEnabled: false },
      crewToken: "",
      crewGroupId: ""
    });
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initAircraftStore();
    registerAircraftSyncHooks({
      onAircraftMutated: (snap) => {
        syncedMutations.push(snap);
      }
    });
  });

  afterEach(() => {
    dismissGlobalUndoWithoutCommit();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("Q15.1: validates HH/MM inputs (rejects 00:00, MM > 59, >5 cap), assigns collision-free TIMER N labels, and formats UTC endsAt countdown/overdue drift-free", () => {
    expect(validateAndParseTimerInput("", "", "", [])).toEqual({
      ok: false,
      error: "ENTER HOURS OR MINUTES"
    });
    expect(validateAndParseTimerInput("00", "00", "B2 SEALANT", [])).toEqual({
      ok: false,
      error: "ENTER HOURS OR MINUTES"
    });
    expect(validateAndParseTimerInput("00", "90", "SEALANT", [])).toEqual({
      ok: false,
      error: "ENTER MINUTES 00–59 (USE HH FOR HOURS)"
    });

    const parsedBlankHh = validateAndParseTimerInput("", "15", "", []);
    expect(parsedBlankHh).toEqual({
      ok: true,
      durationSec: 900,
      label: "TIMER 1"
    });

    // Collision-free sequential default after TIMER 1 was deleted while TIMER 2 remains
    const parsedAfterDelete = validateAndParseTimerInput("1", "", "  ", [
      { id: "t2", label: "TIMER 2", endsAt: 2000, durationSec: 60, createdBy: "SMITH J" }
    ]);
    expect(parsedAfterDelete).toEqual({
      ok: true,
      durationSec: 3600,
      label: "TIMER 1"
    });

    const parsedNextUnused = validateAndParseTimerInput("02", "30", "", [
      { id: "t1", label: "TIMER 1", endsAt: 1000, durationSec: 60, createdBy: "SMITH J" },
      { id: "t2", label: "TIMER 2", endsAt: 2000, durationSec: 60, createdBy: "SMITH J" }
    ]);
    expect(parsedNextUnused).toEqual({
      ok: true,
      durationSec: 9000,
      label: "TIMER 3"
    });

    // 5-timer ceiling
    const fiveTimers = [1, 2, 3, 4, 5].map((n) => ({
      id: `t_${n}`,
      label: `TIMER ${n}`,
      endsAt: 10_000 + n,
      durationSec: 60,
      createdBy: "SMITH J"
    }));
    expect(validateAndParseTimerInput("00", "10", "EXTRA", fiveTimers)).toEqual({
      ok: false,
      error: "MAXIMUM 5 TIMERS PER AIRCRAFT"
    });

    // Exact 00:00:00 crossover math
    const endsAt = 1_750_000_000_000;
    expect(formatTimerDisplay(endsAt, endsAt - 400)).toEqual({
      text: "00:00:01",
      isOverdue: false
    });
    expect(formatTimerDisplay(endsAt, endsAt - 5_400_000)).toEqual({
      text: "01:30:00",
      isOverdue: false
    });
    expect(formatTimerDisplay(endsAt, endsAt)).toEqual({
      text: "+00:00:00",
      isOverdue: true
    });
    expect(formatTimerDisplay(endsAt, endsAt + 135_900)).toEqual({
      text: "+00:02:15",
      isOverdue: true
    });
  });

  it("Q15.1: enforces strict 4-tier LEFT RAIL precedence (1. RED Open Safety > 2. AMBER Overdue Timer > 3. BLUE Unread Comms > 4. Nominal) and stops 1s ticker at 0 timers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    let now = 1_760_000_000_000;
    vi.setSystemTime(now);

    let tickCalls = 0;
    const unsubTick = subscribeAircraftTimerTicks(() => {
      tickCalls += 1;
    });

    const opened = await openOrFocusAircraftTab("N737SW", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;

    // 0 timers -> 0 ticks firing
    vi.advanceTimersByTime(3_000);
    expect(tickCalls).toBe(0);
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("nominal");

    // Add unread comms -> Tier 3 BLUE
    await setAircraftUnreadComms("N737SW", true);
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("blue");

    // Add a 1-minute timer -> running (not overdue) does NOT mask Tier 3 BLUE; 1s UI ticks run without bumping lastActionAt
    const addedRes = await addAircraftTimer(acId, {
      hhRaw: "",
      mmRaw: "01",
      descRaw: "b2 sealant cure"
    });
    expect(addedRes.ok).toBe(true);
    const actionAtAfterAdd = getAircraftById(acId)!.lastActionAt!;
    const syncCountAfterAdd = syncedMutations.length;
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("blue");

    vi.advanceTimersByTime(3_000);
    now += 3_000;
    expect(tickCalls).toBe(3);
    expect(getAircraftById(acId)!.lastActionAt).toBe(actionAtAfterAdd);
    expect(syncedMutations.length).toBe(syncCountAfterAdd);

    // Advance past endsAt (60s) -> Tier 2 AMBER Overdue Timer beats Tier 3 BLUE unread
    now += 60_000;
    vi.setSystemTime(now);
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("amber");

    // Open a safety item (LOTO) -> Tier 1 RED strictly overrides Tier 2 AMBER overdue timer & Tier 3 BLUE
    const loto = await addAircraftLotoItem(acId, {
      type: "cb",
      location: "P18-2 B5",
      description: "WX RADAR"
    });
    expect(loto).not.toBeNull();
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("red");

    // Verify LOTO -> drops back to Tier 2 AMBER overdue timer
    await verifyAllAircraftLoto(acId);
    expect(computeLeftRailTabAlertTier(getAircraftById(acId)!, now)).toBe("amber");

    // Close out aircraft -> clears timers and stops 1s ticker immediately
    const closed = await closeOutAircraftTab(acId);
    expect(closed.ok).toBe(true);
    const ticksAtClose = tickCalls;
    vi.advanceTimersByTime(4_000);
    expect(tickCalls).toBe(ticksAtClose);

    unsubTick();
  });

  it("Q15.1: handles Global 5s Undo Toast instant hide, peer-merge suppression, zero-churn restore, single-level queue replacement, and Flush-on-Proceed", async () => {
    const acA = (await openOrFocusAircraftTab("N801WN", { autoFetchFlight: false })).aircraft!;
    const acB = (await openOrFocusAircraftTab("N802WN", { autoFetchFlight: false })).aircraft!;
    setActiveAircraft(acA.id);

    const t1 = await addAircraftTimer(acA.id, { hhRaw: "01", mmRaw: "00", descRaw: "PR1422 CURE" });
    const t2 = await addAircraftTimer(acA.id, { hhRaw: "00", mmRaw: "30", descRaw: "FUEL SAMPLE" });
    expect(t1.ok && t2.ok).toBe(true);
    if (!t1.ok || !t2.ok) return;

    syncedMutations.length = 0;
    showToast("TRANSIENT BOTTOM TOAST", "info");
    expect(document.getElementById("downlock-toast")?.classList.contains("show")).toBe(true);

    // Stage delete of t2 -> hides locally with 0 network syncs and dismisses transient standard toast
    const staged2 = await stageAircraftTimerDelete(acA.id, t2.timer.id);
    expect(staged2).not.toBeNull();
    expect(getAircraftById(acA.id)!.timers.map((t) => t.id)).toEqual([t1.timer.id]);
    expect(syncedMutations.length).toBe(0);

    showGlobalUndoToast({
      actionLabel: "REMOVING",
      itemTitle: staged2!.timer.label,
      originTailId: acA.id,
      onCommit: async () => {
        await commitStagedAircraftTimerDelete(
          acA.id,
          staged2!.turnId,
          staged2!.tail,
          staged2!.timer.id
        );
      },
      onUndo: async () => {
        await restoreStagedAircraftTimer(acA.id, staged2!.turnId, staged2!.tail, staged2!.timer);
      }
    });
    expect(document.getElementById("downlock-toast")?.classList.contains("show")).toBe(false);
    expect(hasActiveGlobalUndo()).toBe(true);

    // Unrelated remote peer update still containing t2 MUST NOT resurrect t2 during 5s undo window
    await applyRemoteAircraftPatch("N801WN", "KDAL", {
      gate: "A12",
      timers: [t2.timer, t1.timer]
    });
    expect(getAircraftById(acA.id)!.gate).toBe("A12");
    expect(getAircraftById(acA.id)!.timers.map((t) => t.id)).toEqual([t1.timer.id]);

    // 1-tap [↩ UNDO] restores exact t2 record sorted soonest-first with 0 network sync churn
    await triggerGlobalUndoRestore();
    expect(hasActiveGlobalUndo()).toBe(false);
    expect(getAircraftById(acA.id)!.timers.map((t) => t.id)).toEqual([t2.timer.id, t1.timer.id]);
    expect(syncedMutations.length).toBe(0);

    // Single-level queue: deleting t2 then immediately deleting t1 flushes t2 commit first
    const reStaged2 = (await stageAircraftTimerDelete(acA.id, t2.timer.id))!;
    showGlobalUndoToast({
      actionLabel: "REMOVING",
      itemTitle: reStaged2.timer.label,
      originTailId: acA.id,
      onCommit: async () => {
        await commitStagedAircraftTimerDelete(
          acA.id,
          reStaged2.turnId,
          reStaged2.tail,
          reStaged2.timer.id
        );
      },
      onUndo: async () => {
        await restoreStagedAircraftTimer(acA.id, reStaged2.turnId, reStaged2.tail, reStaged2.timer);
      }
    });

    const staged1 = (await stageAircraftTimerDelete(acA.id, t1.timer.id))!;
    showGlobalUndoToast({
      actionLabel: "REMOVING",
      itemTitle: staged1.timer.label,
      originTailId: acA.id,
      onCommit: async () => {
        await commitStagedAircraftTimerDelete(
          acA.id,
          staged1.turnId,
          staged1.tail,
          staged1.timer.id
        );
      },
      onUndo: async () => {
        await restoreStagedAircraftTimer(acA.id, staged1.turnId, staged1.tail, staged1.timer);
      }
    });
    // Allow async IDB flush of reStaged2
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(syncedMutations.length).toBe(1);
    expect(document.querySelectorAll("#downlock-undo-toast").length).toBe(1);

    // Flush-on-Proceed when switching aircraft tab to acB -> commits staged1 to acA (originTailId)
    setActiveAircraft(acB.id);
    await flushPendingGlobalUndo();
    expect(hasActiveGlobalUndo()).toBe(false);
    expect(getAircraftById(acA.id)!.timers).toEqual([]);
    expect(getAircraftById(acB.id)!.timers).toEqual([]);
    expect(syncedMutations[syncedMutations.length - 1]?.tail).toBe("N801WN");

    // Guard against restoring onto a remotely closed-out aircraft
    setActiveAircraft(acB.id);
    const tb = await addAircraftTimer(acB.id, { hhRaw: "00", mmRaw: "20", descRaw: "IDG COOL" });
    expect(tb.ok).toBe(true);
    if (!tb.ok) return;
    const stagedB = (await stageAircraftTimerDelete(acB.id, tb.timer.id))!;
    await handleRemoteAircraftCloseout("N802WN", "KDAL", {
      closedTurnId: acB.turnId,
      isLiveEvent: true,
      wasSyncedToRoom: true
    });
    const restoredClosed = await restoreStagedAircraftTimer(
      acB.id,
      stagedB.turnId,
      stagedB.tail,
      stagedB.timer
    );
    expect(restoredClosed).toBe(false);
    expect(getAircraftById(acB.id)).toBeUndefined();
    emitAppEvent("navigate", { page: "home" });
  });

  it("Q15.2: stamps { openedBy, updatedBy, updatedAt } without trailing dot, formats solo UTC vs Crew attribution, omits legacy missing updatedAt, and summarizes peer-opened items for Q24.3", async () => {
    const fixedTs = Date.UTC(2026, 11, 8, 4, 12, 0);
    vi.spyOn(Date, "now").mockReturnValue(fixedTs);

    // Legacy item without updatedAt renders zero stamp (never 1970 or 00:00Z)
    expect(formatPassiveAttribution({ updatedBy: "SMITH J" }, { allowCrewName: true })).toBe("");
    expect(
      formatPassiveAttribution({ updatedBy: "SMITH J", updatedAt: 0 }, { allowCrewName: false })
    ).toBe("");

    const ac = (await openOrFocusAircraftTab("N737SW", { autoFetchFlight: false })).aircraft!;
    await setAircraftFleet(ac.id, "737-800");
    const firstCowlId = getResolvedAircraftCowlCards(getAircraftById(ac.id)!)[0]!.card.id;

    // 1. Opened by SMITH J while solo (!isCrewUnlocked())
    await tapAircraftCowlDoorCard(ac.id, firstCowlId);
    const loto1 = await addAircraftLotoItem(ac.id, {
      type: "cb",
      location: "P6-1 5B",
      description: "FUEL BOOST PUMP"
    });
    const note1 = await addAircraftNote(ac.id, "CHECK IDG OIL LEVEL");

    const afterSmith = getAircraftById(ac.id)!;
    expect(afterSmith.cowlDoorMeta[firstCowlId]).toEqual({
      openedBy: "SMITH J",
      updatedBy: "SMITH J",
      updatedAt: fixedTs
    });
    expect(loto1?.openedBy).toBe("SMITH J");
    expect(loto1?.updatedBy).toBe("SMITH J");
    expect(note1?.openedBy).toBe("SMITH J");
    expect(note1?.updatedBy).toBe("SMITH J");

    // Solo mode (!isCrewUnlocked()) -> local 24h timestamp ONLY ("22:12" CST at KDAL, zero Z, zero own name)
    expect(
      formatPassiveAttribution(afterSmith.cowlDoorMeta[firstCowlId], { allowCrewName: false })
    ).toBe("22:12");
    expect(formatPassiveAttribution(loto1, { allowCrewName: false })).toBe("22:12");
    expect(formatPassiveAttribution(note1, { allowCrewName: false })).toBe("22:12");

    // Crew unlocked -> "[NAME] • HH:MM" local 24h (zero trailing Z; midnight h23 "00:05" never "24:05")
    expect(
      formatPassiveAttribution(afterSmith.cowlDoorMeta[firstCowlId], { allowCrewName: true })
    ).toBe("SMITH J • 22:12");
    expect(
      formatPassiveAttribution(
        { updatedBy: "SMITH J", updatedAt: Date.UTC(2026, 11, 8, 6, 5, 0) },
        { allowCrewName: true, stationRaw: "KDAL" }
      )
    ).toBe("SMITH J • 00:05");

    // 2. Peer attribution summary for Q24.3 when JONES M inspects open items opened by SMITH J & BROWN K
    await updateProfile({ lastName: "JONES", firstInitial: "M", crewToken: "MOCK_CREW_JWT" });
    await addAircraftLotoItem(ac.id, {
      type: "pin",
      location: "NOSE GEAR",
      description: "GROUND LOCK PIN"
    });

    const peerLotoSummary = summarizeOpenPeerAttribution(
      [
        ...getAircraftById(ac.id)!.loto,
        { done: false, openedBy: "BROWN K." },
        { done: true, openedBy: "DAVIS R" }
      ],
      "JONES M."
    );
    expect(peerLotoSummary).toEqual({
      openCount: 3,
      peerOpenCount: 2,
      peerNames: ["SMITH J", "BROWN K"]
    });

    const peerCowlSummary = summarizeAircraftOpenCowlPeers(getAircraftById(ac.id)!, "JONES M");
    expect(peerCowlSummary).toEqual({
      openCount: 1,
      peerOpenCount: 1,
      peerNames: ["SMITH J"]
    });

    // 3. JONES M verifies items at 05:45Z (23:45 CST at KDAL) -> updatedBy + updatedAt update to JONES M • 23:45 while openedBy stays SMITH J
    const verifyTs = Date.UTC(2026, 11, 8, 5, 45, 0);
    vi.spyOn(Date, "now").mockReturnValue(verifyTs);

    await verifyAllAircraftCowlsDoors(ac.id);
    await toggleAircraftLotoItem(ac.id, loto1!.id);
    await toggleAircraftNote(ac.id, note1!.id);

    const afterJones = getAircraftById(ac.id)!;
    expect(afterJones.cowlDoorMeta[firstCowlId]).toEqual({
      openedBy: "SMITH J",
      updatedBy: "JONES M",
      updatedAt: verifyTs
    });
    expect(
      formatPassiveAttribution(afterJones.cowlDoorMeta[firstCowlId], { allowCrewName: true })
    ).toBe("JONES M • 23:45");

    const updatedLoto1 = afterJones.loto.find((l) => l.id === loto1!.id)!;
    expect(updatedLoto1.openedBy).toBe("SMITH J");
    expect(updatedLoto1.updatedBy).toBe("JONES M");
    expect(formatPassiveAttribution(updatedLoto1, { allowCrewName: true })).toBe("JONES M • 23:45");

    const updatedNote1 = afterJones.notes.find((n) => n.id === note1!.id)!;
    expect(updatedNote1.openedBy).toBe("SMITH J");
    expect(updatedNote1.updatedBy).toBe("JONES M");
    expect(formatPassiveAttribution(updatedNote1, { allowCrewName: true })).toBe("JONES M • 23:45");
  });
});
