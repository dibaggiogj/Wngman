import {
  planAircraftTabsRestore,
  type AircraftConflictResolution
} from "@entities/aircraft/aircraft-restore";
import { getOpenAircraftTabs, initAircraftStore } from "@entities/aircraft/store";
import {
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore,
  PHONE_BOOK_IDB_KEY,
  PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  sanitizePhoneBookForRestore,
  sanitizePhoneLinksPackMetaForRestore,
  sanitizeQuickLinksForRestore,
  type StoredPhoneBookRecord,
  type StoredPhoneLinksPackMetaRecord,
  type StoredQuickLinksRecord
} from "@entities/docs/phone-links";
import {
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  normalizeQuickRefCardBody,
  planImportedFoldersMerge,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  getHomeWorkspace,
  initHomeWorkspaceStore,
  type ChecklistNoteItem,
  type HomeWorkspaceRecord
} from "@entities/home-workspace/store";
import {
  getAllKnownTails,
  initKnownTailsStore,
  sanitizeKnownTailsForRestore
} from "@entities/known-tails/store";
import {
  getLotoConfig,
  initLotoConfigStore,
  planMergedLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  collectDroppedCustomCertCardIds,
  getWalletCardOpfsPath,
  mergeImportedCertificationCards,
  purgeDroppedCustomCertWalletFolders,
  type CertificationCardRecord,
  type WalletCardSide
} from "@entities/profile/certifications";
import {
  initQuickPingsStore,
  QUICK_PINGS_IDB_KEY,
  sanitizeQuickPingList,
  type StoredQuickPingsRecord
} from "@entities/profile/quick-pings";
import {
  recordCompletedFullBackup,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getProfile,
  initProfileStore,
  updateProfile,
  type ProfilePreferences
} from "@entities/profile/store";
import {
  initWorkScreenTipsStore,
  sanitizeWorkScreenTipsMode,
  WORK_TIPS_IDB_KEY,
  type StoredWorkScreenTipsRecord
} from "@entities/profile/work-tips";
import {
  getAllTaskTemplates,
  initTasksStore,
  planTaskTemplatesRestore,
  type TaskConflictResolution,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  CUSTOM_CALCS_IDB_KEY,
  initCustomCalcsStore,
  sanitizeCustomCalcList,
  type StoredCustomCalcsRecord
} from "@entities/toolkit/custom-calcs";
import { initToolLayoutStore, sanitizeToolLayout } from "@entities/toolkit/store";
import {
  initCompanyPackPrefsStore,
  resolveNormalizedDocEtopsScope,
  sanitizeBackupCompanyRecords
} from "@features/backup-io/pack-company-restore";
import {
  applyCompanyPackRestore,
  type CompanyPackTaskConflictResolution
} from "@features/backup-io/pack-restore";
import {
  inspectBackupFile,
  type InspectedBackupPackage
} from "@features/backup-io/backup-inspect";
import {
  pickSafeImportedProfilePreferences,
  sanitizeFavoritesForRestore,
  sanitizeWorkHistoryForRestore,
  type SafeProfilePreferencePatch
} from "@features/backup-io/backup-schemas";
import {
  ATA_CHAPTERS,
  IDB_STORES,
  type IdbStoreName
} from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, normalizeStation3, sha256Hex } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbRunReadwriteTransaction } from "@shared/storage/idb";
import {
  deleteLocalBinary,
  deleteLocalPrefix,
  readLocalBinary,
  writeLocalBinary
} from "@shared/storage/opfs";

export {
  CUSTOM_CALCS_IDB_KEY,
  inspectBackupFile,
  type InspectedBackupPackage,
  type StoredCustomCalcsRecord
};

export interface BackupRestoreOptions {
  readonly resolveTaskConflict?: (
    conflictingTitles: readonly string[]
  ) => Promise<TaskConflictResolution | "cancel">;
  readonly resolveAircraftConflict?: (
    conflictReasons: readonly string[]
  ) => Promise<AircraftConflictResolution | "cancel">;
  readonly resolveCompanyPackTaskConflict?: (
    conflictingTitles: readonly string[]
  ) => Promise<CompanyPackTaskConflictResolution | "cancel">;
}

export interface BackupRestoreSummary {
  readonly cancelled: boolean;
  readonly docsImported: number;
  readonly tasksImported: number;
  readonly certCardsCount: number;
  readonly profileUnlocked: boolean;
}

export function resolveBackupDocExtAndMime(
  kind: LocalDocumentMeta["kind"],
  fileName: string,
  mimeRaw: string
): { readonly kind: "pdf" | "image"; readonly ext: string; readonly mimeType: string } {
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = mimeRaw.trim().toLowerCase();
  if (kind === "pdf" || lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    return { kind: "pdf", ext: "pdf", mimeType: "application/pdf" };
  }
  if (lowerMime.includes("png") || lowerName.endsWith(".png")) {
    return { kind: "image", ext: "png", mimeType: "image/png" };
  }
  if (lowerMime.includes("webp") || lowerName.endsWith(".webp")) {
    return { kind: "image", ext: "webp", mimeType: "image/webp" };
  }
  return { kind: "image", ext: "jpg", mimeType: "image/jpeg" };
}

function sanitizeCardOrBinaryDocMeta(params: {
  readonly rawMeta: LocalDocumentMeta;
  readonly mappedFolderId: string | null;
  readonly kind: LocalDocumentMeta["kind"];
  readonly opfsPath: string;
  readonly mimeType: string;
  readonly fileName: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly nowMs: number;
}): LocalDocumentMeta {
  const title = params.rawMeta.title.trim().toUpperCase().slice(0, 80) || "DOCUMENT";
  const ataRaw = (params.rawMeta.ataChapter || "GENERAL").trim().toUpperCase();
  const ataChapter = ATA_CHAPTERS.includes(ataRaw) ? ataRaw : ataRaw.slice(0, 36) || "GENERAL";
  const eff = Array.from(
    new Set((params.rawMeta.effectivity ?? []).map((f) => normalizeFleetCode(f)).filter(Boolean))
  );
  const isGeneral = Boolean(params.rawMeta.isGeneral) || eff.length === 0;
  const docScope = resolveNormalizedDocEtopsScope(isGeneral, params.rawMeta.etopsScope);
  const packId = sanitizeOptionalPackId(params.rawMeta.packId);
  const packItemId = sanitizeOptionalPackItemId(params.rawMeta.packItemId);
  return {
    id: makeId("doc"),
    kind: params.kind,
    title,
    ataChapter,
    isGeneral,
    effectivity: isGeneral ? [] : eff,
    ...(docScope ? { etopsScope: docScope } : {}),
    folderId: params.mappedFolderId,
    pinned: Boolean(params.rawMeta.pinned),
    ...(params.kind === "pdf" &&
    typeof params.rawMeta.lastPage === "number" &&
    params.rawMeta.lastPage >= 1
      ? { lastPage: Math.floor(params.rawMeta.lastPage) }
      : {}),
    ...(packId ? { packId } : {}),
    ...(packItemId ? { packItemId } : {}),
    notes: String(params.rawMeta.notes ?? "").trim().toUpperCase().slice(0, 2_000),
    cardBody:
      params.kind === "card"
        ? normalizeQuickRefCardBody(String(params.rawMeta.cardBody ?? ""), 20_000)
        : "",
    fileName: params.fileName,
    mimeType: params.mimeType,
    fileSize: params.fileSize,
    sha256: params.sha256,
    opfsPath: params.opfsPath,
    createdAt: params.nowMs,
    updatedAt: params.nowMs
  };
}

export async function applyInspectedBackup(
  pkg: InspectedBackupPackage,
  options: BackupRestoreOptions = {}
): Promise<BackupRestoreSummary> {
  if (pkg.kind === "company_pack_zip" && pkg.companyPack) {
    const packRes = await applyCompanyPackRestore(pkg.companyPack, {
      ...(options.resolveCompanyPackTaskConflict
        ? { resolveCompanyPackTaskConflict: options.resolveCompanyPackTaskConflict }
        : {})
    });
    const prof = getProfile();
    return {
      cancelled: packRes.cancelled,
      docsImported: packRes.docsImported,
      tasksImported: packRes.tasksImported,
      certCardsCount: 0,
      profileUnlocked:
        prof.lastName.trim().length > 0 &&
        /^[A-Z]$/.test(prof.firstInitial.trim().toUpperCase()) &&
        normalizeStation3(prof.station).length === 3 &&
        prof.myFleets.fleets.length > 0
    };
  }

  const nowMs = Date.now();
  const existingTasks = getAllTaskTemplates();
  const existingTabs = getOpenAircraftTabs();

  const rawIncomingTasks = pkg.tasks as unknown as readonly Partial<TaskTemplateRecord>[];
  let taskResolution: TaskConflictResolution = "keep_both";
  const probeTasks = planTaskTemplatesRestore(rawIncomingTasks, existingTasks, "keep_both");
  if (probeTasks.conflictingTitles.length > 0 && options.resolveTaskConflict) {
    const choice = await options.resolveTaskConflict(probeTasks.conflictingTitles);
    if (choice === "cancel") {
      return { cancelled: true, docsImported: 0, tasksImported: 0, certCardsCount: 0, profileUnlocked: false };
    }
    taskResolution = choice;
  }

  let aircraftResolution: AircraftConflictResolution = "keep_both";
  const hasIncomingOpenAircraft = Array.isArray(pkg.workspace?.openAircraft);
  if (hasIncomingOpenAircraft) {
    const probeAc = planAircraftTabsRestore(pkg.workspace!.openAircraft!, existingTabs, "keep_both", nowMs);
    if (probeAc.requiresConfirm && options.resolveAircraftConflict) {
      const choice = await options.resolveAircraftConflict(probeAc.conflictReasons);
      if (choice === "cancel") {
        return { cancelled: true, docsImported: 0, tasksImported: 0, certCardsCount: 0, profileUnlocked: false };
      }
      aircraftResolution = choice;
    }
  }

  return runWithUnsavedTrackingSuspended(async () => {
    const plannedFolders = planImportedFoldersMerge(getAllDocFolders(), pkg.folders, nowMs);
    const plannedTasks =
      pkg.tasks.length > 0
        ? planTaskTemplatesRestore(rawIncomingTasks, existingTasks, taskResolution)
        : null;
    const plannedAircraft = hasIncomingOpenAircraft
      ? planAircraftTabsRestore(pkg.workspace!.openAircraft!, existingTabs, aircraftResolution, nowMs)
      : null;

    const currentProfile = getProfile();
    const { safePatch, certifications: incomingCerts } = pkg.workspace?.profile
      ? pickSafeImportedProfilePreferences(pkg.workspace.profile)
      : { safePatch: {} as SafeProfilePreferencePatch, certifications: undefined };

    let nextCertCards: CertificationCardRecord[] = [...currentProfile.certifications];
    let droppedCertIds: string[] = [];
    if (pkg.workspace?.profile && (incomingCerts !== undefined || safePatch.runTaxiExp !== undefined)) {
      nextCertCards = mergeImportedCertificationCards(
        currentProfile.certifications,
        incomingCerts,
        safePatch.runTaxiExp
      );
      droppedCertIds = collectDroppedCustomCertCardIds(currentProfile.certifications, nextCertCards);
    }

    if (pkg.walletPhotos.length > 0) {
      const photoSides = new Map<string, Set<WalletCardSide>>();
      for (const wp of pkg.walletPhotos) {
        const bucket = photoSides.get(wp.cardId) ?? new Set<WalletCardSide>();
        bucket.add(wp.side);
        photoSides.set(wp.cardId, bucket);
      }
      nextCertCards = nextCertCards.map((card) => {
        const sides = photoSides.get(card.id);
        return sides
          ? { ...card, hasFront: card.hasFront || sides.has("front"), hasBack: card.hasBack || sides.has("back") }
          : card;
      });
    }

    const existingBySha = new Map<string, LocalDocumentMeta>();
    for (const d of getAllDocuments()) {
      if (d.sha256) existingBySha.set(d.sha256, d);
    }

    const docsToPut: LocalDocumentMeta[] = [];
    const stagedNewOpfsPaths: string[] = [];
    const overwrittenOpfsBackups: { readonly path: string; readonly prevBytes: ArrayBuffer }[] = [];
    let docsImported = 0;

    const rollbackStagedOpfs = async (): Promise<void> => {
      for (const p of stagedNewOpfsPaths) await deleteLocalBinary(p).catch(() => {});
      for (const b of overwrittenOpfsBackups) await writeLocalBinary(b.path, b.prevBytes).catch(() => {});
    };

    try {
      for (let i = 0; i < pkg.docs.length; i++) {
        const item = pkg.docs[i]!;
        const mappedFolderId =
          typeof item.meta.folderId === "string" && item.meta.folderId
            ? plannedFolders.remap.get(item.meta.folderId) ?? null
            : null;

        if (item.meta.kind === "card") {
          const baseCard = sanitizeCardOrBinaryDocMeta({
            rawMeta: item.meta,
            mappedFolderId,
            kind: "card",
            opfsPath: "",
            mimeType: "text/plain",
            fileName: "",
            fileSize: item.meta.cardBody.length,
            sha256: "",
            nowMs: nowMs + i
          });
          const rawSha =
            typeof item.meta.sha256 === "string" ? item.meta.sha256.trim() : "";
          const cardDigest =
            rawSha || (await sha256Hex(new TextEncoder().encode(baseCard.cardBody)));
          const dupCard = existingBySha.get(cardDigest);
          if (dupCard) {
            if ((dupCard.folderId ?? null) === null && mappedFolderId !== null) {
              docsToPut.push({
                ...dupCard,
                folderId: mappedFolderId,
                updatedAt: nowMs
              });
            }
            continue;
          }
          const finalizedCard: LocalDocumentMeta = {
            ...baseCard,
            fileSize: baseCard.cardBody.length,
            sha256: cardDigest
          };
          docsToPut.push(finalizedCard);
          existingBySha.set(cardDigest, finalizedCard);
          docsImported += 1;
          continue;
        }

        if (!item.bytes) continue;
        const digest = await sha256Hex(item.bytes);
        const dup = existingBySha.get(digest);
        if (dup) {
          if ((dup.folderId ?? null) === null && mappedFolderId !== null) {
            docsToPut.push({ ...dup, folderId: mappedFolderId, updatedAt: nowMs });
          }
          continue;
        }

        const { kind, ext, mimeType } = resolveBackupDocExtAndMime(
          item.meta.kind,
          item.meta.fileName || `${item.meta.id}.pdf`,
          item.meta.mimeType
        );
        const docRecord = sanitizeCardOrBinaryDocMeta({
          rawMeta: item.meta,
          mappedFolderId,
          kind,
          opfsPath: "",
          mimeType,
          fileName: (item.meta.fileName || `${item.meta.title}.${ext}`).slice(0, 120),
          fileSize: item.bytes.byteLength,
          sha256: digest,
          nowMs: nowMs + i
        });
        const opfsPath = `wngman/docs/${docRecord.id}.${ext}`;
        await writeLocalBinary(opfsPath, item.bytes);
        stagedNewOpfsPaths.push(opfsPath);

        const finalizedDoc: LocalDocumentMeta = { ...docRecord, opfsPath };
        docsToPut.push(finalizedDoc);
        existingBySha.set(digest, finalizedDoc);
        docsImported += 1;
      }

      const survivingCertIds = new Set(nextCertCards.map((c) => c.id));
      for (const wp of pkg.walletPhotos) {
        if (!survivingCertIds.has(wp.cardId)) continue;
        const targetPath = getWalletCardOpfsPath(wp.cardId, wp.side);
        const prev = await readLocalBinary(targetPath);
        if (prev) overwrittenOpfsBackups.push({ path: targetPath, prevBytes: prev });
        else stagedNewOpfsPaths.push(targetPath);
        await writeLocalBinary(targetPath, wp.bytes);
      }
    } catch (opfsErr: unknown) {
      await rollbackStagedOpfs();
      throw opfsErr;
    }

    const ws = pkg.workspace;
    const nextKnownTails =
      ws?.knownTails !== undefined
        ? sanitizeKnownTailsForRestore(ws.knownTails, getAllKnownTails(), true)
        : null;
    const nextLotoConfig = pkg.lotoConfig
      ? planMergedLotoConfig(
          getLotoConfig(),
          pkg.lotoConfig as unknown as Partial<LotoConfigRecord>,
          nowMs
        )
      : null;
    const nextToolLayout = ws?.toolLayout !== undefined ? sanitizeToolLayout(ws.toolLayout) : null;
    const nextWorkScreenTips =
      ws?.workScreenTips !== undefined
        ? sanitizeWorkScreenTipsMode(ws.workScreenTips)
        : null;
    const nextQuickPings =
      ws?.quickPings !== undefined ? sanitizeQuickPingList(ws.quickPings, true) : null;
    const nextCustomCalcs =
      ws?.customCalcs !== undefined ? sanitizeCustomCalcList(ws.customCalcs) : null;
    const nextPhoneBook =
      ws?.phoneBook !== undefined ? sanitizePhoneBookForRestore(ws.phoneBook) : null;
    const nextQuickLinks =
      ws?.quickLinks !== undefined ? sanitizeQuickLinksForRestore(ws.quickLinks) : null;
    const nextPhoneLinksPackMeta =
      ws?.phoneLinksPackMeta !== undefined
        ? sanitizePhoneLinksPackMetaForRestore(ws.phoneLinksPackMeta)
        : null;
    const { rosterRecord: nextCompanyRoster, prefsRecord: nextCompanyEtopsPrefs } =
      sanitizeBackupCompanyRecords(ws?.companyFleetRoster, ws?.companyEtopsPrefs, nowMs);

    let nextHomeRecord: HomeWorkspaceRecord | null = null;
    if (ws?.homeNotes !== undefined) {
      const curHome = getHomeWorkspace();
      const noteMap = new Map<string, ChecklistNoteItem>(curHome.notes.map((n) => [n.id, n]));
      for (const inc of ws.homeNotes) {
        if (!inc.id || !inc.text.trim()) continue;
        noteMap.set(inc.id, {
          id: inc.id.trim(),
          text: inc.text.trim().toUpperCase(),
          done: Boolean(inc.done),
          by: (inc.by || "MECH").trim().toUpperCase(),
          doneBy: (inc.doneBy || "").trim().toUpperCase(),
          createdAt: inc.createdAt > 0 ? Math.floor(inc.createdAt) : nowMs,
          ...(inc.updatedAt && inc.updatedAt > 0 ? { updatedAt: Math.floor(inc.updatedAt) } : {}),
          ...(inc.updatedBy ? { updatedBy: inc.updatedBy.trim().toUpperCase() } : {}),
          ...(inc.openedBy ? { openedBy: inc.openedBy.trim().toUpperCase() } : {}),
          doneAt: inc.doneAt > 0 ? Math.floor(inc.doneAt) : 0
        });
      }
      nextHomeRecord = { ...curHome, id: "home", notes: Array.from(noteMap.values()), updatedAt: nowMs };
    }

    const nextFavorites = ws?.favorites !== undefined ? sanitizeFavoritesForRestore(ws.favorites) : null;
    const nextWorkHistory = ws?.workHistory !== undefined ? sanitizeWorkHistoryForRestore(ws.workHistory) : null;
    const nextProfileSingleton: ProfilePreferences | null = ws?.profile
      ? {
          ...currentProfile,
          ...safePatch,
          key: "singleton",
          deviceId: currentProfile.deviceId,
          crewToken: currentProfile.crewToken,
          crewGroupId: currentProfile.crewGroupId,
          crewSharePayload: currentProfile.crewSharePayload,
          crewGraceExpiresAt: currentProfile.crewGraceExpiresAt,
          lastDeviceCheckinAt: currentProfile.lastDeviceCheckinAt,
          certifications: nextCertCards,
          runTaxiExp: nextCertCards[0]?.expDate ?? "",
          hasRunTaxiFront: Boolean(nextCertCards[0]?.hasFront),
          hasRunTaxiBack: Boolean(nextCertCards[0]?.hasBack),
          updatedAt: nowMs
        }
      : null;

    const hasProfilePrefsWrites =
      Boolean(nextProfileSingleton) ||
      Boolean(nextToolLayout) ||
      nextWorkScreenTips !== null ||
      Boolean(nextQuickPings) ||
      nextCustomCalcs !== null ||
      nextPhoneBook !== null ||
      nextQuickLinks !== null ||
      nextPhoneLinksPackMeta !== null ||
      nextCompanyRoster !== null ||
      nextCompanyEtopsPrefs !== null;

    const storesToMutate: IdbStoreName[] = [];
    if (hasProfilePrefsWrites) {
      storesToMutate.push(IDB_STORES.PROFILE_PREFS);
    }
    if (nextKnownTails) storesToMutate.push(IDB_STORES.KNOWN_TAILS);
    if (nextLotoConfig) storesToMutate.push(IDB_STORES.LOTO_CONFIG);
    if (nextHomeRecord) storesToMutate.push(IDB_STORES.HOME_WORKSPACE);
    if (plannedTasks) storesToMutate.push(IDB_STORES.TASK_TEMPLATES);
    if (plannedFolders.newlyCreated.length > 0) storesToMutate.push(IDB_STORES.DOC_FOLDERS);
    if (docsToPut.length > 0) storesToMutate.push(IDB_STORES.DOCS_META);
    if (plannedAircraft) storesToMutate.push(IDB_STORES.AIRCRAFT_TABS);
    if (nextFavorites !== null) storesToMutate.push(IDB_STORES.LOBBY_FAVORITES);
    if (nextWorkHistory !== null) storesToMutate.push(IDB_STORES.WORK_HISTORY);

    try {
      await idbRunReadwriteTransaction(storesToMutate, (tx) => {
        if (hasProfilePrefsWrites) {
          const profStore = tx.objectStore(IDB_STORES.PROFILE_PREFS);
          if (nextProfileSingleton) profStore.put(nextProfileSingleton);
          if (nextToolLayout) {
            profStore.put({ key: "tool_layout_v1", ...nextToolLayout, updatedAt: nowMs });
          }
          if (nextWorkScreenTips !== null) {
            profStore.put({
              key: WORK_TIPS_IDB_KEY,
              mode: nextWorkScreenTips,
              updatedAt: nowMs
            } satisfies StoredWorkScreenTipsRecord);
          }
          if (nextQuickPings) {
            profStore.put({
              key: QUICK_PINGS_IDB_KEY,
              chips: nextQuickPings,
              updatedAt: nowMs
            } satisfies StoredQuickPingsRecord);
          }
          if (nextCustomCalcs !== null) {
            profStore.put({
              key: CUSTOM_CALCS_IDB_KEY,
              items: nextCustomCalcs,
              updatedAt: nowMs
            } satisfies StoredCustomCalcsRecord);
          }
          if (nextPhoneBook !== null) {
            profStore.put({
              key: PHONE_BOOK_IDB_KEY,
              items: nextPhoneBook,
              updatedAt: nowMs
            } satisfies StoredPhoneBookRecord);
          }
          if (nextQuickLinks !== null) {
            profStore.put({
              key: QUICK_LINKS_IDB_KEY,
              items: nextQuickLinks,
              updatedAt: nowMs
            } satisfies StoredQuickLinksRecord);
          }
          if (nextPhoneLinksPackMeta !== null) {
            profStore.put({
              key: PHONE_LINKS_PACK_META_IDB_KEY,
              packs: nextPhoneLinksPackMeta,
              updatedAt: nowMs
            } satisfies StoredPhoneLinksPackMetaRecord);
          }
          if (nextCompanyRoster !== null) profStore.put(nextCompanyRoster);
          if (nextCompanyEtopsPrefs !== null) profStore.put(nextCompanyEtopsPrefs);
        }
        if (nextKnownTails) {
          const ktStore = tx.objectStore(IDB_STORES.KNOWN_TAILS);
          for (const rec of nextKnownTails) ktStore.put(rec);
        }
        if (nextLotoConfig) tx.objectStore(IDB_STORES.LOTO_CONFIG).put(nextLotoConfig);
        if (nextHomeRecord) tx.objectStore(IDB_STORES.HOME_WORKSPACE).put(nextHomeRecord);
        if (plannedTasks) {
          const taskStore = tx.objectStore(IDB_STORES.TASK_TEMPLATES);
          taskStore.clear();
          for (const t of plannedTasks.nextTasks) taskStore.put(t);
        }
        if (plannedFolders.newlyCreated.length > 0) {
          const fldStore = tx.objectStore(IDB_STORES.DOC_FOLDERS);
          for (const f of plannedFolders.newlyCreated) fldStore.put(f);
        }
        if (docsToPut.length > 0) {
          const docStore = tx.objectStore(IDB_STORES.DOCS_META);
          for (const d of docsToPut) docStore.put(d);
        }
        if (plannedAircraft) {
          const acStore = tx.objectStore(IDB_STORES.AIRCRAFT_TABS);
          acStore.clear();
          for (const tab of plannedAircraft.nextTabs) acStore.put(tab);
        }
        if (nextFavorites !== null) {
          const favStore = tx.objectStore(IDB_STORES.LOBBY_FAVORITES);
          favStore.clear();
          for (const fav of nextFavorites) favStore.put(fav);
        }
        if (nextWorkHistory !== null) {
          const histStore = tx.objectStore(IDB_STORES.WORK_HISTORY);
          histStore.clear();
          for (const h of nextWorkHistory) histStore.put(h);
        }
      });
    } catch (txErr: unknown) {
      await rollbackStagedOpfs();
      throw txErr;
    }

    await initProfileStore();
    if (ws?.profile) {
      await updateProfile({
        ...safePatch,
        certifications: nextCertCards,
        runTaxiExp: nextCertCards[0]?.expDate ?? "",
        hasRunTaxiFront: Boolean(nextCertCards[0]?.hasFront),
        hasRunTaxiBack: Boolean(nextCertCards[0]?.hasBack)
      });
    }
    await Promise.all([
      initCompanyPackPrefsStore(),
      initWorkScreenTipsStore(),
      initKnownTailsStore(),
      initLotoConfigStore(),
      initHomeWorkspaceStore(),
      initTasksStore(),
      initToolLayoutStore(),
      initQuickPingsStore(),
      initCustomCalcsStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore(),
      initDocsStore(),
      initAircraftStore()
    ]);

    if (plannedAircraft?.shouldPurgeAcPhotos) await deleteLocalPrefix("wngman/ac-photos");
    if (droppedCertIds.length > 0) await purgeDroppedCustomCertWalletFolders(droppedCertIds);
    if (pkg.isFullZipBackup) await recordCompletedFullBackup(nowMs);

    emitAppEvent("library_changed", { scope: "all" });
    if (nextHomeRecord) emitAppEvent("home_workspace_changed", { reason: "notes_imported" });
    broadcastTabStoreMutation("all");

    const refreshedProf = getProfile();
    const configuredCerts = refreshedProf.certifications.filter(
      (c) => !c.isBuiltIn || Boolean(c.expDate || c.hasFront || c.hasBack)
    ).length;

    return {
      cancelled: false,
      docsImported,
      tasksImported: plannedTasks?.importedCount ?? 0,
      certCardsCount: configuredCerts,
      profileUnlocked:
        refreshedProf.lastName.trim().length > 0 &&
        /^[A-Z]$/.test(refreshedProf.firstInitial.trim().toUpperCase()) &&
        normalizeStation3(refreshedProf.station).length === 3 &&
        refreshedProf.myFleets.fleets.length > 0
    };
  });
}
