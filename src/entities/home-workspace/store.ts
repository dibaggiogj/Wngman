import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { idbGet, idbPut } from "@shared/storage/idb";
import {
  deleteLocalBinary,
  deleteLocalPrefix,
  readLocalBlob,
  writeLocalBinary
} from "@shared/storage/opfs";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

export interface ChecklistNoteItem {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
  readonly by: string;
  readonly doneBy: string;
  readonly createdAt: number;
  readonly updatedAt?: number;
  readonly doneAt: number;
  readonly updatedBy?: string;
  readonly openedBy?: string;
}

export interface LocalPhotoMeta {
  readonly id: string;
  readonly opfsPath: string;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly createdAt: number;
  readonly capturedAt?: number;
}

export type ShiftBoardTabId = "live" | "photo";

export interface HomeWorkspaceRecord {
  readonly id: "home";
  readonly notes: readonly ChecklistNoteItem[];
  readonly photos: readonly LocalPhotoMeta[];
  readonly boardPhotos: readonly LocalPhotoMeta[];
  readonly boardExpanded: boolean;
  readonly boardActiveTab: ShiftBoardTabId;
  readonly boardActivePhotoId: string;
  readonly updatedAt: number;
}

const HOME_PHOTOS_DIR = "downlock/home-photos";
const HOME_BOARD_DIR = "downlock/home-board";

function createDefaultHomeWorkspace(): HomeWorkspaceRecord {
  return {
    id: "home",
    notes: [],
    photos: [],
    boardPhotos: [],
    boardExpanded: false,
    boardActiveTab: "live",
    boardActivePhotoId: "",
    updatedAt: Date.now()
  };
}

let cachedHome: HomeWorkspaceRecord = createDefaultHomeWorkspace();

export function sortChecklistNotes(
  notes: readonly ChecklistNoteItem[]
): ChecklistNoteItem[] {
  return [...notes].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.done) return a.createdAt - b.createdAt;
    return (b.doneAt || b.updatedAt || 0) - (a.doneAt || a.updatedAt || 0);
  });
}

function resolveValidActiveBoardId(
  boardPhotos: readonly LocalPhotoMeta[],
  preferredId: string
): string {
  if (boardPhotos.length === 0) return "";
  if (preferredId && boardPhotos.some((p) => p.id === preferredId)) {
    return preferredId;
  }
  return boardPhotos[0]!.id;
}

export async function initHomeWorkspaceStore(): Promise<HomeWorkspaceRecord> {
  const stored = await idbGet<Partial<HomeWorkspaceRecord>>(
    IDB_STORES.HOME_WORKSPACE,
    "home"
  );
  if (stored) {
    const boardPhotos = Array.isArray(stored.boardPhotos)
      ? stored.boardPhotos
      : [];
    cachedHome = {
      id: "home",
      notes: Array.isArray(stored.notes) ? stored.notes : [],
      photos: Array.isArray(stored.photos) ? stored.photos : [],
      boardPhotos,
      boardExpanded:
        typeof stored.boardExpanded === "boolean"
          ? stored.boardExpanded
          : false,
      boardActiveTab: stored.boardActiveTab === "photo" ? "photo" : "live",
      boardActivePhotoId: resolveValidActiveBoardId(
        boardPhotos,
        typeof stored.boardActivePhotoId === "string"
          ? stored.boardActivePhotoId
          : ""
      ),
      updatedAt: stored.updatedAt || Date.now()
    };
  } else {
    cachedHome = createDefaultHomeWorkspace();
    await idbPut(IDB_STORES.HOME_WORKSPACE, cachedHome);
  }
  return cachedHome;
}

async function persistHome(
  next: HomeWorkspaceRecord,
  reason: string
): Promise<HomeWorkspaceRecord> {
  const nextRecord: HomeWorkspaceRecord = {
    ...next,
    id: "home",
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.HOME_WORKSPACE, nextRecord);
  cachedHome = nextRecord;
  emitAppEvent("home_workspace_changed", { reason });
  return cachedHome;
}

export function getHomeWorkspace(): HomeWorkspaceRecord {
  return cachedHome;
}

export function getSortedHomeNotes(): ChecklistNoteItem[] {
  return sortChecklistNotes(cachedHome.notes);
}

export async function addHomeNote(
  rawText: string,
  actorStamp: string
): Promise<ChecklistNoteItem | null> {
  const text = rawText.trim().toUpperCase();
  if (!text) return null;

  const now = Date.now();
  const note: ChecklistNoteItem = {
    id: makeId("hnote"),
    text,
    done: false,
    by: actorStamp || "MECH",
    doneBy: "",
    createdAt: now,
    updatedAt: now,
    doneAt: 0
  };

  await persistHome(
    { ...cachedHome, notes: [...cachedHome.notes, note] },
    "note_added"
  );
  return note;
}

export async function toggleHomeNote(
  noteId: string,
  actorStamp: string
): Promise<void> {
  const now = Date.now();
  let changed = false;
  const updatedNotes = cachedHome.notes.map((item) => {
    if (item.id !== noteId) return item;
    changed = true;
    const nextDone = !item.done;
    return {
      ...item,
      done: nextDone,
      doneBy: nextDone ? actorStamp || "MECH" : "",
      updatedAt: now,
      doneAt: nextDone ? now : 0
    };
  });

  if (!changed) return;
  await persistHome({ ...cachedHome, notes: updatedNotes }, "note_toggled");
}

function resolvePhotoExt(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  return "webp";
}

export async function addHomePhoto(
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta> {
  const id = makeId("hphoto");
  const ext = resolvePhotoExt(mimeType);
  const opfsPath = `${HOME_PHOTOS_DIR}/${id}.${ext}`;

  await writeLocalBinary(opfsPath, blob);

  const capturedNow = Date.now();
  const meta: LocalPhotoMeta = {
    id,
    opfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    createdAt: capturedNow,
    capturedAt: capturedNow
  };

  try {
    await persistHome(
      { ...cachedHome, photos: [...cachedHome.photos, meta] },
      "photo_added"
    );
  } catch (err: unknown) {
    await deleteLocalBinary(opfsPath).catch(() => {});
    throw err;
  }
  return meta;
}

export async function readHomePhotoBlob(photoId: string): Promise<Blob | null> {
  const target = cachedHome.photos.find((p) => p.id === photoId);
  if (!target) return null;
  return readLocalBlob(target.opfsPath, target.mimeType);
}

export async function updateHomePhotoBlob(
  photoId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta | null> {
  const target = cachedHome.photos.find((p) => p.id === photoId);
  if (!target) return null;

  const ext = resolvePhotoExt(mimeType);
  const nextOpfsPath = `${HOME_PHOTOS_DIR}/${target.id}.${ext}`;
  await writeLocalBinary(nextOpfsPath, blob);

  const updated: LocalPhotoMeta = {
    ...target,
    opfsPath: nextOpfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height))
  };

  try {
    await persistHome(
      {
        ...cachedHome,
        photos: cachedHome.photos.map((p) => (p.id === photoId ? updated : p))
      },
      "photo_updated"
    );
  } catch (err: unknown) {
    if (nextOpfsPath !== target.opfsPath) {
      await deleteLocalBinary(nextOpfsPath).catch(() => {});
    }
    throw err;
  }
  if (nextOpfsPath !== target.opfsPath) {
    await deleteLocalBinary(target.opfsPath).catch(() => {});
  }
  return updated;
}

export async function stageHomePhotoDeleteWithUndo(
  photoId: string
): Promise<boolean> {
  const idx = cachedHome.photos.findIndex((p) => p.id === photoId);
  if (idx === -1) return false;
  const target = cachedHome.photos[idx]!;

  await persistHome(
    {
      ...cachedHome,
      photos: cachedHome.photos.filter((p) => p.id !== photoId)
    },
    "photo_delete_staged"
  );

  showGlobalUndoToast({
    actionLabel: "REMOVING",
    itemTitle: "RAMP PHOTO",
    onCommit: async () => {
      await deleteLocalBinary(target.opfsPath).catch(() => {});
    },
    onUndo: async () => {
      if (cachedHome.photos.some((p) => p.id === target.id)) return;
      const restored = [...cachedHome.photos];
      const insertAt = Math.min(Math.max(0, idx), restored.length);
      restored.splice(insertAt, 0, target);
      await persistHome(
        { ...cachedHome, photos: restored },
        "photo_delete_undone"
      );
    }
  });
  return true;
}

export async function deleteHomePhoto(photoId: string): Promise<void> {
  const target = cachedHome.photos.find((p) => p.id === photoId);
  if (!target) return;

  await deleteLocalBinary(target.opfsPath);
  await persistHome(
    {
      ...cachedHome,
      photos: cachedHome.photos.filter((p) => p.id !== photoId)
    },
    "photo_deleted"
  );
}

export async function clearHomeWorkspace(): Promise<void> {
  await deleteLocalPrefix(HOME_PHOTOS_DIR);
  await persistHome(
    {
      ...cachedHome,
      notes: [],
      photos: []
    },
    "cleared"
  );
}

export async function addShiftBoardPhoto(
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta> {
  const id = makeId("hboard");
  const ext = resolvePhotoExt(mimeType);
  const opfsPath = `${HOME_BOARD_DIR}/${id}.${ext}`;

  await writeLocalBinary(opfsPath, blob);

  const capturedNow = Date.now();
  const meta: LocalPhotoMeta = {
    id,
    opfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    createdAt: capturedNow,
    capturedAt: capturedNow
  };

  const nextBoardPhotos = [...cachedHome.boardPhotos, meta];
  try {
    await persistHome(
      {
        ...cachedHome,
        boardPhotos: nextBoardPhotos,
        boardExpanded: true,
        boardActiveTab: "photo",
        boardActivePhotoId: meta.id
      },
      "board_photo_added"
    );
  } catch (err: unknown) {
    await deleteLocalBinary(opfsPath).catch(() => {});
    throw err;
  }
  return meta;
}

export async function readShiftBoardPhotoBlob(
  photoId: string
): Promise<Blob | null> {
  const target = cachedHome.boardPhotos.find((p) => p.id === photoId);
  if (!target) return null;
  return readLocalBlob(target.opfsPath, target.mimeType);
}

export async function updateShiftBoardPhotoBlob(
  photoId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta | null> {
  const target = cachedHome.boardPhotos.find((p) => p.id === photoId);
  if (!target) return null;

  const ext = resolvePhotoExt(mimeType);
  const nextOpfsPath = `${HOME_BOARD_DIR}/${target.id}.${ext}`;
  await writeLocalBinary(nextOpfsPath, blob);

  const updated: LocalPhotoMeta = {
    ...target,
    opfsPath: nextOpfsPath,
    mimeType,
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height))
  };

  try {
    await persistHome(
      {
        ...cachedHome,
        boardPhotos: cachedHome.boardPhotos.map((p) =>
          p.id === photoId ? updated : p
        )
      },
      "board_photo_updated"
    );
  } catch (err: unknown) {
    if (nextOpfsPath !== target.opfsPath) {
      await deleteLocalBinary(nextOpfsPath).catch(() => {});
    }
    throw err;
  }
  if (nextOpfsPath !== target.opfsPath) {
    await deleteLocalBinary(target.opfsPath).catch(() => {});
  }
  return updated;
}

export async function setShiftBoardExpanded(expanded: boolean): Promise<void> {
  const nextExpanded = Boolean(expanded);
  if (cachedHome.boardExpanded === nextExpanded) return;
  await persistHome(
    { ...cachedHome, boardExpanded: nextExpanded },
    "board_expanded_changed"
  );
}

export async function setShiftBoardActiveTab(
  tab: ShiftBoardTabId,
  expanded?: boolean
): Promise<void> {
  const nextTab: ShiftBoardTabId = tab === "photo" ? "photo" : "live";
  const nextExp =
    typeof expanded === "boolean" ? expanded : cachedHome.boardExpanded;
  if (
    cachedHome.boardActiveTab === nextTab &&
    cachedHome.boardExpanded === nextExp
  ) {
    return;
  }
  await persistHome(
    { ...cachedHome, boardActiveTab: nextTab, boardExpanded: nextExp },
    "board_tab_changed"
  );
}

export async function setShiftBoardActivePhoto(photoId: string): Promise<void> {
  if (!cachedHome.boardPhotos.some((p) => p.id === photoId)) return;
  if (cachedHome.boardActivePhotoId === photoId) return;
  await persistHome(
    { ...cachedHome, boardActivePhotoId: photoId },
    "board_page_changed"
  );
}

export async function stageShiftBoardPhotoDeleteWithUndo(
  photoId: string
): Promise<boolean> {
  const idx = cachedHome.boardPhotos.findIndex((p) => p.id === photoId);
  if (idx === -1) return false;
  const target = cachedHome.boardPhotos[idx]!;
  const prevExpanded = cachedHome.boardExpanded;

  const remaining = cachedHome.boardPhotos.filter((p) => p.id !== photoId);
  let nextActiveId = cachedHome.boardActivePhotoId;
  if (remaining.length === 0) {
    nextActiveId = "";
  } else if (
    nextActiveId === photoId ||
    !remaining.some((p) => p.id === nextActiveId)
  ) {
    const neighborIdx = Math.min(idx, remaining.length - 1);
    nextActiveId = remaining[neighborIdx]!.id;
  }

  await persistHome(
    {
      ...cachedHome,
      boardPhotos: remaining,
      boardExpanded: remaining.length > 0 ? cachedHome.boardExpanded : false,
      boardActivePhotoId: nextActiveId
    },
    "board_photo_delete_staged"
  );

  showGlobalUndoToast({
    actionLabel: "REMOVING",
    itemTitle: "SHIFT BOARD PHOTO",
    onCommit: async () => {
      await deleteLocalBinary(target.opfsPath).catch(() => {});
    },
    onUndo: async () => {
      if (cachedHome.boardPhotos.some((p) => p.id === target.id)) return;
      const restored = [...cachedHome.boardPhotos];
      const insertAt = Math.min(Math.max(0, idx), restored.length);
      restored.splice(insertAt, 0, target);
      await persistHome(
        {
          ...cachedHome,
          boardPhotos: restored,
          boardExpanded: prevExpanded || cachedHome.boardExpanded,
          boardActivePhotoId: target.id
        },
        "board_photo_delete_undone"
      );
    }
  });
  return true;
}

export async function deleteShiftBoardPhoto(photoId: string): Promise<void> {
  const idx = cachedHome.boardPhotos.findIndex((p) => p.id === photoId);
  if (idx === -1) return;
  const target = cachedHome.boardPhotos[idx]!;

  await deleteLocalBinary(target.opfsPath);

  const remaining = cachedHome.boardPhotos.filter((p) => p.id !== photoId);
  let nextActiveId = cachedHome.boardActivePhotoId;
  if (remaining.length === 0) {
    nextActiveId = "";
  } else if (nextActiveId === photoId || !remaining.some((p) => p.id === nextActiveId)) {
    const neighborIdx = Math.min(idx, remaining.length - 1);
    nextActiveId = remaining[neighborIdx]!.id;
  }

  await persistHome(
    {
      ...cachedHome,
      boardPhotos: remaining,
      boardExpanded: remaining.length > 0 ? cachedHome.boardExpanded : false,
      boardActivePhotoId: nextActiveId
    },
    "board_photo_deleted"
  );
}

export async function clearShiftBoardPhotos(): Promise<void> {
  await deleteLocalPrefix(HOME_BOARD_DIR);
  await persistHome(
    {
      ...cachedHome,
      boardPhotos: [],
      boardExpanded: false,
      boardActivePhotoId: ""
    },
    "board_cleared"
  );
}

export function exportHomeNotesSnapshot(): readonly ChecklistNoteItem[] {
  return [...cachedHome.notes];
}

export async function importHomeNotesSnapshot(
  notes: readonly ChecklistNoteItem[],
  merge = true
): Promise<void> {
  const map = new Map<string, ChecklistNoteItem>();
  if (merge) {
    for (const existing of cachedHome.notes) {
      map.set(existing.id, existing);
    }
  }
  for (const incoming of notes) {
    if (!incoming?.id || !incoming?.text) continue;
    const rawUpdatedAt = Number(incoming.updatedAt);
    const cleanUpdatedBy =
      typeof incoming.updatedBy === "string"
        ? incoming.updatedBy.trim().toUpperCase()
        : "";
    const cleanOpenedBy =
      typeof incoming.openedBy === "string"
        ? incoming.openedBy.trim().toUpperCase()
        : "";
    map.set(incoming.id, {
      id: incoming.id,
      text: String(incoming.text).trim().toUpperCase(),
      done: Boolean(incoming.done),
      by: String(incoming.by || "MECH").toUpperCase(),
      doneBy: String(incoming.doneBy || "").toUpperCase(),
      createdAt: Number(incoming.createdAt) || Date.now(),
      ...(Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
        ? { updatedAt: rawUpdatedAt }
        : {}),
      ...(cleanUpdatedBy ? { updatedBy: cleanUpdatedBy } : {}),
      ...(cleanOpenedBy ? { openedBy: cleanOpenedBy } : {}),
      doneAt: Number(incoming.doneAt) || 0
    });
  }
  await persistHome(
    { ...cachedHome, notes: Array.from(map.values()) },
    "notes_imported"
  );
}
