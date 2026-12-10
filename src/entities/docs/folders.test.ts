import { beforeEach, describe, expect, it } from "vitest";
import {
  canCreateSubfolder,
  canMoveFolderToParent,
  createDocFolder,
  deleteDocFolderAndDocs,
  deleteDocFolderOnly,
  formatFolderPathLabel,
  getAllDocFolders,
  getAllDocuments,
  getDocumentById,
  getFolderDepth,
  getLibraryDocsFiltered,
  getQuickRefDocsForFleet,
  initDocsStore,
  moveDocFolder,
  moveDocumentToFolder,
  renameDocFolder,
  saveBinaryDocument,
  saveTextCardDocument,
  toggleDocumentPinned
} from "@entities/docs/store";
import { IDB_NAME, IDB_STORES, IDB_VERSION } from "@shared/config/constants";
import {
  closeAndResetIdb,
  idbClear,
  idbGet,
  idbPut,
  openWngmanDb
} from "@shared/storage/idb";
import { deleteLocalPrefix, readLocalBinary } from "@shared/storage/opfs";

describe("Q10.1 — 2-Level Scope-Agnostic Custom Folders, Deletion Paths & IDB v2 Upgrade", () => {
  beforeEach(async () => {
    await deleteLocalPrefix("wngman");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initDocsStore();
  });

  it("upgrades an IDB_VERSION 1 database to IDB_VERSION 2 preserving existing stores and normalizing legacy root docs", async () => {
    await closeAndResetIdb();
    await new Promise<void>((resolve, reject) => {
      const delReq = indexedDB.deleteDatabase(IDB_NAME);
      delReq.onsuccess = () => resolve();
      delReq.onerror = () => reject(delReq.error);
    });

    // Simulate a legacy v1 IndexedDB database with pre-Queue #10 stores and a legacy document lacking folderId/pinned
    await new Promise<void>((resolve, reject) => {
      const v1Req = indexedDB.open(IDB_NAME, 1);
      v1Req.onupgradeneeded = () => {
        const db = v1Req.result;
        db.createObjectStore(IDB_STORES.KNOWN_TAILS, { keyPath: "tail" });
        db.createObjectStore(IDB_STORES.DOCS_META, { keyPath: "id" });
      };
      v1Req.onsuccess = () => {
        const db = v1Req.result;
        const tx = db.transaction(
          [IDB_STORES.KNOWN_TAILS, IDB_STORES.DOCS_META],
          "readwrite"
        );
        tx.objectStore(IDB_STORES.KNOWN_TAILS).put({
          tail: "N737SW",
          etops: true,
          fleetOverride: "737-800",
          updatedAt: 100
        });
        tx.objectStore(IDB_STORES.DOCS_META).put({
          id: "doc_legacy_1",
          kind: "card",
          title: "LEGACY APU LIMITS",
          ataChapter: "49 APU",
          isGeneral: false,
          effectivity: ["737-800"],
          notes: "",
          cardBody: "MAX EGT 710C",
          fileName: "",
          mimeType: "text/plain",
          fileSize: 12,
          sha256: "abc123",
          opfsPath: "",
          createdAt: 100,
          updatedAt: 100
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      v1Req.onerror = () => reject(v1Req.error);
    });

    const upgradedDb = await openWngmanDb();
    expect(upgradedDb.version).toBe(IDB_VERSION);
    expect(upgradedDb.objectStoreNames.contains(IDB_STORES.DOC_FOLDERS)).toBe(true);
    expect(upgradedDb.objectStoreNames.contains(IDB_STORES.KNOWN_TAILS)).toBe(true);

    const survivingTail = await idbGet<{ tail: string; etops: boolean }>(
      IDB_STORES.KNOWN_TAILS,
      "N737SW"
    );
    expect(survivingTail?.etops).toBe(true);

    await initDocsStore();
    const legacyDoc = getDocumentById("doc_legacy_1");
    expect(legacyDoc).toBeDefined();
    expect(legacyDoc?.folderId).toBeNull();
    expect(legacyDoc?.pinned).toBe(false);
  });

  it("enforces the strict 2-level folder cap (ROOT -> FOLDER -> SUBFOLDER) with zero depth-3 escape hatches", async () => {
    const f1 = await createDocFolder({ name: "737NG", parentId: null });
    const f2 = await createDocFolder({ name: "Hydraulics", parentId: f1.id });
    const otherRoot = await createDocFolder({ name: "Airbus", parentId: null });

    expect(getFolderDepth(null)).toBe(0);
    expect(getFolderDepth(f1.id)).toBe(1);
    expect(getFolderDepth(f2.id)).toBe(2);
    expect(canCreateSubfolder(null)).toBe(true);
    expect(canCreateSubfolder(f1.id)).toBe(true);
    expect(canCreateSubfolder(f2.id)).toBe(false);

    // Reject creating depth-3 folder
    await expect(
      createDocFolder({ name: "System A", parentId: f2.id })
    ).rejects.toThrow(/MAXIMUM 2 FOLDER LEVELS/);

    // Reject moving a depth-1 folder that already contains subfolders into another folder
    expect(canMoveFolderToParent(f1.id, otherRoot.id).ok).toBe(false);
    await expect(moveDocFolder(f1.id, otherRoot.id)).rejects.toThrow(
      /SUBFOLDERS/
    );

    // Reject moving a folder into a depth-2 subfolder
    expect(canMoveFolderToParent(otherRoot.id, f2.id).ok).toBe(false);
    await expect(moveDocFolder(otherRoot.id, f2.id)).rejects.toThrow(
      /MAXIMUM 2 FOLDER LEVELS/
    );

    // Moving a leaf depth-1 folder (without subfolders) into another depth-1 folder is allowed (becomes depth 2)
    const movedLeaf = await moveDocFolder(otherRoot.id, f1.id);
    expect(getFolderDepth(movedLeaf.id)).toBe(2);

    // Duplicate sibling name check (case-insensitive trimmed)
    await expect(
      createDocFolder({ name: "  hydraulics ", parentId: f1.id })
    ).rejects.toThrow(/ALREADY EXISTS/);
    await expect(renameDocFolder(movedLeaf.id, "hydraulics")).rejects.toThrow(
      /ALREADY EXISTS/
    );
  });

  it("keeps Aircraft QUICK REF strictly fleet-matched regardless of folder placement while global SEARCH flattens and pinned docs sort first", async () => {
    const f1 = await createDocFolder({ name: "BOEING PACK" });
    const f2 = await createDocFolder({ name: "29 HYD", parentId: f1.id });

    const b737Nested = await saveTextCardDocument({
      title: "B737 STBY HYD PINOUT",
      ataChapter: "29 HYD",
      isGeneral: false,
      effectivity: ["737-800"],
      folderId: f2.id,
      cardBody: "CHECK STBY PUMP"
    });
    const generalNested = await saveTextCardDocument({
      title: "A1 RAMP TORQUE CHART",
      ataChapter: "GENERAL",
      isGeneral: true,
      effectivity: [],
      folderId: f2.id,
      cardBody: "STANDARD TORQUE"
    });
    await saveTextCardDocument({
      title: "A320 PTU VALVE REF",
      ataChapter: "29 HYD",
      isGeneral: false,
      effectivity: ["A320"],
      folderId: f1.id,
      cardBody: "YELLOW GREEN PTU"
    });

    // Folder path chip formatting
    expect(formatFolderPathLabel(b737Nested.folderId)).toBe(
      "BOEING PACK › 29 HYD"
    );

    // Aircraft QUICK REF for 737-800 strictly returns only 737-800 doc (excludes GENERAL and A320 even in same folder)
    const qr737 = getQuickRefDocsForFleet("737-800");
    expect(qr737.map((d) => d.id)).toEqual([b737Nested.id]);

    // Global SEARCH flattens across all folders
    const searchHits = getLibraryDocsFiltered("ALL", "PINOUT", null);
    expect(searchHits.map((d) => d.id)).toEqual([b737Nested.id]);

    // Pinning sorts pinned document above alphabetically earlier unpinned document
    await moveDocumentToFolder(b737Nested.id, f1.id);
    await moveDocumentToFolder(generalNested.id, f1.id);
    expect(
      getLibraryDocsFiltered("ALL", "", f1.id).map((d) => d.title)
    ).toEqual(["A1 RAMP TORQUE CHART", "A320 PTU VALVE REF", "B737 STBY HYD PINOUT"]);

    await toggleDocumentPinned(b737Nested.id);
    expect(
      getLibraryDocsFiltered("ALL", "", f1.id).map((d) => d.title)
    ).toEqual(["B737 STBY HYD PINOUT", "A1 RAMP TORQUE CHART", "A320 PTU VALVE REF"]);
  });

  it("DELETE FOLDER ONLY promotes child docs/subfolders intact and cleanly merges collision names without duplicates", async () => {
    // Existing root folder "HYDRAULICS" with 1 doc
    const rootHyd = await createDocFolder({ name: "HYDRAULICS", parentId: null });
    const existingHydDoc = await saveTextCardDocument({
      title: "EXISTING ROOT HYD CARD",
      ataChapter: "29 HYD",
      isGeneral: true,
      effectivity: [],
      folderId: rootHyd.id,
      cardBody: "ROOT HYD"
    });

    // Another root folder "ARCHIVE" containing a direct PDF + a depth-2 "hydraulics" subfolder (collision!) + a depth-2 "AVIONICS" subfolder (no collision)
    const archive = await createDocFolder({ name: "ARCHIVE", parentId: null });
    const subHydCollision = await createDocFolder({
      name: "hydraulics",
      parentId: archive.id
    });
    const subAvionics = await createDocFolder({
      name: "AVIONICS",
      parentId: archive.id
    });

    const directPdf = await saveBinaryDocument({
      title: "ARCHIVE DIRECT PDF",
      ataChapter: "24 ELEC",
      isGeneral: false,
      effectivity: ["737-800"],
      folderId: archive.id,
      fileName: "direct.pdf",
      mimeType: "application/pdf",
      data: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])
    });
    const subHydDoc = await saveBinaryDocument({
      title: "SUB HYD SCHEMATIC",
      ataChapter: "29 HYD",
      isGeneral: false,
      effectivity: ["737-800"],
      folderId: subHydCollision.id,
      fileName: "sub-hyd.png",
      mimeType: "image/png",
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01])
    });
    const subAvDoc = await saveTextCardDocument({
      title: "AVIONICS BUS RESET",
      ataChapter: "34 NAV",
      isGeneral: true,
      effectivity: [],
      folderId: subAvionics.id,
      cardBody: "RESET BUS"
    });

    await deleteDocFolderOnly(archive.id);

    // 1. ARCHIVE and colliding duplicate subHydCollision are gone; pre-seeded BOOKMARKS & PHONE BOOK plus 1 HYDRAULICS and 1 promoted AVIONICS remain at ROOT
    const remainingFolders = getAllDocFolders();
    expect(remainingFolders.map((f) => `${f.name}:${f.parentId ?? "ROOT"}`)).toEqual([
      "AVIONICS:ROOT",
      "BOOKMARKS:ROOT",
      "HYDRAULICS:ROOT",
      "PHONE BOOK:ROOT"
    ]);

    // 2. Direct doc moved to ROOT (null), colliding subfolder's doc merged into surviving rootHyd, non-colliding subfolder's doc kept inside promoted AVIONICS
    expect(getDocumentById(directPdf.id)?.folderId).toBeNull();
    expect(getDocumentById(existingHydDoc.id)?.folderId).toBe(rootHyd.id);
    expect(getDocumentById(subHydDoc.id)?.folderId).toBe(rootHyd.id);
    expect(getDocumentById(subAvDoc.id)?.folderId).toBe(subAvionics.id);

    // 3. Linked OPFS binaries are 100% preserved
    expect(await readLocalBinary(directPdf.opfsPath)).not.toBeNull();
    expect(await readLocalBinary(subHydDoc.opfsPath)).not.toBeNull();
  });

  it("DELETE FOLDER & DOCS removes nested subfolders, doc metadata, and linked OPFS binaries with zero orphans", async () => {
    const parent = await createDocFolder({ name: "TEMP PACK" });
    const child = await createDocFolder({ name: "NESTED DIAGRAMS", parentId: parent.id });
    const untouched = await createDocFolder({ name: "KEEP ME" });

    const docInParent = await saveBinaryDocument({
      title: "PARENT PDF",
      ataChapter: "24 ELEC",
      isGeneral: true,
      effectivity: [],
      folderId: parent.id,
      fileName: "parent.pdf",
      mimeType: "application/pdf",
      data: new Uint8Array([1, 2, 3, 4, 5])
    });
    const docInChild = await saveBinaryDocument({
      title: "CHILD IMG",
      ataChapter: "29 HYD",
      isGeneral: true,
      effectivity: [],
      folderId: child.id,
      fileName: "child.webp",
      mimeType: "image/webp",
      data: new Uint8Array([6, 7, 8, 9])
    });
    const docInUntouched = await saveBinaryDocument({
      title: "UNTOUCHED PDF",
      ataChapter: "32 GEAR",
      isGeneral: true,
      effectivity: [],
      folderId: untouched.id,
      fileName: "keep.pdf",
      mimeType: "application/pdf",
      data: new Uint8Array([10, 11, 12])
    });

    expect(await readLocalBinary(docInParent.opfsPath)).not.toBeNull();
    expect(await readLocalBinary(docInChild.opfsPath)).not.toBeNull();

    await deleteDocFolderAndDocs(parent.id);

    expect(getAllDocFolders().map((f) => f.name)).toEqual([
      "BOOKMARKS",
      "KEEP ME",
      "PHONE BOOK"
    ]);
    expect(getAllDocuments().map((d) => d.id)).toEqual([docInUntouched.id]);

    // Zero orphan OPFS blobs for purged subtree, while untouched doc binary survives
    expect(await readLocalBinary(docInParent.opfsPath)).toBeNull();
    expect(await readLocalBinary(docInChild.opfsPath)).toBeNull();
    expect(await readLocalBinary(docInUntouched.opfsPath)).not.toBeNull();

    // Verify IDB records were deleted too
    await idbPut(IDB_STORES.DOCS_META, docInUntouched);
    await initDocsStore();
    expect(getAllDocuments().map((d) => d.id)).toEqual([docInUntouched.id]);
    expect(getAllDocFolders().map((f) => f.name)).toEqual([
      "BOOKMARKS",
      "KEEP ME",
      "PHONE BOOK"
    ]);
  });
});
