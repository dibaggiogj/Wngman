import {
  ensurePhoneBookLoaded, ensurePhoneLinksPackMetaLoaded, ensureQuickLinksLoaded,
  getPhoneContacts, getPhoneLinksPackMeta, getQuickLinks, initPhoneBookStore,
  initPhoneLinksPackMetaStore, initQuickLinksStore, isPersonalPhoneOrLinkEntry,
  MAX_PHONE_CONTACTS, MAX_QUICK_LINKS, PHONE_BOOK_IDB_KEY, PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY, sanitizePhoneLinksPackMetaForRestore, sortPhoneContactsAz,
  sortQuickLinksAz, type PhoneContactRecord, type QuickLinkRecord,
  type StoredPhoneBookRecord, type StoredPhoneLinksPackMetaRecord, type StoredQuickLinksRecord
} from "@entities/docs/phone-links";
import {
  getAllDocFolders, getAllDocuments, initDocsStore, normalizeFolderKey,
  normalizeFolderName, type LocalDocFolder, type LocalDocumentMeta
} from "@entities/docs/store";
import { getLotoConfig, initLotoConfigStore, planMergedLotoConfig } from "@entities/loto-config/store";
import { getCompanyEtopsPrefs } from "@entities/profile/company-pack-prefs";
import { markDurableUnsavedChange, runWithUnsavedTrackingSuspended } from "@entities/profile/storage-health";
import {
  computeCanonicalTaskFingerprint, getAllTaskTemplates, initTasksStore,
  sanitizeTaskRecord, type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  buildStoredReleaseHistory,
  type CompanyPackLiveDeltaItem
} from "@features/backup-io/pack-changelog";
import {
  applyFirstRunCompanyPackProfilePrefill, areDocEtopsScopesEqual,
  computeCompanyPackProfilePreviewInfo, initCompanyPackPrefsStore,
  normalizePackAta, planCompanyPackRosterAndPrefs, resolveNormalizedDocEtopsScope,
  stageCompanyPackDocsAndFolders,
  type CompanyPackProfilePreviewInfo
} from "@features/backup-io/pack-company-restore";
import {
  resolveActivePackItemIdSet, validateAndBuildMasterPackPayload,
  type InspectedCompanyPackPayload, type ValidatedPackTaskEntry
} from "@features/backup-io/pack-schemas";
import { IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbRunReadwriteTransaction } from "@shared/storage/idb";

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
  readonly isUpdateInstall: boolean;
  readonly installedVersion: string | null;
  readonly liveDeltaItems: readonly CompanyPackLiveDeltaItem[];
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
  const liveDeltaItems: CompanyPackLiveDeltaItem[] = [];
  const prevMeta = getPhoneLinksPackMeta().find((m) => m.packId === packId);
  const isUpdateInstall = Boolean(
    prevMeta ||
      getCompanyEtopsPrefs().activePackId === packId ||
      allFolders.some((f) => f.packId === packId) ||
      allDocs.some((d) => d.packId === packId) ||
      allTasks.some((t) => t.packId === packId) ||
      allPhones.some((p) => p.packId === packId) ||
      allLinks.some((l) => l.packId === packId)
  );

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
      liveDeltaItems.push({ change: "retired", section: "documents", label: f.name, detail: "FOLDER" });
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
      if (prev.name !== cleanName || prev.parentId !== localParentId) {
        updatedCount += 1;
        liveDeltaItems.push({ change: "updated", section: "documents", label: cleanName, detail: "FOLDER" });
      }
      const rec: LocalDocFolder = {
        ...prev, name: cleanName, parentId: localParentId, packId, packItemId: imp.packItemId, updatedAt: nowMs
      };
      activePackFolders.push(rec);
      folderRemap.set(imp.id, rec.id);
      folderRemap.set(imp.packItemId, rec.id);
      return;
    }
    newCount += 1;
    liveDeltaItems.push({ change: "added", section: "documents", label: cleanName, detail: "FOLDER" });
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
      liveDeltaItems.push({
        change: "retired",
        section: "documents",
        label: d.title,
        detail: `${d.kind.toUpperCase()} • ${d.ataChapter}`,
        ...(!d.isGeneral && d.effectivity.length > 0 ? { fleets: d.effectivity } : {})
      });
    }
  }
  const activeIncDocs = manifest.documents.filter((d) => activeDocSet.has(d.packItemId));
  for (const d of activeIncDocs) {
    const eff = d.meta.isGeneral
      ? []
      : Array.from(new Set(d.meta.effectivity.map((x) => normalizeFleetCode(x)).filter(Boolean)));
    const isGen = Boolean(d.meta.isGeneral) || eff.length === 0;
    const cleanTitle = d.meta.title.trim().toUpperCase().slice(0, 80) || "DOCUMENT";
    const cleanAta = normalizePackAta(d.meta.ataChapter);
    const docDetail = `${d.meta.kind.toUpperCase()} • ${cleanAta}${isGen ? "" : ` • ${eff.join(", ")}`}`;
    const ex = prevPackDocs.get(d.packItemId);
    if (!ex) {
      newCount += 1;
      liveDeltaItems.push({
        change: "added",
        section: "documents",
        label: cleanTitle,
        detail: docDetail,
        ...(eff.length > 0 ? { fleets: eff } : {})
      });
      continue;
    }
    const incScope = resolveNormalizedDocEtopsScope(isGen, d.meta.etopsScope);
    const mappedFid = d.meta.folderId ? (folderRemap.get(d.meta.folderId) ?? null) : null;
    if (
      ex.sha256 !== d.sha256 ||
      ex.title !== cleanTitle ||
      ex.ataChapter !== cleanAta ||
      ex.isGeneral !== isGen ||
      JSON.stringify(ex.effectivity) !== JSON.stringify(eff) ||
      !areDocEtopsScopesEqual(ex.etopsScope, incScope) ||
      (ex.folderId ?? null) !== mappedFid ||
      Boolean(ex.pinned) !== Boolean(d.meta.pinned)
    ) {
      updatedCount += 1;
      liveDeltaItems.push({
        change: "updated",
        section: "documents",
        label: cleanTitle,
        detail: docDetail,
        ...(eff.length > 0 ? { fleets: eff } : {})
      });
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
      liveDeltaItems.push({
        change: "retired",
        section: "tasks",
        label: t.title,
        detail: `TASK • ${t.ataChapter}`,
        ...(!t.allFleets && t.effectivity.length > 0 ? { fleets: t.effectivity } : {})
      });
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
    const taskFleets = built.allFleets ? undefined : built.effectivity;
    const taskDetail = `TASK • ${built.ataChapter}${taskFleets?.length ? ` • ${taskFleets.join(", ")}` : ""}`;
    if (!prev) {
      newCount += 1;
      liveDeltaItems.push({
        change: "added",
        section: "tasks",
        label: built.title,
        detail: taskDetail,
        ...(taskFleets?.length ? { fleets: taskFleets } : {})
      });
      nextTasks.push(built);
      continue;
    }
    const sameFp = computeCanonicalTaskFingerprint(prev) === computeCanonicalTaskFingerprint(built);
    if (!sameFp) {
      updatedCount += 1;
      liveDeltaItems.push({
        change: "updated",
        section: "tasks",
        label: built.title,
        detail: taskDetail,
        ...(taskFleets?.length ? { fleets: taskFleets } : {})
      });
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
    kindTag: string,
    labelRec: (a: TRec) => string,
    labelInc: (b: TInc) => string,
    coreDiffer: (a: TRec, b: TInc) => boolean,
    toCore: (b: TInc) => Record<string, string>
  ): { readonly activeCount: number; readonly merged: TRec[] } => {
    const untouched = all.filter((x) => x.packId !== packId);
    const prevMap = new Map<string, TRec>();
    for (const x of all) {
      if (x.packId !== packId) continue;
      if (x.packItemId && activeSet.has(x.packItemId)) prevMap.set(x.packItemId, x);
      else {
        retiredCount += 1;
        liveDeltaItems.push({
          change: "retired",
          section: "phone_links",
          label: labelRec(x),
          detail: `${kindTag} • ${(x.stations ?? ["ALL"]).join(", ")}`,
          ...(x.stations?.length ? { stations: x.stations } : {})
        });
      }
    }
    const activeInc = incList.filter((x) => activeSet.has(x.packItemId));
    const built: TRec[] = [];
    for (const inc of activeInc) {
      const prev = prevMap.get(inc.packItemId);
      const det = `${kindTag} • ${inc.category} • ${inc.stations.join(", ")}`;
      if (!prev) {
        newCount += 1;
        liveDeltaItems.push({
          change: "added",
          section: "phone_links",
          label: labelInc(inc),
          detail: det,
          stations: inc.stations
        });
      } else if (
        coreDiffer(prev, inc) ||
        prev.description !== inc.description ||
        (prev.category ?? "") !== inc.category ||
        JSON.stringify(prev.stations ?? []) !== JSON.stringify(inc.stations)
      ) {
        updatedCount += 1;
        liveDeltaItems.push({
          change: "updated",
          section: "phone_links",
          label: labelInc(inc),
          detail: det,
          stations: inc.stations
        });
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
    allPhones, manifest.phoneBook, activePhoneSet, MAX_PHONE_CONTACTS, "phn", "PHONE",
    (a) => a.name, (b) => b.name,
    (a, b) => a.name !== b.name || a.number !== b.number,
    (b) => ({ name: b.name, number: b.number })
  );
  const linksMerged = mergePackDir<QuickLinkRecord, (typeof manifest.links)[number]>(
    allLinks, manifest.links, activeLinkSet, MAX_QUICK_LINKS, "lnk", "LINK",
    (a) => a.title, (b) => b.title,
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
    profilePreview: computeCompanyPackProfilePreviewInfo(payload),
    isUpdateInstall,
    installedVersion: prevMeta?.version ?? null,
    liveDeltaItems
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
    const staged = await stageCompanyPackDocsAndFolders(payload, plan, nowMs);

    const prevPackMeta = getPhoneLinksPackMeta().find((m) => m.packId === manifest.packId);
    const releaseHistory = buildStoredReleaseHistory({
      changelog: payload.changelog ?? [],
      version: manifest.version,
      compiledAt: manifest.compiledAt,
      counts: {
        added: plan.diff.newCount,
        updated: plan.diff.updatedCount,
        retired: plan.diff.retiredCount
      },
      existingHistory: prevPackMeta?.releaseHistory
    });
    const nextPackMeta = sanitizePhoneLinksPackMetaForRestore([
      ...getPhoneLinksPackMeta().filter((m) => m.packId !== manifest.packId),
      {
        packId: manifest.packId,
        packName: manifest.packName,
        categories: manifest.categories,
        version: manifest.version,
        releaseHistory,
        updatedAt: nowMs
      }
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
          for (const f of staged.nextFolders) fldStore.put(f);
          const docStore = tx.objectStore(IDB_STORES.DOCS_META);
          docStore.clear();
          for (const d of staged.nextDocs) docStore.put(d);
        }
      );
    } catch (txErr: unknown) {
      await staged.rollbackOpfs();
      throw txErr;
    }

    await staged.cleanupOrphanOpfs();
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
