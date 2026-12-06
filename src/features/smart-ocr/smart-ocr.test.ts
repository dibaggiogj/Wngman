import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseOcrHomeBoard } from "@entities/loto-config/home-formats";
import { formatOcrLinesForLotoFormat } from "@entities/loto-config/oem-formats";
import {
  getActiveFormatForFleet,
  getAllHomeBoardFormats,
  getLotoConfig,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  saveHomeBoardFormat
} from "@entities/loto-config/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  autoGuessWordRoles,
  buildLearnedHomeBlueprint,
  buildLearnedLotoBlueprint,
  computeLiveLearnerPreview,
  type LearnTagRole
} from "@features/smart-ocr/format-learner-logic";
import { openLearnFormatModal } from "@features/smart-ocr/learn-format-modal";
import {
  buildLineTextsFromWords,
  OCR_UNAVAILABLE_NOTICE,
  runLocalOcr,
  setLocalOcrTestRunner,
  type OcrLineItem,
  type OcrResultPayload,
  type OcrWordItem
} from "@features/smart-ocr/ocr-engine";
import { normalizeHighlightedPixelsInPlace } from "@features/smart-ocr/ocr-preprocess";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear, idbGetAll } from "@shared/storage/idb";

function makeWord(
  id: string,
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): OcrWordItem {
  return {
    id,
    text,
    confidence: 96,
    box: {
      x0,
      y0,
      x1,
      y1,
      px0: Math.round(x0 * 1000),
      py0: Math.round(y0 * 800),
      px1: Math.round(x1 * 1000),
      py1: Math.round(y1 * 800)
    }
  };
}

function makeLine(id: string, words: readonly OcrWordItem[]): OcrLineItem {
  const built = buildLineTextsFromWords(words);
  const x0 = Math.min(...words.map((w) => w.box.x0));
  const y0 = Math.min(...words.map((w) => w.box.y0));
  const x1 = Math.max(...words.map((w) => w.box.x1));
  const y1 = Math.max(...words.map((w) => w.box.y1));
  return {
    id,
    text: built.text,
    tabbedText: built.tabbedText,
    words,
    box: {
      x0,
      y0,
      x1,
      y1,
      px0: Math.round(x0 * 1000),
      py0: Math.round(y0 * 800),
      px1: Math.round(x1 * 1000),
      py1: Math.round(y1 * 800)
    }
  };
}

function buildSampleHomeBoardOcr(): OcrResultPayload {
  const l1 = makeLine("ln_1", [
    makeWord("w_1", "TAIL", 0.04, 0.05, 0.12, 0.09),
    makeWord("w_2", "GATE", 0.22, 0.05, 0.30, 0.09),
    makeWord("w_3", "TIME", 0.38, 0.05, 0.44, 0.09),
    makeWord("w_4", "IN", 0.45, 0.05, 0.48, 0.09),
    makeWord("w_5", "CHECK", 0.55, 0.05, 0.63, 0.09),
    makeWord("w_6", "MECHANICS", 0.68, 0.05, 0.82, 0.09),
    makeWord("w_7", "MEL", 0.86, 0.05, 0.94, 0.09)
  ]);
  const l2 = makeLine("ln_2", [
    makeWord("w_8", "8712", 0.04, 0.14, 0.11, 0.18),
    makeWord("w_9", "C14", 0.22, 0.14, 0.28, 0.18),
    makeWord("w_10", "2315", 0.39, 0.14, 0.46, 0.18),
    makeWord("w_11", "SC", 0.56, 0.14, 0.61, 0.18),
    makeWord("w_12", "SMITH", 0.69, 0.14, 0.78, 0.18),
    makeWord("w_13", "PACK-VALVE", 0.86, 0.14, 0.97, 0.18)
  ]);
  const l3 = makeLine("ln_3", [
    makeWord("w_14", "N320AB", 0.04, 0.22, 0.14, 0.26),
    makeWord("w_15", "B8", 0.22, 0.22, 0.27, 0.26),
    makeWord("w_16", "0040", 0.39, 0.22, 0.46, 0.26),
    makeWord("w_17", "RON", 0.56, 0.22, 0.62, 0.26),
    makeWord("w_18", "JONES", 0.69, 0.22, 0.78, 0.26),
    makeWord("w_19", "OIL-SVC", 0.86, 0.22, 0.95, 0.26)
  ]);
  const lines = [l1, l2, l3];
  const words = lines.flatMap((l) => l.words);
  return {
    rawText: lines.map((l) => l.text).join("\n"),
    structuredText: lines.map((l) => l.tabbedText).join("\n"),
    lines,
    words,
    width: 1000,
    height: 800
  };
}

function buildSampleLotoCardOcr(): OcrResultPayload {
  const l1 = makeLine("ln_1", [
    makeWord("w_1", "P18-2", 0.05, 0.06, 0.16, 0.10)
  ]);
  const l2 = makeLine("ln_2", [
    makeWord("w_2", "ROW", 0.05, 0.14, 0.12, 0.18),
    makeWord("w_3", "COL", 0.18, 0.14, 0.25, 0.18),
    makeWord("w_4", "ZONE", 0.30, 0.14, 0.38, 0.18),
    makeWord("w_5", "NUMBER", 0.44, 0.14, 0.56, 0.18),
    makeWord("w_6", "NAME", 0.64, 0.14, 0.78, 0.18)
  ]);
  const l3 = makeLine("ln_3", [
    makeWord("w_7", "B", 0.06, 0.22, 0.10, 0.26),
    makeWord("w_8", "5", 0.19, 0.22, 0.23, 0.26),
    makeWord("w_9", "Z100", 0.31, 0.22, 0.37, 0.26),
    makeWord("w_10", "C00276", 0.45, 0.22, 0.55, 0.26),
    makeWord("w_11", "ENG", 0.64, 0.22, 0.70, 0.26),
    makeWord("w_12", "1", 0.71, 0.22, 0.73, 0.26),
    makeWord("w_13", "T/R", 0.74, 0.22, 0.80, 0.26),
    makeWord("w_14", "CTRL", 0.81, 0.22, 0.90, 0.26)
  ]);
  const l4 = makeLine("ln_4", [
    makeWord("w_15", "A", 0.06, 0.30, 0.10, 0.34),
    makeWord("w_16", "7", 0.19, 0.30, 0.23, 0.34),
    makeWord("w_17", "Z100", 0.31, 0.30, 0.37, 0.34),
    makeWord("w_18", "C01044", 0.45, 0.30, 0.55, 0.34),
    makeWord("w_19", "FIRE", 0.64, 0.30, 0.72, 0.34),
    makeWord("w_20", "EXT", 0.73, 0.30, 0.80, 0.34),
    makeWord("w_21", "SQUIB", 0.81, 0.30, 0.92, 0.34)
  ]);
  const lines = [l1, l2, l3, l4];
  const words = lines.flatMap((l) => l.words);
  return {
    rawText: lines.map((l) => l.text).join("\n"),
    structuredText: lines.map((l) => l.tabbedText).join("\n"),
    lines,
    words,
    width: 1000,
    height: 800
  };
}

describe("Smart OCR Preprocessing, Format Learning Engine & MDM/WASM Fallback", () => {
  beforeEach(async () => {
    setLocalOcrTestRunner(null);
    document.body.innerHTML = '<div id="modal-root"></div><div id="toast-root"></div>';
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initLotoConfigStore();
    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800"]
      }
    });
  });

  afterEach(() => {
    setLocalOcrTestRunner(null);
    vi.restoreAllMocks();
  });

  it("normalizes bright green/yellow highlighted spreadsheet cells into clean white background while keeping dark glyph ink crisp", () => {
    const rgba = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 45; i++) {
      const off = i * 4;
      rgba[off] = 248;
      rgba[off + 1] = 250;
      rgba[off + 2] = 248;
      rgba[off + 3] = 255;
    }
    for (let i = 45; i < 90; i++) {
      const off = i * 4;
      rgba[off] = 120;
      rgba[off + 1] = 252;
      rgba[off + 2] = 130;
      rgba[off + 3] = 255;
    }
    for (let i = 90; i < 100; i++) {
      const off = i * 4;
      rgba[off] = 18;
      rgba[off + 1] = 24;
      rgba[off + 2] = 20;
      rgba[off + 3] = 255;
    }

    normalizeHighlightedPixelsInPlace(rgba);

    expect(rgba[50 * 4]).toBe(255);
    expect(rgba[50 * 4 + 1]).toBe(255);
    expect(rgba[95 * 4]).toBe(0);
    expect(rgba[95 * 4 + 1]).toBe(0);
  });

  it("returns calm MDM/WASM fallback notice without unhandled rejection when WebAssembly.compile is blocked", async () => {
    const compileSpy = vi
      .spyOn(WebAssembly, "compile")
      .mockRejectedValue(
        new DOMException("WASM disabled by enterprise policy", "SecurityError")
      );

    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 20;

    const res = await runLocalOcr(canvas);
    expect(compileSpy).toHaveBeenCalled();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe(OCR_UNAVAILABLE_NOTICE);
    }
  });

  it("auto-guesses HOME board roles, computes 2-3 row Live Test Preview, and parses saved HomeBoardFormatProfile", async () => {
    const ocr = buildSampleHomeBoardOcr();
    const guessed = autoGuessWordRoles(ocr, "home", "SMITH");

    expect(guessed.get("w_1")).toBe("ac");
    expect(guessed.get("w_2")).toBe("gate");
    expect(guessed.get("w_3")).toBe("eta");
    expect(guessed.get("w_5")).toBe("check");
    expect(guessed.get("w_6")).toBe("mechanics");
    expect(guessed.get("w_7")).toBe("items");

    const preview = computeLiveLearnerPreview({
      scope: "home",
      ocr,
      tags: guessed
    });
    expect(preview.length).toBe(2);
    expect(preview[0]).toContain("A/C 8712");
    expect(preview[0]).toContain("GATE C14");
    expect(preview[0]).toContain("MECH: SMITH");

    const blueprint = buildLearnedHomeBlueprint({
      name: "dal line ron board",
      ocr,
      tags: guessed
    });
    expect(blueprint).not.toBeNull();
    expect(blueprint!.scope).toBe("home");
    expect(JSON.stringify(blueprint).length).toBeLessThan(1500);

    await saveHomeBoardFormat(blueprint!);
    expect(getAllHomeBoardFormats()).toHaveLength(1);

    const parsedBoard = parseOcrHomeBoard(
      { lines: ocr.lines, rawText: ocr.structuredText },
      { formatId: "auto", savedFormats: getAllHomeBoardFormats() }
    );
    expect(parsedBoard.matchedFormatName).toBe("DAL LINE RON BOARD");
    expect(parsedBoard.rows).toHaveLength(2);
    expect(parsedBoard.rows[0]?.acRaw).toBe("8712");
    expect(parsedBoard.rows[1]?.acRaw).toBe("N320AB");
  });

  it("learns LOTO format with SKIP + multi-manufacturer linking, pre-checks active manufacturers + SET AS ACTIVE DISPLAY FORMAT, and retains ZERO sample photo bytes", async () => {
    const ocr = buildSampleLotoCardOcr();
    const guessed = autoGuessWordRoles(ocr, "loto");
    const tags = new Map<string, LearnTagRole>(guessed);
    tags.set("w_4", "skip");

    const lotoBlueprint = buildLearnedLotoBlueprint({
      name: "mixed carrier card",
      manufacturers: ["BOEING", "AIRBUS"],
      ocr,
      tags
    });
    expect(lotoBlueprint).not.toBeNull();
    expect(lotoBlueprint!.manufacturers).toEqual(["BOEING", "AIRBUS"]);
    expect(lotoBlueprint!.columns.map((c) => c.role)).toEqual([
      "row",
      "col",
      "skip",
      "id",
      "name"
    ]);

    const bucketedText = formatOcrLinesForLotoFormat(ocr.lines, lotoBlueprint!);
    expect(bucketedText).toContain("B\t5\tZ100\tC00276\tENG 1 T/R CTRL");

    await resetAllLotoConfigToDefault();
    setLocalOcrTestRunner(async () => ({ ok: true, result: ocr }));

    openLearnFormatModal({
      scope: "loto",
      defaultMfrIds: ["BOEING", "AIRBUS"]
    });

    const activeCb = document.getElementById(
      "chk-learn-fmt-set-active"
    ) as HTMLInputElement | null;
    expect(activeCb).not.toBeNull();
    expect(activeCb!.checked).toBe(true);

    const mfrBoxes = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        '#learn-mfr-grid input[type="checkbox"]'
      )
    );
    const checkedMfrIds = mfrBoxes.filter((b) => b.checked).map((b) => b.value);
    expect(checkedMfrIds).toEqual(["AIRBUS", "BOEING"]);

    const nameIn = document.getElementById("inp-learn-fmt-name") as HTMLInputElement;
    nameIn.value = "MODAL LEARNED CARD";

    const _origGetCtx = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement
    ) {
      return {
        drawImage: () => {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(Math.max(1, w * h) * 4),
          width: w,
          height: h
        }),
        putImageData: () => {}
      } as unknown as RenderingContext;
    } as typeof _origGetCtx);
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      width: 200,
      height: 120,
      close: vi.fn()
    });

    document.getElementById("btn-learn-from-photo")!.click();
    const picker = document.getElementById("inp-learn-file-picker") as HTMLInputElement;
    const fakePhoto = new File([new Uint8Array([137, 80, 78, 71])], "sample.png", {
      type: "image/png"
    });
    Object.defineProperty(picker, "files", { value: [fakePhoto] });
    picker.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      expect(document.querySelectorAll("[data-ocr-word-id]").length).toBeGreaterThan(5);
    });

    document.getElementById("btn-save-learned-format")!.click();

    await vi.waitFor(() => {
      expect(getActiveFormatForFleet("737-800").name).toBe("MODAL LEARNED CARD");
      expect(getActiveFormatForFleet("A320").name).toBe("MODAL LEARNED CARD");
    });

    const docsStored = await idbGetAll(IDB_STORES.DOCS_META);
    const opfsBlobs = await idbGetAll(IDB_STORES.OPFS_FALLBACK);
    const cfgJson = JSON.stringify(getLotoConfig());
    expect(docsStored).toHaveLength(0);
    expect(opfsBlobs).toHaveLength(0);
    expect(cfgJson).not.toContain("data:image");
    expect(cfgJson).not.toContain("sample.png");
  });
});
