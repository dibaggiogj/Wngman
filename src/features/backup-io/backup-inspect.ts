import type { z } from "zod";
import { strFromU8 } from "fflate";
import type { LocalDocFolder, LocalDocumentMeta } from "@entities/docs/store";
import type {
  CertificationCardPortable,
  WalletCardSide
} from "@entities/profile/certifications";
import {
  MASTER_PACK_ZIP_SCHEMA,
  parseMasterPackManifestStrict,
  validateAndBuildMasterPackPayload,
  type InspectedCompanyPackPayload,
  type ValidatedMasterPackManifest
} from "@features/backup-io/pack-schemas";
import {
  isSafeRelativeZipEntryPath,
  LibraryZipManifestSchema,
  LocalDocMetaSchema,
  LotoConfigSchema,
  pickSafeImportedProfilePreferences,
  TaskTemplateSchema,
  UnifiedFullBackupManifestSchema,
  WorkspaceBackupJsonSchema,
  type SafeProfilePreferencePatch,
  type ValidatedFullBackupManifest,
  type ValidatedLibraryManifest,
  type ValidatedWorkspaceJson
} from "@features/backup-io/backup-schemas";
import { extractZipTwoPassAsync } from "@features/backup-io/backup-zip-client";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";
import {
  normalizeStation3,
  readBlobBytesCompat,
  readBlobTextCompat,
  toIcaoStation
} from "@shared/lib/format";

export { readBlobBytesCompat, readBlobTextCompat };

export type ValidatedTaskInput = z.infer<typeof TaskTemplateSchema>;
export type ValidatedLotoInput = z.infer<typeof LotoConfigSchema>;

export interface PreparedBinaryDoc {
  readonly meta: LocalDocumentMeta;
  readonly bytes: Uint8Array | null;
}

export interface PreparedWalletPhoto {
  readonly cardId: string;
  readonly side: WalletCardSide;
  readonly bytes: Uint8Array;
}

export interface InspectedBackupPackage {
  readonly kind:
    | "full_zip"
    | "library_zip"
    | "company_pack_zip"
    | "workspace_json"
    | "single_item_json";
  readonly isFullZipBackup: boolean;
  readonly fileName: string;
  readonly includesProfile: boolean;
  readonly profileSummary: string;
  readonly docsCount: number;
  readonly tasksCount: number;
  readonly certCardsCount: number;
  readonly walletPhotosCount: number;
  readonly openAircraftCount: number;
  readonly workspace: ValidatedWorkspaceJson | null;
  readonly companyPack?: InspectedCompanyPackPayload;
  readonly folders: readonly Partial<LocalDocFolder>[];
  readonly docs: readonly PreparedBinaryDoc[];
  readonly tasks: readonly ValidatedTaskInput[];
  readonly lotoConfig: ValidatedLotoInput | null;
  readonly walletPhotos: readonly PreparedWalletPhoto[];
}

function formatProfilePreviewSummary(safePatch: SafeProfilePreferencePatch): string {
  const last = (safePatch.lastName ?? "").trim().toUpperCase();
  const init = (safePatch.firstInitial ?? "").trim().toUpperCase();
  const sta3 = normalizeStation3(safePatch.station ?? "");
  const icao = sta3 ? toIcaoStation(sta3) : "";
  if (!last && !sta3) return "NONE (LIBRARY ONLY)";
  const namePart = last ? (init ? `${last} ${init}` : last) : "PROFILE";
  return icao ? `${namePart} (${icao})` : namePart;
}

function countConfiguredPortableCerts(
  certs: readonly CertificationCardPortable[] | undefined,
  runTaxiExp: string | undefined
): number {
  if (!certs || certs.length === 0) return runTaxiExp?.trim() ? 1 : 0;
  return certs.filter((c) => !c.isBuiltIn || Boolean(c.expDate?.trim())).length;
}

function parseJsonStrict(rawText: string, label: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error(`CORRUPTED OR INVALID ${label} JSON`);
  }
}

async function inspectZipBackupBytes(
  fileName: string,
  archiveBytes: Uint8Array
): Promise<InspectedBackupPackage> {
  const holder: {
    full: ValidatedFullBackupManifest | null;
    lib: ValidatedLibraryManifest | null;
    packRaw: Record<string, unknown> | null;
    packParsed: ValidatedMasterPackManifest | null;
  } = { full: null, lib: null, packRaw: null, packParsed: null };

  const { files } = await extractZipTwoPassAsync({
    archiveBytes,
    resolveAllowedPathsFromManifest: (manifestBytes) => {
      const parsed = parseJsonStrict(strFromU8(manifestBytes), "MANIFEST") as Record<
        string,
        unknown
      >;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("INVALID DOWNLOCK HUD .ZIP — MALFORMED MANIFEST");
      }
      const schemaVal = String(parsed.schema ?? "");
      const paths: string[] = [];
      const addCheckedPath = (p: string): void => {
        if (!isSafeRelativeZipEntryPath(p)) {
          throw new Error("UNSAFE FILE PATH IN .ZIP MANIFEST BLOCKED");
        }
        paths.push(p);
      };

      if (
        schemaVal === "downlock_full_backup_zip_v1" ||
        schemaVal === "wngman_full_backup_zip_v1"
      ) {
        const check = UnifiedFullBackupManifestSchema.safeParse(parsed);
        if (!check.success) throw new Error("INVALID FULL BACKUP MANIFEST STRUCTURE");
        holder.full = check.data;
        addCheckedPath(check.data.workspaceEntryPath);
        for (const d of check.data.documents) {
          if (d.meta.kind !== "card" && d.zipEntryPath) addCheckedPath(d.zipEntryPath);
        }
        for (const wp of check.data.walletPhotos) addCheckedPath(wp.zipEntryPath);
        return Array.from(new Set(paths));
      }

      if (schemaVal === MASTER_PACK_ZIP_SCHEMA) {
        const checkedPack = parseMasterPackManifestStrict(parsed);
        holder.packRaw = parsed;
        holder.packParsed = checkedPack;
        if (checkedPack.fleetRosterFile) {
          addCheckedPath(checkedPack.fleetRosterFile);
        }
        for (const d of checkedPack.documents) {
          if (d.meta.kind !== "card" && d.zipEntryPath) addCheckedPath(d.zipEntryPath);
        }
        return Array.from(new Set(paths));
      }

      const libCheck = LibraryZipManifestSchema.safeParse(parsed);
      if (!libCheck.success) {
        throw new Error("UNSUPPORTED OR DAMAGED DOWNLOCK HUD .ZIP ARCHIVE");
      }
      holder.lib = libCheck.data;
      for (const d of libCheck.data.documents) {
        if (d.meta.kind !== "card" && d.zipEntryPath) addCheckedPath(d.zipEntryPath);
      }
      return Array.from(new Set(paths));
    }
  });

  const unpackManifestDocs = (
    entries: readonly { readonly meta: unknown; readonly zipEntryPath: string }[]
  ): PreparedBinaryDoc[] => {
    const out: PreparedBinaryDoc[] = [];
    for (const entry of entries) {
      const meta = entry.meta as LocalDocumentMeta;
      if (meta.kind === "card") {
        out.push({ meta, bytes: null });
        continue;
      }
      const bytes = entry.zipEntryPath ? files[entry.zipEntryPath] : undefined;
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
        throw new Error("MISSING OR OVERSIZED DOCUMENT BINARY IN .ZIP ARCHIVE");
      }
      out.push({ meta, bytes });
    }
    return out;
  };

  if (holder.full) {
    const fm = holder.full;
    const wsBytes = files[fm.workspaceEntryPath];
    if (!wsBytes) throw new Error("INVALID FULL BACKUP .ZIP — MISSING WORKSPACE.JSON");
    const wsParsed = WorkspaceBackupJsonSchema.safeParse(
      parseJsonStrict(strFromU8(wsBytes), "WORKSPACE")
    );
    if (!wsParsed.success) {
      throw new Error("INVALID WORKSPACE.JSON INSIDE FULL BACKUP .ZIP");
    }
    const ws = wsParsed.data;
    const { safePatch, certifications } = pickSafeImportedProfilePreferences(ws.profile);
    const preparedDocs = unpackManifestDocs(fm.documents);
    const preparedWallet: PreparedWalletPhoto[] = [];
    for (const wp of fm.walletPhotos) {
      const bytes = files[wp.zipEntryPath];
      if (bytes && bytes.byteLength > 0) {
        preparedWallet.push({ cardId: wp.cardId, side: wp.side, bytes });
      }
    }
    const tasks = ws.tasks ?? [];
    return {
      kind: "full_zip",
      isFullZipBackup: true,
      fileName,
      includesProfile: Boolean(ws.profile),
      profileSummary: formatProfilePreviewSummary(safePatch),
      docsCount: preparedDocs.length,
      tasksCount: tasks.length,
      certCardsCount: countConfiguredPortableCerts(certifications, safePatch.runTaxiExp),
      walletPhotosCount: preparedWallet.length,
      openAircraftCount: ws.openAircraft?.length ?? 0,
      workspace: ws,
      folders: fm.folders,
      docs: preparedDocs,
      tasks,
      lotoConfig: ws.lotoConfig ?? null,
      walletPhotos: preparedWallet
    };
  }

  if (holder.packRaw && holder.packParsed) {
    const companyPack = await validateAndBuildMasterPackPayload(holder.packRaw, files);
    return {
      kind: "company_pack_zip",
      isFullZipBackup: false,
      fileName,
      includesProfile: false,
      profileSummary: `COMPANY PACK (${companyPack.manifest.packName})`,
      docsCount: companyPack.manifest.documents.length,
      tasksCount: companyPack.manifest.tasks.length,
      certCardsCount: 0,
      walletPhotosCount: 0,
      openAircraftCount: 0,
      workspace: null,
      companyPack,
      folders: [],
      docs: [],
      tasks: [],
      lotoConfig: null,
      walletPhotos: []
    };
  }

  const lm = holder.lib!;
  const preparedDocs = unpackManifestDocs(lm.documents);
  return {
    kind: "library_zip",
    isFullZipBackup: false,
    fileName,
    includesProfile: false,
    profileSummary: "NONE (LIBRARY ONLY)",
    docsCount: preparedDocs.length,
    tasksCount: lm.tasks.length,
    certCardsCount: 0,
    walletPhotosCount: 0,
    openAircraftCount: 0,
    workspace: null,
    folders: lm.folders,
    docs: preparedDocs,
    tasks: lm.tasks,
    lotoConfig: lm.lotoConfig ?? null,
    walletPhotos: []
  };
}

function inspectJsonBackupText(
  fileName: string,
  rawText: string
): InspectedBackupPackage {
  const raw = parseJsonStrict(rawText, "BACKUP");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("INVALID DOWNLOCK HUD .JSON BACKUP FILE");
  }
  const obj = raw as Record<string, unknown>;

  if (obj.schema === "downlock_workspace_v2" || obj.schema === "wngman_workspace_v2") {
    const wsCheck = WorkspaceBackupJsonSchema.safeParse(obj);
    if (!wsCheck.success) throw new Error("INVALID DOWNLOCK HUD WORKSPACE .JSON STRUCTURE");
    const ws = wsCheck.data;
    const { safePatch, certifications } = pickSafeImportedProfilePreferences(ws.profile);
    const tasks = ws.tasks ?? [];
    return {
      kind: "workspace_json",
      isFullZipBackup: false,
      fileName,
      includesProfile: Boolean(ws.profile),
      profileSummary: formatProfilePreviewSummary(safePatch),
      docsCount: 0,
      tasksCount: tasks.length,
      certCardsCount: countConfiguredPortableCerts(certifications, safePatch.runTaxiExp),
      walletPhotosCount: 0,
      openAircraftCount: ws.openAircraft?.length ?? 0,
      workspace: ws,
      folders: [],
      docs: [],
      tasks,
      lotoConfig: ws.lotoConfig ?? null,
      walletPhotos: []
    };
  }

  if ((obj.kind === "wngman_card_v2" || obj.kind === "downlock_card_v2") && obj.doc) {
    const docCheck = LocalDocMetaSchema.safeParse(obj.doc);
    if (!docCheck.success || docCheck.data.kind !== "card") {
      throw new Error("INVALID QUICK REF CARD .JSON FILE");
    }
    return {
      kind: "single_item_json",
      isFullZipBackup: false,
      fileName,
      includesProfile: false,
      profileSummary: "NONE (QUICK REF CARD)",
      docsCount: 1,
      tasksCount: 0,
      certCardsCount: 0,
      walletPhotosCount: 0,
      openAircraftCount: 0,
      workspace: null,
      folders: [],
      docs: [{ meta: docCheck.data as LocalDocumentMeta, bytes: null }],
      tasks: [],
      lotoConfig: null,
      walletPhotos: []
    };
  }

  if (
    typeof obj.title === "string" &&
    (Array.isArray(obj.lotoSteps) ||
      Array.isArray(obj.cowlSteps) ||
      Array.isArray(obj.noteSteps))
  ) {
    const taskCheck = TaskTemplateSchema.safeParse(obj);
    if (!taskCheck.success) throw new Error("INVALID TASK TEMPLATE .JSON FILE");
    return {
      kind: "single_item_json",
      isFullZipBackup: false,
      fileName,
      includesProfile: false,
      profileSummary: "NONE (SINGLE TASK)",
      docsCount: 0,
      tasksCount: 1,
      certCardsCount: 0,
      walletPhotosCount: 0,
      openAircraftCount: 0,
      workspace: null,
      folders: [],
      docs: [],
      tasks: [taskCheck.data],
      lotoConfig: null,
      walletPhotos: []
    };
  }

  if (Array.isArray(obj.lotoTypes) || Array.isArray(obj.doorDefinitions)) {
    const lotoCheck = LotoConfigSchema.safeParse(obj);
    if (!lotoCheck.success) throw new Error("INVALID LOTO & DOOR CONFIG .JSON FILE");
    return {
      kind: "single_item_json",
      isFullZipBackup: false,
      fileName,
      includesProfile: false,
      profileSummary: "NONE (LOTO & DOOR CONFIG)",
      docsCount: 0,
      tasksCount: 0,
      certCardsCount: 0,
      walletPhotosCount: 0,
      openAircraftCount: 0,
      workspace: null,
      folders: [],
      docs: [],
      tasks: [],
      lotoConfig: lotoCheck.data,
      walletPhotos: []
    };
  }

  throw new Error("INVALID DOWNLOCK HUD WORKSPACE .JSON FILE");
}

export async function inspectBackupFile(file: File): Promise<InspectedBackupPackage> {
  const safeName =
    typeof file.name === "string" && file.name.trim()
      ? file.name.trim()
      : "backup";
  const lowerName = safeName.toLowerCase();
  let isZip = lowerName.endsWith(".zip");
  if (!isZip && !lowerName.endsWith(".json")) {
    if (typeof file.slice === "function") {
      const head = await readBlobBytesCompat(file.slice(0, 4));
      isZip = head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
    } else if (
      typeof file.arrayBuffer === "function" &&
      typeof file.text !== "function"
    ) {
      isZip = true;
    }
  }
  if (isZip) {
    if (file.size > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
      throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
    }
    return inspectZipBackupBytes(safeName, await readBlobBytesCompat(file));
  }
  if (file.size > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES) {
    throw new Error("WORKSPACE .JSON EXCEEDS 10 MB LIMIT");
  }
  return inspectJsonBackupText(safeName, await readBlobTextCompat(file));
}
