import { recordDiagnosticError } from "@shared/lib/diagnostics";
import {
  encodeCanvasToImageBlob,
  releaseOffscreenCanvas
} from "@shared/lib/media-file";
import { bindDomListeners } from "@shared/ui/hold-action";
import { showToast } from "@shared/ui/toast-modal";

export type MarkupTool = "arrow" | "circle" | "freehand";
export type MarkupColor = "red" | "amber";

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export type MarkupStroke =
  | {
      readonly kind: "arrow";
      readonly color: MarkupColor;
      readonly start: NormalizedPoint;
      readonly end: NormalizedPoint;
    }
  | {
      readonly kind: "circle";
      readonly color: MarkupColor;
      readonly start: NormalizedPoint;
      readonly end: NormalizedPoint;
    }
  | {
      readonly kind: "freehand";
      readonly color: MarkupColor;
      readonly points: readonly NormalizedPoint[];
    };

export interface FlattenedMarkupResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
}

export interface MountMarkupEditorOptions {
  readonly frameEl: HTMLElement;
  readonly imgEl: HTMLImageElement;
  readonly toolbarHostEl: HTMLElement;
  readonly getSourceBlob: () => Blob;
  readonly onCancel: () => void;
  readonly onSave: (result: FlattenedMarkupResult) => Promise<void> | void;
}

export interface MarkupEditorHandle {
  readonly hasUnsavedStrokes: () => boolean;
  readonly destroy: () => void;
}

const COLOR_HEX: Readonly<Record<MarkupColor, string>> = {
  red: "#ef4444",
  amber: "#f59e0b"
};

export function clampNormalizedPoint(x: number, y: number): NormalizedPoint {
  const cx = Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
  const cy = Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0;
  return { x: cx, y: cy };
}

export function appendMarkupStroke(
  strokes: readonly MarkupStroke[],
  stroke: MarkupStroke
): MarkupStroke[] {
  return [...strokes, stroke];
}

export function undoLastMarkupStroke(
  strokes: readonly MarkupStroke[]
): MarkupStroke[] {
  if (strokes.length === 0) return [];
  return strokes.slice(0, -1);
}

function drawArrowPath(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  headLen: number
): void {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 6.2;

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - spread),
    y2 - headLen * Math.sin(angle - spread)
  );
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + spread),
    y2 - headLen * Math.sin(angle + spread)
  );
  ctx.stroke();
}

function drawSingleStrokePass(
  ctx: CanvasRenderingContext2D,
  stroke: MarkupStroke,
  width: number,
  height: number,
  strokeStyle: string,
  lineWidth: number,
  headLen: number
): void {
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.kind === "arrow") {
    const x1 = stroke.start.x * width;
    const y1 = stroke.start.y * height;
    const x2 = stroke.end.x * width;
    const y2 = stroke.end.y * height;
    drawArrowPath(ctx, x1, y1, x2, y2, headLen);
  } else if (stroke.kind === "circle") {
    const x1 = stroke.start.x * width;
    const y1 = stroke.start.y * height;
    const x2 = stroke.end.x * width;
    const y2 = stroke.end.y * height;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(lineWidth, Math.abs(x2 - x1) / 2);
    const ry = Math.max(lineWidth, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (stroke.points.length > 0) {
    const first = stroke.points[0]!;
    ctx.beginPath();
    ctx.moveTo(first.x * width, first.y * height);
    if (stroke.points.length === 1) {
      ctx.lineTo(first.x * width + 0.5, first.y * height + 0.5);
    } else {
      for (let i = 1; i < stroke.points.length; i++) {
        const pt = stroke.points[i]!;
        ctx.lineTo(pt.x * width, pt.y * height);
      }
    }
    ctx.stroke();
  }

  ctx.restore();
}

export function renderMarkupStrokesOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: readonly MarkupStroke[]
): void {
  if (width <= 0 || height <= 0 || strokes.length === 0) return;
  const maxDim = Math.max(width, height);
  const baseWidth = Math.max(3, Math.round(maxDim * 0.0075));
  const haloWidth = baseWidth + Math.max(2, Math.round(baseWidth * 0.55));
  const headLen = Math.max(14, Math.round(baseWidth * 4.2));

  for (const stroke of strokes) {
    drawSingleStrokePass(
      ctx,
      stroke,
      width,
      height,
      "rgba(0, 0, 0, 0.72)",
      haloWidth,
      headLen
    );
    drawSingleStrokePass(
      ctx,
      stroke,
      width,
      height,
      COLOR_HEX[stroke.color],
      baseWidth,
      headLen
    );
  }
}

async function decodeBlobDrawable(blob: Blob): Promise<{
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly dispose: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bmp = await createImageBitmap(blob);
    return {
      source: bmp,
      width: bmp.width,
      height: bmp.height,
      dispose: () => {
        if (typeof bmp.close === "function") bmp.close();
      }
    };
  }

  return await new Promise((resolve, reject) => {
    const tempUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = (): void => {
      URL.revokeObjectURL(tempUrl);
      resolve({
        source: img,
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
        dispose: () => {}
      });
    };
    img.onerror = (): void => {
      URL.revokeObjectURL(tempUrl);
      reject(new Error("MARKUP_IMAGE_DECODE_FAILED"));
    };
    img.src = tempUrl;
  });
}

export async function flattenPhotoWithMarkup(
  sourceBlob: Blob,
  strokes: readonly MarkupStroke[]
): Promise<FlattenedMarkupResult> {
  const decoded = await decodeBlobDrawable(sourceBlob);
  const canvas = document.createElement("canvas");
  try {
    const outW = Math.max(1, Math.round(decoded.width));
    const outH = Math.max(1, Math.round(decoded.height));
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("CANVAS_2D_UNAVAILABLE");
    }
    ctx.drawImage(decoded.source, 0, 0, outW, outH);
    renderMarkupStrokesOnContext(ctx, outW, outH, strokes);
    const encoded = await encodeCanvasToImageBlob(
      canvas,
      sourceBlob.type || "image/webp",
      0.86
    );
    return {
      blob: encoded.blob,
      width: outW,
      height: outH,
      mimeType: encoded.mimeType
    };
  } finally {
    decoded.dispose();
    releaseOffscreenCanvas(canvas);
  }
}

export function mountPhotoMarkupEditor(
  options: MountMarkupEditorOptions
): MarkupEditorHandle {
  let activeTool: MarkupTool = "arrow";
  let activeColor: MarkupColor = "red";
  let strokes: MarkupStroke[] = [];
  let draftStroke: MarkupStroke | null = null;
  let activePointerId: number | null = null;
  let saving = false;

  const canvas = document.createElement("canvas");
  canvas.className = "photo-markup-canvas";
  canvas.setAttribute("aria-label", "PHOTO MARKUP DRAWING CANVAS");
  options.frameEl.appendChild(canvas);

  const toolbar = document.createElement("div");
  toolbar.className = "photo-markup-toolbar";

  const toolsRow = document.createElement("div");
  toolsRow.className = "photo-markup-row";
  toolsRow.dataset.singleRow = "true";

  const arrowBtn = document.createElement("button");
  arrowBtn.type = "button";
  arrowBtn.id = "btn-markup-tool-arrow";
  arrowBtn.className = "btn-secondary photo-markup-tool-btn active";
  arrowBtn.textContent = "ARROW";

  const circleBtn = document.createElement("button");
  circleBtn.type = "button";
  circleBtn.id = "btn-markup-tool-circle";
  circleBtn.className = "btn-secondary photo-markup-tool-btn";
  circleBtn.textContent = "CIRCLE";

  const freeBtn = document.createElement("button");
  freeBtn.type = "button";
  freeBtn.id = "btn-markup-tool-freehand";
  freeBtn.className = "btn-secondary photo-markup-tool-btn";
  freeBtn.textContent = "DRAW";

  const colorBtn = document.createElement("button");
  colorBtn.type = "button";
  colorBtn.id = "btn-markup-color";
  colorBtn.className = "btn-secondary photo-markup-color-btn is-red";
  colorBtn.setAttribute("aria-label", "TOGGLE MARKUP INK COLOR");

  const colorDot = document.createElement("span");
  colorDot.className = "photo-markup-color-dot";
  const colorLbl = document.createElement("span");
  colorLbl.textContent = "RED";
  colorBtn.append(colorDot, colorLbl);

  toolsRow.append(arrowBtn, circleBtn, freeBtn, colorBtn);

  const actionsRow = document.createElement("div");
  actionsRow.className = "photo-markup-row";
  actionsRow.dataset.singleRow = "true";

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.id = "btn-markup-undo";
  undoBtn.className = "btn-secondary";
  undoBtn.textContent = "UNDO";
  undoBtn.disabled = true;

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.id = "btn-markup-cancel";
  cancelBtn.className = "btn-secondary";
  cancelBtn.textContent = "CANCEL";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.id = "btn-markup-save";
  saveBtn.className = "btn-primary";
  saveBtn.textContent = "SAVE MARKUP";

  // Blind-Reach Spatial Polarity: [CANCEL, UNDO, SAVE MARKUP]
  actionsRow.append(cancelBtn, undoBtn, saveBtn);
  toolbar.append(toolsRow, actionsRow);
  options.toolbarHostEl.innerHTML = "";
  options.toolbarHostEl.appendChild(toolbar);

  const redrawOverlay = (): void => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const toDraw = draftStroke ? [...strokes, draftStroke] : strokes;
    renderMarkupStrokesOnContext(ctx, canvas.width, canvas.height, toDraw);
  };

  const syncCanvasDimensions = (): void => {
    const rect = options.imgEl.getBoundingClientRect();
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const cssW = Math.max(1, Math.round(rect.width || options.imgEl.clientWidth || 320));
    const cssH = Math.max(1, Math.round(rect.height || options.imgEl.clientHeight || 240));
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    redrawOverlay();
  };

  const syncControlStates = (): void => {
    arrowBtn.classList.toggle("active", activeTool === "arrow");
    circleBtn.classList.toggle("active", activeTool === "circle");
    freeBtn.classList.toggle("active", activeTool === "freehand");
    colorBtn.classList.toggle("is-red", activeColor === "red");
    colorBtn.classList.toggle("is-amber", activeColor === "amber");
    colorLbl.textContent = activeColor === "red" ? "RED" : "AMBER";
    undoBtn.disabled = saving || strokes.length === 0;
    saveBtn.disabled = saving || strokes.length === 0;
    cancelBtn.disabled = saving;
  };

  const pointerToNormalized = (ev: PointerEvent): NormalizedPoint => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return clampNormalizedPoint(
      (ev.clientX - rect.left) / w,
      (ev.clientY - rect.top) / h
    );
  };

  const onContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (saving || ev.button !== 0) return;
    ev.preventDefault();
    syncCanvasDimensions();
    activePointerId = ev.pointerId;
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic pointer events in tests may omit active pointer registration
    }
    const pt = pointerToNormalized(ev);
    if (activeTool === "arrow") {
      draftStroke = { kind: "arrow", color: activeColor, start: pt, end: pt };
    } else if (activeTool === "circle") {
      draftStroke = { kind: "circle", color: activeColor, start: pt, end: pt };
    } else {
      draftStroke = { kind: "freehand", color: activeColor, points: [pt] };
    }
    redrawOverlay();
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== activePointerId || !draftStroke) return;
    ev.preventDefault();
    const pt = pointerToNormalized(ev);
    if (draftStroke.kind === "arrow") {
      draftStroke = { ...draftStroke, end: pt };
    } else if (draftStroke.kind === "circle") {
      draftStroke = { ...draftStroke, end: pt };
    } else {
      draftStroke = { ...draftStroke, points: [...draftStroke.points, pt] };
    }
    redrawOverlay();
  };

  const cancelDraftStroke = (): void => {
    if (activePointerId === null && !draftStroke) return;
    activePointerId = null;
    draftStroke = null;
    syncControlStates();
    redrawOverlay();
  };

  const finishStroke = (ev: PointerEvent, commit: boolean): void => {
    if (ev.pointerId !== activePointerId) return;
    activePointerId = null;
    if (commit && draftStroke) {
      const pt = pointerToNormalized(ev);
      const finalized: MarkupStroke =
        draftStroke.kind === "arrow"
          ? { ...draftStroke, end: pt }
          : draftStroke.kind === "circle"
            ? { ...draftStroke, end: pt }
            : { ...draftStroke, points: [...draftStroke.points, pt] };
      strokes = appendMarkupStroke(strokes, finalized);
    }
    draftStroke = null;
    syncControlStates();
    redrawOverlay();
  };

  const onPointerUp = (ev: PointerEvent): void => finishStroke(ev, true);
  const onPointerCancel = (ev: PointerEvent): void => finishStroke(ev, false);
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") cancelDraftStroke();
  };

  const unbindMarkupListeners = bindDomListeners([
    [canvas, "contextmenu", onContextMenu],
    [canvas, "pointerdown", onPointerDown as EventListener],
    [canvas, "pointermove", onPointerMove as EventListener],
    [canvas, "pointerup", onPointerUp as EventListener],
    [canvas, "pointercancel", onPointerCancel as EventListener],
    [canvas, "lostpointercapture", onPointerCancel as EventListener],
    [typeof window !== "undefined" ? window : null, "blur", cancelDraftStroke],
    [
      typeof document !== "undefined" ? document : null,
      "visibilitychange",
      onVisibilityChange
    ]
  ]);

  arrowBtn.addEventListener("click", () => {
    activeTool = "arrow";
    syncControlStates();
  });
  circleBtn.addEventListener("click", () => {
    activeTool = "circle";
    syncControlStates();
  });
  freeBtn.addEventListener("click", () => {
    activeTool = "freehand";
    syncControlStates();
  });
  colorBtn.addEventListener("click", () => {
    activeColor = activeColor === "red" ? "amber" : "red";
    syncControlStates();
  });
  undoBtn.addEventListener("click", () => {
    strokes = undoLastMarkupStroke(strokes);
    syncControlStates();
    redrawOverlay();
  });
  cancelBtn.addEventListener("click", () => {
    if (!saving) options.onCancel();
  });
  saveBtn.addEventListener("click", () => {
    if (saving || strokes.length === 0) return;
    saving = true;
    syncControlStates();
    void (async () => {
      try {
        const result = await flattenPhotoWithMarkup(options.getSourceBlob(), strokes);
        await options.onSave(result);
      } catch {
        saving = false;
        syncControlStates();
        recordDiagnosticError("MARKUP", "FLATTEN_SAVE_ERR");
        showToast("COULD NOT SAVE PHOTO MARKUP", "error");
      }
    })();
  });

  const resizeObs =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => syncCanvasDimensions())
      : null;
  resizeObs?.observe(options.imgEl);
  syncCanvasDimensions();
  syncControlStates();

  return {
    hasUnsavedStrokes: () => strokes.length > 0 || draftStroke !== null,
    destroy: (): void => {
      unbindMarkupListeners();
      resizeObs?.disconnect();
      releaseOffscreenCanvas(canvas);
      canvas.remove();
      options.toolbarHostEl.innerHTML = "";
    }
  };
}
