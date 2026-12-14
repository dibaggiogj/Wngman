import { strFromU8, strToU8 } from "fflate";
import { normalizeQuickRefCardBody } from "@entities/docs/folders";
import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  isSafeRelativeZipEntryPath,
  LibraryZipManifestSchema
} from "@features/backup-io/backup-schemas";
import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync,
  executeZipBuildSync,
  type ZipBuildEntryInput
} from "@features/backup-io/backup-zip.worker";
import {
  parsePackChangelogJsonStrict,
  planChangelogOnCompile,
  serializePackChangelogJson,
  snapshotFromStudioPack,
  type PackChangelogReleaseEntry,
  type StudioComparablePackSnapshot
} from "@pages/studio/studio-changelog";
import {
  DEFAULT_STUDIO_CATEGORIES,
  FLEET_ROSTER_FILENAME,
  isDefaultAllEtopsScope,
  MASTER_PACK_ZIP_SCHEMA,
  PACK_CHANGELOG_FILENAME,
  parseFleetRosterJsonStrict,
  parseStudioMasterManifestStrict,
  parseStudioTaskFile,
  serializeFleetRosterJson,
  type ValidatedFleetRosterEntry,
  type ValidatedPackTaskEntry,
  type ValidatedStudioMasterManifest
} from "@pages/studio/studio-schemas";
import {
  formatTodayStudioVersion,
  slugifyStudioPackId,
  type StudioDocumentItem,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";

function parseJsonTextStrict(raw: string, fileLabel: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`INVALID JSON IN ${fileLabel}`);
  }
}

export function formatMasterPackReleaseFilename(pack: {
  readonly packId: string;
  readonly version: string;
  }): string {
  const safeId = pack.packId.replace(/[^A-Za-z0-9._-]/g, "-");
  const safeVer = pack.version.replace(/[^A-Za-z0-9._-]/g, ".");
  return `downlock-pack-${safeId}-v${safeVer}.zip`;
}

export interface CompileMasterPackZipOptions {
  readonly releaseNotes?: string;
  readonly compiledAt?: string;
}

export interface CompiledMasterPackZipArtifact {
  readonly zipBytes: Uint8Array;
  readonly activeEntries: PackChangelogReleaseEntry[];
  readonly overflowEntries: PackChangelogReleaseEntry[];
  readonly latestEntry: PackChangelogReleaseEntry;
  readonly currentSnap: StudioComparablePackSnapshot;
}

export async function compileMasterPackZipWithChangelog(
  pack: StudioWorkspacePack,
  options?: CompileMasterPackZipOptions
): Promise<CompiledMasterPackZipArtifact> {
  const compiledAt = options?.compiledAt ?? new Date().toISOString();
  const etopsEnabled = pack.etopsConfig.mode === "by_tail";
  const zipEntries: ZipBuildEntryInput[] = [];
  const manifestDocs: ValidatedStudioMasterManifest["documents"] = [];
  const resolvedDocs: StudioDocumentItem[] = [];

  for (const doc of pack.documents) {
    const includeEtopsScope =
      etopsEnabled &&
      !doc.allFleets &&
      Boolean(doc.etopsScope) &&
      !isDefaultAllEtopsScope(doc.etopsScope);

    if (doc.kind === "card") {
      const normalizedBody = normalizeQuickRefCardBody(doc.cardBody, 20_000);
      const bodyBytes = strToU8(normalizedBody);
      const sha256 = doc.sha256 || (await sha256Hex(bodyBytes));
      resolvedDocs.push(doc.sha256 ? doc : { ...doc, sha256 });
      manifestDocs.push({
        packItemId: doc.packItemId,
        zipEntryPath: "",
        sha256,
        meta: {
          id: doc.packItemId,
          kind: "card",
          title: doc.title,
          ataChapter: doc.ata,
          isGeneral: doc.allFleets,
          effectivity: doc.allFleets ? [] : [...doc.fleets],
          ...(includeEtopsScope ? { etopsScope: doc.etopsScope } : {}),
          folderId: doc.folderId,
          pinned: doc.pinned,
          notes: doc.notes,
          cardBody: normalizedBody,
          fileName: "",
          mimeType: "text/plain",
          fileSize: bodyBytes.byteLength
        }
      });
      continue;
    }

    if (!doc.binaryBytes || doc.binaryBytes.byteLength === 0) {
      throw new Error(`MISSING BINARY CONTENT FOR "${doc.title}"`);
    }
    const ext =
      doc.kind === "pdf"
        ? "pdf"
        : doc.mimeType.includes("png")
          ? "png"
          : doc.mimeType.includes("webp")
            ? "webp"
            : "jpg";
    const safeEntryId = doc.packItemId.replace(/[^A-Za-z0-9._-]/g, "_");
    const zipEntryPath = `files/${safeEntryId}.${ext}`;
    const sha256 = doc.sha256 || (await sha256Hex(doc.binaryBytes));
    resolvedDocs.push(doc.sha256 ? doc : { ...doc, sha256 });

    zipEntries.push({
      path: zipEntryPath,
      data: doc.binaryBytes,
      compress: false
    });

    manifestDocs.push({
      packItemId: doc.packItemId,
      zipEntryPath,
      sha256,
      meta: {
        id: doc.packItemId,
        kind: doc.kind,
        title: doc.title,
        ataChapter: doc.ata,
        isGeneral: doc.allFleets,
        effectivity: doc.allFleets ? [] : [...doc.fleets],
        ...(includeEtopsScope ? { etopsScope: doc.etopsScope } : {}),
        folderId: doc.folderId,
        pinned: doc.pinned,
        notes: doc.notes,
        cardBody: "",
        fileName: doc.fileName || `${safeEntryId}.${ext}`,
        mimeType: doc.mimeType,
        fileSize: doc.binaryBytes.byteLength
      }
    });
  }

  const exportedRoster: ValidatedFleetRosterEntry[] = etopsEnabled
    ? pack.fleetRoster
    : pack.fleetRoster.map((r) => ({ ...r, etops: false }));

  let fleetRosterSha256: string | undefined;
  if (exportedRoster.length > 0) {
    const rosterBytes = strToU8(serializeFleetRosterJson(exportedRoster));
    fleetRosterSha256 = await sha256Hex(rosterBytes);
    zipEntries.push({
      path: FLEET_ROSTER_FILENAME,
      data: rosterBytes,
      compress: true
    });
  }

  const exportedTasks: ValidatedPackTaskEntry[] = etopsEnabled
    ? pack.tasks
    : pack.tasks.map((t) => {
        const {
          etopsScope: _scope,
          etopsSignificantOverride: _sig,
          ...rest
        } = t;
        return rest;
      });

  const exportedEtopsConfig = etopsEnabled
    ? pack.etopsConfig
    : { mode: "none" as const, etopsAtaChapters: [] };

  pack.documents = resolvedDocs;
  const currentSnap = snapshotFromStudioPack(pack);
  const planned = planChangelogOnCompile({
    version: pack.version,
    compiledAt,
    releaseNotes: options?.releaseNotes,
    currentSnap,
    autoBaselineSnap: pack.autoBaseline ?? null,
    previousBaselineSnap: pack.previousBaseline,
    existingActiveEntries: pack.changelogEntries ?? []
  });

  const changelogBytes = strToU8(
    serializePackChangelogJson(pack.packId, planned.activeEntries)
  );
  const changelogSha256 = await sha256Hex(changelogBytes);
  zipEntries.push({
    path: PACK_CHANGELOG_FILENAME,
    data: changelogBytes,
    compress: true
  });

  const hasCompanyProfile =
    pack.companyProfile.companyFleets.length > 0 ||
    pack.companyProfile.carrierFilter !== null;
  const etopsTailCount = etopsEnabled
    ? exportedRoster.filter((r) => r.etops).length
    : 0;

  const rawManifest = {
    schema: MASTER_PACK_ZIP_SCHEMA,
    packId: pack.packId,
    packName: pack.packName,
    version: pack.version,
    compiledAt,
    ...(pack.packDownloadUrl ? { packDownloadUrl: pack.packDownloadUrl } : {}),
    ...(hasCompanyProfile ? { companyProfile: pack.companyProfile } : {}),
    etopsConfig: exportedEtopsConfig,
    ...(exportedRoster.length > 0
      ? {
          fleetRosterFile: FLEET_ROSTER_FILENAME,
          fleetRosterSha256,
          fleetRosterCount: exportedRoster.length,
          etopsTailCount
        }
      : {}),
    changelogFile: PACK_CHANGELOG_FILENAME,
    changelogSha256,
    changelogCount: planned.activeEntries.length,
    categories: [...pack.categories],
    stations: [...pack.stations],
    activeFolderIds: pack.folders.map((f) => f.packItemId),
    activeDocIds: manifestDocs.map((d) => d.packItemId),
    activeTaskIds: exportedTasks.map((t) => t.packItemId),
    activePhoneIds: pack.phoneBook.map((p) => p.packItemId),
    activeLinkIds: pack.links.map((l) => l.packItemId),
    folders: pack.folders.map((f) => ({
      id: f.id,
      packItemId: f.packItemId,
      name: f.name,
      parentId: f.parentId
    })),
    documents: manifestDocs,
    lotoConfig: pack.lotoConfig,
    tasks: exportedTasks,
    phoneBook: pack.phoneBook,
    links: pack.links
  };

  const validatedManifest = parseStudioMasterManifestStrict(rawManifest);
  const manifestBytes = strToU8(JSON.stringify(validatedManifest, null, 2));
  if (manifestBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_MANIFEST_BYTES) {
    throw new Error("PACK MANIFEST.JSON EXCEEDS 1 MB SAFETY CAP");
  }

  zipEntries.push({
    path: "manifest.json",
    data: manifestBytes,
    compress: true
  });

  const zipped = executeZipBuildSync(zipEntries);
  if (zipped.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("COMPILED PACK .ZIP EXCEEDS 150 MB SAFETY CAP");
  }

  return {
    zipBytes: zipped,
    activeEntries: planned.activeEntries,
    overflowEntries: planned.overflowEntries,
    latestEntry: planned.latestEntry,
    currentSnap
  };
}

export async function compileMasterPackZipBytes(
  pack: StudioWorkspacePack,
  options?: CompileMasterPackZipOptions
): Promise<Uint8Array> {
  const res = await compileMasterPackZipWithChangelog(pack, options);
  return res.zipBytes;
}

export async function loadStudioPackFromZipBytes(
  archiveBytes: Uint8Array,
  fallbackName = "COMPANY MASTER PACK"
): Promise<StudioWorkspacePack> {
  if (archiveBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY CAP");
  }

  let parsedMaster: ValidatedStudioMasterManifest | null = null;
  let parsedLegacyLib: ReturnType<typeof LibraryZipManifestSchema.parse> | null =
    null;

  const manifestBytes = executeUnzipPass1ManifestSync(archiveBytes);
  const allowedPaths = ((mb: Uint8Array): readonly string[] => {
    const raw = parseJsonTextStrict(strFromU8(mb), "MANIFEST.JSON");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("INVALID .ZIP MANIFEST STRUCTURE");
    }
    const schemaVal = String((raw as Record<string, unknown>).schema ?? "");
    const paths: string[] = [];
    const addPath = (p: string): void => {
      if (p !== PACK_CHANGELOG_FILENAME && !isSafeRelativeZipEntryPath(p)) {
        throw new Error("UNSAFE FILE PATH IN .ZIP MANIFEST BLOCKED");
      }
      paths.push(p);
    };

    if (schemaVal === MASTER_PACK_ZIP_SCHEMA) {
      parsedMaster = parseStudioMasterManifestStrict(raw);
      if (parsedMaster.fleetRosterFile === FLEET_ROSTER_FILENAME) {
        addPath(FLEET_ROSTER_FILENAME);
      }
      if (parsedMaster.changelogFile === PACK_CHANGELOG_FILENAME) {
        addPath(PACK_CHANGELOG_FILENAME);
      }
      for (const d of parsedMaster.documents) {
        if (d.meta.kind !== "card" && d.zipEntryPath) addPath(d.zipEntryPath);
      }
      return Array.from(new Set(paths));
    }

    const libRes = LibraryZipManifestSchema.safeParse(raw);
    if (!libRes.success) {
      throw new Error("UNSUPPORTED .ZIP SCHEMA FOR LIBRARY STUDIO");
    }
    parsedLegacyLib = libRes.data;
    for (const d of libRes.data.documents) {
      if (d.meta.kind !== "card" && d.zipEntryPath) addPath(d.zipEntryPath);
    }
    return Array.from(new Set(paths));
  })(manifestBytes);

  const files =
    allowedPaths.length > 0
      ? executeUnzipPass2EntriesSync(archiveBytes, allowedPaths)
      : {};

  if (parsedMaster) {
    const m: ValidatedStudioMasterManifest = parsedMaster;
    const docs: StudioDocumentItem[] = [];
    for (const entry of m.documents) {
      if (entry.meta.kind === "card") {
        const cardBytes = strToU8(entry.meta.cardBody);
        const actualSha = await sha256Hex(cardBytes);
        if (actualSha !== entry.sha256) {
          throw new Error(`CHECKSUM MISMATCH FOR CARD "${entry.meta.title}"`);
        }
        docs.push({
          packItemId: entry.packItemId,
          kind: "card",
          title: entry.meta.title,
          ata: entry.meta.ataChapter,
          fleets: entry.meta.isGeneral ? [] : entry.meta.effectivity,
          allFleets: entry.meta.isGeneral,
          ...(!entry.meta.isGeneral &&
          entry.meta.etopsScope &&
          !isDefaultAllEtopsScope(entry.meta.etopsScope)
            ? { etopsScope: entry.meta.etopsScope }
            : {}),
          folderId: entry.meta.folderId,
          pinned: entry.meta.pinned,
          notes: entry.meta.notes,
          cardBody: entry.meta.cardBody,
          fileName: "",
          mimeType: "text/plain",
          fileSize: cardBytes.byteLength,
          sha256: actualSha,
          binaryBytes: null
        });
        continue;
      }
      const bytes = files[entry.zipEntryPath];
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
        throw new Error(`MISSING OR OVERSIZED BINARY FOR "${entry.meta.title}"`);
      }
      const actualSha = await sha256Hex(bytes);
      if (actualSha !== entry.sha256) {
        throw new Error(`CHECKSUM MISMATCH FOR "${entry.meta.title}"`);
      }
      docs.push({
        packItemId: entry.packItemId,
        kind: entry.meta.kind,
        title: entry.meta.title,
        ata: entry.meta.ataChapter,
        fleets: entry.meta.isGeneral ? [] : entry.meta.effectivity,
        allFleets: entry.meta.isGeneral,
        ...(!entry.meta.isGeneral &&
        entry.meta.etopsScope &&
        !isDefaultAllEtopsScope(entry.meta.etopsScope)
          ? { etopsScope: entry.meta.etopsScope }
          : {}),
        folderId: entry.meta.folderId,
        pinned: entry.meta.pinned,
        notes: entry.meta.notes,
        cardBody: "",
        fileName: entry.meta.fileName,
        mimeType: entry.meta.mimeType,
        fileSize: bytes.byteLength,
        sha256: actualSha,
        binaryBytes: bytes
      });
    }

    let fleetRoster: ValidatedFleetRosterEntry[] = [];
    if (m.fleetRosterFile === FLEET_ROSTER_FILENAME) {
      const rosterBytes = files[FLEET_ROSTER_FILENAME];
      if (
        !rosterBytes ||
        rosterBytes.byteLength === 0 ||
        rosterBytes.byteLength > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
      ) {
        throw new Error("MISSING OR OVERSIZED FLEET-ROSTER.JSON IN MASTER PACK");
      }
      if (
        m.fleetRosterSha256 &&
        (await sha256Hex(rosterBytes)) !== m.fleetRosterSha256
      ) {
        throw new Error("CHECKSUM MISMATCH FOR FLEET-ROSTER.JSON");
      }
      fleetRoster = parseFleetRosterJsonStrict(
        parseJsonTextStrict(strFromU8(rosterBytes), "FLEET-ROSTER.JSON")
      );
    }

    let changelogEntries: PackChangelogReleaseEntry[] = [];
    if (m.changelogFile === PACK_CHANGELOG_FILENAME) {
      const clBytes = files[PACK_CHANGELOG_FILENAME];
      if (
        !clBytes ||
        clBytes.byteLength === 0 ||
        clBytes.byteLength > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
      ) {
        throw new Error("MISSING OR OVERSIZED CHANGELOG.JSON IN MASTER PACK");
      }
      if (
        m.changelogSha256 &&
        (await sha256Hex(clBytes)) !== m.changelogSha256
      ) {
        throw new Error("CHECKSUM MISMATCH FOR CHANGELOG.JSON");
      }
      changelogEntries = parsePackChangelogJsonStrict(
        parseJsonTextStrict(strFromU8(clBytes), "CHANGELOG.JSON")
      );
    }

    const pack: StudioWorkspacePack = {
      sourceMode: "zip_memory",
      dirHandle: null,
      packId: m.packId,
      packName: m.packName,
      version: m.version,
      categories: [...m.categories],
      stations: [...m.stations],
      ...(m.packDownloadUrl ? { packDownloadUrl: m.packDownloadUrl } : {}),
      companyProfile: m.companyProfile ?? {
        companyFleets: [],
        carrierFilter: null
      },
      etopsConfig: m.etopsConfig ?? {
        mode: "none",
        etopsAtaChapters: []
      },
      fleetRoster,
      folders: m.folders.map((f) => ({
        id: f.id,
        packItemId: f.packItemId,
        name: f.name,
        parentId: f.parentId
      })),
      documents: docs,
      tasks: [...m.tasks],
      lotoConfig: m.lotoConfig,
      phoneBook: [...m.phoneBook],
      links: [...m.links],
      changelogEntries,
      autoBaseline: null
    };
    pack.autoBaseline = snapshotFromStudioPack(pack);
    return pack;
  }

  const leg = parsedLegacyLib!;
  const cleanLabel =
    sanitizeUpperTitleField(fallbackName.replace(/\.zip$/i, ""), 80) ||
    "IMPORTED LIBRARY PACK";
  const docs: StudioDocumentItem[] = [];
  for (const d of leg.documents) {
    const packItemId = d.meta.id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96);
    if (d.meta.kind === "card") {
      const bodyBytes = strToU8(d.meta.cardBody);
      docs.push({
        packItemId,
        kind: "card",
        title: d.meta.title,
        ata: d.meta.ataChapter,
        fleets: d.meta.isGeneral ? [] : d.meta.effectivity,
        allFleets: d.meta.isGeneral,
        folderId: d.meta.folderId ?? null,
        pinned: Boolean(d.meta.pinned),
        notes: d.meta.notes,
        cardBody: d.meta.cardBody,
        fileName: "",
        mimeType: "text/plain",
        fileSize: bodyBytes.byteLength,
        sha256: await sha256Hex(bodyBytes),
        binaryBytes: null
      });
      continue;
    }
    const bytes = files[d.zipEntryPath];
    if (!bytes || bytes.byteLength === 0) {
      throw new Error(`MISSING DOCUMENT FILE FOR "${d.meta.title}"`);
    }
    docs.push({
      packItemId,
      kind: d.meta.kind,
      title: d.meta.title,
      ata: d.meta.ataChapter,
      fleets: d.meta.isGeneral ? [] : d.meta.effectivity,
      allFleets: d.meta.isGeneral,
      folderId: d.meta.folderId ?? null,
      pinned: Boolean(d.meta.pinned),
      notes: d.meta.notes,
      cardBody: "",
      fileName: d.meta.fileName,
      mimeType: d.meta.mimeType,
      fileSize: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      binaryBytes: bytes
    });
  }

  const legacyPack: StudioWorkspacePack = {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: slugifyStudioPackId(cleanLabel),
    packName: cleanLabel,
    version: formatTodayStudioVersion(),
    categories: [...DEFAULT_STUDIO_CATEGORIES],
    stations: [],
    companyProfile: { companyFleets: [], carrierFilter: null },
    etopsConfig: { mode: "none", etopsAtaChapters: [] },
    fleetRoster: [],
    folders: leg.folders.map((f) => ({
      id: f.id,
      packItemId: f.id,
      name: f.name,
      parentId: f.parentId ?? null
    })),
    documents: docs,
    tasks: leg.tasks.map((t, idx) =>
      parseStudioTaskFile({
        ...t,
        packItemId: (t.id || `task_${idx + 1}`).replace(/[^A-Za-z0-9._-]/g, "_")
      })
    ),
    lotoConfig: {
      cbFormatMode: leg.lotoConfig?.cbDisplayFormat ?? "oem",
      customTypes: (leg.lotoConfig?.lotoTypes ?? [])
        .filter((lt) => !lt.isBuiltIn)
        .map((lt) => ({ id: lt.id, label: lt.label, category: lt.category })),
      customFields: leg.lotoConfig?.customFields ?? [],
      customDoors: (leg.lotoConfig?.doorDefinitions ?? [])
        .filter((dd) => !dd.isBuiltIn)
        .map((dd) => ({
          id: dd.id,
          label: dd.label,
          allFleets: dd.allFleets,
          fleets: dd.fleets
        }))
    },
    phoneBook: [],
    links: [],
    changelogEntries: [],
    autoBaseline: null
  };
  legacyPack.autoBaseline = snapshotFromStudioPack(legacyPack);
  return legacyPack;
}
