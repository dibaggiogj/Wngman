import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAircraftPhoto,
  getAircraftById,
  initAircraftStore,
  openOrFocusAircraftTab,
  readAircraftPhotoBlob,
  updateAircraftPhotoBlob
} from "@entities/aircraft/store";
import {
  addHomePhoto,
  addShiftBoardPhoto,
  getHomeWorkspace,
  initHomeWorkspaceStore,
  readHomePhotoBlob,
  readShiftBoardPhotoBlob,
  updateHomePhotoBlob,
  updateShiftBoardPhotoBlob
} from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initProfileStore } from "@entities/profile/store";
import {
  appendMarkupStroke,
  clampNormalizedPoint,
  flattenPhotoWithMarkup,
  renderMarkupStrokesOnContext,
  undoLastMarkupStroke,
  type MarkupStroke
} from "@features/camera-media/photo-markup";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { readLocalBinary, resetOpfsClientForTests } from "@shared/storage/opfs";

function readBlobBytes(blob: Blob): Promise<number[]> {
  if (typeof blob.arrayBuffer === "function") {
    return blob
      .arrayBuffer()
      .then((ab) => Array.from(new Uint8Array(ab)));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      resolve(Array.from(new Uint8Array(reader.result as ArrayBuffer)));
    };
    reader.onerror = (): void => reject(new Error("BLOB_READ_FAILED"));
    reader.readAsArrayBuffer(blob);
  });
}

describe("Q13.1 — In-App Photo Markup engine, canvas flattening & OPFS update", () => {
  beforeEach(async () => {
    resetOpfsClientForTests();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initHomeWorkspaceStore();
    await initAircraftStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("manages normalized stroke state and UNDO cleanly across arrow, circle, and freehand strokes", () => {
    expect(clampNormalizedPoint(-0.4, 1.8)).toEqual({ x: 0, y: 1 });
    expect(clampNormalizedPoint(0.25, 0.75)).toEqual({ x: 0.25, y: 0.75 });

    const s1: MarkupStroke = {
      kind: "arrow",
      color: "red",
      start: { x: 0.1, y: 0.2 },
      end: { x: 0.6, y: 0.7 }
    };
    const s2: MarkupStroke = {
      kind: "circle",
      color: "amber",
      start: { x: 0.3, y: 0.3 },
      end: { x: 0.5, y: 0.5 }
    };
    const s3: MarkupStroke = {
      kind: "freehand",
      color: "red",
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.15 },
        { x: 0.3, y: 0.25 }
      ]
    };

    let list: MarkupStroke[] = [];
    expect(undoLastMarkupStroke(list)).toEqual([]);

    list = appendMarkupStroke(list, s1);
    list = appendMarkupStroke(list, s2);
    list = appendMarkupStroke(list, s3);
    expect(list).toHaveLength(3);

    list = undoLastMarkupStroke(list);
    expect(list).toEqual([s1, s2]);

    list = undoLastMarkupStroke(list);
    expect(list).toEqual([s1]);

    list = undoLastMarkupStroke(list);
    expect(list).toEqual([]);
  });

  it("renders high-contrast halo + ink strokes and flattens onto an offscreen canvas with strict cleanup", async () => {
    const strokeCalls: string[] = [];
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      ellipse: vi.fn(),
      stroke: vi.fn(function (this: { strokeStyle: string }) {
        strokeCalls.push(this.strokeStyle);
      }),
      drawImage: vi.fn(),
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round"
    } as unknown as CanvasRenderingContext2D;

    const strokes: MarkupStroke[] = [
      {
        kind: "arrow",
        color: "red",
        start: { x: 0.1, y: 0.2 },
        end: { x: 0.8, y: 0.7 }
      },
      {
        kind: "circle",
        color: "amber",
        start: { x: 0.2, y: 0.2 },
        end: { x: 0.4, y: 0.4 }
      }
    ];

    renderMarkupStrokesOnContext(mockCtx, 1000, 800, strokes);
    expect(strokeCalls).toContain("#ef4444");
    expect(strokeCalls).toContain("#f59e0b");
    expect(mockCtx.ellipse).toHaveBeenCalledTimes(2);

    const closeSpy = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({
        width: 1280,
        height: 960,
        close: closeSpy
      }))
    );

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      mockCtx as unknown as RenderingContext
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      cb: BlobCallback,
      type?: string
    ) {
      cb(new Blob([new Uint8Array([99, 88, 77])], { type: type || "image/webp" }));
    });

    const srcBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" });
    const flattened = await flattenPhotoWithMarkup(srcBlob, strokes);

    expect(flattened.width).toBe(1280);
    expect(flattened.height).toBe(960);
    expect(flattened.mimeType).toBe("image/webp");
    expect(mockCtx.drawImage).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it("overwrites OPFS binaries cleanly across HOME NOTEPAD, SHIFT BOARD, and AIRCRAFT OVERVIEW with zero orphan files", async () => {
    const origBytes = new Uint8Array([1, 2, 3, 4]);
    const markedBytes = new Uint8Array([9, 8, 7, 6, 5]);

    // 1. HOME NOTEPAD photo (also test mimeType change jpg -> webp cleans old OPFS path)
    const homeMeta = await addHomePhoto(
      new Blob([origBytes], { type: "image/jpeg" }),
      800,
      600,
      "image/jpeg"
    );
    const oldHomePath = homeMeta.opfsPath;
    expect(oldHomePath.endsWith(".jpg")).toBe(true);

    const updatedHome = await updateHomePhotoBlob(
      homeMeta.id,
      new Blob([markedBytes], { type: "image/webp" }),
      800,
      600,
      "image/webp"
    );
    expect(updatedHome?.opfsPath.endsWith(".webp")).toBe(true);
    expect(updatedHome?.createdAt).toBe(homeMeta.createdAt);
    expect(await readLocalBinary(oldHomePath)).toBeNull();
    const homeRead = await readHomePhotoBlob(homeMeta.id);
    expect(await readBlobBytes(homeRead!)).toEqual(Array.from(markedBytes));

    // 2. SHIFT BOARD photo
    const boardMeta = await addShiftBoardPhoto(
      new Blob([origBytes], { type: "image/webp" }),
      1024,
      768,
      "image/webp"
    );
    await updateShiftBoardPhotoBlob(
      boardMeta.id,
      new Blob([markedBytes], { type: "image/webp" }),
      1024,
      768,
      "image/webp"
    );
    expect(getHomeWorkspace().boardPhotos).toHaveLength(1);
    const boardRead = await readShiftBoardPhotoBlob(boardMeta.id);
    expect(await readBlobBytes(boardRead!)).toEqual(Array.from(markedBytes));

    // 3. AIRCRAFT OVERVIEW photo
    const opened = await openOrFocusAircraftTab("N8712L", {
      autoFetchFlight: false
    });
    const acId = opened.aircraft!.id;
    const acPhoto = await addAircraftPhoto(
      acId,
      new Blob([origBytes], { type: "image/webp" }),
      1200,
      900,
      "image/webp"
    );
    await updateAircraftPhotoBlob(
      acId,
      acPhoto!.id,
      new Blob([markedBytes], { type: "image/webp" }),
      1200,
      900,
      "image/webp"
    );
    expect(getAircraftById(acId)?.photos).toHaveLength(1);
    const acRead = await readAircraftPhotoBlob(acId, acPhoto!.id);
    expect(await readBlobBytes(acRead!)).toEqual(Array.from(markedBytes));
  });
});
