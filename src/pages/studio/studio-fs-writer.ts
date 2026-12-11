import { normalizeFolderName } from "@entities/docs/folders";
import {
  findForbiddenAuthViolation,
  FLEET_ROSTER_FILENAME,
  isDefaultAllEtopsScope
} from "@pages/studio/studio-schemas";
import type {
  FileSystemDirectoryHandleLike,
  StudioWorkspacePack
} from "@pages/studio/studio-state";

const IGNORED_OS_FILENAMES = new Set<string>([
  ".ds_store",
  "thumbs.db",
  "desktop.ini"
]);

async function writeHandleFile(
  dir: FileSystemDirectoryHandleLike,
  fileName: string,
  data: string | Uint8Array
): Promise<void> {
  const fh = await dir.getFileHandle(fileName, { create: true });
  if (typeof fh.createWritable !== "function") {
    throw new Error("READ-WRITE FOLDER PERMISSION UNAVAILABLE");
  }
  const writable = await fh.createWritable();
  await writable.write(data);
  await writable.close();
}

async function pruneDirectoryUnexpectedEntries(
  dir: FileSystemDirectoryHandleLike,
  keepNamesLower: ReadonlySet<string>
): Promise<void> {
  if (typeof dir.removeEntry !== "function") return;
  const toDelete: string[] = [];
  for await (const [entryName] of dir.entries()) {
    const lower = entryName.toLowerCase();
    if (
      entryName.startsWith(".") ||
      IGNORED_OS_FILENAMES.has(lower) ||
      keepNamesLower.has(lower)
    ) {
      continue;
    }
    toDelete.push(entryName);
  }
  for (const name of toDelete) {
    await dir.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

export async function syncStudioPackToDirectoryHandle(
  pack: StudioWorkspacePack,
  serializeTextFiles: (p: StudioWorkspacePack) => Readonly<Record<string, string>>
): Promise<void> {
  if (pack.sourceMode !== "folder_rw" || !pack.dirHandle) return;
  const root = pack.dirHandle;
  const textFiles = serializeTextFiles(pack);
  const authCheck = findForbiddenAuthViolation({
    studioJson: JSON.parse(textFiles["studio.json"]!),
    fleetRoster: pack.fleetRoster,
    lotoConfig: pack.lotoConfig,
    phoneBook: pack.phoneBook,
    links: pack.links,
    tasks: pack.tasks
  });
  if (authCheck) {
    throw new Error(authCheck);
  }

  await writeHandleFile(root, "studio.json", textFiles["studio.json"]!);
  if (textFiles[FLEET_ROSTER_FILENAME]) {
    await writeHandleFile(
      root,
      FLEET_ROSTER_FILENAME,
      textFiles[FLEET_ROSTER_FILENAME]!
    );
  } else if (typeof root.removeEntry === "function") {
    await root.removeEntry(FLEET_ROSTER_FILENAME).catch(() => {});
  }
  await writeHandleFile(root, "loto-config.json", textFiles["loto-config.json"]!);
  await writeHandleFile(root, "phone-book.json", textFiles["phone-book.json"]!);
  await writeHandleFile(root, "links.json", textFiles["links.json"]!);

  const tasksDir = await root.getDirectoryHandle("TASKS", { create: true });
  const keepTasks = new Set<string>();
  for (const task of pack.tasks) {
    const fileName = `${task.packItemId.replace(/[^A-Za-z0-9._-]/g, "_")}.task.json`;
    keepTasks.add(fileName.toLowerCase());
    await writeHandleFile(tasksDir, fileName, JSON.stringify(task, null, 2));
  }
  await pruneDirectoryUnexpectedEntries(tasksDir, keepTasks);

  const docsRoot = await root.getDirectoryHandle("DOCUMENTS", { create: true });
  const folderById = new Map(pack.folders.map((f) => [f.id, f]));
  const dirHandleByFolderId = new Map<string | null, FileSystemDirectoryHandleLike>([
    [null, docsRoot]
  ]);
  const keepByDir = new Map<FileSystemDirectoryHandleLike, Set<string>>([
    [docsRoot, new Set<string>()]
  ]);

  for (const fld of pack.folders.filter((f) => f.parentId === null)) {
    const safeSeg = normalizeFolderName(fld.name).replace(/[\\/]/g, "-");
    if (!safeSeg) continue;
    const h = await docsRoot.getDirectoryHandle(safeSeg, { create: true });
    dirHandleByFolderId.set(fld.id, h);
    keepByDir.get(docsRoot)!.add(safeSeg.toLowerCase());
    keepByDir.set(h, new Set<string>());
  }
  for (const sub of pack.folders.filter((f) => f.parentId !== null)) {
    const parent = sub.parentId ? folderById.get(sub.parentId) : undefined;
    const parentDir = parent ? dirHandleByFolderId.get(parent.id) : undefined;
    if (!parentDir || parent?.parentId !== null) continue;
    const safeSeg = normalizeFolderName(sub.name).replace(/[\\/]/g, "-");
    if (!safeSeg) continue;
    const h = await parentDir.getDirectoryHandle(safeSeg, { create: true });
    dirHandleByFolderId.set(sub.id, h);
    keepByDir.get(parentDir)!.add(safeSeg.toLowerCase());
    keepByDir.set(h, new Set<string>());
  }

  for (const doc of pack.documents) {
    const targetDir = dirHandleByFolderId.get(doc.folderId) ?? docsRoot;
    const keepSet = keepByDir.get(targetDir)!;
    const safeStem = doc.packItemId.replace(/[^A-Za-z0-9._-]/g, "_");
    const includeScope =
      !doc.allFleets && doc.etopsScope && !isDefaultAllEtopsScope(doc.etopsScope);
    const sidecarJson = JSON.stringify(
      {
        packItemId: doc.packItemId,
        title: doc.title,
        ata: doc.ata,
        fleets: doc.allFleets ? [] : [...doc.fleets],
        allFleets: doc.allFleets,
        ...(includeScope ? { etopsScope: doc.etopsScope } : {}),
        pinned: doc.pinned,
        notes: doc.notes
      },
      null,
      2
    );

    if (doc.kind === "card") {
      const cardFile =
        doc.fileName && doc.fileName.toLowerCase().endsWith(".card.json")
          ? doc.fileName
          : `${safeStem}.card.json`;
      const metaFile = `${cardFile}.meta.json`;
      keepSet.add(cardFile.toLowerCase());
      keepSet.add(metaFile.toLowerCase());
      await writeHandleFile(
        targetDir,
        cardFile,
        JSON.stringify(
          {
            packItemId: doc.packItemId,
            title: doc.title,
            ata: doc.ata,
            fleets: doc.allFleets ? [] : [...doc.fleets],
            allFleets: doc.allFleets,
            ...(includeScope ? { etopsScope: doc.etopsScope } : {}),
            pinned: doc.pinned,
            cardBody: doc.cardBody,
            notes: doc.notes
          },
          null,
          2
        )
      );
      await writeHandleFile(targetDir, metaFile, sidecarJson);
      continue;
    }

    if (!doc.binaryBytes) continue;
    const ext =
      doc.kind === "pdf"
        ? "pdf"
        : doc.mimeType.includes("png")
          ? "png"
          : doc.mimeType.includes("webp")
            ? "webp"
            : "jpg";
    let binFile = doc.fileName || `${safeStem}.${ext}`;
    if (keepSet.has(binFile.toLowerCase())) {
      binFile = `${safeStem}_${binFile}`;
    }
    const metaFile = `${binFile}.meta.json`;
    keepSet.add(binFile.toLowerCase());
    keepSet.add(metaFile.toLowerCase());
    await writeHandleFile(targetDir, binFile, doc.binaryBytes);
    await writeHandleFile(targetDir, metaFile, sidecarJson);
  }

  for (const [dir, keepSet] of keepByDir.entries()) {
    await pruneDirectoryUnexpectedEntries(dir, keepSet);
  }
}

export async function writeMasterPackReleaseToDirectoryHandle(
  dirHandle: FileSystemDirectoryHandleLike,
  releaseFileName: string,
  zipBytes: Uint8Array
): Promise<void> {
  const releasesDir = await dirHandle.getDirectoryHandle("RELEASES", {
    create: true
  });
  await writeHandleFile(releasesDir, releaseFileName, zipBytes);
}
