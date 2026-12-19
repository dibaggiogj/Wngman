import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getPhoneLinksPackMeta,
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore
} from "@entities/docs/phone-links";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initCompanyPackPrefsStore } from "@entities/profile/company-pack-prefs";
import { initStorageHealthStore } from "@entities/profile/storage-health";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { openCompanyPackPreviewModal } from "@features/backup-io/backup-modals";
import {
  openInstalledCompanyPackReleaseNotesModal,
  PACK_CHANGELOG_FILENAME,
  PACK_CHANGELOG_SCHEMA,
  parsePackChangelogStrict,
  type ValidatedPackChangelogEntry
} from "@features/backup-io/pack-changelog";
import { IDB_STORES } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix, resetOpfsClientForTests } from "@shared/storage/opfs";
import { closeAllModals } from "@shared/ui/toast-modal";

function wrapZipAsFile(bytes: Uint8Array, name: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type: "application/zip" });
}

async function buildPackZipFixture(params: {
  readonly packId: string;
  readonly packName: string;
  readonly version: string;
  readonly companyFleets: readonly string[];
  readonly stations: readonly string[];
  readonly etopsMode: "none" | "by_tail";
  readonly cards: readonly {
    readonly id: string;
    readonly title: string;
    readonly fleet: string;
    readonly body: string;
  }[];
  readonly tasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly fleet: string;
  }[];
  readonly phones: readonly {
    readonly id: string;
    readonly name: string;
    readonly number: string;
    readonly station: string;
  }[];
  readonly changelog: readonly ValidatedPackChangelogEntry[];
}): Promise<Uint8Array> {
  const clBytes = strToU8(
    JSON.stringify({
      schema: PACK_CHANGELOG_SCHEMA,
      packId: params.packId,
      entries: params.changelog
    })
  );
  const documents = await Promise.all(
    params.cards.map(async (c) => ({
      packItemId: c.id,
      zipEntryPath: "",
      sha256: await sha256Hex(strToU8(c.body)),
      meta: {
        id: c.id,
        kind: "card" as const,
        title: c.title,
        ataChapter: "29 HYD",
        isGeneral: false,
        effectivity: [c.fleet],
        cardBody: c.body
      }
    }))
  );
  const manifest = {
    schema: "downlock_pack_zip_v1",
    packId: params.packId,
    packName: params.packName,
    version: params.version,
    compiledAt: "2026-12-13T12:00:00.000Z",
    companyProfile: { companyFleets: params.companyFleets, carrierFilter: "AA" },
    etopsConfig: { mode: params.etopsMode, etopsAtaChapters: [] },
    changelogFile: PACK_CHANGELOG_FILENAME,
    changelogSha256: await sha256Hex(clBytes),
    changelogCount: params.changelog.length,
    categories: ["STATION", "COMPANY"],
    stations: params.stations,
    activeDocIds: documents.map((d) => d.packItemId),
    activeTaskIds: params.tasks.map((t) => t.id),
    activePhoneIds: params.phones.map((p) => p.id),
    documents,
    tasks: params.tasks.map((t) => ({
      packItemId: t.id,
      title: t.title,
      ata: "29 HYD",
      fleets: [t.fleet],
      allFleets: false,
      lotoSteps: [],
      cowlSteps: [],
      noteSteps: []
    })),
    phoneBook: params.phones.map((p) => ({
      packItemId: p.id,
      name: p.name,
      number: p.number,
      description: "",
      category: "STATION",
      stations: [p.station]
    })),
    links: []
  };
  return zipSync({
    "manifest.json": strToU8(JSON.stringify(manifest)),
    [PACK_CHANGELOG_FILENAME]: clBytes
  });
}

describe("Queue #16D.2 — Mechanic Living Changelog, Skipped-Version Stacking, Relevance Grouping & Post-Install Recall", () => {
  beforeEach(async () => {
    closeAllModals();
    resetOpfsClientForTests();
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await Promise.all([
      initProfileStore(),
      initStorageHealthStore(),
      initCompanyPackPrefsStore(),
      initKnownTailsStore(),
      initLotoConfigStore(),
      initHomeWorkspaceStore(),
      initTasksStore(),
      initToolLayoutStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore(),
      initDocsStore()
    ]);
  });

  afterEach(() => {
    closeAllModals();
  });

  it("blocks auth/token keys & values in changelog.json and embedded changelog in manifest.json, while accepting pre-#16D packs without changelog.json", async () => {
    for (const bad of [
      { schema: PACK_CHANGELOG_SCHEMA, packId: "p1", crewToken: "x", entries: [] },
      {
        schema: PACK_CHANGELOG_SCHEMA,
        packId: "p1",
        entries: [
          {
            version: "1.0",
            compiledAt: "2026-12-13T00:00:00.000Z",
            previousVersion: null,
            releaseNotes: "Use DLCREW1:SECRET",
            counts: { added: 0, updated: 0, retired: 0 },
            items: []
          }
        ]
      },
      {
        schema: PACK_CHANGELOG_SCHEMA,
        packId: "p1",
        entries: [
          {
            version: "1.0",
            compiledAt: "2026-12-13T00:00:00.000Z",
            previousVersion: null,
            releaseNotes: "Bearer dl_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiMSJ9",
            counts: { added: 0, updated: 0, retired: 0 },
            items: []
          }
        ]
      }
    ]) {
      expect(() => parsePackChangelogStrict(bad)).toThrow();
    }

    const clBytes = strToU8(
      JSON.stringify({ schema: PACK_CHANGELOG_SCHEMA, packId: "p1", entries: [] })
    );
    const badShaZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "downlock_pack_zip_v1",
          packId: "p1",
          packName: "TAMPERED PACK",
          version: "1.0",
          compiledAt: "2026-12-13T00:00:00.000Z",
          changelogFile: PACK_CHANGELOG_FILENAME,
          changelogSha256: "0".repeat(64)
        })
      ),
      [PACK_CHANGELOG_FILENAME]: clBytes
    });
    await expect(inspectBackupFile(wrapZipAsFile(badShaZip, "tampered.zip"))).rejects.toThrow(
      /CHECKSUM MISMATCH FOR CHANGELOG\.JSON/i
    );

    const legacyCardBody = "LEGACY CHECKLIST STEP 1";
    const legacyZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "downlock_pack_zip_v1",
          packId: "legacy-16c",
          packName: "LEGACY 16C PACK",
          version: "2026.10.01",
          compiledAt: "2026-10-01T00:00:00.000Z",
          documents: [
            {
              packItemId: "card_1",
              zipEntryPath: "",
              sha256: await sha256Hex(strToU8(legacyCardBody)),
              meta: {
                id: "card_1",
                kind: "card",
                title: "LEGACY CARD",
                ataChapter: "GENERAL",
                isGeneral: true,
                effectivity: [],
                cardBody: legacyCardBody
              }
            }
          ]
        })
      )
    });
    const inspectedLegacy = await inspectBackupFile(wrapZipAsFile(legacyZip, "legacy-16c.zip"));
    expect(inspectedLegacy.companyPack?.changelog).toEqual([]);
    const legacyRes = await applyCompanyPackRestore(inspectedLegacy.companyPack!);
    expect(legacyRes.docsImported).toBe(1);
    expect(getPhoneLinksPackMeta()[0]?.version).toBe("2026.10.01");
  });

  it("renders fresh WHAT'S INSIDE + quiet ETOPS when disabled, stacks skipped-version v1->v3 RELEASE NOTES with station/fleet prioritization on update, and recalls release notes post-install & across full workspace backup", async () => {
    await updateProfile({
      lastName: "CARTER",
      firstInitial: "M",
      station: "DFW",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });

    const entryV1: ValidatedPackChangelogEntry = {
      version: "1.0",
      compiledAt: "2026-12-10T00:00:00.000Z",
      previousVersion: null,
      releaseNotes: "Initial v1 baseline pack for KDFW & KORD.",
      counts: { added: 1, updated: 0, retired: 0 },
      items: []
    };
    const v1Bytes = await buildPackZipFixture({
      packId: "metro-line-ops",
      packName: "METRO LINE OPS",
      version: "1.0",
      companyFleets: ["737-800", "A320"],
      stations: ["KDFW", "KORD"],
      etopsMode: "none",
      cards: [
        {
          id: "card_b737",
          title: "B737 HYD QUICK CARD",
          fleet: "737-800",
          body: "STEP 1: CHECK HYD QTY"
        }
      ],
      tasks: [],
      phones: [],
      changelog: [entryV1]
    });

    const v1Pkg = await inspectBackupFile(wrapZipAsFile(v1Bytes, "v1.zip"));
    const v1ModalPromise = openCompanyPackPreviewModal(v1Pkg);
    await new Promise((r) => setTimeout(r, 15));

    expect(document.querySelector("#company-pack-preview-profile")?.textContent).not.toContain(
      "ETOPS"
    );
    expect(document.querySelector("#company-pack-release-notes")?.textContent).toContain(
      "Initial v1 baseline pack for KDFW & KORD."
    );
    expect(document.querySelector("#company-pack-whats-inside")).not.toBeNull();
    expect(document.querySelector("#company-pack-delta-matching")).toBeNull();

    (document.querySelector("#btn-company-pack-install") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 40));
    expect(document.querySelector("#btn-company-pack-view-release-notes")).not.toBeNull();
    (document.querySelector("#btn-company-pack-done") as HTMLButtonElement).click();
    await v1ModalPromise;

    const entryV2: ValidatedPackChangelogEntry = {
      version: "2.0",
      compiledAt: "2026-12-11T00:00:00.000Z",
      previousVersion: "1.0",
      releaseNotes: "v2 added KORD phone desk and A320 hydraulic task.",
      counts: { added: 2, updated: 0, retired: 0 },
      items: []
    };
    const entryV3: ValidatedPackChangelogEntry = {
      version: "3.0",
      compiledAt: "2026-12-12T00:00:00.000Z",
      previousVersion: "2.0",
      releaseNotes: "v3 added DFW MOC phone and B737 standby hyd task.",
      counts: { added: 2, updated: 0, retired: 0 },
      items: []
    };
    const v3Bytes = await buildPackZipFixture({
      packId: "metro-line-ops",
      packName: "METRO LINE OPS",
      version: "3.0",
      companyFleets: ["737-800", "A320"],
      stations: ["KDFW", "KORD"],
      etopsMode: "none",
      cards: [
        {
          id: "card_b737",
          title: "B737 HYD QUICK CARD",
          fleet: "737-800",
          body: "STEP 1: CHECK HYD QTY"
        }
      ],
      tasks: [
        { id: "tsk_a320", title: "A320 YELLOW ELEC PUMP", fleet: "A320" },
        { id: "tsk_b737", title: "B737 STANDBY HYD ISOLATION", fleet: "737-800" }
      ],
      phones: [
        { id: "phn_ord", name: "ORD LINE DESK", number: "(312) 555-0144", station: "KORD" },
        { id: "phn_dfw", name: "DFW MOC DESK", number: "(972) 555-0199", station: "KDFW" }
      ],
      changelog: [entryV3, entryV2, entryV1]
    });

    const v3Pkg = await inspectBackupFile(wrapZipAsFile(v3Bytes, "v3.zip"));
    const v3ModalPromise = openCompanyPackPreviewModal(v3Pkg);
    await new Promise((r) => setTimeout(r, 15));

    const notesText = document.querySelector("#company-pack-release-notes")?.textContent ?? "";
    expect(notesText).toContain("V1.0 → V3.0");
    expect(notesText).toContain("v3 added DFW MOC phone and B737 standby hyd task.");
    expect(notesText).toContain("v2 added KORD phone desk and A320 hydraulic task.");
    expect(notesText).not.toContain("Initial v1 baseline pack");

    const matchingDet = document.querySelector<HTMLDetailsElement>("#company-pack-delta-matching");
    const otherDet = document.querySelector<HTMLDetailsElement>("#company-pack-delta-other");
    expect(matchingDet?.open).toBe(true);
    expect(matchingDet?.textContent).toContain("DFW MOC DESK");
    expect(matchingDet?.textContent).toContain("B737 STANDBY HYD ISOLATION");
    expect(otherDet?.open).toBe(false);
    expect(otherDet?.textContent).toContain("ORD LINE DESK");
    expect(otherDet?.textContent).toContain("A320 YELLOW ELEC PUMP");

    (document.querySelector("#btn-company-pack-install") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 40));
    (document.querySelector("#btn-company-pack-view-release-notes") as HTMLButtonElement).click();
    await v3ModalPromise;
    await new Promise((r) => setTimeout(r, 15));

    const recallModal = document.querySelector(
      '[data-modal-id="modal_company_pack_release_notes"]'
    );
    expect(recallModal).not.toBeNull();
    expect(recallModal?.textContent).toContain("METRO LINE OPS • V3.0");
    expect(recallModal?.textContent).toContain("v3 added DFW MOC phone and B737 standby hyd task.");
    closeAllModals();

    const fullBackupBytes = await buildUnifiedFullBackupZipBytes();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initPhoneLinksPackMetaStore();
    expect(getPhoneLinksPackMeta()).toEqual([]);

    const inspectedFull = await inspectBackupFile(
      wrapZipAsFile(fullBackupBytes, "downlock-backup.zip")
    );
    await applyInspectedBackup(inspectedFull);
    await openInstalledCompanyPackReleaseNotesModal("metro-line-ops");
    expect(document.querySelector("#pack-release-notes-header")?.textContent).toBe(
      "METRO LINE OPS • V3.0"
    );
  });
});
