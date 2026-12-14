import {
  LIB_DOCS_DIR,
  normalizeQuickRefCardBody,
  type LocalDocFolder,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  getCompanyEtopsPrefs,
  initCompanyPackPrefsStore,
  planPackRosterAndEtopsRecords,
  sanitizeCompanyEtopsPrefsRecord,
  sanitizeCompanyFleetRosterEntries,
  type CompanyFleetRosterEntry,
  type StoredCompanyEtopsPrefsRecord,
  type StoredCompanyFleetRosterRecord
} from "@entities/profile/company-pack-prefs";
import {
  getProfile,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import { sanitizeKnownCompanyFleets } from "@features/backup-io/pack-etops-roster";
import type {
  InspectedCompanyPackPayload,
  ValidatedMasterPackManifest
} from "@features/backup-io/pack-schemas";
import {
  getCarrierOptionByCode,
  sanitizeCarrierFilterCodes
} from "@shared/config/carriers";
import { ATA_CHAPTERS } from "@shared/config/constants";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  normalizeFleetCode
} from "@shared/config/fleets";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  isDefaultAllEtopsScope,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  type EtopsMode,
  type EtopsScopeValue
} from "@shared/lib/etops-rules";
import { makeId } from "@shared/lib/format";
import { deleteLocalBinary, readLocalBinary, writeLocalBinary } from "@shared/storage/opfs";

const COMMERCIAL_FLEET_SET = new Set<string>(
  COMMERCIAL_OEM_GROUPS.flatMap((g) => g.fleets)
);
const GA_FLEET_SET = new Set<string>(GA_OEM_GROUPS.flatMap((g) => g.fleets));

export interface CompanyPackProfilePreviewInfo {
  readonly operatedFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly carrierDisplayLabel: string;
  readonly fleetRosterCount: number;
  readonly etopsMode: EtopsMode;
  readonly etopsTailCount: number;
  readonly isFirstRunPreLock: boolean;
  readonly v2DeltaNotice: string | null;
}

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
): { readonly kind: "pdf" | "image"; readonly ext: string; readonly mimeType: string } {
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

export function computeCompanyPackProfilePreviewInfo(
  payload: InspectedCompanyPackPayload
): CompanyPackProfilePreviewInfo {
  const { manifest, fleetRoster } = payload;
  const operatedFleets = sanitizeKnownCompanyFleets(manifest.companyProfile?.companyFleets);
  const carrierFilter = manifest.companyProfile?.carrierFilter
    ? (sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])[0] ?? null)
    : null;
  const carrierDisplayLabel =
    (carrierFilter && getCarrierOptionByCode(carrierFilter)?.label) || carrierFilter || "NONE";

  const etopsMode: EtopsMode =
    manifest.etopsConfig?.mode === "by_tail" ? "by_tail" : "none";
  const fleetRosterCount = fleetRoster.length;
  const etopsTailCount =
    etopsMode === "by_tail" ? fleetRoster.filter((e) => Boolean(e.etops)).length : 0;

  const prof = getProfile();
  const isFirstRunPreLock = !isProfileUnlocked(prof);
  let v2DeltaNotice: string | null = null;

  if (!isFirstRunPreLock) {
    const prevPrefs = getCompanyEtopsPrefs();
    const notices: string[] = [];
    if (
      operatedFleets.length > 0 &&
      JSON.stringify(prevPrefs.companyFleets) !== JSON.stringify(operatedFleets)
    ) {
      const missingFromMine = operatedFleets.filter((fl) => !prof.myFleets.fleets.includes(fl));
      if (missingFromMine.length > 0) {
        notices.push(
          `PACK FLEETS INCLUDE ${missingFromMine.join(", ")} (YOUR MY FLEETS STAY UNCHANGED)`
        );
      } else if (prevPrefs.activePackId === manifest.packId) {
        notices.push(
          `PACK OPERATED FLEETS: ${operatedFleets.join(", ")} (YOUR MY FLEETS STAY UNCHANGED)`
        );
      }
    }
    if (
      carrierFilter &&
      prevPrefs.carrierFilter !== carrierFilter &&
      !prof.carrierFilter.includes(carrierFilter)
    ) {
      notices.push(
        `PACK CARRIER FILTER: ${carrierDisplayLabel} (YOUR CARRIER FILTER STAYS UNCHANGED)`
      );
    }
    if (notices.length > 0) v2DeltaNotice = notices.join(" • ");
  }

  return {
    operatedFleets,
    carrierFilter,
    carrierDisplayLabel,
    fleetRosterCount,
    etopsMode,
    etopsTailCount,
    isFirstRunPreLock,
    v2DeltaNotice
  };
}

export function planCompanyPackRosterAndPrefs(
  payload: InspectedCompanyPackPayload,
  nowMs: number
): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord;
} {
  const { manifest, fleetRoster } = payload;
  const etopsMode: EtopsMode =
    manifest.etopsConfig?.mode === "by_tail" ? "by_tail" : "none";
  const rawChapters = manifest.etopsConfig?.etopsAtaChapters;
  const incomingAtaChapters =
    etopsMode === "by_tail"
      ? rawChapters !== undefined
        ? normalizeEtopsAtaChaptersList(rawChapters)
        : [...DEFAULT_ETOPS_ATA_PRESET]
      : [];
  const companyFleets = sanitizeKnownCompanyFleets(manifest.companyProfile?.companyFleets);
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  const incomingRoster: CompanyFleetRosterEntry[] = fleetRoster.map((entry) => ({
    tail: entry.tail,
    ...(entry.nose ? { nose: entry.nose } : {}),
    fleet: entry.fleet,
    etops: etopsMode === "by_tail" ? Boolean(entry.etops) : false,
    packId: manifest.packId
  }));

  return planPackRosterAndEtopsRecords({
    packId: manifest.packId,
    incomingRoster,
    incomingMode: etopsMode,
    incomingAtaChapters,
    incomingCompanyFleets: companyFleets,
    incomingCarrierFilter: carrierCodes[0] ?? null,
    nowMs
  });
}

export async function applyFirstRunCompanyPackProfilePrefill(
  manifest: ValidatedMasterPackManifest
): Promise<boolean> {
  const prof = getProfile();
  if (isProfileUnlocked(prof)) return false;

  const companyFleets = sanitizeKnownCompanyFleets(manifest.companyProfile?.companyFleets);
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  if (companyFleets.length === 0 && carrierCodes.length === 0) return false;

  const hasComm = companyFleets.some((f) => COMMERCIAL_FLEET_SET.has(f));
  const hasGa = companyFleets.some((f) => GA_FLEET_SET.has(f));
  await updateProfile({
    ...(companyFleets.length > 0
      ? {
          myFleets: {
            commercialEnabled: prof.myFleets.commercialEnabled || hasComm || !hasGa,
            gaEnabled: prof.myFleets.gaEnabled || hasGa,
            fleets: companyFleets
          }
        }
      : {}),
    ...(carrierCodes.length > 0 ? { carrierFilter: carrierCodes } : {})
  });
  return true;
}

export function sanitizeBackupCompanyRecords(
  rawRoster: unknown,
  rawPrefs: unknown,
  nowMs: number
): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord | null;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord | null;
} {
  const rosterRecord: StoredCompanyFleetRosterRecord | null =
    rawRoster !== undefined
      ? {
          key: COMPANY_FLEET_ROSTER_IDB_KEY,
          entries: sanitizeCompanyFleetRosterEntries(rawRoster),
          updatedAt: nowMs
        }
      : null;
  const prefsRecord: StoredCompanyEtopsPrefsRecord | null =
    rawPrefs !== undefined
      ? sanitizeCompanyEtopsPrefsRecord(rawPrefs, nowMs)
      : null;
  return { rosterRecord, prefsRecord };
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
      const cleanAta = normalizePackAta(entry.meta.ataChapter);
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
      const opfsPath = `${LIB_DOCS_DIR}/${docId}.${ext}`;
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

  return {
    nextDocs,
    nextFolders,
    rollbackOpfs,
    cleanupOrphanOpfs: async () => {
      for (const oldPath of opfsToCleanup) {
        if (!survivingOpfs.has(oldPath)) await deleteLocalBinary(oldPath).catch(() => {});
      }
    }
  };
}

export {
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  initCompanyPackPrefsStore
};
