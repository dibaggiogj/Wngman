import type { StoredLocalDocPrefsRecord } from "@entities/docs/local-doc-prefs";
import { buildDetachedPersonalLabel } from "@entities/docs/pack-detach";
import {
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore,
  PHONE_BOOK_IDB_KEY,
  PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  type PhoneContactRecord,
  type PhoneLinksPackCategoryMeta,
  type QuickLinkRecord,
  type StoredPhoneBookRecord,
  type StoredPhoneLinksPackMetaRecord,
  type StoredQuickLinksRecord
} from "@entities/docs/phone-links";
import {
  initDocsStore,
  LIB_DOCS_DIR,
  normalizeQuickRefCardBody,
  type LocalDocFolder,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  initLotoConfigStore,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  initCompanyPackPrefsStore,
  type StoredCompanyEtopsPrefsRecord,
  type StoredCompanyFleetRosterRecord
} from "@entities/profile/company-pack-prefs";
import {
  initTasksStore,
  sanitizeTaskRecord,
  type TaskConflictResolution,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  COMPANY_WEATHER_ALERTS_IDB_KEY,
  initCompanyWeatherAlertsStore,
  type CompanyWeatherAlertRule,
  type StoredCompanyWeatherAlertsRecord
} from "@entities/weather-alerts/store";
import type {
  InspectedCompanyPackPayload,
  ValidatedMasterPackManifest
} from "@features/backup-io/pack-schemas";
import { ATA_CHAPTERS, IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import {
  isDefaultAllEtopsScope,
  normalizeItemEtopsScope,
  type EtopsScopeValue
} from "@shared/lib/etops-rules";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbRunReadwriteTransaction } from "@shared/storage/idb";
import {
  deleteLocalBinary,
  readLocalBinary,
  writeLocalBinary
} from "@shared/storage/opfs";

export function resolveNormalizedDocEtopsScope(
  isGeneral: boolean,
  rawScope: EtopsScopeValue | undefined
): EtopsScopeValue | undefined {
  if (isGeneral || !rawScope || isDefaultAllEtopsScope(rawScope)) {
    return undefined;
  }
  return normalizeItemEtopsScope(rawScope);
}

export function areDocEtopsScopesEqual(
  a: EtopsScopeValue | undefined,
  b: EtopsScopeValue | undefined
): boolean {
  const normA = normalizeItemEtopsScope(a);
  const normB = normalizeItemEtopsScope(b);
  return normA.etops === normB.etops && normA.nonEtops === normB.nonEtops;
}

export function normalizePackAta(raw: string): string {
  const upper = raw.trim().toUpperCase();
  return ATA_CHAPTERS.includes(upper) ? upper : upper.slice(0, 36) || "GENERAL";
}

export function resolveBackupDocExtAndMime(
  kind: LocalDocumentMeta["kind"],
  fileName: string,
  mimeRaw: string
): {
  readonly kind: "pdf" | "image";
  readonly ext: string;
  readonly mimeType: string;
} {
  const n = fileName.trim().toLowerCase();
  const m = mimeRaw.trim().toLowerCase();
  if (kind === "pdf" || m.includes("pdf") || n.endsWith(".pdf")) {
    return { kind: "pdf", ext: "pdf", mimeType: "application/pdf" };
  }
  if (m.includes("png") || n.endsWith(".png")) {
    return { kind: "image", ext: "png", mimeType: "image/png" };
  }
  if (m.includes("webp") || n.endsWith(".webp")) {
    return { kind: "image", ext: "webp", mimeType: "image/webp" };
  }
  return { kind: "image", ext: "jpg", mimeType: "image/jpeg" };
}

export async function stageCompanyPackDocsAndFolders(
  payload: InspectedCompanyPackPayload,
  plan: {
    readonly activeIncDocs: ValidatedMasterPackManifest["documents"];
    readonly prevPackDocs: ReadonlyMap<string, LocalDocumentMeta>;
    readonly retiredPackDocs: readonly LocalDocumentMeta[];
    readonly untouchedDocs: readonly LocalDocumentMeta[];
    readonly untouchedFolders: readonly LocalDocFolder[];
    readonly activePackFolders: readonly LocalDocFolder[];
    readonly retiredPackFolders: readonly LocalDocFolder[];
    readonly folderRemap: ReadonlyMap<string, string>;
  },
  nowMs: number
): Promise<{
  readonly nextDocs: LocalDocumentMeta[];
  readonly nextFolders: LocalDocFolder[];
  readonly rollbackOpfs: () => Promise<void>;
  readonly cleanupOrphanOpfs: () => Promise<void>;
}> {
  const { manifest } = payload;
  const activePackDocs: LocalDocumentMeta[] = [];
  const stagedNewOpfs: string[] = [];
  const overwrittenOpfs: {
    readonly path: string;
    readonly prevBytes: ArrayBuffer;
  }[] = [];
  const opfsToCleanup = new Set<string>();
  const rollbackOpfs = async (): Promise<void> => {
    for (const p of stagedNewOpfs) await deleteLocalBinary(p).catch(() => {});
    for (const b of overwrittenOpfs) {
      await writeLocalBinary(b.path, b.prevBytes).catch(() => {});
    }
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
      const cleanTitle =
        entry.meta.title.trim().toUpperCase().slice(0, 80) || "DOCUMENT";
      const cleanAta = normalizePackAta(entry.meta.ataChapter);
      const eff = Array.from(
        new Set(
          entry.meta.effectivity
            .map((f) => normalizeFleetCode(f))
            .filter(Boolean)
        )
      );
      const isGeneral = Boolean(entry.meta.isGeneral) || eff.length === 0;
      const docScope = resolveNormalizedDocEtopsScope(
        isGeneral,
        entry.meta.etopsScope
      );
      const cleanNotes = String(entry.meta.notes ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 2_000);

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
      const opfsPath = `${LIB_DOCS_DIR}/${docId}.${ext}`;
      if (!prev || prev.sha256 !== entry.sha256 || prev.opfsPath !== opfsPath) {
        const prevDisk = await readLocalBinary(opfsPath);
        if (prevDisk) {
          overwrittenOpfs.push({ path: opfsPath, prevBytes: prevDisk });
        } else {
          stagedNewOpfs.push(opfsPath);
        }
        await writeLocalBinary(opfsPath, bytes);
        if (prev?.opfsPath && prev.opfsPath !== opfsPath) {
          opfsToCleanup.add(prev.opfsPath);
        }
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

  for (const r of plan.retiredPackDocs) {
    if (r.opfsPath) opfsToCleanup.add(r.opfsPath);
  }
  const nextDocs = [...plan.untouchedDocs, ...activePackDocs];
  const survivingOpfs = new Set(nextDocs.map((d) => d.opfsPath).filter(Boolean));

  const usedFolders = new Set(nextDocs.map((d) => d.folderId).filter(Boolean));
  const detachRetired = (
    f: LocalDocFolder,
    parentId: string | null
  ): LocalDocFolder => ({
    id: f.id,
    name: f.name,
    parentId,
    createdAt: f.createdAt,
    updatedAt: nowMs
  });
  const keptRetiredSub = plan.retiredPackFolders
    .filter((f) => f.parentId !== null && usedFolders.has(f.id))
    .map((f) => detachRetired(f, f.parentId));
  const subParents = new Set(
    [...plan.untouchedFolders, ...plan.activePackFolders, ...keptRetiredSub]
      .map((f) => f.parentId)
      .filter(Boolean)
  );
  const keptRetiredRoot = plan.retiredPackFolders
    .filter(
      (f) =>
        f.parentId === null && (usedFolders.has(f.id) || subParents.has(f.id))
    )
    .map((f) => detachRetired(f, null));
  const nextFolders = [
    ...plan.untouchedFolders,
    ...plan.activePackFolders,
    ...keptRetiredSub,
    ...keptRetiredRoot
  ];

  return {
    nextDocs,
    nextFolders,
    rollbackOpfs,
    cleanupOrphanOpfs: async () => {
      for (const oldPath of opfsToCleanup) {
        if (!survivingOpfs.has(oldPath)) {
          await deleteLocalBinary(oldPath).catch(() => {});
        }
      }
    }
  };
}

export function computeCanonicalTaskFingerprint(
  task: TaskTemplateRecord
): string {
  const scope = normalizeItemEtopsScope(task.etopsScope);
  const override = task.etopsSignificantOverride ?? "auto";
  return JSON.stringify({
    title: task.title,
    ataChapter: task.ataChapter,
    allFleets: task.allFleets,
    effectivity: [...task.effectivity].sort(),
    ...(scope.etops && scope.nonEtops ? {} : { etopsScope: scope }),
    ...(override !== "auto" ? { etopsSignificantOverride: override } : {}),
    lotoSteps: task.lotoSteps.map((s) => ({
      type: s.type,
      location: s.location,
      description: s.description,
      panel: s.panel ?? "",
      gridRow: s.gridRow ?? "",
      gridCol: s.gridCol ?? "",
      gridLoc: s.gridLoc ?? "",
      custom: Object.keys(s.custom)
        .filter((k) => k.trim().toUpperCase() !== "_ETOPS_SIG")
        .sort()
        .map((k) => [k, s.custom[k]])
    })),
    cowlSteps: task.cowlSteps.map((c) => [c.cardId, c.label]),
    noteSteps: task.noteSteps.map((n) => n.text)
  });
}

export function planTaskTemplatesRestore(
  incoming: readonly Partial<TaskTemplateRecord>[],
  existing: readonly TaskTemplateRecord[],
  resolution: TaskConflictResolution = "keep_both"
): {
  readonly nextTasks: readonly TaskTemplateRecord[];
  readonly importedCount: number;
  readonly autoMergedIdenticalCount: number;
  readonly conflictingTitles: readonly string[];
} {
  const byId = new Map<string, TaskTemplateRecord>();
  const byTitle = new Map<string, TaskTemplateRecord>();
  for (const loc of existing) {
    byId.set(loc.id, loc);
    if (!byTitle.has(loc.title)) byTitle.set(loc.title, loc);
  }
  let importedCount = 0;
  let autoMergedIdenticalCount = 0;
  const conflictingTitles: string[] = [];

  for (const raw of incoming) {
    if (!raw || typeof raw.title !== "string" || !raw.title.trim()) continue;
    const clean = sanitizeTaskRecord({ ...raw, title: raw.title });
    if (!clean) continue;

    const localMatch = byId.get(clean.id) ?? byTitle.get(clean.title);
    if (!localMatch) {
      byId.set(clean.id, clean);
      byTitle.set(clean.title, clean);
      importedCount += 1;
      continue;
    }
    if (
      computeCanonicalTaskFingerprint(localMatch) ===
      computeCanonicalTaskFingerprint(clean)
    ) {
      autoMergedIdenticalCount += 1;
      continue;
    }
    conflictingTitles.push(localMatch.title);
    const cannotOverwriteCompany =
      hasCompanyPackOwnership(localMatch) && !hasCompanyPackOwnership(clean);
    if (resolution === "overwrite" && !cannotOverwriteCompany) {
      const overwritten: TaskTemplateRecord = { ...clean, id: localMatch.id };
      byId.set(localMatch.id, overwritten);
      byTitle.set(overwritten.title, overwritten);
    } else {
      let freshId = makeId("task");
      while (byId.has(freshId)) freshId = makeId("task");
      const title = cannotOverwriteCompany
        ? buildDetachedPersonalLabel(clean.title, new Set(byTitle.keys()), 72)
        : clean.title;
      const copy: TaskTemplateRecord = { ...clean, id: freshId, title };
      byId.set(freshId, copy);
      byTitle.set(title, copy);
    }
    importedCount += 1;
  }

  return {
    nextTasks: Array.from(byId.values()).sort((a, b) =>
      a.title.localeCompare(b.title)
    ),
    importedCount,
    autoMergedIdenticalCount,
    conflictingTitles: Array.from(new Set(conflictingTitles))
  };
}

export async function commitCompanyPackStoresTx(params: {
  readonly phones: readonly PhoneContactRecord[];
  readonly links: readonly QuickLinkRecord[];
  readonly packs: readonly PhoneLinksPackCategoryMeta[];
  readonly localDocPrefs?: StoredLocalDocPrefsRecord;
  readonly rosterRecord: StoredCompanyFleetRosterRecord;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord;
  readonly lotoConfig: LotoConfigRecord;
  readonly tasks: readonly TaskTemplateRecord[];
  readonly folders: readonly LocalDocFolder[];
  readonly docs: readonly LocalDocumentMeta[];
  readonly weatherAlerts?: readonly CompanyWeatherAlertRule[];
  readonly nowMs: number;
}): Promise<void> {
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
      profStore.put({
        key: PHONE_BOOK_IDB_KEY,
        items: params.phones,
        updatedAt: params.nowMs
      } satisfies StoredPhoneBookRecord);
      profStore.put({
        key: QUICK_LINKS_IDB_KEY,
        items: params.links,
        updatedAt: params.nowMs
      } satisfies StoredQuickLinksRecord);
      profStore.put({
        key: PHONE_LINKS_PACK_META_IDB_KEY,
        packs: params.packs,
        updatedAt: params.nowMs
      } satisfies StoredPhoneLinksPackMetaRecord);
      if (params.localDocPrefs) profStore.put(params.localDocPrefs);
      profStore.put(params.rosterRecord);
      profStore.put(params.prefsRecord);
      profStore.put({
        key: COMPANY_WEATHER_ALERTS_IDB_KEY,
        items: params.weatherAlerts ?? [],
        updatedAt: params.nowMs
      } satisfies StoredCompanyWeatherAlertsRecord);
      tx.objectStore(IDB_STORES.LOTO_CONFIG).put(params.lotoConfig);
      for (const [name, rows] of [
        [IDB_STORES.TASK_TEMPLATES, params.tasks],
        [IDB_STORES.DOC_FOLDERS, params.folders],
        [IDB_STORES.DOCS_META, params.docs]
      ] as const) {
        const st = tx.objectStore(name);
        st.clear();
        for (const r of rows) st.put(r);
      }
    }
  );
}

export async function reloadCompanyPackStoresAndBroadcast(
  beforeBroadcast?: () => Promise<void>
): Promise<void> {
  await Promise.all([
    initCompanyPackPrefsStore(),
    initCompanyWeatherAlertsStore(),
    initLotoConfigStore(),
    initTasksStore(),
    initPhoneBookStore(),
    initQuickLinksStore(),
    initPhoneLinksPackMetaStore(),
    initDocsStore()
  ]);
  await beforeBroadcast?.();
  emitAppEvent("library_changed", { scope: "all" });
  broadcastTabStoreMutation("all");
}
