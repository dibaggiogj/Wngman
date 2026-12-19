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
  sanitizeQuickLinksForRestore
} from "@entities/docs/phone-links";
import {
  LOCAL_DOC_PREFS_IDB_KEY,
  sanitizeLocalDocPrefsSnapshot,
  type StoredLocalDocPrefsRecord
} from "@entities/docs/local-doc-prefs";
import {
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  LIB_DOCS_DIR,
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
  sanitizeQuickPingList
} from "@entities/profile/quick-pings";
import {
  recordCompletedFullBackup,
  runWithUnsavedTrackingSuspended
} from "@entities/profile/storage-health";
import {
  getProfile,
  initProfileStore,
  isProfileUnlocked,
  updateProfile,
  type ProfilePreferences
} from "@entities/profile/store";
import {
  initWorkScreenTipsStore,
  sanitizeWorkScreenTipsMode,
  WORK_TIPS_IDB_KEY
} from "@entities/profile/work-tips";
import {
  getAllTaskTemplates,
  initTasksStore,
  type TaskConflictResolution,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  CUSTOM_CALCS_IDB_KEY,
  initCustomCalcsStore,
  sanitizeCustomCalcList,
  type StoredCustomCalcsRecord
} from "@entities/toolkit/custom-calcs";
import {
  initToolPresetsStore,
  sanitizeToolPresetsSnapshot,
  TOOL_PRESETS_IDB_KEY
} from "@entities/toolkit/presets";
import { initToolLayoutStore, sanitizeToolLayout } from "@entities/toolkit/store";
import {
  COMPANY_WEATHER_ALERTS_IDB_KEY,
  initCompanyWeatherAlertsStore,
  sanitizeCompanyWeatherAlertsForRestore
} from "@entities/weather-alerts/store";
import {
  initCompanyPackPrefsStore,
  normalizePackAta,
  planTaskTemplatesRestore,
  resolveBackupDocExtAndMime,
  resolveNormalizedDocEtopsScope,
  sanitizeBackupCompanyRecords
} from "@features/backup-io/pack-company-restore";
import {
  applyCompanyPackRestore,
  type CompanyPackTaskConflictResolution
} from "@features/backup-io/pack-restore";
import { inspectBackupFile, type InspectedBackupPackage } from "@features/backup-io/backup-inspect";
import {
  pickSafeImportedProfilePreferences,
  sanitizeFavoritesForRestore,
  sanitizeWorkHistoryForRestore,
  type SafeProfilePreferencePatch
} from "@features/backup-io/backup-schemas";
import { IDB_STORES, type IdbStoreName } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, sha256Hex } from "@shared/lib/format";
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
  resolveBackupDocExtAndMime,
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
  const ataChapter = normalizePackAta(params.rawMeta.ataChapter || "GENERAL");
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
    notes: String(params.rawMeta.notes ?? "")
      .trim()
      .slice(0, 2_000),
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
    return {
      cancelled: packRes.cancelled,
      docsImported: packRes.docsImported,
      tasksImported: packRes.tasksImported,
      certCardsCount: 0,
      profileUnlocked: isProfileUnlocked()
    };
  }

  const cancelledSummary: BackupRestoreSummary = {
    cancelled: true,
    docsImported: 0,
    tasksImported: 0,
    certCardsCount: 0,
    profileUnlocked: false
  };
  const nowMs = Date.now();
  const existingTasks = getAllTaskTemplates();
  const existingTabs = getOpenAircraftTabs();

  const rawIncomingTasks = pkg.tasks as unknown as readonly Partial<TaskTemplateRecord>[];
  let taskResolution: TaskConflictResolution = "keep_both";
  const probeTasks = planTaskTemplatesRestore(rawIncomingTasks, existingTasks, "keep_both");
  if (probeTasks.conflictingTitles.length > 0 && options.resolveTaskConflict) {
    const choice = await options.resolveTaskConflict(probeTasks.conflictingTitles);
    if (choice === "cancel") return cancelledSummary;
    taskResolution = choice;
  }

  let aircraftResolution: AircraftConflictResolution = "keep_both";
  const hasIncomingOpenAircraft = Array.isArray(pkg.workspace?.openAircraft);
  if (hasIncomingOpenAircraft) {
    const probeAc = planAircraftTabsRestore(
      pkg.workspace!.openAircraft!,
      existingTabs,
      "keep_both",
      nowMs
    );
    if (probeAc.requiresConfirm && options.resolveAircraftConflict) {
      const choice = await options.resolveAircraftConflict(probeAc.conflictReasons);
      if (choice === "cancel") return cancelledSummary;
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
      ? planAircraftTabsRestore(
          pkg.workspace!.openAircraft!,
          existingTabs,
          aircraftResolution,
          nowMs
        )
      : null;

    const currentProfile = getProfile();
    const { safePatch, certifications: incomingCerts } = pkg.workspace?.profile
      ? pickSafeImportedProfilePreferences(pkg.workspace.profile)
      : { safePatch: {} as SafeProfilePreferencePatch, certifications: undefined };

    let nextCertCards: CertificationCardRecord[] = [...currentProfile.certifications];
    let droppedCertIds: string[] = [];
    if (
      pkg.workspace?.profile &&
      (incomingCerts !== undefined || safePatch.runTaxiExp !== undefined)
    ) {
      nextCertCards = mergeImportedCertificationCards(
        currentProfile.certifications,
        incomingCerts,
        safePatch.runTaxiExp
      );
      droppedCertIds = collectDroppedCustomCertCardIds(
        currentProfile.certifications,
        nextCertCards
      );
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
          ? {
              ...card,
              hasFront: card.hasFront || sides.has("front"),
              hasBack: card.hasBack || sides.has("back")
            }
          : card;
      });
    }

    const docKey = (
      m: { readonly packId?: string | undefined; readonly kind: string; readonly title: string },
      sha: string
    ): string =>
      `${m.packId ?? ""}|${m.kind === "card" ? m.title.trim().toUpperCase() : ""}|${sha}`;

    const existingBySha = new Map<string, LocalDocumentMeta>();
    for (const d of getAllDocuments()) {
      if (d.sha256) existingBySha.set(docKey(d, d.sha256), d);
    }

    const docsToPut: LocalDocumentMeta[] = [];
    const stagedNewOpfsPaths: string[] = [];
    const overwrittenOpfsBackups: { readonly path: string; readonly prevBytes: ArrayBuffer }[] = [];
    let docsImported = 0;

    const rollbackStagedOpfs = async (): Promise<void> => {
      for (const p of stagedNewOpfsPaths) await deleteLocalBinary(p).catch(() => {});
      for (const b of overwrittenOpfsBackups)
        await writeLocalBinary(b.path, b.prevBytes).catch(() => {});
    };

    try {
      const adoptExistingDup = (dup: LocalDocumentMeta | undefined): boolean => {
        if (!dup) return false;
        if ((dup.folderId ?? null) === null && mappedFolderId !== null && !dup.packId) {
          docsToPut.push({ ...dup, folderId: mappedFolderId, updatedAt: nowMs });
        }
        return true;
      };
      let mappedFolderId: string | null = null;
      for (let i = 0; i < pkg.docs.length; i++) {
        const item = pkg.docs[i]!;
        mappedFolderId =
          typeof item.meta.folderId === "string" && item.meta.folderId
            ? (plannedFolders.remap.get(item.meta.folderId) ?? null)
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
          const rawSha = typeof item.meta.sha256 === "string" ? item.meta.sha256.trim() : "";
          const cardDigest =
            rawSha || (await sha256Hex(new TextEncoder().encode(baseCard.cardBody)));
          const key = docKey(baseCard, cardDigest);
          if (adoptExistingDup(existingBySha.get(key))) continue;
          const finalizedCard: LocalDocumentMeta = {
            ...baseCard,
            fileSize: baseCard.cardBody.length,
            sha256: cardDigest
          };
          docsToPut.push(finalizedCard);
          existingBySha.set(key, finalizedCard);
          docsImported += 1;
          continue;
        }

        if (!item.bytes) continue;
        const digest = await sha256Hex(item.bytes);
        const binKey = docKey(
          {
            packId: sanitizeOptionalPackId(item.meta.packId),
            kind: item.meta.kind,
            title: item.meta.title
          },
          digest
        );
        if (adoptExistingDup(existingBySha.get(binKey))) continue;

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
        const opfsPath = `${LIB_DOCS_DIR}/${docRecord.id}.${ext}`;
        await writeLocalBinary(opfsPath, item.bytes);
        stagedNewOpfsPaths.push(opfsPath);

        const finalizedDoc: LocalDocumentMeta = { ...docRecord, opfsPath };
        docsToPut.push(finalizedDoc);
        existingBySha.set(binKey, finalizedDoc);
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
    const { rosterRecord: nextCompanyRoster, prefsRecord: nextCompanyEtopsPrefs } =
      sanitizeBackupCompanyRecords(
        ws?.companyFleetRoster,
        ws?.companyEtopsPrefs,
        nowMs,
        ws?.phoneLinksPackMeta
      );
    const nextLocalDocPrefs: StoredLocalDocPrefsRecord | null =
      ws?.localDocPrefs !== undefined
        ? {
            key: LOCAL_DOC_PREFS_IDB_KEY,
            ...sanitizeLocalDocPrefsSnapshot(ws.localDocPrefs),
            updatedAt: nowMs
          }
        : null;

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
      nextHomeRecord = {
        ...curHome,
        id: "home",
        notes: Array.from(noteMap.values()),
        updatedAt: nowMs
      };
    }

    const nextFavorites =
      ws?.favorites !== undefined ? sanitizeFavoritesForRestore(ws.favorites) : null;
    const nextWorkHistory =
      ws?.workHistory !== undefined ? sanitizeWorkHistoryForRestore(ws.workHistory) : null;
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

    const prefRec = <T extends object>(present: boolean, key: string, body: () => T) =>
      present ? { key, ...body(), updatedAt: nowMs } : null;
    const profilePrefRecords: unknown[] = [
      nextProfileSingleton,
      prefRec(ws?.toolLayout !== undefined, "tool_layout_v1", () =>
        sanitizeToolLayout(ws!.toolLayout!)
      ),
      prefRec(ws?.workScreenTips !== undefined, WORK_TIPS_IDB_KEY, () => ({
        mode: sanitizeWorkScreenTipsMode(ws!.workScreenTips!)
      })),
      prefRec(ws?.quickPings !== undefined, QUICK_PINGS_IDB_KEY, () => ({
        chips: sanitizeQuickPingList(ws!.quickPings!, true)
      })),
      prefRec(ws?.customCalcs !== undefined, CUSTOM_CALCS_IDB_KEY, () => ({
        items: sanitizeCustomCalcList(ws!.customCalcs!)
      })),
      prefRec(ws?.toolPresets !== undefined, TOOL_PRESETS_IDB_KEY, () =>
        sanitizeToolPresetsSnapshot(ws!.toolPresets!, false)
      ),
      prefRec(ws?.phoneBook !== undefined, PHONE_BOOK_IDB_KEY, () => ({
        items: sanitizePhoneBookForRestore(ws!.phoneBook!)
      })),
      prefRec(ws?.quickLinks !== undefined, QUICK_LINKS_IDB_KEY, () => ({
        items: sanitizeQuickLinksForRestore(ws!.quickLinks!)
      })),
      prefRec(ws?.phoneLinksPackMeta !== undefined, PHONE_LINKS_PACK_META_IDB_KEY, () => ({
        packs: sanitizePhoneLinksPackMetaForRestore(ws!.phoneLinksPackMeta!)
      })),
      prefRec(ws?.companyWeatherAlerts !== undefined, COMPANY_WEATHER_ALERTS_IDB_KEY, () => ({
        items: sanitizeCompanyWeatherAlertsForRestore(
          ws!.companyWeatherAlerts!,
          ws?.phoneLinksPackMeta?.[0]?.packId,
          nowMs
        )
      })),
      nextCompanyRoster,
      nextCompanyEtopsPrefs,
      nextLocalDocPrefs
    ].filter((r): r is NonNullable<typeof r> => r !== null);

    const rawTxJobs: readonly (readonly [IdbStoreName, readonly unknown[] | null, boolean])[] = [
      [IDB_STORES.PROFILE_PREFS, profilePrefRecords, false],
      [IDB_STORES.KNOWN_TAILS, nextKnownTails ?? [], false],
      [IDB_STORES.LOTO_CONFIG, nextLotoConfig ? [nextLotoConfig] : [], false],
      [IDB_STORES.HOME_WORKSPACE, nextHomeRecord ? [nextHomeRecord] : [], false],
      [IDB_STORES.TASK_TEMPLATES, plannedTasks ? plannedTasks.nextTasks : null, true],
      [IDB_STORES.DOC_FOLDERS, plannedFolders.newlyCreated, false],
      [IDB_STORES.DOCS_META, docsToPut, false],
      [IDB_STORES.AIRCRAFT_TABS, plannedAircraft ? plannedAircraft.nextTabs : null, true],
      [IDB_STORES.LOBBY_FAVORITES, nextFavorites, true],
      [IDB_STORES.WORK_HISTORY, nextWorkHistory, true]
    ];
    const txJobs = rawTxJobs.filter(
      (j): j is readonly [IdbStoreName, readonly unknown[], boolean] =>
        j[1] !== null && (j[2] || j[1].length > 0)
    );

    try {
      await idbRunReadwriteTransaction(
        txJobs.map((j) => j[0]),
        (tx) => {
          for (const [storeName, items, clearFirst] of txJobs) {
            const st = tx.objectStore(storeName);
            if (clearFirst) st.clear();
            for (const it of items) st.put(it);
          }
        }
      );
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
      initCompanyWeatherAlertsStore(),
      initWorkScreenTipsStore(),
      initKnownTailsStore(),
      initLotoConfigStore(),
      initHomeWorkspaceStore(),
      initTasksStore(),
      initToolLayoutStore(),
      initQuickPingsStore(),
      initCustomCalcsStore(),
      initToolPresetsStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore(),
      initDocsStore(),
      initAircraftStore()
    ]);

    if (plannedAircraft?.shouldPurgeAcPhotos) await deleteLocalPrefix("downlock/ac-photos");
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
      profileUnlocked: isProfileUnlocked(refreshedProf)
    };
  });
}
