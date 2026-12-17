import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAircraftEtopsSignificantPulses,
  hasActiveAircraftEtopsSignificantItems,
  isAircraftEtopsSignificantPulsing,
  stripInternalLotoCustomEntries
} from "@entities/aircraft/etops-significant";
import { mergeClientSnapshotWithCautionBias } from "@entities/aircraft/outbox-merge";
import {
  applyTaskTemplateToAircraft,
  getAircraftById,
  initAircraftStore,
  openOrFocusAircraftTab,
  toggleAircraftEtops,
  verifyAllAircraftCowlsDoors,
  verifyAllAircraftLoto
} from "@entities/aircraft/store";
import {
  getQuickRefDocsForFleet,
  initDocsStore,
  saveTextCardDocument
} from "@entities/docs/store";
import {
  saveKnownTailPreferences,
  searchTailsUnified,
  seedCommercialPackForTests
} from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  clearCompanyPackPrefsMemory,
  getCompanyEtopsMode,
  getCompanyFleetRoster,
  getEtopsControlVisibility,
  initCompanyPackPrefsStore,
  setEtopsControlVisibility
} from "@entities/profile/company-pack-prefs";
import {
  getProfile,
  initProfileStore,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  getTasksForAircraftFleet,
  initTasksStore,
  saveTaskTemplate
} from "@entities/tasks/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  buildWorkspaceBackupPayload,
  computeCompanyPackDiffPreview,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { encodeTaskQrPayload } from "@features/qr-sync/qr-payloads";
import { groupItemsByEtopsScope } from "@pages/library/library-rows";
import { compileMasterPackZipBytes } from "@pages/studio/studio-fs";
import { DEFAULT_ETOPS_ATA_PRESET } from "@pages/studio/studio-schemas";
import {
  createBlankStudioPack,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";

function makeTestCompanyPack(params: {
  readonly packId?: string;
  readonly version?: string;
  readonly companyFleets: readonly string[];
  readonly carrierFilter?: string | null;
  readonly etopsMode: "none" | "by_tail";
}): StudioWorkspacePack {
  const pack = createBlankStudioPack("METRO ETOPS MASTER");
  const isByTail = params.etopsMode === "by_tail";
  pack.packId = params.packId ?? "metro-etops-master";
  pack.version = params.version ?? "1.0";
  pack.companyProfile = {
    companyFleets: [...params.companyFleets],
    carrierFilter: params.carrierFilter ?? null
  };
  pack.etopsConfig = {
    mode: params.etopsMode,
    etopsAtaChapters: isByTail ? [...DEFAULT_ETOPS_ATA_PRESET] : []
  };
  pack.fleetRoster = [
    { tail: "N891SW", nose: "8910", fleet: "737-MAX 8", etops: isByTail },
    { tail: "N8712M", nose: "963", fleet: "737-800", etops: false },
    { tail: "C-FGDT", nose: "3501", fleet: "737-MAX 8", etops: isByTail },
    { tail: "9V-SMA", nose: "402", fleet: "A350-900", etops: isByTail }
  ];
  const makeCard = (
    packItemId: string,
    title: string,
    ata: string,
    etopsScope: { readonly etops: boolean; readonly nonEtops: boolean },
    cardBody: string
  ) => ({
    packItemId,
    kind: "card" as const,
    title,
    ata,
    fleets: ["737-MAX 8"],
    allFleets: false,
    etopsScope,
    folderId: null,
    pinned: false,
    notes: "",
    cardBody,
    fileName: `${packItemId}.card.json`,
    mimeType: "text/plain",
    fileSize: cardBody.length,
    sha256: "",
    binaryBytes: null
  });
  pack.documents = [
    makeCard(
      "doc_etops_only",
      "ETOPS FUEL CROSSFEED CHECK",
      "28 FUEL",
      { etops: true, nonEtops: false },
      "VERIFY CROSSFEED VALVE INDICATION PRIOR TO ETOPS DISPATCH."
    ),
    makeCard(
      "doc_non_etops_only",
      "DOMESTIC TURN FLUID CHECK",
      "12 SERVICING",
      { etops: false, nonEtops: true },
      "STANDARD DOMESTIC NON-ETOPS TURNAROUND CHECK."
    ),
    makeCard(
      "doc_shared_all",
      "IDG OIL SERVICING LIMITS",
      "24 ELEC",
      { etops: true, nonEtops: true },
      "CHECK SIGHT GLASS WITHIN 5 MINUTES OF ENGINE SHUTDOWN."
    )
  ];
  pack.tasks = [
    {
      packItemId: "task_etops_sig",
      title: "ENG #1 IDG OIL FILTER",
      ata: "79 ENGINE OIL",
      allFleets: false,
      fleets: ["737-MAX 8"],
      etopsScope: { etops: true, nonEtops: true },
      lotoSteps: [
        {
          id: "s1",
          type: "cb",
          location: "P6-2 A1",
          description: "GEN 1 FIELD",
          custom: { "TAG #": "RED-01" }
        }
      ],
      cowlSteps: [
        {
          id: "c1",
          cardId: "eng_1_fan",
          label: "#1 ENG FAN COWLS"
        }
      ],
      noteSteps: [{ id: "n1", text: "TORQUE FILTER BOWL PER AMM 79-21." }]
    },
    {
      packItemId: "task_etops_only",
      title: "ETOPS APU AUTO-START VERIFY",
      ata: "49 APU",
      allFleets: false,
      fleets: ["737-MAX 8"],
      etopsScope: { etops: true, nonEtops: false },
      etopsSignificantOverride: "on",
      lotoSteps: [
        {
          id: "s2",
          type: "cb",
          location: "P6-1 B4",
          description: "APU CTRL",
          custom: {}
        }
      ],
      cowlSteps: [],
      noteSteps: []
    },
    {
      packItemId: "task_non_etops_only",
      title: "NON-ETOPS CABIN GALLEY ISOLATION",
      ata: "25 EQUIP / FURNISHINGS",
      allFleets: false,
      fleets: ["737-MAX 8"],
      etopsScope: { etops: false, nonEtops: true },
      lotoSteps: [
        {
          id: "s3",
          type: "cb",
          location: "P18-3 C2",
          description: "GALLEY BUS",
          custom: {}
        }
      ],
      cowlSteps: [],
      noteSteps: []
    }
  ];
  return pack;
}

describe("Queue #16C.2 — Pre-Lock Pack Onboarding, Priority-1 Roster Lookup, ETOPS Filtering & Live ETOPS SIGNIFICANT", () => {
  beforeEach(async () => {
    clearAircraftEtopsSignificantPulses();
    clearCompanyPackPrefsMemory();
    await purgeAllLocalDeviceStorage();
    seedCommercialPackForTests({
      N891SW: {
        mfr: "BOEING",
        model: "737-800",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "TRUST"
      },
      N8918Q: {
        mfr: "BOEING",
        model: "737-8 MAX",
        fleet: "737-MAX 8",
        cat: "COMMERCIAL",
        reg: "WN"
      },
      N891AA: {
        mfr: "BOEING",
        model: "737-800",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "AA"
      }
    });
  });

  it("pre-fills MY FLEETS & CARRIER FILTER on blank first-run PROFILE without touching identity, and protects mechanic-owned fields on v2 pack updates", async () => {
    await initProfileStore();
    await initCompanyPackPrefsStore();
    expect(isProfileUnlocked()).toBe(false);

    const v1Pack = makeTestCompanyPack({
      companyFleets: ["737-800", "737-MAX 8", "A350-900"],
      carrierFilter: "AA",
      etopsMode: "by_tail",
      version: "1.0"
    });
    const zipBytesV1 = await compileMasterPackZipBytes(v1Pack);
    const inspectedV1 = await inspectBackupFile(
      new File([zipBytesV1 as BlobPart], "metro-etops-master-v1.zip", {
        type: "application/zip"
      })
    );
    expect(inspectedV1.kind).toBe("company_pack_zip");

    const previewV1 = await computeCompanyPackDiffPreview(inspectedV1.companyPack!);
    expect(previewV1.profilePreview.operatedFleets).toEqual([
      "A350-900",
      "737-800",
      "737-MAX 8"
    ]);
    expect(previewV1.profilePreview.carrierFilter).toBe("AA");
    expect(previewV1.profilePreview.fleetRosterCount).toBe(4);
    expect(previewV1.profilePreview.etopsTailCount).toBe(3);

    await applyCompanyPackRestore(inspectedV1.companyPack!);

    // MY FLEETS & CARRIER FILTER pre-filled; LAST NAME / INITIAL / STATION untouched & still locked
    const afterFirstRun = getProfile();
    expect(isProfileUnlocked(afterFirstRun)).toBe(false);
    expect(afterFirstRun.lastName).toBe("");
    expect(afterFirstRun.firstInitial).toBe("");
    expect(afterFirstRun.station).toBe("");
    expect(afterFirstRun.myFleets.fleets).toEqual([
      "A350-900",
      "737-800",
      "737-MAX 8"
    ]);
    expect(afterFirstRun.carrierFilter).toEqual(["AA"]);
    expect(getEtopsControlVisibility()).toBe("show");
    expect(getCompanyEtopsMode()).toBe("by_tail");
    expect(getCompanyFleetRoster()).toHaveLength(4);

    // Mechanic completes personal identity, customizes fleets/carrier/theme, and saves a personal item
    await updateProfile({
      lastName: "CARTER",
      firstInitial: "M",
      station: "DFW",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-MAX 8"]
      },
      carrierFilter: ["WN"],
      theme: "stealth"
    });
    await saveKnownTailPreferences("N999MC", {
      etops: true,
      fleetOverride: "737-800"
    });
    await saveTextCardDocument({
      title: "MY PERSONAL TORQUE CARD",
      ataChapter: "20 STANDARD PRACTICES",
      isGeneral: true,
      effectivity: [],
      cardBody: "PERSONAL NOTES"
    });
    expect(isProfileUnlocked()).toBe(true);

    // Install v2 pack with changed companyFleets + carrierFilter: mechanic-owned fields MUST NOT be overwritten
    const v2Pack = makeTestCompanyPack({
      companyFleets: ["777-200", "737-MAX 8"],
      carrierFilter: "UA",
      etopsMode: "by_tail",
      version: "2.0"
    });
    const zipBytesV2 = await compileMasterPackZipBytes(v2Pack);
    const inspectedV2 = await inspectBackupFile(
      new File([zipBytesV2 as BlobPart], "metro-etops-master-v2.zip", {
        type: "application/zip"
      })
    );
    const previewV2 = await computeCompanyPackDiffPreview(inspectedV2.companyPack!);
    expect(previewV2.profilePreview.v2DeltaNotice).toContain("777-200");
    expect(previewV2.profilePreview.v2DeltaNotice).toContain("UNITED AIRLINES (UA)");

    await applyCompanyPackRestore(inspectedV2.companyPack!);

    const afterV2 = getProfile();
    expect(afterV2.lastName).toBe("CARTER");
    expect(afterV2.firstInitial).toBe("M");
    expect(afterV2.station).toBe("DFW");
    expect(afterV2.myFleets.fleets).toEqual(["737-MAX 8"]);
    expect(afterV2.carrierFilter).toEqual(["WN"]);
    expect(afterV2.theme).toBe("stealth");
  });

  it("defaults ETOPS CONTROL to HIDE for NO ETOPS packs, SHOW for ETOPS BY TAIL NUMBER packs, and honors manual override", async () => {
    expect(getEtopsControlVisibility()).toBe("show");

    const noEtopsPack = makeTestCompanyPack({
      companyFleets: ["737-800"],
      etopsMode: "none"
    });
    const zipNoEtops = await compileMasterPackZipBytes(noEtopsPack);
    const inspectedNoEtops = await inspectBackupFile(
      new File([zipNoEtops as BlobPart], "no-etops.zip")
    );
    await applyCompanyPackRestore(inspectedNoEtops.companyPack!);
    expect(getEtopsControlVisibility()).toBe("hide");

    await setEtopsControlVisibility("show");
    expect(getEtopsControlVisibility()).toBe("show");

    // Re-installing same NO ETOPS pack preserves mechanic's manual override
    await applyCompanyPackRestore(inspectedNoEtops.companyPack!);
    expect(getEtopsControlVisibility()).toBe("show");
  });

  it("pins Priority-1 TAIL ROSTER matches (by TAIL & NOSE #, including foreign C-FGDT / 9V-SMA) above FAA and deduplicates bank-trust FAA rows", async () => {
    const pack = makeTestCompanyPack({
      companyFleets: ["737-800", "737-MAX 8", "A350-900"],
      carrierFilter: "WN",
      etopsMode: "by_tail"
    });
    const zipBytes = await compileMasterPackZipBytes(pack);
    const inspected = await inspectBackupFile(
      new File([zipBytes as BlobPart], "roster.zip")
    );
    await applyCompanyPackRestore(inspected.companyPack!);

    // "891" matches N891SW in Company TAIL ROSTER (737-MAX 8, ETOPS), overrides stale FAA 737-800 TRUST entry, and partitions non-roster registry matches under OTHER CARRIERS!
    let hiddenOtherCarriers = 0;
    const matches891 = await searchTailsUnified(
      "891",
      ["737-800", "737-MAX 8"],
      false,
      {
        carrierFilter: ["WN"],
        onHiddenCarrierCount: (cnt) => {
          hiddenOtherCarriers = cnt;
        }
      }
    );
    expect(matches891.map((m) => m.tail)).toEqual(["N891SW"]);
    expect(hiddenOtherCarriers).toBeGreaterThan(0);
    expect(matches891[0]?.isCompanyRoster).toBe(true);
    expect(matches891[0]?.isLeasedTrust).toBe(false);
    expect(matches891[0]?.fleet).toBe("737-MAX 8");
    expect(matches891[0]?.etopsRemembered).toBe(true);

    const expanded891 = await searchTailsUnified(
      "891",
      ["737-800", "737-MAX 8"],
      false,
      { carrierFilter: ["WN"], showAllCarriers: true }
    );
    expect(expanded891.map((m) => m.tail).slice(0, 2)).toEqual([
      "N891SW",
      "N8918Q"
    ]);
    expect(expanded891[1]?.isCompanyRoster).toBeFalsy();
    expect(expanded891[1]?.tier).toBe(3);

    // Non-matching airline nose # "963" finds N8712M in Company TAIL ROSTER
    const matchesNose = await searchTailsUnified("963", ["737-800"], false);
    expect(matchesNose[0]?.tail).toBe("N8712M");
    expect(matchesNose[0]?.rosterNose).toBe("963");

    // Foreign registrations C-FGDT (by tail & nose 3501) and 9V-SMA resolve offline and initialize FLEET + ETOPS
    const matchesForeign = await searchTailsUnified("C-FG", ["737-MAX 8"], false);
    expect(matchesForeign[0]?.tail).toBe("C-FGDT");
    const matchesForeignNose = await searchTailsUnified("3501", ["737-MAX 8"], false);
    expect(matchesForeignNose[0]?.tail).toBe("C-FGDT");

    const openedForeign = await openOrFocusAircraftTab("C-FGDT", {
      autoFetchFlight: false
    });
    expect(openedForeign.ok).toBe(true);
    expect(openedForeign.aircraft?.fleet).toBe("737-MAX 8");
    expect(openedForeign.aircraft?.etops).toBe(true);
  });

  it("auto-filters QUICK REF & Aircraft TASKS by tail ETOPS status, groups LIBRARY by SORT: ETOPS, and runs live ETOPS SIGNIFICANT lifecycle with _ETOPS_SIG stripping and echo protection", async () => {
    await Promise.all([initLotoConfigStore(), initDocsStore(), initTasksStore(), initAircraftStore()]);
    const pack = makeTestCompanyPack({
      companyFleets: ["737-MAX 8"],
      etopsMode: "by_tail"
    });
    const zipBytes = await compileMasterPackZipBytes(pack);
    const inspected = await inspectBackupFile(
      new File([zipBytes as BlobPart], "etops-sig.zip")
    );
    await applyCompanyPackRestore(inspected.companyPack!);

    // QUICK REF & Aircraft TASKS auto-filtering
    expect(
      getQuickRefDocsForFleet("737-MAX 8", "", true).map((d) => d.title)
    ).toEqual(["ETOPS FUEL CROSSFEED CHECK", "IDG OIL SERVICING LIMITS"]);
    expect(
      getQuickRefDocsForFleet("737-MAX 8", "", false).map((d) => d.title)
    ).toEqual(["DOMESTIC TURN FLUID CHECK", "IDG OIL SERVICING LIMITS"]);

    const etopsTasks = getTasksForAircraftFleet("737-MAX 8", "", true);
    expect(etopsTasks.map((t) => t.title)).toEqual([
      "ENG #1 IDG OIL FILTER",
      "ETOPS APU AUTO-START VERIFY"
    ]);
    const nonEtopsTasks = getTasksForAircraftFleet("737-MAX 8", "", false);
    expect(nonEtopsTasks.map((t) => t.title)).toEqual([
      "ENG #1 IDG OIL FILTER",
      "NON-ETOPS CABIN GALLEY ISOLATION"
    ]);

    // LIBRARY SORT: ETOPS grouping order
    const grouped = groupItemsByEtopsScope(
      [...etopsTasks, nonEtopsTasks[1]!],
      (t) => t.etopsScope
    );
    expect(grouped.map(([hdr]) => hdr)).toEqual([
      "ETOPS ONLY",
      "NON-ETOPS ONLY",
      "ALL AIRCRAFT"
    ]);

    // Open ETOPS tail C-FGDT and apply shared ATA-79 ETOPS SIGNIFICANT task
    const opened = await openOrFocusAircraftTab("C-FGDT", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;
    const sigTask = etopsTasks.find((t) => t.title === "ENG #1 IDG OIL FILTER")!;
    await applyTaskTemplateToAircraft(acId, sigTask);

    let ac = getAircraftById(acId)!;
    expect(hasActiveAircraftEtopsSignificantItems(ac)).toBe(true);
    expect(isAircraftEtopsSignificantPulsing(acId)).toBe(true);
    expect(ac.loto[0]?.etopsSignificant).toBe(true);
    expect(ac.loto[0]?.custom._ETOPS_SIG).toBe("1");
    expect(stripInternalLotoCustomEntries(ac.loto[0]?.custom)).toEqual([
      ["TAG #", "RED-01"]
    ]);

    // Task QR encoder also strips any internal _ETOPS_SIG key
    const savedWithInternal = await saveTaskTemplate({
      title: "QR CLEAN TEST",
      ataChapter: "79 ENGINE OIL",
      allFleets: true,
      effectivity: [],
      lotoSteps: [
        {
          id: "q1",
          type: "cb",
          location: "P6-1 A2",
          description: "OIL PRESS",
          custom: { _ETOPS_SIG: "1", "TAG #": "RED-99" }
        }
      ],
      cowlSteps: [],
      noteSteps: []
    });
    expect(savedWithInternal?.lotoSteps[0]?.custom._ETOPS_SIG).toBeUndefined();
    expect(encodeTaskQrPayload(savedWithInternal!)).not.toContain("_ETOPS_SIG");

    // Simulate server echo where worker strips top-level etopsSignificant from LOTO and cowlDoorMeta
    const echoed = mergeClientSnapshotWithCautionBias(ac, {
      tail: ac.tail,
      turnId: ac.turnId,
      etops: true,
      loto: ac.loto.map(({ etopsSignificant: _drop, ...rest }) => rest),
      cowlDoorStates: ac.cowlDoorStates,
      cowlDoorMeta: Object.fromEntries(
        Object.entries(ac.cowlDoorMeta).map(([k, v]) => {
          const { etopsSignificant: _dropMeta, ...restMeta } = v;
          return [k, restMeta];
        })
      ),
      updatedAt: ac.updatedAt + 50
    });
    expect(hasActiveAircraftEtopsSignificantItems(echoed)).toBe(true);
    expect(echoed.loto[0]?.etopsSignificant).toBe(true);
    expect(echoed.cowlDoorMeta.eng_1_fan?.etopsSignificant).toBe(true);

    // Closing LOTO alone keeps ETOPS SIGNIFICANT lit while cowl remains open; closing cowl too clears it!
    await verifyAllAircraftLoto(acId);
    ac = getAircraftById(acId)!;
    expect(hasActiveAircraftEtopsSignificantItems(ac)).toBe(true);

    await verifyAllAircraftCowlsDoors(acId);
    ac = getAircraftById(acId)!;
    expect(hasActiveAircraftEtopsSignificantItems(ac)).toBe(false);

    // Loading the same shared task onto a NON-ETOPS tail stays 100% quiet/unlit
    const nonEtopsOpen = await openOrFocusAircraftTab("N8712M", {
      autoFetchFlight: false
    });
    expect(nonEtopsOpen.aircraft?.etops).toBe(false);
    await applyTaskTemplateToAircraft(nonEtopsOpen.aircraft!.id, sigTask);
    expect(
      hasActiveAircraftEtopsSignificantItems(
        getAircraftById(nonEtopsOpen.aircraft!.id)
      )
    ).toBe(false);

    // Overriding an ETOPS tail with open ETOPS SIGNIFICANT items to NON-ETOPS immediately suppresses indicator
    const secondEtops = await openOrFocusAircraftTab("9V-SMA", {
      autoFetchFlight: false
    });
    await applyTaskTemplateToAircraft(secondEtops.aircraft!.id, sigTask);
    expect(
      hasActiveAircraftEtopsSignificantItems(
        getAircraftById(secondEtops.aircraft!.id)
      )
    ).toBe(true);
    await toggleAircraftEtops(secondEtops.aircraft!.id);
    expect(
      hasActiveAircraftEtopsSignificantItems(
        getAircraftById(secondEtops.aircraft!.id)
      )
    ).toBe(false);

    // Workspace backup round-trip preserves Company TAIL ROSTER & ETOPS prefs
    const backupJson = JSON.stringify(buildWorkspaceBackupPayload());
    await purgeAllLocalDeviceStorage();
    expect(getCompanyFleetRoster()).toHaveLength(0);
    const backupPkg = await inspectBackupFile(
      new File([backupJson], "workspace.json", { type: "application/json" })
    );
    await applyInspectedBackup(backupPkg);
    expect(getCompanyFleetRoster()).toHaveLength(4);
    expect(getCompanyEtopsMode()).toBe("by_tail");
  });
});
