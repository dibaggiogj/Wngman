import type { AircraftTabRecord } from "@entities/aircraft/model";
import { recordDurableOutboxDeletedIds } from "@entities/aircraft/outbox-merge";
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

export function bindAircraftMediaStoreAdapter(
  adapter: StagedUndoStoreAdapter
): void {
  mediaAdapter = adapter;
}

function getMediaAdapter(): StagedUndoStoreAdapter {
  if (!mediaAdapter) {
    throw new Error("AIRCRAFT_MEDIA_ADAPTER_UNBOUND");
  }
  return mediaAdapter;
}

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
  const meta = await saveAircraftPhotoBinary(
    ac.id,
    blob,
    width,
    height,
    mimeType
  );
  const latest = getById(aircraftId);
  if (!latest) {
    await removeAircraftPhotoBinary(meta).catch(() => {});
    return null;
  }
  try {
    await persistTab(
      { ...latest, photos: [...latest.photos, meta], updatedAt: Date.now() },
      "ac_photo_added",
      false
    );
  } catch (err: unknown) {
    await removeAircraftPhotoBinary(meta).catch(() => {});
    throw err;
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
  const latest = getById(aircraftId);
  if (!latest || !latest.photos.some((p) => p.id === photoId)) {
    if (updated.opfsPath !== existing.opfsPath) {
      await removeAircraftPhotoBinary(updated).catch(() => {});
    }
    return null;
  }
  try {
    await persistTab(
      {
        ...latest,
        photos: latest.photos.map((p: LocalPhotoMeta) =>
          p.id === photoId ? updated : p
        ),
        updatedAt: Date.now()
      },
      "ac_photo_updated",
      false
    );
  } catch (err: unknown) {
    if (updated.opfsPath !== existing.opfsPath) {
      await removeAircraftPhotoBinary(updated).catch(() => {});
    }
    throw err;
  }
  if (updated.opfsPath !== existing.opfsPath) {
    await removeAircraftPhotoBinary(existing).catch(() => {});
  }
  return updated;
}

export async function deleteAircraftPhoto(
  aircraftId: string,
  photoId: string
): Promise<void> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  const meta = ac?.photos.find((p) => p.id === photoId);
  if (!ac || !meta) return;
  await removeAircraftPhotoBinary(meta);
  const latest: AircraftTabRecord | undefined = getById(aircraftId);
  if (!latest) return;
  await persistTab(
    {
      ...latest,
      photos: latest.photos.filter((p) => p.id !== photoId),
      updatedAt: Date.now()
    },
    "ac_photo_deleted",
    false
  );
}

export async function clearAircraftNotepadAndPhotos(
  aircraftId: string
): Promise<void> {
  const { getById, persistTab } = getMediaAdapter();
  const ac = getById(aircraftId);
  if (!ac) return;
  await purgeAircraftPhotosFolder(ac.id);
  const latest = getById(aircraftId);
  if (!latest) return;
  const now = Date.now();
  if (latest.notes.length > 0) {
    recordDurableOutboxDeletedIds(
      latest.tail,
      latest.stationIcao,
      latest.turnId ?? "",
      { notes: latest.notes.map((n) => n.id) }
    );
  }
  await persistTab(
    { ...latest, notes: [], photos: [], lastActionAt: now, updatedAt: now },
    "ac_notepad_cleared",
    true
  );
}
