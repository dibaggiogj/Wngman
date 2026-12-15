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
import {
  initProfileStore,
  isPhotoStampEnabled,
  setPhotoStampEnabled
} from "@entities/profile/store";
import {
  appendMarkupStroke,
  clampNormalizedPoint,
  flattenPhotoWithMarkup,
  renderMarkupStrokesOnContext,
  undoLastMarkupStroke,
  type MarkupStroke
} from "@features/camera-media/photo-markup";
import {
  formatPhotoLocalWatermark,
  renderWatermarkedPhotoCopy
} from "@features/camera-media/photo-stamp";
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
    // capturedAt must be preserved untouched across Q13.1 markup saves
    expect(getAircraftById(acId)?.photos[0]?.capturedAt).toBe(
      acPhoto!.capturedAt
    );
  });

  it("Q13.4 / Q38B.1: formats A/C & HOME local 24h (h23) watermarks without trailing Z or dangling separators, handles 00:xx midnight rollover & legacy fallback, and composites non-destructively", async () => {
    const captureUtc = Date.UTC(2026, 11, 7, 4, 15, 39); // 2026-12-07 04:15Z -> KDAL (CST, UTC-6) 2026-12-06 22:15
    const midnightAncUtc = Date.UTC(2027, 0, 1, 9, 5, 0); // 2027-01-01 09:05Z -> PANC (AKST, UTC-9) 2027-01-01 00:05

    // 1. Aircraft photo -> "[TAIL] • [ICAO] • YYYY-MM-DD HH:MM" (local 24h, zero Z)
    expect(
      formatPhotoLocalWatermark({
        tail: "n8712wn",
        stationRaw: "dal",
        capturedAtMs: captureUtc
      })
    ).toBe("N8712WN • KDAL • 2026-12-06 22:15");

    // 2. HOME NOTEPAD / SHIFT BOARD photo (no tail) at local 00:05 midnight -> "[ICAO] • YYYY-MM-DD 00:05" (never 24:05, zero Z)
    expect(
      formatPhotoLocalWatermark({
        stationRaw: "ANC",
        capturedAtMs: midnightAncUtc
      })
    ).toBe("PANC • 2027-01-01 00:05");

    // 3. Legacy pre-Q13.4 photo missing capturedAtMs -> falls back cleanly to createdAtMs in PHNL HST (UTC-10)
    expect(
      formatPhotoLocalWatermark({
        tail: "N963WN",
        stationRaw: "PHNL",
        createdAtMs: captureUtc
      })
    ).toBe("N963WN • PHNL • 2026-12-06 18:15");

    // 4. Empty tail & empty/unset station -> OS-local fallback with zero dangling " • " separator and zero Z
    expect(
      formatPhotoLocalWatermark({
        tail: "   ",
        stationRaw: "---",
        capturedAtMs: captureUtc
      })
    ).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    // 5. STAMP toggle preference persists in profile_prefs and resets on IDB clear
    expect(isPhotoStampEnabled()).toBe(false);
    await setPhotoStampEnabled(true);
    await initProfileStore();
    expect(isPhotoStampEnabled()).toBe(true);
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initProfileStore();
    expect(isPhotoStampEnabled()).toBe(false);

    // 6. Non-destructive watermark export composites onto an exported copy without mutating OPFS
    const origBytes = new Uint8Array([10, 20, 30, 40]);
    const stampedBytes = new Uint8Array([91, 92, 93, 94, 95, 96]);
    const homePhoto = await addHomePhoto(
      new Blob([origBytes], { type: "image/webp" }),
      1000,
      750
    );
    expect(typeof homePhoto.capturedAt).toBe("number");

    const drawnTexts: string[] = [];
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: t.length * 10 })),
      fillText: vi.fn((t: string) => {
        drawnTexts.push(t);
      }),
      font: "",
      textBaseline: "middle",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1
    } as unknown as CanvasRenderingContext2D;

    const closeBmp = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 1000, height: 750, close: closeBmp }))
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      mockCtx as unknown as RenderingContext
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      cb: BlobCallback
    ) {
      cb(new Blob([stampedBytes], { type: "image/webp" }));
    });

    const storedBefore = await readHomePhotoBlob(homePhoto.id);
    const exportedCopy = await renderWatermarkedPhotoCopy(storedBefore!, {
      stationRaw: "DAL",
      capturedAtMs: captureUtc
    });

    expect(drawnTexts).toEqual(["KDAL • 2026-12-06 22:15"]);
    expect(await readBlobBytes(exportedCopy)).toEqual(Array.from(stampedBytes));
    expect(closeBmp).toHaveBeenCalledTimes(1);

    // Stored OPFS original remains 100% un-watermarked!
    const storedAfter = await readHomePhotoBlob(homePhoto.id);
    expect(await readBlobBytes(storedAfter!)).toEqual(Array.from(origBytes));

    vi.unstubAllGlobals();
  });
});
