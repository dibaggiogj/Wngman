import {
  ensurePhoneBookLoaded,
  ensurePhoneLinksPackMetaLoaded,
  ensureQuickLinksLoaded,
  getPhoneContacts,
  getPhoneLinksPackMeta,
  getQuickLinks,
  isPersonalPhoneOrLinkEntry,
  MAX_PHONE_CONTACTS,
  MAX_QUICK_LINKS,
  sanitizePhoneLinksPackMetaForRestore,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactRecord,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import { getRawCompanyDocPackPinned } from "@entities/docs/local-doc-prefs";
import {
  getAllDocFolders,
  getAllDocuments,
  normalizeFolderKey,
  normalizeFolderName,
  type LocalDocFolder
} from "@entities/docs/store";
import { getLotoConfig } from "@entities/loto-config/store";
import { getCompanyEtopsPrefs } from "@entities/profile/company-pack-prefs";
import {
  markDurableUnsavedChange,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getAllTaskTemplates,
  sanitizeTaskRecord,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  computeCanonicalWeatherAlertFingerprint,
  formatWeatherAlertTriggerSummary,
  toCompanyWeatherAlertRule
} from "@entities/weather-alerts/schema";
import {
  ensureCompanyWeatherAlertsLoaded,
  getCompanyWeatherAlerts,
  type CompanyWeatherAlertRule
} from "@entities/weather-alerts/store";
import {
  buildStoredReleaseHistory,
  type CompanyPackLiveDeltaItem
} from "@features/backup-io/pack-changelog";
import {
  applyFirstRunCompanyPackProfilePrefill,
  areDocEtopsScopesEqual,
  commitCompanyPackStoresTx,
  computeCanonicalTaskFingerprint,
  computeCompanyPackProfilePreviewInfo,
  normalizePackAta,
  planCompanyPackLotoConfig,
  planCompanyPackRosterAndPrefs,
  reloadCompanyPackStoresAndBroadcast,
  resolveNormalizedDocEtopsScope,
  stageCompanyPackDocsAndFolders,
  type CompanyPackProfilePreviewInfo
} from "@features/backup-io/pack-company-restore";
import {
  resolveActivePackItemIdSet,
  validateAndBuildMasterPackPayload,
  type InspectedCompanyPackPayload,
  type ValidatedPackTaskEntry
} from "@features/backup-io/pack-schemas";
import { normalizeFleetCode } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";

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
  readonly activeWeatherAlertsCount: number;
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
  const base = sanitizeTaskRecord({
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
    ensurePhoneLinksPackMetaLoaded(),
    ensureCompanyWeatherAlertsLoaded()
  ]);
  const { manifest } = payload;
  const packId = manifest.packId;
  const activeFolderSet = resolveActivePackItemIdSet(manifest.activeFolderIds, manifest.folders);
  const activeDocSet = resolveActivePackItemIdSet(manifest.activeDocIds, manifest.documents);
  const activeTaskSet = resolveActivePackItemIdSet(manifest.activeTaskIds, manifest.tasks);
  const activePhoneSet = resolveActivePackItemIdSet(manifest.activePhoneIds, manifest.phoneBook);
  const activeLinkSet = resolveActivePackItemIdSet(manifest.activeLinkIds, manifest.links);
  const activeWeatherAlertSet = resolveActivePackItemIdSet(
    manifest.activeWeatherAlertIds,
    manifest.weatherAlerts
  );

  const allFolders = getAllDocFolders();
  const allDocs = getAllDocuments();
  const allTasks = getAllTaskTemplates();
  const allPhones = getPhoneContacts();
  const allLinks = getQuickLinks();
  const allWeatherAlerts = getCompanyWeatherAlerts();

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
  const pushDelta = (
    change: CompanyPackLiveDeltaItem["change"],
    section: CompanyPackLiveDeltaItem["section"],
    label: string,
    detail: string,
    extra?: { readonly fleets?: readonly string[]; readonly stations?: readonly string[] }
  ): void => {
    if (change === "added") newCount += 1;
    else if (change === "updated") updatedCount += 1;
    else retiredCount += 1;
    liveDeltaItems.push({
      change,
      section,
      label,
      detail,
      ...(extra?.fleets?.length ? { fleets: extra.fleets } : {}),
      ...(extra?.stations?.length ? { stations: extra.stations } : {})
    });
  };
  const prevMeta = getPhoneLinksPackMeta().find((m) => m.packId === packId);
  const isUpdateInstall = Boolean(
    prevMeta ||
    getCompanyEtopsPrefs().activePackId === packId ||
    allFolders.some((f) => f.packId === packId) ||
    allDocs.some((d) => d.packId === packId) ||
    allTasks.some((t) => t.packId === packId) ||
    allPhones.some((p) => p.packId === packId) ||
    allLinks.some((l) => l.packId === packId) ||
    allWeatherAlerts.some((w) => w.packId === packId)
  );

  const partitionPackItems = <T extends { readonly packId?: string; readonly packItemId?: string }>(
    all: readonly T[],
    activeSet: ReadonlySet<string>,
    onRetired: (item: T) => void
  ): { readonly untouched: T[]; readonly prevMap: Map<string, T>; readonly retired: T[] } => {
    const untouched: T[] = [];
    const prevMap = new Map<string, T>();
    const retired: T[] = [];
    for (const item of all) {
      if (item.packId !== packId) untouched.push(item);
      else if (item.packItemId && activeSet.has(item.packItemId))
        prevMap.set(item.packItemId, item);
      else {
        retired.push(item);
        onRetired(item);
      }
    }
    return { untouched, prevMap, retired };
  };

  // 1. Folders
  const {
    untouched: untouchedFolders,
    prevMap: prevPackFolders,
    retired: retiredPackFolders
  } = partitionPackItems(allFolders, activeFolderSet, (f) =>
    pushDelta("retired", "documents", f.name, "FOLDER")
  );
  const activeIncFolders = manifest.folders.filter((f) => activeFolderSet.has(f.packItemId));
  const incById = new Map(activeIncFolders.map((f) => [f.id, f]));
  const incByItem = new Map(activeIncFolders.map((f) => [f.packItemId, f]));
  const resolveParent = (pid: string | null | undefined) => {
    if (!pid) return null;
    const p = incById.get(pid) ?? incByItem.get(pid);
    return p && !p.parentId ? p : null;
  };
  const folderRemap = new Map<string, string>();
  const mapFolder = (imp: (typeof activeIncFolders)[number], id: string): void => {
    folderRemap.set(imp.id, id);
    folderRemap.set(imp.packItemId, id);
  };
  const activePackFolders: LocalDocFolder[] = [];
  const planFolder = (imp: (typeof activeIncFolders)[number], localParentId: string | null) => {
    const cleanName = normalizeFolderName(imp.name);
    if (!cleanName) return;
    const prev = prevPackFolders.get(imp.packItemId);
    if (prev) {
      if (prev.name !== cleanName || prev.parentId !== localParentId) {
        pushDelta("updated", "documents", cleanName, "FOLDER");
      }
      const rec: LocalDocFolder = {
        ...prev,
        name: cleanName,
        parentId: localParentId,
        packId,
        packItemId: imp.packItemId,
        updatedAt: nowMs
      };
      activePackFolders.push(rec);
      mapFolder(imp, rec.id);
      return;
    }
    pushDelta("added", "documents", cleanName, "FOLDER");
    const sibling = activePackFolders.find(
      (f) =>
        f.packId === packId &&
        f.parentId === localParentId &&
        normalizeFolderKey(f.name) === normalizeFolderKey(cleanName)
    );
    if (sibling) {
      mapFolder(imp, sibling.id);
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
    mapFolder(imp, created.id);
  };
  for (const imp of activeIncFolders) if (!resolveParent(imp.parentId)) planFolder(imp, null);
  for (const imp of activeIncFolders) {
    const p = resolveParent(imp.parentId);
    if (p) planFolder(imp, folderRemap.get(p.packItemId) ?? folderRemap.get(p.id) ?? null);
  }

  // 2. Documents diff
  const {
    untouched: untouchedDocs,
    prevMap: prevPackDocs,
    retired: retiredPackDocs
  } = partitionPackItems(allDocs, activeDocSet, (d) =>
    pushDelta("retired", "documents", d.title, `${d.kind.toUpperCase()} • ${d.ataChapter}`, {
      ...(!d.isGeneral ? { fleets: d.effectivity } : {})
    })
  );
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
      pushDelta("added", "documents", cleanTitle, docDetail, { fleets: eff });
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
      getRawCompanyDocPackPinned(ex) !== Boolean(d.meta.pinned)
    ) {
      pushDelta("updated", "documents", cleanTitle, docDetail, { fleets: eff });
    }
  }

  // 3. Tasks
  const { untouched: nextTasks, prevMap: prevPackTasks } = partitionPackItems(
    allTasks,
    activeTaskSet,
    (t) => {
      pushDelta("retired", "tasks", t.title, `TASK • ${t.ataChapter}`, {
        ...(!t.allFleets ? { fleets: t.effectivity } : {})
      });
      if (isTaskEditedLocally(t)) {
        modifiedTaskTitles.push(t.title);
        if (taskChoice === "keep_mine") {
          const { packId: _a, packItemId: _b, packBaselineFingerprint: _c, ...copy } = t;
          nextTasks.push({ ...copy, updatedAt: nowMs });
        }
      }
    }
  );
  const activeIncTasks = manifest.tasks.filter((t) => activeTaskSet.has(t.packItemId));
  for (const incTask of activeIncTasks) {
    const prev = prevPackTasks.get(incTask.packItemId);
    const built = toPackTaskRecord(incTask, packId, prev?.id, nowMs);
    const taskFleets = built.allFleets ? undefined : built.effectivity;
    const taskDetail = `TASK • ${built.ataChapter}${taskFleets?.length ? ` • ${taskFleets.join(", ")}` : ""}`;
    if (!prev) {
      pushDelta("added", "tasks", built.title, taskDetail, {
        ...(taskFleets ? { fleets: taskFleets } : {})
      });
      nextTasks.push(built);
      continue;
    }
    const sameFp = computeCanonicalTaskFingerprint(prev) === computeCanonicalTaskFingerprint(built);
    if (!sameFp) {
      pushDelta("updated", "tasks", built.title, taskDetail, {
        ...(taskFleets ? { fleets: taskFleets } : {})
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
    const { untouched, prevMap } = partitionPackItems(all, activeSet, (x) =>
      pushDelta(
        "retired",
        "phone_links",
        labelRec(x),
        `${kindTag} • ${(x.stations ?? ["ALL"]).join(", ")}`,
        {
          ...(x.stations ? { stations: x.stations } : {})
        }
      )
    );
    const activeInc = incList.filter((x) => activeSet.has(x.packItemId));
    const built: TRec[] = [];
    for (const inc of activeInc) {
      const prev = prevMap.get(inc.packItemId);
      const det = `${kindTag} • ${inc.category} • ${inc.stations.join(", ")}`;
      if (!prev) {
        pushDelta("added", "phone_links", labelInc(inc), det, { stations: inc.stations });
      } else if (
        coreDiffer(prev, inc) ||
        prev.description !== inc.description ||
        (prev.category ?? "") !== inc.category ||
        JSON.stringify(prev.stations ?? []) !== JSON.stringify(inc.stations)
      ) {
        pushDelta("updated", "phone_links", labelInc(inc), det, { stations: inc.stations });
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
    "PHONE",
    (a) => a.name,
    (b) => b.name,
    (a, b) => a.name !== b.name || a.number !== b.number,
    (b) => ({ name: b.name, number: b.number })
  );
  const linksMerged = mergePackDir<QuickLinkRecord, (typeof manifest.links)[number]>(
    allLinks,
    manifest.links,
    activeLinkSet,
    MAX_QUICK_LINKS,
    "lnk",
    "LINK",
    (a) => a.title,
    (b) => b.title,
    (a, b) => a.title !== b.title || a.url !== b.url,
    (b) => ({ title: b.title, url: b.url })
  );

  // 5. Weather Alerts (8th packId-owned store)
  const { untouched: untouchedWeatherAlerts, prevMap: prevPackWeatherAlerts } = partitionPackItems(
    allWeatherAlerts,
    activeWeatherAlertSet,
    (w) =>
      pushDelta(
        "retired",
        "weather_alerts",
        w.title,
        `${w.alertType} • ${formatWeatherAlertTriggerSummary(w)}`
      )
  );
  const activeIncWeatherAlerts = manifest.weatherAlerts.filter((w) =>
    activeWeatherAlertSet.has(w.packItemId)
  );
  const nextPackWeatherAlerts: CompanyWeatherAlertRule[] = [];
  for (const incWx of activeIncWeatherAlerts) {
    const prev = prevPackWeatherAlerts.get(incWx.packItemId);
    const built = toCompanyWeatherAlertRule(
      incWx,
      packId,
      prev?.id,
      prev?.createdAt ?? nowMs,
      nowMs
    );
    const detail = `${built.alertType} • ${formatWeatherAlertTriggerSummary(built)}`;
    if (!prev) {
      pushDelta("added", "weather_alerts", built.title, detail);
    } else if (computeCanonicalWeatherAlertFingerprint(prev) !== built.packBaselineFingerprint) {
      pushDelta("updated", "weather_alerts", built.title, detail);
    }
    nextPackWeatherAlerts.push(built);
  }
  const nextWeatherAlerts = [...untouchedWeatherAlerts, ...nextPackWeatherAlerts];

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
    activeWeatherAlertsCount: activeIncWeatherAlerts.length,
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
    nextQuickLinks: sortQuickLinksAz(linksMerged.merged),
    nextWeatherAlerts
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
    const nextLotoConfig = planCompanyPackLotoConfig(
      getLotoConfig(),
      manifest.packId,
      manifest.lotoConfig,
      nowMs
    );

    try {
      await commitCompanyPackStoresTx({
        phones: plan.nextPhoneBook,
        links: plan.nextQuickLinks,
        packs: nextPackMeta,
        rosterRecord: companyPlanned.rosterRecord,
        prefsRecord: companyPlanned.prefsRecord,
        lotoConfig: nextLotoConfig,
        tasks: plan.nextTasks,
        folders: staged.nextFolders,
        docs: staged.nextDocs,
        weatherAlerts: plan.nextWeatherAlerts,
        nowMs
      });
    } catch (txErr: unknown) {
      await staged.rollbackOpfs();
      throw txErr;
    }

    await staged.cleanupOrphanOpfs();
    await reloadCompanyPackStoresAndBroadcast(async () => {
      await applyFirstRunCompanyPackProfilePrefill(manifest);
    });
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
