import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeAircraftSafetyCounts,
  getResolvedAircraftCowlCards,
  mergeRemoteAircraftSnapshot
} from "@entities/aircraft/model";
import {
  OUTBOX_PREFS_KEY,
  acknowledgeDurableOutboxPatchSent,
  clearAircraftOutboxMemory,
  getDurableOutboxEntry,
  hasDirtyOutboxForTail,
  loadDurableAircraftOutbox,
  recordDurableOutboxPatch
} from "@entities/aircraft/outbox-merge";
import {
  addAircraftLotoItem,
  addAircraftPhoto,
  applyRemoteAircraftPatch,
  closeOutAircraftTab,
  getAircraftById,
  getOpenAircraftTabs,
  handleRemoteAircraftCloseout,
  initAircraftStore,
  openOrFocusAircraftTab,
  setAircraftFleet,
  tapAircraftCowlDoorCard,
  undoLastAircraftTask
} from "@entities/aircraft/store";
import {
  buildTaskAppliedTab,
  buildTaskUndoneTab,
  mergeFlightResponseOntoTab
} from "@entities/aircraft/store-helpers";
import {
  addCustomDoorDefinition,
  initLotoConfigStore,
  resetAllLotoConfigToDefault
} from "@entities/loto-config/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { exportWorkspaceJsonBackup } from "@features/backup-io/backup-io";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { idbClear, idbGet } from "@shared/storage/idb";

describe("Build Queue #25 — Q25.5 Durable Outbox, Caution-Bias Merge, Orphaned Cowls & Async Store Races", () => {
  beforeEach(async () => {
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
      crewToken: "test.crew.session",
      crewGroupId: "GRP_TEST",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800", "747-400", "A320"]
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("persists durable per-tail outbox in IDB, protects rapid sequential taps via mutationSeq, excludes outbox from backups, and clears on storage_reset_pre_teardown", async () => {
    const opened = await openOrFocusAircraftTab("N737SW", {
      autoFetchFlight: false
    });
    expect(opened.ok).toBe(true);
    const acId = opened.aircraft!.id;

    // Tap 1 (Seq 1)
    await addAircraftLotoItem(acId, {
      type: "cb",
      location: "P18-2 B5",
      description: "WX RADAR"
    });
    const entry1 = getDurableOutboxEntry("N737SW");
    expect(entry1).toBeDefined();
    const seq1 = entry1!.mutationSeq;
    expect(hasDirtyOutboxForTail("N737SW")).toBe(true);

    // Tap 2 arrives while Tap 1 HTTP request is still in flight
    await tapAircraftCowlDoorCard(acId, "eng_1_core");
    const entry2 = getDurableOutboxEntry("N737SW")!;
    expect(entry2.mutationSeq).toBeGreaterThan(seq1);

    // Tap 1 HTTP response returns late -> acknowledgeDurableOutboxPatchSent MUST return false & keep dirtyPatch!
    const ackStale = acknowledgeDurableOutboxPatchSent(
      "N737SW",
      seq1,
      opened.aircraft!.turnId ?? ""
    );
    expect(ackStale).toBe(false);
    expect(hasDirtyOutboxForTail("N737SW")).toBe(true);

    // Verify IDB persistence across cold reload
    const storedInIdb = await idbGet<{ key: string; entries: Record<string, unknown> }>(
      IDB_STORES.PROFILE_PREFS,
      OUTBOX_PREFS_KEY
    );
    expect(storedInIdb?.entries.N737SW).toBeDefined();

    // Execution Note #1: Workspace JSON backup strictly excludes ac_sync_outbox_v1
    const jsonTextPromise = new Promise<string>((resolve) => {
      const origCreate = URL.createObjectURL.bind(URL);
      vi.spyOn(URL, "createObjectURL").mockImplementation((obj: Blob | MediaSource) => {
        if (obj instanceof Blob) {
          const reader = new FileReader();
          reader.onload = (): void => resolve(String(reader.result ?? ""));
          reader.readAsText(obj);
        }
        return origCreate(obj);
      });
    });
    await exportWorkspaceJsonBackup();
    const backupJsonText = await jsonTextPromise;
    expect(backupJsonText).not.toContain(OUTBOX_PREFS_KEY);

    // Tap 2 acknowledges cleanly
    const ackLatest = acknowledgeDurableOutboxPatchSent(
      "N737SW",
      entry2.mutationSeq,
      opened.aircraft!.turnId ?? ""
    );
    expect(ackLatest).toBe(true);
    expect(hasDirtyOutboxForTail("N737SW")).toBe(false);

    // storage_reset_pre_teardown clears in-memory outbox cache immediately
    recordDurableOutboxPatch(entry2.dirtyPatch!);
    expect(hasDirtyOutboxForTail("N737SW")).toBe(true);
    emitAppEvent("storage_reset_pre_teardown", {});
    expect(hasDirtyOutboxForTail("N737SW")).toBe(false);

    // Reloading from cleared IDB stays empty
    await idbClear(IDB_STORES.PROFILE_PREFS);
    clearAircraftOutboxMemory();
    await loadDurableAircraftOutbox();
    expect(getDurableOutboxEntry("N737SW")).toBeUndefined();
  });

  it("enforces caution-bias item-by-id merge (OPEN beats CLOSED unless close has strictly newer updatedAt)", async () => {
    const opened = await openOrFocusAircraftTab("N8712L", {
      autoFetchFlight: false
    });
    const base = opened.aircraft!;

    const localWithOpen = {
      ...base,
      dirtySync: true,
      loto: [
        {
          id: "loto_tie",
          type: "cb",
          location: "P6-1 A2",
          description: "IDG 1",
          custom: {},
          done: false,
          pulledBy: "SMITH J",
          verifiedBy: "",
          createdAt: 1_000,
          updatedAt: 2_000,
          openedBy: "SMITH J"
        },
        {
          id: "loto_newer_close",
          type: "pin",
          location: "NOSE GEAR",
          description: "GROUND PIN",
          custom: {},
          done: false,
          pulledBy: "SMITH J",
          verifiedBy: "",
          createdAt: 1_000,
          updatedAt: 2_000,
          openedBy: "SMITH J"
        }
      ],
      cowlDoorStates: {
        eng_1_core: "open" as const,
        eng_2_core: "open" as const
      },
      cowlDoorMeta: {
        eng_1_core: { openedBy: "SMITH J", updatedBy: "SMITH J", updatedAt: 2_000 },
        eng_2_core: { openedBy: "SMITH J", updatedBy: "SMITH J", updatedAt: 2_000 }
      }
    };

    // Remote has equal-timestamp close on loto_tie & eng_1_core (OPEN must win!),
    // and strictly newer timestamp close on loto_newer_close & eng_2_core (CLOSED wins!)
    const merged = mergeRemoteAircraftSnapshot(localWithOpen, {
      turnId: base.turnId,
      loto: [
        {
          ...localWithOpen.loto[0]!,
          done: true,
          verifiedBy: "JONES M",
          updatedAt: 2_000
        },
        {
          ...localWithOpen.loto[1]!,
          done: true,
          verifiedBy: "JONES M",
          updatedAt: 2_500
        }
      ],
      cowlDoorStates: {
        eng_1_core: "latched",
        eng_2_core: "latched"
      },
      cowlDoorMeta: {
        eng_1_core: { openedBy: "SMITH J", updatedBy: "JONES M", updatedAt: 2_000 },
        eng_2_core: { openedBy: "SMITH J", updatedBy: "JONES M", updatedAt: 2_500 }
      }
    });

    expect(merged.loto.find((l) => l.id === "loto_tie")?.done).toBe(false);
    expect(merged.loto.find((l) => l.id === "loto_newer_close")?.done).toBe(true);
    expect(merged.cowlDoorStates.eng_1_core).toBe("open");
    expect(merged.cowlDoorStates.eng_2_core).toBe("latched");
  });

  it("synthesizes UNLISTED / PREVIOUS FLEET cards for orphaned open cowls, records tapped custom doors in syncedDoors, reverts only task-opened cowls on task undo, and blocks closed-tab async photo resurrection", async () => {
    await addCustomDoorDefinition({
      label: "AFT E/E HATCH",
      fleets: ["737-800"],
      allFleets: false
    });
    const opened = await openOrFocusAircraftTab("N747PA", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;
    await setAircraftFleet(acId, "747-400");

    // Open Engine #3 cowl on 747-400: local setAircraftFleet MUST block while openCowlCount > 0 (Q25.6.1)!
    await tapAircraftCowlDoorCard(acId, "eng_3_core");
    const blockedSwitch = await setAircraftFleet(acId, "737-800");
    expect(blockedSwitch.ok).toBe(false);
    expect(blockedSwitch.blockedByOpenCowls).toBe(true);
    expect(getAircraftById(acId)?.fleet).toBe("747-400");

    // Remote closeout while open safety items exist MUST refuse auto-archive & preserve tab with remoteClosedBy!
    const didRemoteClose = await handleRemoteAircraftCloseout("N747PA", "KDAL", {
      closedTurnId: opened.aircraft!.turnId,
      closedBy: "JONES M."
    });
    expect(didRemoteClose).toBe(false);
    expect(getAircraftById(acId)?.remoteClosedBy).toBe("JONES M");

    // Remote fleet update to 2-engine 737-800 synthesizes UNLISTED / PREVIOUS FLEET orphaned card!
    await applyRemoteAircraftPatch("N747PA", "KDAL", {
      turnId: opened.aircraft!.turnId,
      fleet: "737-800"
    });

    const afterSwitch = getAircraftById(acId)!;
    const safety = computeAircraftSafetyCounts(afterSwitch);
    expect(safety.openCowlCount).toBe(1);
    expect(safety.hasOpenSafetyItem).toBe(true);

    const cards = getResolvedAircraftCowlCards(afterSwitch);
    const unlisted = cards.filter((c) => c.card.section === "UNLISTED");
    expect(unlisted).toHaveLength(1);
    expect(unlisted[0]?.card.groupLabel).toBe("UNLISTED / PREVIOUS FLEET");
    expect(unlisted[0]?.state).toBe("open");

    // Tapping a custom door records it in syncedDoors so LOTO CONFIG RESET ALL cannot orphan it
    const customCard = cards.find((c) => c.card.title === "AFT E/E HATCH")!;
    expect(customCard).toBeDefined();
    await tapAircraftCowlDoorCard(acId, customCard.card.id);
    await resetAllLotoConfigToDefault();
    const afterConfigReset = getAircraftById(acId)!;
    expect(
      getResolvedAircraftCowlCards(afterConfigReset).some(
        (c) => c.card.title === "AFT E/E HATCH" && c.state === "open"
      )
    ).toBe(true);

    // Task Undo reverts ONLY cowls modified by that task (and still "open"), preserving unrelated cowls opened afterwards
    const template: TaskTemplateRecord = {
      id: "tsk_1",
      title: "ENG 1 OIL SERVICE",
      ataChapter: "ATA 72",
      allFleets: false,
      effectivity: ["737-800"],
      lotoSteps: [],
      cowlSteps: [{ id: "cs_1", cardId: "eng_1_fan", label: "ENG #1 FAN COWLS" }],
      noteSteps: [],
      updatedAt: 1_000
    };
    const withTask = buildTaskAppliedTab(afterConfigReset, template, "SMITH J.", 2_000);
    // Mechanic opens ENG #2 AFTER loading the task
    const withPostTaskEdit = {
      ...withTask,
      cowlDoorStates: { ...withTask.cowlDoorStates, eng_2_fan: "open" as const }
    };
    const undone = buildTaskUndoneTab(withPostTaskEdit, 3_000)!;
    expect(undone.nextTab.cowlDoorStates.eng_1_fan).toBeUndefined();
    expect(undone.nextTab.cowlDoorStates.eng_2_fan).toBe("open");

    // Passive flight refresh preserves syncedDoors and does NOT bump lastActionAt
    const beforeRefresh = getAircraftById(acId)!;
    const prevActionAt = beforeRefresh.lastActionAt!;
    const passiveMerged = mergeFlightResponseOntoTab(
      beforeRefresh,
      { gate: "B14", status: "ON TIME" },
      prevActionAt + 99_000,
      false
    );
    expect(passiveMerged.lastActionAt).toBe(prevActionAt);
    expect(passiveMerged.syncedDoors.length).toBeGreaterThan(0);

    // Latch all open cowls so closeout succeeds, and verify archiveAndRemoveTab removes tab synchronously from tabsCache
    await tapAircraftCowlDoorCard(acId, "eng_3_core");
    await tapAircraftCowlDoorCard(acId, customCard.card.id);
    await undoLastAircraftTask(acId);

    const closeRes = await closeOutAircraftTab(acId);
    expect(closeRes.ok).toBe(true);
    expect(getOpenAircraftTabs().some((t) => t.id === acId)).toBe(false);

    // Late addAircraftPhoto for closed acId returns null without resurrecting tab
    const latePhoto = await addAircraftPhoto(
      acId,
      new Blob(["test"], { type: "image/webp" }),
      100,
      100
    );
    expect(latePhoto).toBeNull();
    expect(getOpenAircraftTabs().some((t) => t.id === acId)).toBe(false);
  });
});
