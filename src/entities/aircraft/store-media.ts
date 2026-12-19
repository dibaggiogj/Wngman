import type { StagedUndoStoreAdapter } from "@entities/aircraft/staged-undo";
import {
  overwriteAircraftPhotoBinary,
  purgeAircraftPhotosFolder,
  readAircraftPhotoBinaryBlob,
  removeAircraftPhotoBinary,
  saveAircraftPhotoBinary
} from "@entities/aircraft/store-helpers";
import type { LocalPhotoMeta } from "@entities/home-workspace/store";

let mediaAdapter: StagedUndoStoreAdapter | null = null;

export function bindAircraftMediaStoreAdapter(adapter: StagedUndoStoreAdapter): void {
  mediaAdapter = adapter;
}

function getMediaAdapter(): StagedUndoStoreAdapter {
  if (!mediaAdapter) {
    throw new Error("AIRCRAFT_MEDIA_ADAPTER_UNBOUND");
  }
  return mediaAdapter;
}

const rmSafe = (meta: LocalPhotoMeta): Promise<void> =>
  removeAircraftPhotoBinary(meta).catch(() => {});

export async function addAircraftPhoto(
  aircraftId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta | null> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  if (!ac) return null;
  const meta = await saveAircraftPhotoBinary(ac.id, blob, width, height, mimeType);
  const saved = await persistTab(
    aircraftId,
    (cur) => ({ ...cur, photos: [...cur.photos, meta], updatedAt: Date.now() }),
    "ac_photo_added",
    false
  );
  if (!saved) {
    await rmSafe(meta);
    return null;
  }
  return meta;
}

export async function readAircraftPhotoBlob(
  aircraftId: string,
  photoId: string
): Promise<Blob | null> {
  const meta = getMediaAdapter()
    .getById(aircraftId)
    ?.photos.find((p) => p.id === photoId);
  return meta ? readAircraftPhotoBinaryBlob(meta) : null;
}

export async function updateAircraftPhotoBlob(
  aircraftId: string,
  photoId: string,
  blob: Blob,
  width: number,
  height: number,
  mimeType = "image/webp"
): Promise<LocalPhotoMeta | null> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  const existing = ac?.photos.find((p) => p.id === photoId);
  if (!ac || !existing) return null;
  const updated = await overwriteAircraftPhotoBinary(
    ac.id,
    existing,
    blob,
    width,
    height,
    mimeType
  );
  const changedPath = updated.opfsPath !== existing.opfsPath;
  const saved = await persistTab(
    aircraftId,
    (cur) =>
      cur.photos.some((p) => p.id === photoId)
        ? {
            ...cur,
            photos: cur.photos.map((p: LocalPhotoMeta) => (p.id === photoId ? updated : p)),
            updatedAt: Date.now()
          }
        : null,
    "ac_photo_updated",
    false
  );
  if (!saved) {
    if (changedPath) await rmSafe(updated);
    return null;
  }
  if (changedPath) await rmSafe(existing);
  return updated;
}

export async function deleteAircraftPhoto(aircraftId: string, photoId: string): Promise<void> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  const meta = ac?.photos.find((p) => p.id === photoId);
  if (!ac || !meta) return;
  await removeAircraftPhotoBinary(meta);
  await persistTab(
    aircraftId,
    (cur) => ({
      ...cur,
      photos: cur.photos.filter((p) => p.id !== photoId),
      updatedAt: Date.now()
    }),
    "ac_photo_deleted",
    false
  );
}

export async function clearAircraftNotepadAndPhotos(aircraftId: string): Promise<void> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  if (!ac) return;
  await purgeAircraftPhotosFolder(ac.id);
  await persistTab(
    aircraftId,
    (cur) => {
      const now = Date.now();
      const noteIds = cur.notes.map((n) => n.id);
      return {
        tab: { ...cur, notes: [], photos: [], lastActionAt: now, updatedAt: now },
        ...(noteIds.length > 0 ? { deletedIds: { notes: noteIds } } : {})
      };
    },
    "ac_notepad_cleared",
    true
  );
}
