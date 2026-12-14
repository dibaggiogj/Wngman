import { strFromU8, strToU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountStudioPage } from "@pages/studio/desktop-studio-page";
import {
  computeStudioPackDiff,
  extractPass1ComparableBaselineFromZipBytes,
  parsePackChangelogArchiveJsonStrict,
  parsePackChangelogJsonStrict,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import {
  appendChangelogOverflowToDirectoryArchive,
  compileMasterPackZipWithChangelog,
  loadStudioPackFromZipBytes
} from "@pages/studio/studio-fs";
import { executeStudioMasterPackCompile } from "@pages/studio/studio-pack-compiler";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  FLEET_ROSTER_FILENAME,
  PACK_CHANGELOG_FILENAME,
  parseStudioJsonFile,
  parseStudioMasterManifestStrict
} from "@pages/studio/studio-schemas";
import {
  createBlankStudioPack,
  getStudioState,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioActiveTab,
  setStudioReleaseNotesDraft,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike
} from "@pages/studio/studio-state";
import { ALL_KNOWN_FLEETS } from "@shared/config/fleets";

interface VirtualFsDir {
  readonly files: Map<string, Uint8Array>;
  readonly dirs: Map<string, VirtualFsDir>;
}

function createVirtualDirHandle(
  name = "company-pack",
  backing: VirtualFsDir = { files: new Map(), dirs: new Map() }
): {
  readonly handle: FileSystemDirectoryHandleLike;
  readonly backing: VirtualFsDir;
} {
  const makeHandle = (
    dirName: string,
    node: VirtualFsDir
  ): FileSystemDirectoryHandleLike => ({
    kind: "directory",
    name: dirName,
    async *entries() {
      for (const [fn, bytes] of node.files.entries()) {
        const fh: FileSystemFileHandleLike = {
          kind: "file",
          name: fn,
          getFile: async () => new File([bytes.slice()], fn)
        };
        yield [fn, fh];
      }
      for (const [dn, sub] of node.dirs.entries()) {
        yield [dn, makeHandle(dn, sub)];
      }
    },
    async getDirectoryHandle(subName, opts) {
      let sub = node.dirs.get(subName);
      if (!sub) {
        if (!opts?.create) throw new Error(`DIR NOT FOUND: ${subName}`);
        sub = { files: new Map(), dirs: new Map() };
        node.dirs.set(subName, sub);
      }
      return makeHandle(subName, sub);
    },
    async getFileHandle(fileName, opts) {
      if (!node.files.has(fileName) && !opts?.create) {
        throw new Error(`FILE NOT FOUND: ${fileName}`);
      }
      return {
        kind: "file",
        name: fileName,
        getFile: async () =>
          new File([(node.files.get(fileName) ?? new Uint8Array()).slice()], fileName),
        createWritable: async () => {
          let buf = new Uint8Array();
          return {
            write: async (data) => {
              if (typeof data === "string") {
                buf = strToU8(data);
              } else if (data instanceof Uint8Array) {
                buf = data.slice();
              } else {
                buf = new Uint8Array(await data.arrayBuffer());
              }
            },
            close: async () => {
              node.files.set(fileName, buf);
            }
          };
        }
      };
    },
    async removeEntry(entryName) {
      node.files.delete(entryName);
      node.dirs.delete(entryName);
    }
  });

  return { handle: makeHandle(name, backing), backing };
}

describe("Queue #16D.1 — Studio Previews, Rolling-12 Changelog, ETOPS Master Toggle & Operated Fleets Scoping", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetStudioVolatileState();
  });

  afterEach(() => {
    resetStudioVolatileState();
  });

  it("blocks auth/token credentials & embedded changelog keys in changelog.json, changelog-archive.json, manifest.json & studio.json, and loads pre-#16D packs without changelog.json", async () => {
    for (const poisoned of [
      {
        schema: "downlock_pack_changelog_v1",
        packId: "p1",
        crewToken: "wng_secret",
        entries: []
      },
      {
        schema: "downlock_pack_changelog_v1",
        packId: "p1",
        entries: [
          {
            version: "1.0",
            compiledAt: "2026-12-13T00:00:00.000Z",
            previousVersion: null,
            releaseNotes: "JOIN WNGCREW2:J:SECRET",
            counts: { added: 0, updated: 0, retired: 0 },
            items: []
          }
        ]
      },
      {
        schema: "downlock_pack_changelog_v1",
        packId: "p1",
        entries: [
          {
            version: "1.0",
            compiledAt: "2026-12-13T00:00:00.000Z",
            previousVersion: null,
            releaseNotes: "SCAN DLSPACE1:STATION_SECRET",
            counts: { added: 0, updated: 0, retired: 0 },
            items: []
          }
        ]
      }
    ]) {
      expect(() => parsePackChangelogJsonStrict(poisoned)).toThrow();
    }

    expect(() =>
      parsePackChangelogArchiveJsonStrict({
        schema: "downlock_pack_changelog_archive_v1",
        packId: "p1",
        entries: [
          {
            version: "1.0",
            compiledAt: "2026-12-13T00:00:00.000Z",
            previousVersion: null,
            releaseNotes: "TOKEN wng_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiMSJ9",
            counts: { added: 0, updated: 0, retired: 0 },
            items: []
          }
        ]
      })
    ).toThrow();

    expect(() =>
      parseStudioMasterManifestStrict({
        schema: "downlock_pack_zip_v1",
        packId: "bad-cl",
        packName: "BAD",
        version: "1.0",
        compiledAt: "2026-12-13T00:00:00.000Z",
        changelog: []
      })
    ).toThrow(/STANDALONE CHANGELOG\.JSON OUTSIDE MANIFEST\.JSON/i);

    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "bad-cl",
        packName: "BAD",
        version: "1.0",
        changelog: []
      })
    ).toThrow(/STANDALONE CHANGELOG\.JSON OUTSIDE STUDIO\.JSON/i);

    // Pre-#16D pack without changelogFile/changelog.json imports cleanly with changelogEntries = []
    const pack = createBlankStudioPack("PRE 16D PACK");
    const compiled = await compileMasterPackZipWithChangelog(pack);
    const unzipped = unzipSync(compiled.zipBytes);
    const legacyManifest = JSON.parse(
      strFromU8(unzipped["manifest.json"]!)
    ) as Record<string, unknown>;
    delete legacyManifest.changelogFile;
    delete legacyManifest.changelogSha256;
    delete legacyManifest.changelogCount;
    const { [PACK_CHANGELOG_FILENAME]: _omit, ...restFiles } = unzipped;
    const pre16dZip = (await import("fflate")).zipSync({
      ...restFiles,
      "manifest.json": strToU8(JSON.stringify(legacyManifest))
    });
    const loadedLegacy = await loadStudioPackFromZipBytes(pre16dZip);
    expect(loadedLegacy.changelogEntries).toEqual([]);
  });

  it("caps changelog.json at 12 releases, rolls compile #13 overflow into RELEASES/changelog-archive.json in FOLDER: READ-WRITE, and excludes archive from compiled .zip", async () => {
    const vfs = createVirtualDirHandle("metro-rw");
    const pack = createBlankStudioPack("METRO RW PACK");
    pack.sourceMode = "folder_rw";
    pack.dirHandle = vfs.handle;
    pack.readDirHandle = vfs.handle;
    pack.packId = "metro-rw";
    pack.companyProfile = { companyFleets: ["737-800"], carrierFilter: null };

    for (let i = 1; i <= 13; i++) {
      pack.version = `2026.12.${String(i).padStart(2, "0")}`;
      setStudioReleaseNotesDraft(`Release note #${i}`);
      await executeStudioMasterPackCompile(pack);
    }

    expect(pack.changelogEntries).toHaveLength(12);
    expect(pack.changelogEntries?.[0]?.version).toBe("2026.12.13");
    expect(pack.changelogEntries?.[11]?.version).toBe("2026.12.02");

    // Verify RELEASES/changelog-archive.json on disk received retired release #1
    const releasesNode = vfs.backing.dirs.get("RELEASES");
    expect(releasesNode).toBeDefined();
    const archiveBytes = releasesNode!.files.get("changelog-archive.json");
    expect(archiveBytes).toBeDefined();
    const archiveEntries = parsePackChangelogArchiveJsonStrict(
      JSON.parse(strFromU8(archiveBytes!))
    );
    expect(archiveEntries).toHaveLength(1);
    expect(archiveEntries[0]?.version).toBe("2026.12.01");
    expect(archiveEntries[0]?.releaseNotes).toBe("Release note #1");

    // Verify compiled #13 .zip excludes RELEASES/changelog-archive.json and caps changelog.json at 12
    const latestZipBytes = releasesNode!.files.get(
      "downlock-pack-metro-rw-v2026.12.13.zip"
    );
    expect(latestZipBytes).toBeDefined();
    const unzipped = unzipSync(latestZipBytes!);
    expect(unzipped["RELEASES/changelog-archive.json"]).toBeUndefined();
    expect(unzipped["changelog-archive.json"]).toBeUndefined();
    expect(unzipped[PACK_CHANGELOG_FILENAME]).toBeDefined();
    const zipChangelog = parsePackChangelogJsonStrict(
      JSON.parse(strFromU8(unzipped[PACK_CHANGELOG_FILENAME]!))
    );
    expect(zipChangelog).toHaveLength(12);
    expect(zipChangelog.some((e) => e.version === "2026.12.01")).toBe(false);

    // Direct helper idempotency check
    const countAfterDup = await appendChangelogOverflowToDirectoryArchive(
      vfs.handle,
      pack.packId,
      archiveEntries
    );
    expect(countAfterDup).toBe(1);
  });

  it("computes Pass-1 manifest diffs without decompressing binary PDFs and normalizes hidden RAM ETOPS metadata when ETOPS DISABLED", async () => {
    const basePack = createBlankStudioPack("DIFF PACK");
    basePack.packId = "diff-pack";
    basePack.version = "1.0.0";
    basePack.companyProfile = { companyFleets: ["737-800"], carrierFilter: null };
    const pdfBytes = strToU8("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n");
    basePack.documents = [
      {
        packItemId: "doc_pdf_1",
        kind: "pdf",
        title: "HYD SCHEMATIC",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        etopsScope: { etops: true, nonEtops: false },
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "hyd.pdf",
        mimeType: "application/pdf",
        fileSize: pdfBytes.byteLength,
        sha256: "",
        binaryBytes: pdfBytes
      }
    ];
    // Preserve RAM ETOPS flags while mode === "none" (ETOPS DISABLED)
    basePack.etopsConfig = {
      mode: "none",
      etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET]
    };
    basePack.fleetRoster = [
      { tail: "N8712M", nose: "8712", fleet: "737-800", etops: true }
    ];
    basePack.tasks = [
      {
        packItemId: "tsk_1",
        title: "IDG SERVICE",
        ata: "24 ELEC",
        fleets: ["737-800"],
        allFleets: false,
        etopsScope: { etops: true, nonEtops: false },
        etopsSignificantOverride: "on",
        lotoSteps: [],
        cowlSteps: [],
        noteSteps: []
      }
    ];

    // Compile under ETOPS DISABLED: RAM keeps ETOPS setup, exported .zip normalizes to ALL / false / 0
    const v1Compiled = await compileMasterPackZipWithChangelog(basePack);
    expect(basePack.fleetRoster[0]?.etops).toBe(true);
    expect(basePack.etopsConfig.etopsAtaChapters).toHaveLength(25);
    expect(basePack.documents[0]?.etopsScope).toEqual({
      etops: true,
      nonEtops: false
    });

    const v1Unzipped = unzipSync(v1Compiled.zipBytes);
    const v1Manifest = JSON.parse(
      strFromU8(v1Unzipped["manifest.json"]!)
    ) as Record<string, unknown>;
    expect(v1Manifest.etopsTailCount).toBe(0);
    expect(v1Manifest.etopsConfig).toEqual({
      mode: "none",
      etopsAtaChapters: []
    });
    const v1Roster = JSON.parse(
      strFromU8(v1Unzipped[FLEET_ROSTER_FILENAME]!)
    ) as { entries: { etops: boolean }[] };
    expect(v1Roster.entries[0]?.etops).toBe(false);
    const v1Docs = v1Manifest.documents as {
      meta: { etopsScope?: unknown };
    }[];
    expect(v1Docs[0]?.meta.etopsScope).toBeUndefined();
    const v1Tasks = v1Manifest.tasks as {
      etopsScope?: unknown;
      etopsSignificantOverride?: unknown;
    }[];
    expect(v1Tasks[0]?.etopsScope).toBeUndefined();
    expect(v1Tasks[0]?.etopsSignificantOverride).toBeUndefined();

    // Pass-1 baseline extraction works even if binary PDF entry in .zip is corrupt/unreadable
    const pass1 = extractPass1ComparableBaselineFromZipBytes(v1Compiled.zipBytes);
    expect(pass1.snapshot.version).toBe("1.0.0");

    // Mutating hidden RAM ETOPS flags while ETOPS DISABLED produces 0 diff lines
    basePack.fleetRoster = [
      { tail: "N8712M", nose: "8712", fleet: "737-800", etops: false }
    ];
    const quietDiff = computeStudioPackDiff(
      snapshotFromStudioPack(basePack),
      pass1.snapshot
    );
    expect(quietDiff.items).toEqual([]);

    // Flipping ETOPS DISABLED -> ETOPS ENABLED emits strictly 1 COMPANY PROFILE diff line
    basePack.etopsConfig = {
      mode: "by_tail",
      etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET]
    };
    const flipDiff = computeStudioPackDiff(
      snapshotFromStudioPack(basePack),
      pass1.snapshot
    );
    expect(flipDiff.items).toEqual([
      {
        id: "profile:etops",
        change: "updated",
        category: "company_profile",
        label: "ETOPS CONFIGURATION",
        detail: "ETOPS DISABLED -> ETOPS ENABLED"
      }
    ]);
  });

  it("enforces strict OPERATED FLEETS downstream scoping, empty-profile jump guard, last-chip [ ALL FLEETS ] fallback, and non-destructive orphan fleet preservation", () => {
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const ctrl = mountStudioPage({
      hostEl,
      onExitToMechanicApp: () => {}
    });

    const pack = createBlankStudioPack("FLEET SCOPE PACK");
    pack.tasks = [
      {
        packItemId: "tsk_scope",
        title: "SCOPE TEST TASK",
        ata: "29 HYD",
        fleets: ["A330-300"],
        allFleets: false,
        lotoSteps: [],
        cowlSteps: [],
        noteSteps: []
      }
    ];
    openStudioPackInMemory(pack, "tasks");

    // 1. Empty OPERATED FLEETS guard: zero OEM accordions, zero COMMERCIAL | GENERAL AVIATION tabs, shows jump link + orphan chip
    expect(hostEl.querySelector(".studio-oem-head-btn")).toBeNull();
    expect(hostEl.textContent).not.toContain("GENERAL AVIATION");
    expect(hostEl.textContent).toContain(
      "Select operated fleets in COMPANY PROFILE"
    );
    expect(hostEl.textContent).toContain("A330-300 • NOT IN OPERATED FLEETS");

    // Clicking jump link routes directly to Tab 1 (COMPANY PROFILE), where full COMMERCIAL | GENERAL AVIATION + OEM accordions live
    (
      hostEl.querySelector(
        "#btn-task-eff-jump-company-profile"
      ) as HTMLButtonElement
    ).click();
    expect(getStudioState().activeTab).toBe("company_profile");
    expect(hostEl.querySelector(".studio-oem-head-btn")).not.toBeNull();
    expect(hostEl.textContent).toContain("GENERAL AVIATION");

    // Select 737-800 and A320 in COMPANY PROFILE -> downstream TASKS renders flat [ ALL FLEETS ] + [ 737-800 ] + [ A320 ] + preserved orphan [ A330-300 ]
    (
      hostEl.querySelector('[data-company-fleet="737-800"]') as HTMLButtonElement
    ).click();
    (
      hostEl.querySelector('[data-company-fleet="A320"]') as HTMLButtonElement
    ).click();

    setStudioActiveTab("tasks");
    expect(hostEl.querySelector(".studio-oem-head-btn")).toBeNull();
    const chipButtons = Array.from(
      hostEl.querySelectorAll<HTMLButtonElement>(
        ".studio-fleet-selector .studio-choice-chip"
      )
    ).map((b) => b.textContent?.trim() ?? "");
    expect(chipButtons).toEqual([
      "ALL FLEETS",
      "A320",
      "737-800",
      "A330-300 • NOT IN OPERATED FLEETS ✕"
    ]);

    // Click orphan chip to clear it -> falls back cleanly to [ ALL FLEETS ]
    (
      hostEl.querySelector('[data-orphan-fleet="A330-300"]') as HTMLButtonElement
    ).click();
    expect(pack.tasks[0]?.allFleets).toBe(true);
    expect(pack.tasks[0]?.fleets).toEqual([]);

    // Select 737-800 + A320, then uncheck both -> last chip uncheck falls back cleanly to [ ALL FLEETS ]
    (
      hostEl.querySelector('[data-fleet-chip="737-800"]') as HTMLButtonElement
    ).click();
    expect(pack.tasks[0]?.allFleets).toBe(false);
    expect(pack.tasks[0]?.fleets).toEqual(["737-800"]);
    (
      hostEl.querySelector('[data-fleet-chip="737-800"]') as HTMLButtonElement
    ).click();
    expect(pack.tasks[0]?.allFleets).toBe(true);
    expect(pack.tasks[0]?.fleets).toEqual([]);

    // Verify DOCUMENTS [ ALL FLEETS ] vs [ GENERAL (NON-FLEET) ] and last-chip fallback to [ ALL FLEETS ]
    pack.documents = [
      {
        packItemId: "card_1",
        kind: "card",
        title: "DOC SCOPE CARD",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "TEST",
        fileName: "card_1.card.json",
        mimeType: "text/plain",
        fileSize: 4,
        sha256: "",
        binaryBytes: null
      }
    ];
    setStudioActiveTab("documents");
    expect(hostEl.querySelector(".studio-oem-head-btn")).toBeNull();
    // Unchecking the last selected fleet chip on DOCUMENTS falls back to [ ALL FLEETS ] (not GENERAL)
    (
      hostEl.querySelector('[data-fleet-chip="737-800"]') as HTMLButtonElement
    ).click();
    expect(pack.documents[0]?.allFleets).toBe(false);
    expect(pack.documents[0]?.fleets).toHaveLength(ALL_KNOWN_FLEETS.length);

    ctrl.unmount();
    hostEl.remove();
  });
});
