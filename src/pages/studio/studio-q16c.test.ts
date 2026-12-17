import { strFromU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountStudioPage } from "@pages/studio/desktop-studio-page";
import { parseBulkFleetRosterPaste } from "@pages/studio/studio-fleet-import";
import {
  compileMasterPackZipBytes,
  loadStudioPackFromZipBytes,
  parseStudioFolderVirtualFiles,
  serializeStudioPackToFolderTextFiles
} from "@pages/studio/studio-fs";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  FLEET_ROSTER_FILENAME,
  parseFleetRosterJsonStrict,
  parseMasterPackManifestStrict,
  parseStudioJsonFile,
  resolveTaskEtopsSignificant
} from "@pages/studio/studio-schemas";
import {
  createBlankStudioPack,
  getStudioState,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioActiveTab
} from "@pages/studio/studio-state";
import { STUDIO_ROLES, STUDIO_TABS } from "@pages/studio/studio-tabs-view";

describe("Queue #16C.1 — DownLock Studio 7-Tab Shell, Company Profile, Fleet Roster, ETOPS & Compiler", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetStudioVolatileState();
  });

  afterEach(() => {
    resetStudioVolatileState();
  });

  it("enforces backward compatibility with #16A/#16B packs, rejects mechanic-owned & auth/token keys, and blocks embedded fleetRoster inside manifest.json or studio.json", () => {
    // Legacy #16A/#16B studio.json without companyProfile / etopsConfig
    const legacyCfg = parseStudioJsonFile({
      schema: "downlock_studio_v1",
      packId: "legacy-16b",
      packName: "LEGACY 16B PACK",
      version: "2026.12.10"
    });
    expect(legacyCfg.companyProfile).toBeUndefined();
    expect(legacyCfg.etopsConfig).toBeUndefined();

    // Mechanic-owned fields inside companyProfile must be rejected by .strict()
    for (const forbiddenMechKey of [
      "lastName",
      "firstInitial",
      "station",
      "toolLayout",
      "customCalcs",
      "certifications",
      "workHistory",
      "theme"
    ]) {
      expect(() =>
        parseStudioJsonFile({
          schema: "downlock_studio_v1",
          packId: "bad-prof",
          packName: "BAD PROFILE",
          version: "1.0",
          companyProfile: {
            companyFleets: ["737-800"],
            [forbiddenMechKey]: "LEAK"
          }
        })
      ).toThrow();
    }

    // Rejects DLCREW1: and DLSPACE1: token values and auth keys across studio.json & fleet-roster.json
    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "bad-tok",
        packName: "DLSPACE1:STATION_INVITE_SECRET",
        version: "1.0"
      })
    ).toThrow(/LIVE CREW ACCESS TOKEN VALUE IS FORBIDDEN/i);

    expect(() =>
      parseFleetRosterJsonStrict({
        schema: "downlock_fleet_roster_v1",
        crewToken: "dl_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiMSJ9",
        entries: []
      })
    ).toThrow(/FORBIDDEN CREDENTIAL FIELD/i);

    expect(() =>
      parseFleetRosterJsonStrict([
        { tail: "DLCREW1:SECRET", fleet: "737-800", etops: false }
      ])
    ).toThrow(/LIVE CREW ACCESS TOKEN VALUE IS FORBIDDEN/i);

    // Rejects fleetRoster embedded inside manifest.json or studio.json
    expect(() =>
      parseMasterPackManifestStrict({
        schema: "downlock_pack_zip_v1",
        packId: "bad-embed",
        packName: "EMBEDDED ROSTER",
        version: "1.0",
        compiledAt: "2026-12-11T00:00:00.000Z",
        fleetRoster: [{ tail: "N8712M", fleet: "737-800", etops: true }]
      })
    ).toThrow(/STANDALONE FLEET-ROSTER\.JSON OUTSIDE MANIFEST\.JSON/i);

    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "bad-embed",
        packName: "EMBEDDED ROSTER",
        version: "1.0",
        fleetRoster: []
      })
    ).toThrow(/STANDALONE FLEET-ROSTER\.JSON OUTSIDE STUDIO\.JSON/i);
  });

  it("parses CSV & TSV TAIL ROSTER BULK IMPORT rows, preserves hyphenated foreign tails (9V-SMA, C-FGDT, 9H-QAA), collapses duplicates, and flags invalid rows", () => {
    const paste = [
      "Tail, Nose, Fleet, ETOPS",
      "8712m, 8712, B738, YES",
      "C-FGDT\t3501\t737-MAX 8\tY",
      "9V-SMA, 402, A350-900, ETOPS",
      "9H-QAA, , 737-800, 0",
      "N8712M, 8712A, 737-800, NO"
    ].join("\n");

    const parsed = parseBulkFleetRosterPaste(paste);
    expect(parsed.errorCount).toBe(0);
    expect(parsed.duplicateCount).toBe(1);
    expect(parsed.validEntries).toEqual([
      { tail: "9H-QAA", fleet: "737-800", etops: false },
      { tail: "9V-SMA", nose: "402", fleet: "A350-900", etops: true },
      { tail: "C-FGDT", nose: "3501", fleet: "737-MAX 8", etops: true },
      { tail: "N8712M", nose: "8712A", fleet: "737-800", etops: false }
    ]);

    const badPaste = [
      "Tail, Nose, Fleet, ETOPS",
      "N12345, 123, UNKNOWN-JET-999, YES",
      "N54321, 543, 737-800, MAYBE"
    ].join("\n");
    const badRes = parseBulkFleetRosterPaste(badPaste);
    expect(badRes.errorCount).toBe(2);
    expect(badRes.rows[0]?.error).toContain("UNKNOWN FLEET TYPE");
    expect(badRes.rows[1]?.error).toContain("INVALID ETOPS VALUE");
  });

  it("resolves effective ETOPS SIGNIFICANT strictly across etopsScope x AUTO|ON|OFF x etopsAtaChapters", () => {
    const chapters = [...DEFAULT_ETOPS_ATA_PRESET];

    // ATA 79 in preset -> AUTO = true when etopsScope includes ETOPS
    expect(
      resolveTaskEtopsSignificant({
        ata: "79 ENGINE OIL",
        etopsAtaChapters: chapters,
        etopsScope: { etops: true, nonEtops: true },
        etopsSignificantOverride: "auto"
      })
    ).toEqual({ effective: true, autoMatchedAta: "79", override: "auto" });

    // ATA 12 NOT in preset -> AUTO = false, ON = true
    expect(
      resolveTaskEtopsSignificant({
        ata: "12 SERVICING",
        etopsAtaChapters: chapters,
        etopsScope: { etops: true, nonEtops: false },
        etopsSignificantOverride: "auto"
      })
    ).toEqual({ effective: false, autoMatchedAta: null, override: "auto" });

    expect(
      resolveTaskEtopsSignificant({
        ata: "12 SERVICING",
        etopsAtaChapters: chapters,
        etopsScope: { etops: true, nonEtops: false },
        etopsSignificantOverride: "on"
      }).effective
    ).toBe(true);

    // Override OFF suppresses ATA 79
    expect(
      resolveTaskEtopsSignificant({
        ata: "79 ENGINE OIL",
        etopsAtaChapters: chapters,
        etopsScope: { etops: true, nonEtops: true },
        etopsSignificantOverride: "off"
      }).effective
    ).toBe(false);

    // NON-ETOPS ONLY (etopsScope.etops === false) -> ALWAYS false even if override === "on"
    expect(
      resolveTaskEtopsSignificant({
        ata: "79 ENGINE OIL",
        etopsAtaChapters: chapters,
        etopsScope: { etops: false, nonEtops: true },
        etopsSignificantOverride: "on"
      }).effective
    ).toBe(false);
  });

  it("round-trips companyProfile, etopsConfig, standalone fleet-roster.json, and ETOPS doc/task metadata across folder & .zip compiler with SHA-256 verification", async () => {
    const pack = createBlankStudioPack("PACIFIC ETOPS PACK");
    pack.packId = "pacific-etops";
    pack.version = "2026.12.11";
    pack.companyProfile = {
      companyFleets: ["737-800", "737-MAX 8"],
      carrierFilter: "AS"
    };
    pack.etopsConfig = {
      mode: "by_tail",
      etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET]
    };
    pack.fleetRoster = [
      { tail: "C-FGDT", nose: "3501", fleet: "737-MAX 8", etops: true },
      { tail: "N560AS", nose: "560", fleet: "737-800", etops: true },
      { tail: "N912AS", nose: "912", fleet: "737-800", etops: false }
    ];
    const cardBody = "VERIFY IDG OIL LEVEL WITHIN ETOPS BAND.";
    pack.documents = [
      {
        packItemId: "card_etops_idg",
        kind: "card",
        title: "ETOPS IDG OIL CHECK",
        ata: "24 ELEC",
        fleets: ["737-800"],
        allFleets: false,
        etopsScope: { etops: true, nonEtops: false },
        folderId: null,
        pinned: true,
        notes: "",
        cardBody,
        fileName: "card_etops_idg.card.json",
        mimeType: "text/plain",
        fileSize: cardBody.length,
        sha256: "",
        binaryBytes: null
      },
      {
        packItemId: "card_gen_safety",
        kind: "card",
        title: "GENERAL RAMP SAFETY",
        ata: "GENERAL",
        fleets: [],
        allFleets: true,
        etopsScope: { etops: true, nonEtops: false },
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "WEAR HEARING PROTECTION.",
        fileName: "card_gen_safety.card.json",
        mimeType: "text/plain",
        fileSize: 24,
        sha256: "",
        binaryBytes: null
      }
    ];
    pack.tasks = [
      {
        packItemId: "tsk_eng_oil",
        title: "ETOPS ENGINE OIL SERVICE",
        ata: "79 ENGINE OIL",
        fleets: ["737-800", "737-MAX 8"],
        allFleets: false,
        etopsScope: { etops: true, nonEtops: false },
        etopsSignificantOverride: "on",
        lotoSteps: [],
        cowlSteps: [{ id: "c1", cardId: "eng_1_fan", label: "#1 ENG FAN COWL" }],
        noteSteps: [{ id: "n1", text: "RECORD OIL QUARTS ADDED" }]
      }
    ];

    // 1. Folder serialization keeps fleet-roster.json separate from studio.json
    const folderFiles = serializeStudioPackToFolderTextFiles(pack);
    expect(folderFiles[FLEET_ROSTER_FILENAME]).toBeDefined();
    expect(folderFiles["studio.json"]).not.toContain("C-FGDT");

    const folderReloaded = await parseStudioFolderVirtualFiles(
      Object.entries(folderFiles).map(([rel, content]) => ({
        relativePathSegments: rel.split("/"),
        file: new Blob([content])
      })),
      "folder_ro"
    );
    expect(folderReloaded.companyProfile).toEqual({
      companyFleets: ["737-800", "737-MAX 8"],
      carrierFilter: "AS"
    });
    expect(folderReloaded.fleetRoster).toHaveLength(3);
    expect(folderReloaded.etopsConfig.mode).toBe("by_tail");

    // 2. Compiled .zip stores fleet-roster.json strictly outside manifest.json
    const zipBytes = await compileMasterPackZipBytes(pack);
    const unzipped = unzipSync(zipBytes);
    expect(unzipped[FLEET_ROSTER_FILENAME]).toBeDefined();

    const manifestRaw = JSON.parse(
      strFromU8(unzipped["manifest.json"]!)
    ) as Record<string, unknown>;
    expect(manifestRaw.fleetRosterFile).toBe(FLEET_ROSTER_FILENAME);
    expect(manifestRaw.fleetRosterCount).toBe(3);
    expect(manifestRaw.etopsTailCount).toBe(2);
    expect("fleetRoster" in manifestRaw).toBe(false);
    expect(strFromU8(unzipped["manifest.json"]!)).not.toContain("C-FGDT");

    // GENERAL (NON-FLEET) doc must omit etopsScope
    const zipReloaded = await loadStudioPackFromZipBytes(zipBytes);
    expect(zipReloaded.fleetRoster).toHaveLength(3);
    expect(zipReloaded.documents[0]?.etopsScope).toEqual({
      etops: true,
      nonEtops: false
    });
    expect(zipReloaded.documents[1]?.etopsScope).toBeUndefined();
    expect(zipReloaded.tasks[0]?.etopsSignificantOverride).toBe("on");

    // Tampered fleet-roster.json must fail SHA-256 checksum
    const tamperedRoster = new TextEncoder().encode(
      JSON.stringify({
        schema: "downlock_fleet_roster_v1",
        entries: [{ tail: "N999ZZ", fleet: "A320", etops: false }]
      })
    );
    const tamperedZip = zipSync({
      ...unzipped,
      [FLEET_ROSTER_FILENAME]: tamperedRoster
    });
    await expect(loadStudioPackFromZipBytes(tamperedZip)).rejects.toThrow(
      /CHECKSUM MISMATCH FOR FLEET-ROSTER\.JSON/i
    );
  });

  it("renders DownLock Studio CREATE | AUDIT | PUBLISH 3-role bar, 7-tab CREATE pipeline, and gates DOCUMENTS/TASKS ETOPS controls strictly by ETOPS BY TAIL NUMBER & [ ETOPS ] state", () => {
    expect(STUDIO_ROLES.map((r) => r.label)).toEqual([
      "CREATE",
      "AUDIT",
      "PUBLISH"
    ]);
    expect(STUDIO_TABS.map((t) => t.label)).toEqual([
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "WEATHER ALERTS",
      "PACKAGE"
    ]);

    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const ctrl = mountStudioPage({
      hostEl,
      onExitToMechanicApp: () => {}
    });

    expect(hostEl.textContent).toContain("DOWNLOCK STUDIO");

    const pack = createBlankStudioPack("ETOPS UI TEST PACK");
    pack.tasks = [
      {
        packItemId: "tsk_79",
        title: "IDG & ENGINE OIL",
        ata: "79 ENGINE OIL",
        fleets: ["737-800"],
        allFleets: false,
        lotoSteps: [],
        cowlSteps: [],
        noteSteps: []
      }
    ];
    openStudioPackInMemory(pack, "tasks");
    // Under ETOPS DISABLED, FLEET -> ETOPS sub-tab bar & downstream ETOPS controls are completely hidden
    expect(hostEl.querySelector("#btn-studio-task-scope-etops")).toBeNull();
    expect(
      hostEl.querySelector("#studio-task-etops-significant-box")
    ).toBeNull();
    setStudioActiveTab("fleet");
    expect(hostEl.querySelector("#studio-fleet-subtabs")).toBeNull();
    expect(hostEl.querySelector("#btn-studio-fleet-subtab-etops")).toBeNull();

    // Enable ETOPS via COMPANY PROFILE -> ETOPS ENABLED
    setStudioActiveTab("company_profile");
    (
      hostEl.querySelector(
        "#btn-studio-profile-etops-enabled"
      ) as HTMLButtonElement
    )?.click();
    expect(getStudioState().pack?.etopsConfig.etopsAtaChapters).toEqual([
      ...DEFAULT_ETOPS_ATA_PRESET
    ]);

    setStudioActiveTab("fleet");
    expect(hostEl.querySelector("#studio-fleet-subtabs")).not.toBeNull();
    (
      hostEl.querySelector("#btn-studio-fleet-subtab-etops") as HTMLButtonElement
    )?.click();
    expect(hostEl.textContent).toContain(
      "COMMON ETOPS ATA PRESET — EDIT TO MATCH OPERATOR ESSL / CMP"
    );

    // Switch back to TASKS -> [ ETOPS ], [ NON-ETOPS ], and ETOPS SIGNIFICANT (AUTO: YES (ATA 79)) appear
    setStudioActiveTab("tasks");
    expect(hostEl.querySelector("#btn-studio-task-scope-etops")).not.toBeNull();
    expect(
      hostEl.querySelector("#studio-task-etops-sig-status")?.textContent
    ).toBe("AUTO: YES (ATA 79)");
    expect(hostEl.textContent).not.toContain("ETOPS SIG ");

    // Uncheck [ ETOPS ] -> ETOPS SIGNIFICANT control hides completely
    (
      hostEl.querySelector("#btn-studio-task-scope-etops") as HTMLButtonElement
    )?.click();
    expect(
      hostEl.querySelector("#studio-task-etops-significant-box")
    ).toBeNull();

    // DOCUMENTS tab NEVER renders ETOPS SIGNIFICANT
    pack.documents = [
      {
        packItemId: "card_fleet",
        kind: "card",
        title: "737 CARD",
        ata: "79 ENGINE OIL",
        fleets: ["737-800"],
        allFleets: false,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "CHECK OIL",
        fileName: "card_fleet.card.json",
        mimeType: "text/plain",
        fileSize: 9,
        sha256: "",
        binaryBytes: null
      }
    ];
    setStudioActiveTab("documents");
    expect(hostEl.querySelector("#btn-studio-doc-scope-etops")).not.toBeNull();
    expect(
      hostEl.querySelector("#studio-task-etops-significant-box")
    ).toBeNull();
    expect(hostEl.textContent).not.toContain("ETOPS SIGNIFICANT");

    ctrl.unmount();
    hostEl.remove();
  });
});
