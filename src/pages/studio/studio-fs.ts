import { strToU8 } from "fflate";
import { normalizeFolderName } from "@entities/docs/folders";
import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  readBlobBytesCompat,
  readBlobTextCompat
} from "@shared/lib/format";
import {
  DEFAULT_STUDIO_CATEGORIES,
  parseStudioDocumentsRelativePath,
  parseStudioDocSidecar,
  parseStudioJsonFile,
  parseStudioLinksFile,
  parseStudioLotoConfigFile,
  parseStudioPhoneBookFile,
  parseStudioQuickRefCard,
  parseStudioTaskFile,
  serializeStudioJsonConfig,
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
import {
  compileMasterPackZipBytes,
  formatMasterPackReleaseFilename,
  loadStudioPackFromZipBytes
} from "@pages/studio/studio-zip";
import { LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import { sniffBinaryMediaFormat } from "@shared/lib/media-file";

export {
  compileMasterPackZipBytes,
  formatMasterPackReleaseFilename,
  loadStudioPackFromZipBytes
};

export interface VirtualFolderFileEntry {
  readonly relativePathSegments: readonly string[];
  readonly file: Blob | File;
}

const IGNORED_OS_FILENAMES = new Set<string>([
  ".ds_store",
  "thumbs.db",
  "desktop.ini"
]);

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

function parseJsonTextStrict(raw: string, fileLabel: string): unknown {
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
    if (IGNORED_OS_FILENAMES.has(leafLower) || leafLower.startsWith("~$")) {
      continue;
    }
    const topUpper = segs[0]!.toUpperCase();
    if (topUpper === "RELEASES" || segs[0]!.startsWith(".")) {
      continue;
    }

    if (segs.length === 1) {
      if (leafLower === "studio.json") {
        studioJsonRaw = parseJsonTextStrict(
          await readBlobTextCompat(item.file),
          "STUDIO.JSON"
        );
      } else if (leafLower === "loto-config.json") {
        lotoConfig = parseStudioLotoConfigFile(
          parseJsonTextStrict(
            await readBlobTextCompat(item.file),
            "LOTO-CONFIG.JSON"
          )
        );
      } else if (leafLower === "phone-book.json") {
        phoneBook = [
          ...parseStudioPhoneBookFile(
            parseJsonTextStrict(
              await readBlobTextCompat(item.file),
              "PHONE-BOOK.JSON"
            )
          )
        ];
      } else if (leafLower === "links.json") {
        links = [
          ...parseStudioLinksFile(
            parseJsonTextStrict(
              await readBlobTextCompat(item.file),
              "LINKS.JSON"
            )
          )
        ];
      }
      continue;
    }

    if (
      topUpper === "TASKS" &&
      segs.length === 2 &&
      leafLower.endsWith(".task.json")
    ) {
      const parsedTask = parseStudioTaskFile(
        parseJsonTextStrict(
          await readBlobTextCompat(item.file),
          `TASKS/${segs[1]}`
        )
      );
      tasks.push(parsedTask);
      continue;
    }

    if (topUpper === "DOCUMENTS") {
      const { folderSegments, fileName } = parseStudioDocumentsRelativePath(
        segs.slice(1)
      );
      const lowerFile = fileName.toLowerCase();
      if (lowerFile.endsWith(".meta.json")) {
        const targetFile = fileName.slice(0, -".meta.json".length);
        const relKey = [...folderSegments, targetFile].join("/").toLowerCase();
        sidecarsByRelKey.set(
          relKey,
          parseStudioDocSidecar(
            parseJsonTextStrict(
              await readBlobTextCompat(item.file),
              `DOCUMENTS/${segs.slice(1).join("/")}`
            )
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
        packName:
          sanitizeUpperTitleField(fallbackFolderName, 80) ||
          "COMPANY MASTER PACK",
        version: formatTodayStudioVersion(),
        categories: [...DEFAULT_STUDIO_CATEGORIES],
        stations: [] as string[]
      };

  const folderByPathKey = new Map<string, StudioFolderItem>();
  const ensureFolderHierarchy = (
    folderSegments: readonly string[]
  ): string | null => {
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
        existing = {
          id: packItemId,
          packItemId,
          name: normName,
          parentId
        };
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
        parseJsonTextStrict(
          await readBlobTextCompat(docEntry.file),
          docEntry.fileName
        )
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
      const title =
        sidecar?.title ?? parsedCard.title ?? (stemTitle || "QUICK REF CARD");
      const fleets = sidecar?.fleets ?? parsedCard.fleets ?? [];
      const allFleets =
        sidecar?.allFleets ?? parsedCard.allFleets ?? fleets.length === 0;
      const bodyBytes = strToU8(parsedCard.cardBody);
      const sha256 = await sha256Hex(bodyBytes);
      documents.push({
        packItemId,
        kind: "card",
        title,
        ata: sidecar?.ata ?? parsedCard.ata ?? "GENERAL",
        fleets: allFleets ? [] : fleets,
        allFleets,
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
      throw new Error(
        `DOCUMENT "${docEntry.fileName}" MUST BE BETWEEN 1 BYTE AND 15 MB`
      );
    }
    const sniffed = sniffBinaryMediaFormat(
      bytes,
      docEntry.fileName,
      docEntry.file.type
    );
    const sha256 = await sha256Hex(bytes);
    const stemTitle = sanitizeUpperTitleField(
      docEntry.fileName.replace(/\.[A-Za-z0-9]+$/, ""),
      80
    );
    const packItemId = dedupePackItemId(
      sidecar?.packItemId ??
        makeFallbackDocPackItemId(docEntry.folderSegments, docEntry.fileName)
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

  return {
    sourceMode,
    dirHandle,
    packId: projectCfg.packId,
    packName: projectCfg.packName,
    version: projectCfg.version,
    categories: [...projectCfg.categories],
    stations: [...projectCfg.stations],
    ...(projectCfg.packDownloadUrl
      ? { packDownloadUrl: projectCfg.packDownloadUrl }
      : {}),
    folders: Array.from(folderByPathKey.values()),
    documents,
    tasks,
    lotoConfig,
    phoneBook,
    links
  };
}

async function walkDirectoryHandle(
  dir: FileSystemDirectoryHandleLike,
  prefix: readonly string[],
  out: VirtualFolderFileEntry[]
): Promise<void> {
  if (prefix.length > 4) return;
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith(".")) continue;
    const nextSegs = [...prefix, name];
    if (handle.kind === "file") {
      out.push({
        relativePathSegments: nextSegs,
        file: await handle.getFile()
      });
    } else if (
      handle.kind === "directory" &&
      !(prefix.length === 0 && name.toUpperCase() === "RELEASES")
    ) {
      await walkDirectoryHandle(handle, nextSegs, out);
    }
  }
}

export async function loadStudioPackFromDirectoryHandle(
  dirHandle: FileSystemDirectoryHandleLike,
  sourceMode: "folder_rw" | "folder_ro" = "folder_rw"
): Promise<StudioWorkspacePack> {
  const virtualEntries: VirtualFolderFileEntry[] = [];
  await walkDirectoryHandle(dirHandle, [], virtualEntries);
  return parseStudioFolderVirtualFiles(
    virtualEntries,
    sourceMode,
    sourceMode === "folder_rw" ? dirHandle : null,
    dirHandle.name || "COMPANY MASTER PACK"
  );
}

export async function loadStudioPackFromWebkitDirectoryFiles(
  fileList: ArrayLike<File>
): Promise<StudioWorkspacePack> {
  const entries: VirtualFolderFileEntry[] = [];
  let rootName = "COMPANY MASTER PACK";
  for (let i = 0; i < fileList.length; i++) {
    const f = fileList[i];
    if (!f) continue;
    const rel = (
      (f as File & { readonly webkitRelativePath?: string })
        .webkitRelativePath || f.name
    )
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean);
    if (rel.length > 1) {
      rootName = rel[0]!;
      entries.push({ relativePathSegments: rel.slice(1), file: f });
    } else {
      entries.push({ relativePathSegments: rel, file: f });
    }
  }
  return parseStudioFolderVirtualFiles(entries, "folder_ro", null, rootName);
}

export function serializeStudioPackToFolderTextFiles(
  pack: StudioWorkspacePack
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  out["studio.json"] = JSON.stringify(
    serializeStudioJsonConfig({
      schema: "downlock_studio_v1",
      packId: pack.packId,
      packName: pack.packName,
      version: pack.version,
      categories: pack.categories,
      stations: pack.stations,
      ...(pack.packDownloadUrl ? { packDownloadUrl: pack.packDownloadUrl } : {})
    }),
    null,
    2
  );
  out["loto-config.json"] = JSON.stringify(pack.lotoConfig, null, 2);
  out["phone-book.json"] = JSON.stringify({ entries: pack.phoneBook }, null, 2);
  out["links.json"] = JSON.stringify({ entries: pack.links }, null, 2);

  for (const task of pack.tasks) {
    const safeFile = task.packItemId.replace(/[^A-Za-z0-9._-]/g, "_");
    out[`TASKS/${safeFile}.task.json`] = JSON.stringify(task, null, 2);
  }
  return out;
}
