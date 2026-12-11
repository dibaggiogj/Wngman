import {
  ensurePhoneBookLoaded,
  ensurePhoneLinksPackMetaLoaded,
  ensureQuickLinksLoaded,
  getPhoneContacts,
  getPhoneLinksPackMeta,
  getQuickLinks,
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore,
  isPersonalPhoneOrLinkEntry,
  MAX_PHONE_CONTACTS,
  MAX_QUICK_LINKS,
  PHONE_BOOK_IDB_KEY,
  PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  sanitizePhoneLinksPackMetaForRestore,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactRecord,
  type QuickLinkRecord,
  type StoredPhoneBookRecord,
  type StoredPhoneLinksPackMetaRecord,
  type StoredQuickLinksRecord
} from "@entities/docs/phone-links";
import {
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  normalizeFolderKey,
  normalizeFolderName,
  normalizeQuickRefCardBody,
  type LocalDocFolder,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  getLotoConfig,
  initLotoConfigStore,
  planMergedLotoConfig
} from "@entities/loto-config/store";
import {
  markDurableUnsavedChange,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  computeCanonicalTaskFingerprint,
  getAllTaskTemplates,
  initTasksStore,
  sanitizeTaskRecord,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { resolveBackupDocExtAndMime } from "@features/backup-io/backup-restore-engine";
import {
  applyFirstRunCompanyPackProfilePrefill,
  areDocEtopsScopesEqual,
  computeCompanyPackProfilePreviewInfo,
  initCompanyPackPrefsStore,
  planCompanyPackRosterAndPrefs,
  resolveNormalizedDocEtopsScope,
  type CompanyPackProfilePreviewInfo
} from "@features/backup-io/pack-company-restore";
import {
  resolveActivePackItemIdSet,
  validateAndBuildMasterPackPayload,
  type InspectedCompanyPackPayload,
  type ValidatedPackTaskEntry
} from "@features/backup-io/pack-schemas";
import { ATA_CHAPTERS, IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbRunReadwriteTransaction } from "@shared/storage/idb";
import { deleteLocalBinary, readLocalBinary, writeLocalBinary } from "@shared/storage/opfs";

export { validateAndBuildMasterPackPayload, type InspectedCompanyPackPayload };

export type CompanyPackTaskConflictResolution = "keep_mine" | "replace_with_pack";

export interface CompanyPackDiffPreview {
  readonly packId: string;
  readonly packName: string;
  readonly version: string;
  readonly newCount: number;
  readonly updatedCount: number;
  readonly retiredCount: number;
  readonly personalUntouchedCount: number;
  readonly activeDocsCount: number;
  readonly activeTasksCount: number;
  readonly activePhonesCount: number;
  readonly activeLinksCount: number;
  readonly modifiedTaskTitles: readonly string[];
  readonly profilePreview: CompanyPackProfilePreviewInfo;
}

export interface CompanyPackInstallResult {
  readonly cancelled: boolean;
  readonly packId: string;
  readonly packName: string;
  readonly version: string;
  readonly newCount: number;
  readonly updatedCount: number;
  readonly retiredCount: number;
  readonly personalUntouchedCount: number;
  readonly docsImported: number;
  readonly tasksImported: number;
}

function normalizeAta(raw: string): string {
  const upper = raw.trim().toUpperCase();
  return ATA_CHAPTERS.includes(upper) ? upper : upper.slice(0, 36) || "GENERAL";
}

function toPackTaskRecord(
  entry: ValidatedPackTaskEntry,
  packId: string,
  existingId: string | undefined,
  nowMs: number
): TaskTemplateRecord {
  const base =
    sanitizeTaskRecord({
      ...(existingId ? { id: existingId } : {}),
      title: entry.title || "TASK",
      ataChapter: entry.ata,
      allFleets: entry.allFleets,
      effectivity: entry.fleets,
      ...(entry.etopsScope ? { etopsScope: entry.etopsScope } : {}),
      ...(entry.etopsSignificantOverride
        ? { etopsSignificantOverride: entry.etopsSignificantOverride }
        : {}),
      lotoSteps: entry.lotoSteps as unknown as TaskTemplateRecord["lotoSteps"],
      cowlSteps: entry.cowlSteps as unknown as TaskTemplateRecord["cowlSteps"],
      noteSteps: entry.noteSteps as unknown as TaskTemplateRecord["noteSteps"],
      packId,
      packItemId: entry.packItemId,
      updatedAt: nowMs
    })!;
  return { ...base, packBaselineFingerprint: computeCanonicalTaskFingerprint(base) };
}

function isTaskEditedLocally(existing: TaskTemplateRecord): boolean {
  return Boolean(
    existing.packBaselineFingerprint &&
      computeCanonicalTaskFingerprint(existing) !== existing.packBaselineFingerprint
  );
}

async function buildPackPlan(
  payload: InspectedCompanyPackPayload,
  taskChoice: CompanyPackTaskConflictResolution,
  nowMs: number
) {
  await Promise.all([
    ensurePhoneBookLoaded(),
    ensureQuickLinksLoaded(),
    ensurePhoneLinksPackMetaLoaded()
  ]);
  const { manifest } = payload;
  const packId = manifest.packId;
  const activeFolderSet = resolveActivePackItemIdSet(manifest.activeFolderIds, manifest.folders);
  const activeDocSet = resolveActivePackItemIdSet(manifest.activeDocIds, manifest.documents);
  const activeTaskSet = resolveActivePackItemIdSet(manifest.activeTaskIds, manifest.tasks);
  const activePhoneSet = resolveActivePackItemIdSet(manifest.activePhoneIds, manifest.phoneBook);
  const activeLinkSet = resolveActivePackItemIdSet(manifest.activeLinkIds, manifest.links);

  const allFolders = getAllDocFolders();
  const allDocs = getAllDocuments();
  const allTasks = getAllTaskTemplates();
  const allPhones = getPhoneContacts();
  const allLinks = getQuickLinks();

  const personalUntouchedCount =
    allFolders.filter((f) => !f.packId).length +
    allDocs.filter((d) => !d.packId).length +
    allTasks.filter((t) => !t.packId).length +
    allPhones.filter((p) => isPersonalPhoneOrLinkEntry(p)).length +
    allLinks.filter((l) => isPersonalPhoneOrLinkEntry(l)).length;

  let newCount = 0;
  let updatedCount = 0;
  let retiredCount = 0;
  const modifiedTaskTitles: string[] = [];

  // 1. Folders
  const untouchedFolders = allFolders.filter((f) => f.packId !== packId);
  const prevPackFolders = new Map<string, LocalDocFolder>();
  const retiredPackFolders: LocalDocFolder[] = [];
  for (const f of allFolders) {
    if (f.packId !== packId) continue;
    if (f.packItemId && activeFolderSet.has(f.packItemId)) prevPackFolders.set(f.packItemId, f);
    else {
      retiredCount += 1;
      retiredPackFolders.push(f);
    }
  }
  const activeIncFolders = manifest.folders.filter((f) => activeFolderSet.has(f.packItemId));
  const incById = new Map(activeIncFolders.map((f) => [f.id, f]));
  const incByItem = new Map(activeIncFolders.map((f) => [f.packItemId, f]));
  const resolveParent = (pid: string | null | undefined) => {
    if (!pid) return null;
    const p = incById.get(pid) ?? incByItem.get(pid);
    return p && !p.parentId ? p : null;
  };
  const folderRemap = new Map<string, string>();
  const activePackFolders: LocalDocFolder[] = [];
  const planFolder = (imp: (typeof activeIncFolders)[number], localParentId: string | null) => {
    const cleanName = normalizeFolderName(imp.name);
    if (!cleanName) return;
    const prev = prevPackFolders.get(imp.packItemId);
    if (prev) {
      if (prev.name !== cleanName || prev.parentId !== localParentId) updatedCount += 1;
      const rec: LocalDocFolder = {
        ...prev,
        name: cleanName,
        parentId: localParentId,
        packId,
        packItemId: imp.packItemId,
        updatedAt: nowMs
      };
      activePackFolders.push(rec);
      folderRemap.set(imp.id, rec.id);
      folderRemap.set(imp.packItemId, rec.id);
      return;
    }
    newCount += 1;
    const sibling = [...untouchedFolders, ...activePackFolders].find(
      (f) => f.parentId === localParentId && normalizeFolderKey(f.name) === normalizeFolderKey(cleanName)
    );
    if (sibling) {
      folderRemap.set(imp.id, sibling.id);
      folderRemap.set(imp.packItemId, sibling.id);
      return;
    }
    const created: LocalDocFolder = {
      id: makeId("fld"),
      name: cleanName,
      parentId: localParentId,
      packId,
      packItemId: imp.packItemId,
      createdAt: nowMs,
      updatedAt: nowMs
    };
    activePackFolders.push(created);
    folderRemap.set(imp.id, created.id);
    folderRemap.set(imp.packItemId, created.id);
  };
  for (const imp of activeIncFolders.filter((f) => !resolveParent(f.parentId))) planFolder(imp, null);
  for (const imp of activeIncFolders.filter((f) => Boolean(resolveParent(f.parentId)))) {
    const p = resolveParent(imp.parentId)!;
    planFolder(imp, folderRemap.get(p.packItemId) ?? folderRemap.get(p.id) ?? null);
  }

  // 2. Documents diff
  const untouchedDocs = allDocs.filter((d) => d.packId !== packId);
  const prevPackDocs = new Map<string, LocalDocumentMeta>();
  const retiredPackDocs: LocalDocumentMeta[] = [];
  for (const d of allDocs) {
    if (d.packId !== packId) continue;
    if (d.packItemId && activeDocSet.has(d.packItemId)) prevPackDocs.set(d.packItemId, d);
    else {
      retiredCount += 1;
      retiredPackDocs.push(d);
    }
  }
  const activeIncDocs = manifest.documents.filter((d) => activeDocSet.has(d.packItemId));
  for (const d of activeIncDocs) {
    const ex = prevPackDocs.get(d.packItemId);
    if (!ex) {
      newCount += 1;
      continue;
    }
    const eff = d.meta.isGeneral
      ? []
      : Array.from(new Set(d.meta.effectivity.map((x) => normalizeFleetCode(x)).filter(Boolean)));
    const isGen = Boolean(d.meta.isGeneral) || eff.length === 0;
    const incScope = resolveNormalizedDocEtopsScope(isGen, d.meta.etopsScope);
    const mappedFid = d.meta.folderId ? (folderRemap.get(d.meta.folderId) ?? null) : null;
    if (
      ex.sha256 !== d.sha256 ||
      ex.title !== (d.meta.title.trim().toUpperCase().slice(0, 80) || "DOCUMENT") ||
      ex.ataChapter !== normalizeAta(d.meta.ataChapter) ||
      ex.isGeneral !== isGen ||
      JSON.stringify(ex.effectivity) !== JSON.stringify(eff) ||
      !areDocEtopsScopesEqual(ex.etopsScope, incScope) ||
      (ex.folderId ?? null) !== mappedFid ||
      Boolean(ex.pinned) !== Boolean(d.meta.pinned)
    ) {
      updatedCount += 1;
    }
  }

  // 3. Tasks
  const nextTasks: TaskTemplateRecord[] = allTasks.filter((t) => t.packId !== packId);
  const prevPackTasks = new Map<string, TaskTemplateRecord>();
  for (const t of allTasks) {
    if (t.packId !== packId) continue;
    if (t.packItemId && activeTaskSet.has(t.packItemId)) {
      prevPackTasks.set(t.packItemId, t);
    } else {
      retiredCount += 1;
      if (isTaskEditedLocally(t)) {
        modifiedTaskTitles.push(t.title);
        if (taskChoice === "keep_mine") {
          const { packId: _a, packItemId: _b, packBaselineFingerprint: _c, ...copy } = t;
          nextTasks.push({ ...copy, updatedAt: nowMs });
        }
      }
    }
  }
  const activeIncTasks = manifest.tasks.filter((t) => activeTaskSet.has(t.packItemId));
  for (const incTask of activeIncTasks) {
    const prev = prevPackTasks.get(incTask.packItemId);
    const built = toPackTaskRecord(incTask, packId, prev?.id, nowMs);
    if (!prev) {
      newCount += 1;
      nextTasks.push(built);
      continue;
    }
    const sameFp = computeCanonicalTaskFingerprint(prev) === computeCanonicalTaskFingerprint(built);
    if (!sameFp) {
      updatedCount += 1;
      const edited = prev.packBaselineFingerprint ? isTaskEditedLocally(prev) : true;
      if (edited) {
        modifiedTaskTitles.push(prev.title);
        if (taskChoice === "keep_mine") {
          nextTasks.push(prev);
          continue;
        }
      }
    }
    nextTasks.push(built);
  }

  // 4. Phone & Links
  const mergePackDir = <
    TRec extends {
      readonly id: string;
      readonly description: string;
      readonly category?: string;
      readonly stations?: readonly string[];
      readonly packId?: string;
      readonly packItemId?: string;
      readonly createdAt: number;
    },
    TInc extends {
      readonly packItemId: string;
      readonly description: string;
      readonly category: string;
      readonly stations: readonly string[];
    }
  >(
    all: readonly TRec[],
    incList: readonly TInc[],
    activeSet: ReadonlySet<string>,
    maxCap: number,
    idPrefix: string,
    coreDiffer: (a: TRec, b: TInc) => boolean,
    toCore: (b: TInc) => Record<string, string>
  ): { readonly activeCount: number; readonly merged: TRec[] } => {
    const untouched = all.filter((x) => x.packId !== packId);
    const prevMap = new Map<string, TRec>();
    for (const x of all) {
      if (x.packId !== packId) continue;
      if (x.packItemId && activeSet.has(x.packItemId)) prevMap.set(x.packItemId, x);
      else retiredCount += 1;
    }
    const activeInc = incList.filter((x) => activeSet.has(x.packItemId));
    const built: TRec[] = [];
    for (const inc of activeInc) {
      const prev = prevMap.get(inc.packItemId);
      if (!prev) newCount += 1;
      else if (
        coreDiffer(prev, inc) ||
        prev.description !== inc.description ||
        (prev.category ?? "") !== inc.category ||
        JSON.stringify(prev.stations ?? []) !== JSON.stringify(inc.stations)
      ) {
        updatedCount += 1;
      }
      if (untouched.length + built.length < maxCap) {
        built.push({
          id: prev?.id ?? makeId(idPrefix),
          ...toCore(inc),
          description: inc.description,
          category: inc.category,
          stations: [...inc.stations],
          packId,
          packItemId: inc.packItemId,
          createdAt: prev?.createdAt ?? nowMs,
          updatedAt: nowMs
        } as unknown as TRec);
      }
    }
    return { activeCount: activeInc.length, merged: [...untouched, ...built] };
  };

  const phoneMerged = mergePackDir<PhoneContactRecord, (typeof manifest.phoneBook)[number]>(
    allPhones,
    manifest.phoneBook,
    activePhoneSet,
    MAX_PHONE_CONTACTS,
    "phn",
    (a, b) => a.name !== b.name || a.number !== b.number,
    (b) => ({ name: b.name, number: b.number })
  );
  const linksMerged = mergePackDir<QuickLinkRecord, (typeof manifest.links)[number]>(
    allLinks,
    manifest.links,
    activeLinkSet,
    MAX_QUICK_LINKS,
    "lnk",
    (a, b) => a.title !== b.title || a.url !== b.url,
    (b) => ({ title: b.title, url: b.url })
  );

  const diff: CompanyPackDiffPreview = {
    packId,
    packName: manifest.packName,
    version: manifest.version,
    newCount,
    updatedCount,
    retiredCount,
    personalUntouchedCount,
    activeDocsCount: activeIncDocs.length,
    activeTasksCount: activeIncTasks.length,
    activePhonesCount: phoneMerged.activeCount,
    activeLinksCount: linksMerged.activeCount,
    modifiedTaskTitles: Array.from(new Set(modifiedTaskTitles)),
    profilePreview: computeCompanyPackProfilePreviewInfo(payload)
  };

  return {
    diff,
    untouchedFolders,
    activePackFolders,
    retiredPackFolders,
    folderRemap,
    untouchedDocs,
    prevPackDocs,
    retiredPackDocs,
    activeIncDocs,
    nextTasks,
    nextPhoneBook: sortPhoneContactsAz(phoneMerged.merged),
    nextQuickLinks: sortQuickLinksAz(linksMerged.merged)
  };
}

export async function computeCompanyPackDiffPreview(
  payload: InspectedCompanyPackPayload
): Promise<CompanyPackDiffPreview> {
  return (await buildPackPlan(payload, "keep_mine", Date.now())).diff;
}

export async function applyCompanyPackRestore(
  payload: InspectedCompanyPackPayload,
  options?: {
    readonly resolveCompanyPackTaskConflict?: (
      conflictingTitles: readonly string[]
    ) => Promise<CompanyPackTaskConflictResolution | "cancel">;
  }
): Promise<CompanyPackInstallResult> {
  const nowMs = Date.now();
  let plan = await buildPackPlan(payload, "keep_mine", nowMs);
  const { manifest } = payload;

  if (plan.diff.modifiedTaskTitles.length > 0 && options?.resolveCompanyPackTaskConflict) {
    const choice = await options.resolveCompanyPackTaskConflict(plan.diff.modifiedTaskTitles);
    if (choice === "cancel") {
      return {
        cancelled: true,
        packId: manifest.packId,
        packName: manifest.packName,
        version: manifest.version,
        newCount: 0,
        updatedCount: 0,
        retiredCount: 0,
        personalUntouchedCount: plan.diff.personalUntouchedCount,
        docsImported: 0,
        tasksImported: 0
      };
    }
    if (choice !== "keep_mine") {
      plan = await buildPackPlan(payload, choice, nowMs);
    }
  }

  await runWithUnsavedTrackingSuspended(async () => {
    const activePackDocs: LocalDocumentMeta[] = [];
    const stagedNewOpfs: string[] = [];
    const overwrittenOpfs: { readonly path: string; readonly prevBytes: ArrayBuffer }[] = [];
    const opfsToCleanup = new Set<string>();
    const rollbackOpfs = async (): Promise<void> => {
      for (const p of stagedNewOpfs) await deleteLocalBinary(p).catch(() => {});
      for (const b of overwrittenOpfs) await writeLocalBinary(b.path, b.prevBytes).catch(() => {});
    };

    try {
      for (let i = 0; i < plan.activeIncDocs.length; i++) {
        const entry = plan.activeIncDocs[i]!;
        const prev = plan.prevPackDocs.get(entry.packItemId);
        const docId = prev?.id ?? makeId("doc");
        const createdAt = prev?.createdAt ?? nowMs + i;
        const mappedFolderId = entry.meta.folderId
          ? (plan.folderRemap.get(entry.meta.folderId) ?? null)
          : null;
        const cleanTitle = entry.meta.title.trim().toUpperCase().slice(0, 80) || "DOCUMENT";
        const cleanAta = normalizeAta(entry.meta.ataChapter);
        const eff = Array.from(
          new Set(entry.meta.effectivity.map((f) => normalizeFleetCode(f)).filter(Boolean))
        );
        const isGeneral = Boolean(entry.meta.isGeneral) || eff.length === 0;
        const docScope = resolveNormalizedDocEtopsScope(isGeneral, entry.meta.etopsScope);
        const cleanNotes = String(entry.meta.notes ?? "").trim().toUpperCase().slice(0, 2_000);

        const baseDoc = {
          id: docId,
          title: cleanTitle,
          ataChapter: cleanAta,
          isGeneral,
          effectivity: isGeneral ? [] : eff,
          ...(docScope ? { etopsScope: docScope } : {}),
          folderId: mappedFolderId,
          pinned: Boolean(entry.meta.pinned),
          packId: manifest.packId,
          packItemId: entry.packItemId,
          notes: cleanNotes,
          sha256: entry.sha256,
          createdAt,
          updatedAt: nowMs
        };

        if (entry.meta.kind === "card") {
          const cardBody = normalizeQuickRefCardBody(entry.meta.cardBody, 20_000);
          if (prev?.opfsPath) opfsToCleanup.add(prev.opfsPath);
          activePackDocs.push({
            ...baseDoc,
            kind: "card",
            cardBody,
            fileName: "",
            mimeType: "text/plain",
            fileSize: cardBody.length,
            opfsPath: ""
          });
          continue;
        }

        const bytes = payload.binaryByEntryPath[entry.zipEntryPath];
        if (!bytes) throw new Error(`MISSING BINARY FOR "${entry.meta.title}"`);
        const { kind, ext, mimeType } = resolveBackupDocExtAndMime(
          entry.meta.kind,
          entry.meta.fileName || `${docId}.pdf`,
          entry.meta.mimeType
        );
        const opfsPath = `wngman/docs/${docId}.${ext}`;
        if (!prev || prev.sha256 !== entry.sha256 || prev.opfsPath !== opfsPath) {
          const prevDisk = await readLocalBinary(opfsPath);
          if (prevDisk) overwrittenOpfs.push({ path: opfsPath, prevBytes: prevDisk });
          else stagedNewOpfs.push(opfsPath);
          await writeLocalBinary(opfsPath, bytes);
          if (prev?.opfsPath && prev.opfsPath !== opfsPath) opfsToCleanup.add(prev.opfsPath);
        }
        const lastPage =
          kind === "pdf" &&
          prev?.kind === "pdf" &&
          prev.sha256 === entry.sha256 &&
          typeof prev.lastPage === "number" &&
          prev.lastPage >= 1
            ? prev.lastPage
            : undefined;
        activePackDocs.push({
          ...baseDoc,
          kind,
          ...(lastPage !== undefined ? { lastPage } : {}),
          cardBody: "",
          fileName: (entry.meta.fileName || `${cleanTitle}.${ext}`).slice(0, 120),
          mimeType,
          fileSize: bytes.byteLength,
          opfsPath
        });
      }
    } catch (err: unknown) {
      await rollbackOpfs();
      throw err;
    }

    for (const r of plan.retiredPackDocs) if (r.opfsPath) opfsToCleanup.add(r.opfsPath);
    const nextDocs = [...plan.untouchedDocs, ...activePackDocs];
    const survivingOpfs = new Set(nextDocs.map((d) => d.opfsPath).filter(Boolean));

    const usedFolders = new Set(nextDocs.map((d) => d.folderId).filter(Boolean));
    const keptRetired: LocalDocFolder[] = [];
    for (const sub of plan.retiredPackFolders.filter((f) => f.parentId !== null)) {
      if (usedFolders.has(sub.id)) {
        keptRetired.push({ id: sub.id, name: sub.name, parentId: sub.parentId, createdAt: sub.createdAt, updatedAt: nowMs });
      }
    }
    const subParents = new Set(
      [...plan.untouchedFolders, ...plan.activePackFolders, ...keptRetired]
        .map((f) => f.parentId)
        .filter(Boolean)
    );
    for (const root of plan.retiredPackFolders.filter((f) => f.parentId === null)) {
      if (usedFolders.has(root.id) || subParents.has(root.id)) {
        keptRetired.push({ id: root.id, name: root.name, parentId: null, createdAt: root.createdAt, updatedAt: nowMs });
      }
    }
    const nextFolders = [...plan.untouchedFolders, ...plan.activePackFolders, ...keptRetired];

    const nextPackMeta = sanitizePhoneLinksPackMetaForRestore([
      ...getPhoneLinksPackMeta().filter((m) => m.packId !== manifest.packId),
      { packId: manifest.packId, packName: manifest.packName, categories: manifest.categories, updatedAt: nowMs }
    ]);
    const companyPlanned = planCompanyPackRosterAndPrefs(payload, nowMs);
    const nextLotoConfig = planMergedLotoConfig(
      getLotoConfig(),
      {
        cbDisplayFormat: manifest.lotoConfig.cbFormatMode,
        lotoTypes: manifest.lotoConfig.customTypes,
        customFields: manifest.lotoConfig.customFields,
        doorDefinitions: manifest.lotoConfig.customDoors
      },
      nowMs
    );

    try {
      await idbRunReadwriteTransaction(
        [
          IDB_STORES.PROFILE_PREFS,
          IDB_STORES.LOTO_CONFIG,
          IDB_STORES.TASK_TEMPLATES,
          IDB_STORES.DOC_FOLDERS,
          IDB_STORES.DOCS_META
        ],
        (tx) => {
          const profStore = tx.objectStore(IDB_STORES.PROFILE_PREFS);
          profStore.put({ key: PHONE_BOOK_IDB_KEY, items: plan.nextPhoneBook, updatedAt: nowMs } satisfies StoredPhoneBookRecord);
          profStore.put({ key: QUICK_LINKS_IDB_KEY, items: plan.nextQuickLinks, updatedAt: nowMs } satisfies StoredQuickLinksRecord);
          profStore.put({ key: PHONE_LINKS_PACK_META_IDB_KEY, packs: nextPackMeta, updatedAt: nowMs } satisfies StoredPhoneLinksPackMetaRecord);
          profStore.put(companyPlanned.rosterRecord);
          profStore.put(companyPlanned.prefsRecord);
          tx.objectStore(IDB_STORES.LOTO_CONFIG).put(nextLotoConfig);
          const taskStore = tx.objectStore(IDB_STORES.TASK_TEMPLATES);
          taskStore.clear();
          for (const t of plan.nextTasks) taskStore.put(t);
          const fldStore = tx.objectStore(IDB_STORES.DOC_FOLDERS);
          fldStore.clear();
          for (const f of nextFolders) fldStore.put(f);
          const docStore = tx.objectStore(IDB_STORES.DOCS_META);
          docStore.clear();
          for (const d of nextDocs) docStore.put(d);
        }
      );
    } catch (txErr: unknown) {
      await rollbackOpfs();
      throw txErr;
    }

    for (const oldPath of opfsToCleanup) {
      if (!survivingOpfs.has(oldPath)) await deleteLocalBinary(oldPath).catch(() => {});
    }
    await Promise.all([
      initCompanyPackPrefsStore(),
      initLotoConfigStore(),
      initTasksStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore(),
      initDocsStore()
    ]);
    await applyFirstRunCompanyPackProfilePrefill(manifest);
    emitAppEvent("library_changed", { scope: "all" });
    broadcastTabStoreMutation("all");
  });

  await markDurableUnsavedChange(1);
  return {
    cancelled: false,
    packId: manifest.packId,
    packName: manifest.packName,
    version: manifest.version,
    newCount: plan.diff.newCount,
    updatedCount: plan.diff.updatedCount,
    retiredCount: plan.diff.retiredCount,
    personalUntouchedCount: plan.diff.personalUntouchedCount,
    docsImported: plan.diff.activeDocsCount,
    tasksImported: plan.diff.activeTasksCount
  };
}
