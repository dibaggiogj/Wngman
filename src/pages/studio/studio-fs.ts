import { strToU8 } from "fflate";
import { normalizeFolderName } from "@entities/docs/folders";
import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  extractPass1ComparableBaselineFromZipBytes,
  parsePackChangelogArchiveJsonStrict,
  parsePackChangelogJsonStrict,
  snapshotFromStudioPack,
  type PackChangelogReleaseEntry,
  type StudioComparablePackSnapshot
} from "@pages/studio/studio-changelog";
import {
  DEFAULT_STUDIO_CATEGORIES,
  FLEET_ROSTER_FILENAME,
  PACK_CHANGELOG_FILENAME,
  isDefaultAllEtopsScope,
  parseFleetRosterJsonStrict,
  parseStudioDocSidecar,
  parseStudioDocumentsRelativePath,
  parseStudioJsonFile,
  parseStudioLinksFile,
  parseStudioLotoConfigFile,
  parseStudioPhoneBookFile,
  parseStudioQuickRefCard,
  parseStudioTaskFile,
  parseStudioWeatherAlertsFile,
  WEATHER_ALERTS_FILENAME,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry,
  type ValidatedStudioDocMetaSidecar
} from "@pages/studio/studio-schemas";
import {
  formatTodayStudioVersion,
  slugifyStudioPackId,
  type FileSystemDirectoryHandleLike,
  type StudioDocumentItem,
  type StudioFolderItem,
  type StudioSourceMode,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { LIMITS } from "@shared/config/constants";
import {
  readBlobBytesCompat,
  readBlobTextCompat,
  sha256Hex
} from "@shared/lib/format";
import { sniffBinaryMediaFormat } from "@shared/lib/media-file";

export {
  computeStudioTotalPackBytes,
  ingestStudioBinaryFile,
  loadStudioPackFromDirectoryHandle,
  loadStudioPackFromWebkitDirectoryFiles,
  serializeStudioPackToFolderTextFiles,
  syncStudioPackToDirectoryHandle
} from "@pages/studio/desktop-studio-fs-handles";
export {
  appendChangelogOverflowToDirectoryArchive,
  readStudioChangelogArchive,
  verifyStrictBinaryMagicBytes,
  writeMasterPackReleaseToDirectoryHandle
} from "@pages/studio/studio-fs-writer";
export {
  compileMasterPackZipBytes,
  compileMasterPackZipWithChangelog,
  formatMasterPackReleaseFilename,
  loadStudioPackFromZipBytes
} from "@pages/studio/studio-zip";

export interface VirtualFolderFileEntry {
  readonly relativePathSegments: readonly string[];
  readonly file: Blob | File;
}

const IGNORED_OS_FILENAMES = new Set<string>([".ds_store", "thumbs.db", "desktop.ini"]);

function makeFolderPackItemId(segments: readonly string[]): string {
  const slug = segments
    .map((s) =>
      normalizeFolderName(s)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
    )
    .join("__");
  return `fld_${slug || "folder"}`.slice(0, 96);
}

function makeFallbackDocPackItemId(
  folderSegments: readonly string[],
  fileName: string
): string {
  const stem = fileName.replace(/\.card\.json$|\.[A-Za-z0-9]+$/i, "");
  const raw = [...folderSegments, stem]
    .join("_")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `doc_${raw || "item"}`.slice(0, 96);
}

async function readVirtualJsonStrict(file: Blob | File, fileLabel: string): Promise<unknown> {
  const raw = await readBlobTextCompat(file);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`INVALID JSON IN ${fileLabel}`);
  }
}

export async function parseStudioFolderVirtualFiles(
  entries: readonly VirtualFolderFileEntry[],
  sourceMode: StudioSourceMode,
  dirHandle: FileSystemDirectoryHandleLike | null = null,
  fallbackFolderName = "COMPANY MASTER PACK"
): Promise<StudioWorkspacePack> {
  let studioJsonRaw: unknown = null;
  let lotoConfig: ValidatedPackLotoConfig = {
    cbFormatMode: "oem",
    customTypes: [],
    customFields: [],
    customDoors: []
  };
  let phoneBook: ValidatedPackPhoneEntry[] = [];
  let links: ValidatedPackLinkEntry[] = [];
  let weatherAlerts: PackWeatherAlertEntry[] = [];
  let fleetRoster: ValidatedFleetRosterEntry[] = [];
  let changelogEntries: PackChangelogReleaseEntry[] = [];
  let archiveFileBlob: Blob | File | null = null;
  let knownArchiveCount = 0;
  const releaseZipCandidates: { readonly fileName: string; readonly file: Blob | File }[] = [];
  const tasks: ValidatedPackTaskEntry[] = [];

  const sidecarsByRelKey = new Map<string, ValidatedStudioDocMetaSidecar>();
  const docFiles: {
    readonly relKey: string;
    readonly folderSegments: readonly string[];
    readonly fileName: string;
    readonly file: Blob | File;
  }[] = [];

  for (const item of entries) {
    const segs = item.relativePathSegments.map((s) => s.trim()).filter(Boolean);
    if (segs.length === 0) continue;
    const leafLower = segs[segs.length - 1]!.toLowerCase();
    if (IGNORED_OS_FILENAMES.has(leafLower) || leafLower.startsWith("~$") || segs[0]!.startsWith(".")) {
      continue;
    }
    const topUpper = segs[0]!.toUpperCase();
    if (topUpper === "RELEASES") {
      if (segs.length === 2 && leafLower === "changelog-archive.json") {
        archiveFileBlob = item.file;
        const parsedArchive = parsePackChangelogArchiveJsonStrict(
          await readVirtualJsonStrict(item.file, "RELEASES/CHANGELOG-ARCHIVE.JSON")
        );
        knownArchiveCount = parsedArchive.length;
      } else if (
        segs.length === 2 &&
        leafLower.startsWith("downlock-pack-") &&
        leafLower.endsWith(".zip")
      ) {
        releaseZipCandidates.push({ fileName: segs[1]!, file: item.file });
      }
      continue;
    }

    if (segs.length === 1) {
      if (leafLower === "studio.json") {
        studioJsonRaw = await readVirtualJsonStrict(item.file, "STUDIO.JSON");
      } else if (leafLower === "loto-config.json") {
        lotoConfig = parseStudioLotoConfigFile(
          await readVirtualJsonStrict(item.file, "LOTO-CONFIG.JSON")
        );
      } else if (leafLower === "phone-book.json") {
        phoneBook = [
          ...parseStudioPhoneBookFile(await readVirtualJsonStrict(item.file, "PHONE-BOOK.JSON"))
        ];
      } else if (leafLower === "links.json") {
        links = [...parseStudioLinksFile(await readVirtualJsonStrict(item.file, "LINKS.JSON"))];
      } else if (leafLower === WEATHER_ALERTS_FILENAME) {
        weatherAlerts = parseStudioWeatherAlertsFile(
          await readVirtualJsonStrict(item.file, "WEATHER-ALERTS.JSON")
        );
      } else if (leafLower === FLEET_ROSTER_FILENAME) {
        fleetRoster = parseFleetRosterJsonStrict(
          await readVirtualJsonStrict(item.file, "FLEET-ROSTER.JSON")
        );
      } else if (leafLower === PACK_CHANGELOG_FILENAME) {
        changelogEntries = parsePackChangelogJsonStrict(
          await readVirtualJsonStrict(item.file, "CHANGELOG.JSON")
        );
      }
      continue;
    }

    if (topUpper === "TASKS" && segs.length === 2 && leafLower.endsWith(".task.json")) {
      tasks.push(
        parseStudioTaskFile(await readVirtualJsonStrict(item.file, `TASKS/${segs[1]}`))
      );
      continue;
    }

    if (topUpper === "DOCUMENTS") {
      const { folderSegments, fileName } = parseStudioDocumentsRelativePath(segs.slice(1));
      const lowerFile = fileName.toLowerCase();
      if (lowerFile.endsWith(".meta.json")) {
        const targetFile = fileName.slice(0, -".meta.json".length);
        const relKey = [...folderSegments, targetFile].join("/").toLowerCase();
        sidecarsByRelKey.set(
          relKey,
          parseStudioDocSidecar(
            await readVirtualJsonStrict(item.file, `DOCUMENTS/${segs.slice(1).join("/")}`)
          )
        );
      } else if (
        lowerFile.endsWith(".card.json") ||
        lowerFile.endsWith(".pdf") ||
        lowerFile.endsWith(".png") ||
        lowerFile.endsWith(".jpg") ||
        lowerFile.endsWith(".jpeg") ||
        lowerFile.endsWith(".webp")
      ) {
        const relKey = [...folderSegments, fileName].join("/").toLowerCase();
        docFiles.push({ relKey, folderSegments, fileName, file: item.file });
      }
    }
  }

  const projectCfg = studioJsonRaw
    ? parseStudioJsonFile(studioJsonRaw)
    : {
        schema: "downlock_studio_v1" as const,
        packId: slugifyStudioPackId(fallbackFolderName),
        packName: sanitizeUpperTitleField(fallbackFolderName, 80) || "COMPANY MASTER PACK",
        version: formatTodayStudioVersion(),
        categories: [...DEFAULT_STUDIO_CATEGORIES],
        stations: [] as string[]
      };

  const folderByPathKey = new Map<string, StudioFolderItem>();
  const ensureFolderHierarchy = (folderSegments: readonly string[]): string | null => {
    let parentId: string | null = null;
    const builtSegs: string[] = [];
    for (const rawSeg of folderSegments) {
      const normName = normalizeFolderName(rawSeg);
      if (!normName) continue;
      builtSegs.push(normName);
      const pathKey = builtSegs.join("/");
      let existing = folderByPathKey.get(pathKey);
      if (!existing) {
        const packItemId = makeFolderPackItemId(builtSegs);
        existing = { id: packItemId, packItemId, name: normName, parentId };
        folderByPathKey.set(pathKey, existing);
      }
      parentId = existing.id;
    }
    return parentId;
  };

  const documents: StudioDocumentItem[] = [];
  const usedDocIds = new Set<string>();
  const dedupePackItemId = (candidate: string): string => {
    let id = candidate;
    let n = 2;
    while (usedDocIds.has(id)) {
      id = `${candidate.slice(0, 88)}_${n}`;
      n += 1;
    }
    usedDocIds.add(id);
    return id;
  };

  for (const docEntry of docFiles) {
    const folderId = ensureFolderHierarchy(docEntry.folderSegments);
    const sidecar = sidecarsByRelKey.get(docEntry.relKey);
    const lowerFile = docEntry.fileName.toLowerCase();

    if (lowerFile.endsWith(".card.json")) {
      const parsedCard = parseStudioQuickRefCard(
        await readVirtualJsonStrict(docEntry.file, docEntry.fileName)
      );
      const stemTitle = sanitizeUpperTitleField(
        docEntry.fileName.slice(0, -".card.json".length),
        80
      );
      const packItemId = dedupePackItemId(
        sidecar?.packItemId ??
          parsedCard.packItemId ??
          makeFallbackDocPackItemId(docEntry.folderSegments, docEntry.fileName)
      );
      const title = sidecar?.title ?? parsedCard.title ?? (stemTitle || "QUICK REF CARD");
      const fleets = sidecar?.fleets ?? parsedCard.fleets ?? [];
      const allFleets = sidecar?.allFleets ?? parsedCard.allFleets ?? fleets.length === 0;
      const bodyBytes = strToU8(parsedCard.cardBody);
      const sha256 = await sha256Hex(bodyBytes);
      const cardScope = sidecar?.etopsScope ?? parsedCard.etopsScope;
      documents.push({
        packItemId,
        kind: "card",
        title,
        ata: sidecar?.ata ?? parsedCard.ata ?? "GENERAL",
        fleets: allFleets ? [] : fleets,
        allFleets,
        ...(!allFleets && cardScope && !isDefaultAllEtopsScope(cardScope)
          ? { etopsScope: cardScope }
          : {}),
        folderId,
        pinned: sidecar?.pinned ?? parsedCard.pinned ?? false,
        notes: sidecar?.notes || parsedCard.notes,
        cardBody: parsedCard.cardBody,
        fileName: docEntry.fileName,
        mimeType: "text/plain",
        fileSize: bodyBytes.byteLength,
        sha256,
        binaryBytes: null
      });
      continue;
    }

    const bytes = await readBlobBytesCompat(docEntry.file);
    if (bytes.byteLength === 0 || bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
      throw new Error(`DOCUMENT "${docEntry.fileName}" MUST BE BETWEEN 1 BYTE AND 15 MB`);
    }
    const sniffed = sniffBinaryMediaFormat(bytes, docEntry.fileName, docEntry.file.type);
    const sha256 = await sha256Hex(bytes);
    const stemTitle = sanitizeUpperTitleField(
      docEntry.fileName.replace(/\.[A-Za-z0-9]+$/, ""),
      80
    );
    const packItemId = dedupePackItemId(
      sidecar?.packItemId ?? makeFallbackDocPackItemId(docEntry.folderSegments, docEntry.fileName)
    );
    const fleets = sidecar?.fleets ?? [];
    const allFleets = sidecar?.allFleets ?? fleets.length === 0;

    documents.push({
      packItemId,
      kind: sniffed.kind,
      title: sidecar?.title ?? (stemTitle || "DOCUMENT"),
      ata: sidecar?.ata ?? "GENERAL",
      fleets: allFleets ? [] : fleets,
      allFleets,
      ...(!allFleets && sidecar?.etopsScope && !isDefaultAllEtopsScope(sidecar.etopsScope)
        ? { etopsScope: sidecar.etopsScope }
        : {}),
      folderId,
      pinned: sidecar?.pinned ?? false,
      notes: sidecar?.notes ?? "",
      cardBody: "",
      fileName: docEntry.fileName,
      mimeType: sniffed.mimeType,
      fileSize: bytes.byteLength,
      sha256,
      binaryBytes: bytes
    });
  }

  documents.sort((a, b) => a.title.localeCompare(b.title));
  tasks.sort((a, b) => a.title.localeCompare(b.title));

  let autoBaseline: StudioComparablePackSnapshot | null = null;
  if (releaseZipCandidates.length > 0) {
    const safePrefix = `downlock-pack-${projectCfg.packId
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .toLowerCase()}-v`;
    const matching = releaseZipCandidates.filter((c) =>
      c.fileName.toLowerCase().startsWith(safePrefix)
    );
    const pool = matching.length > 0 ? matching : releaseZipCandidates;
    const sorted = [...pool].sort((a, b) => {
      const mtimeA = (a.file as File).lastModified ?? 0;
      const mtimeB = (b.file as File).lastModified ?? 0;
      if (mtimeA !== mtimeB) return mtimeB - mtimeA;
      return b.fileName.localeCompare(a.fileName);
    });
    for (const cand of sorted) {
      try {
        const pass1 = extractPass1ComparableBaselineFromZipBytes(
          await readBlobBytesCompat(cand.file)
        );
        autoBaseline = pass1.snapshot;
        if (changelogEntries.length === 0 && pass1.changelogEntries.length > 0) {
          changelogEntries = pass1.changelogEntries;
        }
        break;
      } catch {
        // Skip unreadable release .zip candidate
      }
    }
  }

  const builtPack: StudioWorkspacePack = {
    sourceMode,
    dirHandle,
    readDirHandle: dirHandle,
    archiveFileBlob,
    knownArchiveCount,
    packId: projectCfg.packId,
    packName: projectCfg.packName,
    version: projectCfg.version,
    categories: [...projectCfg.categories],
    stations: [...projectCfg.stations],
    ...(projectCfg.packDownloadUrl ? { packDownloadUrl: projectCfg.packDownloadUrl } : {}),
    companyProfile: projectCfg.companyProfile ?? { companyFleets: [], carrierFilter: null },
    etopsConfig: projectCfg.etopsConfig ?? { mode: "none", etopsAtaChapters: [] },
    fleetRoster,
    folders: Array.from(folderByPathKey.values()),
    documents,
    tasks,
    lotoConfig,
    phoneBook,
    links,
    weatherAlerts,
    changelogEntries,
    autoBaseline
  };
  if (
    !autoBaseline &&
    (Boolean(studioJsonRaw) ||
      documents.length > 0 ||
      tasks.length > 0 ||
      fleetRoster.length > 0 ||
      phoneBook.length > 0 ||
      links.length > 0 ||
      weatherAlerts.length > 0)
  ) {
    builtPack.folderSessionBaseline = snapshotFromStudioPack(builtPack);
  }
  return builtPack;
}
