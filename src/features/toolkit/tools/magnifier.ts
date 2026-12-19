import {
  bindPointerDrag,
  mkBtn,
  mkEl,
  mkNd,
  pairEls,
  setBtnActive,
  setHidden
} from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createTorchToggleController } from "@shared/lib/torch";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface ZoomMediaCapabilities extends MediaTrackCapabilities {
  readonly zoom?: { readonly min?: number; readonly max?: number; readonly step?: number };
}

export type MagnifierFilterMode = "off" | "hicon" | "invert";

export const MIN_LOUPE_ZOOM = 1;
export const MAX_LOUPE_ZOOM = 8;

export function clampLoupeZoom(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  return Math.min(MAX_LOUPE_ZOOM, Math.max(MIN_LOUPE_ZOOM, Math.round(raw * 4) / 4));
}

export function splitHardwareAndDigitalZoom(
  targetZoom: number,
  hwMaxZoom: number | null
): { readonly hardwareZoom: number; readonly digitalZoom: number } {
  const clamped = clampLoupeZoom(targetZoom);
  if (!hwMaxZoom || !Number.isFinite(hwMaxZoom) || hwMaxZoom <= 1) {
    return { hardwareZoom: 1, digitalZoom: clamped };
  }
  const hardwareZoom = Math.min(clamped, hwMaxZoom);
  return { hardwareZoom, digitalZoom: clamped / hardwareZoom };
}

function readTrackMaxZoom(track: MediaStreamTrack | undefined): number | null {
  if (!track || typeof track.getCapabilities !== "function") return null;
  try {
    const max = (track.getCapabilities() as ZoomMediaCapabilities)?.zoom?.max;
    return typeof max === "number" && Number.isFinite(max) && max > 1 ? max : null;
  } catch {
    return null;
  }
}

async function applyHardwareZoomSafe(track: MediaStreamTrack, zoomVal: number): Promise<boolean> {
  try {
    await track.applyConstraints({ advanced: [{ zoom: zoomVal } as MediaTrackConstraintSet] });
    return true;
  } catch {
    return false;
  }
}

const FILTER_ORDER: readonly MagnifierFilterMode[] = ["off", "hicon", "invert"];
const FILTER_BTN_LABELS: Readonly<Record<MagnifierFilterMode, string>> = {
  off: "FILTER: OFF",
  hicon: "FILTER: HI-CON",
  invert: "FILTER: INVERT"
};

export function renderTool(bodyEl: HTMLElement, handle: ModalHandle): () => void {
  let disposed = false;
  let streamSeq = 0;
  let activeStream: MediaStream | null = null;
  let hwMaxZoom: number | null = null;
  let appliedHwZoom = 1;
  let hasTorchHw = false;
  let targetZoom = 2;
  let filterMode: MagnifierFilterMode = "off";
  let isFrozen = false;
  let frozenBaseHwZoom = 1;
  let panX = 0;
  let panY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let pausedByBackground = false;
  let cameraDeniedMsg: string | null = null;

  emitAppEvent("sterile_cockpit_changed", { active: true });
  const torchCtrl = createTorchToggleController("btn-secondary mag-torch-btn");

  const videoEl = mkEl("video", "mag-video", undefined, "mag-live-video");
  videoEl.autoplay = true;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.setAttribute("playsinline", "true");

  const freezeCanvas = mkEl("canvas", "mag-freeze-canvas hidden", undefined, "mag-freeze-canvas");
  const fallbackMsg = mkEl(
    "div",
    "q19-neutral-banner sentence-case",
    undefined,
    "mag-fallback-msg"
  );
  const retryBtn = mkBtn(
    "btn-primary",
    "RETRY CAMERA",
    () => {
      void startLiveCamera();
    },
    "btn-mag-retry"
  );
  const fallbackBox = pairEls("mag-fallback-box hidden", fallbackMsg, retryBtn);
  fallbackBox.id = "mag-fallback-box";

  const zoomBadge = mkEl("div", "mag-badge-overlay", undefined, "mag-zoom-badge");
  const viewport = pairEls("mag-viewport", videoEl, freezeCanvas, fallbackBox, zoomBadge);
  viewport.id = "mag-viewport";

  const zoomOutBtn = mkBtn(
    "btn-secondary btn-icon-sq",
    "\u2212",
    undefined,
    "btn-mag-zoom-out",
    "ZOOM OUT"
  );
  const zoomSlider = mkEl("input", undefined, undefined, "inp-mag-zoom");
  zoomSlider.type = "range";
  zoomSlider.min = String(MIN_LOUPE_ZOOM);
  zoomSlider.max = String(MAX_LOUPE_ZOOM);
  zoomSlider.step = "0.25";
  zoomSlider.value = String(targetZoom);
  zoomSlider.setAttribute("aria-label", "MAGNIFIER ZOOM");
  const zoomInBtn = mkBtn(
    "btn-secondary btn-icon-sq",
    "+",
    undefined,
    "btn-mag-zoom-in",
    "ZOOM IN"
  );
  const zoomRow = pairEls("mag-zoom-row", zoomOutBtn, zoomSlider, zoomInBtn);

  const setZoom = (raw: number): void => {
    targetZoom = clampLoupeZoom(raw);
    zoomSlider.value = String(targetZoom);
    void applyZoom();
  };

  const presetRow = mkEl("div", "tool-grid-4x2");
  const presetBtns = new Map<number, HTMLButtonElement>();
  for (const z of [1, 2, 4, 8] as const) {
    const b = mkBtn("tool-chip-btn", `${z}\u00d7`, () => setZoom(z));
    b.dataset.magZoomPreset = String(z);
    presetBtns.set(z, b);
    presetRow.appendChild(b);
  }

  const freezeBtn = mkBtn("btn-primary", "FREEZE", undefined, "btn-mag-freeze");
  const invertBtn = mkBtn("tool-chip-btn", FILTER_BTN_LABELS.off, undefined, "btn-mag-invert");
  invertBtn.setAttribute("aria-pressed", "false");
  const controlsRow = pairEls("mag-controls-row", torchCtrl.buttonEl, freezeBtn, invertBtn);

  const noteBanner = mkNd(
    "q19-neutral-banner sentence-case",
    "Zero photos saved \u2022 Freeze stops camera",
    "mag-safety-footer"
  );
  bodyEl.appendChild(
    pairEls(
      "tool-two-col-bespoke",
      viewport,
      pairEls("tool-col-stack", zoomRow, presetRow, controlsRow, noteBanner)
    )
  );

  const getFrozenScale = (): number => Math.max(1, targetZoom / Math.max(1, frozenBaseHwZoom));

  const clampFrozenPan = (): void => {
    const scale = getFrozenScale();
    if (scale <= 1.001) {
      panX = panY = 0;
      return;
    }
    const vw = viewport.clientWidth || 320;
    const vh = viewport.clientHeight || 270;
    const maxX = ((scale - 1) * vw) / 2;
    const maxY = ((scale - 1) * vh) / 2;
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  };

  const teardownCameraAndTorch = async (): Promise<void> => {
    streamSeq += 1;
    const streamToStop = activeStream;
    activeStream = null;
    hwMaxZoom = null;
    appliedHwZoom = 1;
    try {
      videoEl.srcObject = null;
    } catch {
      /* headless stub */
    }
    try {
      await torchCtrl.reset();
    } finally {
      if (streamToStop) {
        for (const track of streamToStop.getTracks()) {
          try {
            track.stop();
          } catch {
            /* already stopped */
          }
        }
      }
    }
  };

  const syncVisualState = (): void => {
    const cssFilter =
      filterMode === "hicon"
        ? "grayscale(1) contrast(2.05)"
        : filterMode === "invert"
          ? "grayscale(1) invert(1) contrast(1.85)"
          : "";
    viewport.classList.toggle("is-hicon", filterMode === "hicon");
    viewport.classList.toggle("is-invert", filterMode === "invert");
    viewport.classList.toggle("is-frozen", isFrozen);
    freezeCanvas.style.filter = cssFilter;
    invertBtn.textContent = FILTER_BTN_LABELS[filterMode];
    setBtnActive(invertBtn, filterMode !== "off");
    setNonDanglingText(
      noteBanner,
      hasTorchHw
        ? "Zero photos saved \u2022 Freeze stops camera & torch"
        : "Zero photos saved \u2022 Freeze stops camera"
    );

    if (isFrozen) {
      clampFrozenPan();
      freezeCanvas.style.transform = `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${getFrozenScale().toFixed(3)})`;
      setHidden(torchCtrl.buttonEl, !hasTorchHw);
      torchCtrl.buttonEl.disabled = true;
      torchCtrl.buttonEl.classList.remove("is-on");
      torchCtrl.buttonEl.setAttribute("aria-pressed", "false");
    } else {
      torchCtrl.buttonEl.disabled = false;
      const { digitalZoom } = splitHardwareAndDigitalZoom(
        targetZoom,
        appliedHwZoom > 1 ? hwMaxZoom : null
      );
      videoEl.style.transform = `scale(${digitalZoom.toFixed(3)})`;
    }

    for (const [z, btn] of presetBtns.entries()) {
      setBtnActive(btn, Math.abs(targetZoom - z) < 0.01);
      btn.disabled = false;
    }

    const showFallback = !isFrozen && (cameraDeniedMsg !== null || pausedByBackground);
    setHidden(videoEl, isFrozen || showFallback);
    setHidden(freezeCanvas, !isFrozen);
    setHidden(fallbackBox, !showFallback);

    if (pausedByBackground) {
      setNonDanglingText(fallbackMsg, "Camera paused \u2014 tap Resume Camera.");
      retryBtn.textContent = "RESUME CAMERA";
    } else if (cameraDeniedMsg) {
      setNonDanglingText(fallbackMsg, cameraDeniedMsg);
      retryBtn.textContent = "RETRY CAMERA";
    }

    freezeBtn.textContent = isFrozen ? "UNFREEZE" : "FREEZE";
    freezeBtn.disabled = !isFrozen && (activeStream === null || showFallback);
    zoomSlider.disabled = !isFrozen && showFallback;
    zoomOutBtn.disabled = (!isFrozen && showFallback) || targetZoom <= MIN_LOUPE_ZOOM;
    zoomInBtn.disabled = (!isFrozen && showFallback) || targetZoom >= MAX_LOUPE_ZOOM;

    const statusWord = isFrozen ? "FROZEN" : showFallback ? "STANDBY" : "LIVE";
    const filterTag =
      filterMode === "hicon" ? " \u2022 HI-CON" : filterMode === "invert" ? " \u2022 INVERT" : "";
    zoomBadge.classList.toggle("is-frozen", isFrozen);
    zoomBadge.textContent = `${formatFixedLeadingZero(targetZoom, 1)}\u00d7 \u2022 ${statusWord}${filterTag}`;
  };

  const applyZoom = async (): Promise<void> => {
    if (isFrozen) {
      syncVisualState();
      return;
    }
    const track = activeStream?.getVideoTracks()[0];
    const { hardwareZoom } = splitHardwareAndDigitalZoom(targetZoom, hwMaxZoom);
    if (track && track.readyState === "live" && hwMaxZoom && hwMaxZoom > 1) {
      const ok = await applyHardwareZoomSafe(track, hardwareZoom);
      appliedHwZoom = ok ? hardwareZoom : 1;
    } else {
      appliedHwZoom = 1;
    }
    if (!disposed) syncVisualState();
  };

  const startLiveCamera = async (): Promise<void> => {
    await teardownCameraAndTorch();
    if (disposed) return;

    pausedByBackground = false;
    cameraDeniedMsg = null;

    if (
      typeof navigator === "undefined" ||
      typeof navigator.mediaDevices?.getUserMedia !== "function"
    ) {
      cameraDeniedMsg = "Camera API unavailable \u2014 open in Safari or installed app.";
      syncVisualState();
      return;
    }

    const mySeq = ++streamSeq;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        }
      });
      if (disposed || mySeq !== streamSeq || !viewport.isConnected) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      activeStream = stream;
      try {
        videoEl.srcObject = stream;
      } catch {
        /* headless stub */
      }
      torchCtrl.attachStream(stream);
      hasTorchHw = !torchCtrl.buttonEl.classList.contains("hidden");
      hwMaxZoom = readTrackMaxZoom(stream.getVideoTracks()[0]);
      syncVisualState();
      try {
        const playPromise = videoEl.play();
        if (playPromise && typeof playPromise.catch === "function")
          await playPromise.catch(() => {});
      } catch {
        /* autoplay stub */
      }
      await applyZoom();
    } catch {
      if (disposed || mySeq !== streamSeq) return;
      recordDiagnosticError("TOOLKIT", "MAGNIFIER_CAM_DENIED");
      cameraDeniedMsg = "Camera blocked \u2014 enable camera in Settings, then tap Retry Camera.";
      syncVisualState();
    }
  };

  freezeBtn.addEventListener("click", () => {
    if (isFrozen) {
      freezeCanvas.width = 0;
      freezeCanvas.height = 0;
      freezeCanvas.style.transform = "";
      isFrozen = false;
      panX = panY = 0;
      dragCtrl.end();
      syncVisualState();
      void startLiveCamera();
      return;
    }
    if (!activeStream) return;

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 360;
    freezeCanvas.width = vw;
    freezeCanvas.height = vh;
    frozenBaseHwZoom = appliedHwZoom > 1 ? appliedHwZoom : 1;
    panX = panY = 0;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = freezeCanvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (ctx && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      ctx.drawImage(videoEl, 0, 0, vw, vh);
    }
    isFrozen = true;
    videoEl.style.transform = "scale(1)";
    void teardownCameraAndTorch().then(() => {
      if (!disposed) syncVisualState();
    });
    syncVisualState();
  });

  invertBtn.addEventListener("click", () => {
    filterMode = FILTER_ORDER[(FILTER_ORDER.indexOf(filterMode) + 1) % FILTER_ORDER.length]!;
    syncVisualState();
  });

  zoomSlider.addEventListener("input", () => setZoom(Number.parseFloat(zoomSlider.value)));
  zoomOutBtn.addEventListener("click", () => setZoom(targetZoom - 0.5));
  zoomInBtn.addEventListener("click", () => setZoom(targetZoom + 0.5));

  const dragCtrl = bindPointerDrag(
    viewport,
    () => isFrozen,
    (ev) => {
      dragOriginX = ev.clientX - panX;
      dragOriginY = ev.clientY - panY;
    },
    (ev) => {
      panX = ev.clientX - dragOriginX;
      panY = ev.clientY - dragOriginY;
      syncVisualState();
    }
  );

  const onVisChange = (): void => {
    if (disposed) return;
    if (document.visibilityState === "hidden") {
      dragCtrl.end();
      if (!isFrozen) pausedByBackground = true;
      void teardownCameraAndTorch().then(() => {
        if (!disposed) syncVisualState();
      });
      syncVisualState();
    }
  };
  document.addEventListener("visibilitychange", onVisChange);

  const unsubNav = onAppEvent("navigate", () => {
    if (disposed) return;
    void teardownCameraAndTorch();
    handle.close();
  });

  syncVisualState();
  void startLiveCamera();

  return () => {
    if (disposed) return;
    disposed = true;
    dragCtrl.dispose();
    document.removeEventListener("visibilitychange", onVisChange);
    unsubNav();
    freezeCanvas.width = 0;
    freezeCanvas.height = 0;
    void teardownCameraAndTorch();
  };
}
