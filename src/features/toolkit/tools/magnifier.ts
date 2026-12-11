import { toAviationSentenceCase } from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createTorchToggleController } from "@shared/lib/torch";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface ZoomMediaCapabilities extends MediaTrackCapabilities {
  readonly zoom?: {
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
  };
}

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
  const digitalZoom = clamped / hardwareZoom;
  return { hardwareZoom, digitalZoom };
}

function readTrackMaxZoom(track: MediaStreamTrack | undefined): number | null {
  if (!track || typeof track.getCapabilities !== "function") return null;
  try {
    const caps = track.getCapabilities() as ZoomMediaCapabilities;
    const max = caps?.zoom?.max;
    return typeof max === "number" && Number.isFinite(max) && max > 1 ? max : null;
  } catch {
    return null;
  }
}

async function applyHardwareZoomSafe(
  track: MediaStreamTrack,
  zoomVal: number
): Promise<boolean> {
  try {
    await track.applyConstraints({
      advanced: [{ zoom: zoomVal } as MediaTrackConstraintSet]
    });
    return true;
  } catch {
    return false;
  }
}

function makeBtn(id: string, cls: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.id = id;
  b.className = cls;
  b.textContent = label;
  return b;
}

export function renderTool(bodyEl: HTMLElement, handle: ModalHandle): () => void {
  let disposed = false;
  let streamSeq = 0;
  let activeStream: MediaStream | null = null;
  let hwMaxZoom: number | null = null;
  let appliedHwZoom = 1;
  let targetZoom = 2;
  let isInverted = false;
  let isFrozen = false;
  let pausedByBackground = false;
  let cameraDeniedMsg: string | null = null;

  // Explicitly assert Sterile Cockpit inhibition while MAGNIFIER is active
  emitAppEvent("sterile_cockpit_changed", { active: true });

  const torchCtrl = createTorchToggleController("btn-secondary mag-torch-btn");

  const root = document.createElement("div");
  root.className = "tool-modal-stack";

  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(
    purposeEl,
    toAviationSentenceCase(
      "1\u00d7\u20138\u00d7 REAR-CAMERA DATA-PLATE LOUPE WITH FLASHLIGHT, HIGH-CONTRAST / INVERT & ZERO-STORAGE FREEZE."
    )
  );

  const viewport = document.createElement("div");
  viewport.id = "mag-viewport";
  viewport.className = "mag-viewport";

  const videoEl = document.createElement("video");
  videoEl.id = "mag-live-video";
  videoEl.className = "mag-video";
  videoEl.autoplay = true;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.setAttribute("playsinline", "true");

  const freezeCanvas = document.createElement("canvas");
  freezeCanvas.id = "mag-freeze-canvas";
  freezeCanvas.className = "mag-freeze-canvas hidden";

  const fallbackBox = document.createElement("div");
  fallbackBox.id = "mag-fallback-box";
  fallbackBox.className = "mag-fallback-box hidden";
  const fallbackMsg = document.createElement("div");
  fallbackMsg.id = "mag-fallback-msg";
  fallbackMsg.className = "q19-neutral-banner";
  const retryBtn = makeBtn("btn-mag-retry", "btn-primary", "RETRY CAMERA");
  fallbackBox.append(fallbackMsg, retryBtn);

  const zoomBadge = document.createElement("div");
  zoomBadge.id = "mag-zoom-badge";
  zoomBadge.className = "mag-badge-overlay";

  viewport.append(videoEl, freezeCanvas, fallbackBox, zoomBadge);

  const zoomRow = document.createElement("div");
  zoomRow.className = "mag-zoom-row";
  const zoomOutBtn = makeBtn("btn-mag-zoom-out", "btn-secondary btn-icon-sq", "\u2212");
  zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");
  const zoomSlider = document.createElement("input");
  zoomSlider.type = "range";
  zoomSlider.id = "inp-mag-zoom";
  zoomSlider.min = String(MIN_LOUPE_ZOOM);
  zoomSlider.max = String(MAX_LOUPE_ZOOM);
  zoomSlider.step = "0.25";
  zoomSlider.value = String(targetZoom);
  zoomSlider.setAttribute("aria-label", "MAGNIFIER ZOOM");
  const zoomInBtn = makeBtn("btn-mag-zoom-in", "btn-secondary btn-icon-sq", "+");
  zoomInBtn.setAttribute("aria-label", "ZOOM IN");
  zoomRow.append(zoomOutBtn, zoomSlider, zoomInBtn);

  const presetRow = document.createElement("div");
  presetRow.className = "tool-chip-row";
  const presetBtns = new Map<number, HTMLButtonElement>();
  for (const z of [1, 2, 4, 8] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-chip-btn";
    b.dataset.magZoomPreset = String(z);
    b.textContent = `${z}\u00d7`;
    b.addEventListener("click", () => {
      targetZoom = z;
      zoomSlider.value = String(z);
      void applyZoom();
    });
    presetBtns.set(z, b);
    presetRow.appendChild(b);
  }

  const controlsRow = document.createElement("div");
  controlsRow.className = "mag-controls-row";
  const freezeBtn = makeBtn("btn-mag-freeze", "btn-primary", "FREEZE");
  const invertBtn = makeBtn("btn-mag-invert", "btn-secondary", "HIGH-CONTRAST / INVERT");
  invertBtn.setAttribute("aria-pressed", "false");
  controlsRow.append(torchCtrl.buttonEl, freezeBtn, invertBtn);

  const noteBanner = document.createElement("div");
  noteBanner.className = "q19-neutral-banner";
  setNonDanglingText(
    noteBanner,
    "FREEZE STOPS LIVE CAMERA & FLASHLIGHT IMMEDIATELY FOR INSPECTION — ZERO PHOTOS SAVED."
  );

  root.append(purposeEl, viewport, zoomRow, presetRow, controlsRow, noteBanner);
  bodyEl.appendChild(root);

  /**
   * Always settles rear LED torch OFF while track is still live BEFORE calling track.stop().
   */
  const teardownCameraAndTorch = async (): Promise<void> => {
    streamSeq += 1;
    const streamToStop = activeStream;
    activeStream = null;
    hwMaxZoom = null;
    appliedHwZoom = 1;
    try {
      videoEl.srcObject = null;
    } catch {
      // Ignore non-native srcObject reset in headless environments
    }
    try {
      await torchCtrl.reset();
    } finally {
      if (streamToStop) {
        for (const track of streamToStop.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore already-stopped track
          }
        }
      }
    }
  };

  const syncVisualState = (): void => {
    viewport.classList.toggle("is-invert", isInverted);
    invertBtn.classList.toggle("active", isInverted);
    invertBtn.setAttribute("aria-pressed", String(isInverted));

    const { digitalZoom } = splitHardwareAndDigitalZoom(targetZoom, appliedHwZoom > 1 ? hwMaxZoom : null);
    videoEl.style.transform = `scale(${digitalZoom.toFixed(3)})`;

    for (const [z, btn] of presetBtns.entries()) {
      btn.classList.toggle("active", Math.abs(targetZoom - z) < 0.01);
    }

    const showFallback = !isFrozen && (cameraDeniedMsg !== null || pausedByBackground);
    videoEl.classList.toggle("hidden", isFrozen || showFallback);
    freezeCanvas.classList.toggle("hidden", !isFrozen);
    fallbackBox.classList.toggle("hidden", !showFallback);

    if (pausedByBackground) {
      setNonDanglingText(fallbackMsg, "CAMERA PAUSED IN BACKGROUND — TAP RESUME CAMERA TO INSPECT.");
      retryBtn.textContent = "RESUME CAMERA";
    } else if (cameraDeniedMsg) {
      setNonDanglingText(fallbackMsg, cameraDeniedMsg);
      retryBtn.textContent = "RETRY CAMERA";
    }

    freezeBtn.textContent = isFrozen ? "UNFREEZE" : "FREEZE";
    freezeBtn.disabled = !isFrozen && (activeStream === null || showFallback);
    zoomSlider.disabled = isFrozen;
    zoomOutBtn.disabled = isFrozen || targetZoom <= MIN_LOUPE_ZOOM;
    zoomInBtn.disabled = isFrozen || targetZoom >= MAX_LOUPE_ZOOM;
    for (const btn of presetBtns.values()) btn.disabled = isFrozen;

    const statusWord = isFrozen ? "FROZEN" : showFallback ? "STANDBY" : "LIVE";
    zoomBadge.textContent = `${formatFixedLeadingZero(targetZoom, 2)}\u00d7 \u2022 ${statusWord}`;
  };

  const applyZoom = async (): Promise<void> => {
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
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      cameraDeniedMsg =
        "REAR CAMERA API UNAVAILABLE IN THIS BROWSER — OPEN IN SAFARI OR INSTALLED DOWNLOCK APP.";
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
        // Ignore mock MediaStream assignment in headless test environments
      }
      torchCtrl.attachStream(stream);
      hwMaxZoom = readTrackMaxZoom(stream.getVideoTracks()[0]);
      syncVisualState();
      try {
        const playPromise = videoEl.play();
        if (playPromise && typeof playPromise.catch === "function") {
          await playPromise.catch(() => {});
        }
      } catch {
        // Ignore autoplay restriction or headless play() stub
      }
      await applyZoom();
    } catch {
      if (disposed || mySeq !== streamSeq) return;
      recordDiagnosticError("TOOLKIT", "MAGNIFIER_CAM_DENIED");
      cameraDeniedMsg =
        "CAMERA PERMISSION DENIED OR UNAVAILABLE — ENABLE CAMERA IN IPAD SETTINGS \u2192 SAFARI / DOWNLOCK, THEN TAP RETRY CAMERA.";
      syncVisualState();
    }
  };

  freezeBtn.addEventListener("click", () => {
    if (isFrozen) {
      freezeCanvas.width = 0;
      freezeCanvas.height = 0;
      isFrozen = false;
      syncVisualState();
      void startLiveCamera();
      return;
    }
    if (!activeStream) return;

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 360;
    freezeCanvas.width = vw;
    freezeCanvas.height = vh;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = freezeCanvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (ctx && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      const { digitalZoom } = splitHardwareAndDigitalZoom(
        targetZoom,
        appliedHwZoom > 1 ? hwMaxZoom : null
      );
      const cropW = vw / digitalZoom;
      const cropH = vh / digitalZoom;
      const sx = (vw - cropW) / 2;
      const sy = (vh - cropH) / 2;
      ctx.drawImage(videoEl, sx, sy, cropW, cropH, 0, 0, vw, vh);
    }
    isFrozen = true;
    videoEl.style.transform = "scale(1)";
    void teardownCameraAndTorch().then(() => {
      if (!disposed) syncVisualState();
    });
    syncVisualState();
  });

  invertBtn.addEventListener("click", () => {
    isInverted = !isInverted;
    syncVisualState();
  });

  zoomSlider.addEventListener("input", () => {
    targetZoom = clampLoupeZoom(Number.parseFloat(zoomSlider.value));
    void applyZoom();
  });

  zoomOutBtn.addEventListener("click", () => {
    targetZoom = clampLoupeZoom(targetZoom - 0.5);
    zoomSlider.value = String(targetZoom);
    void applyZoom();
  });

  zoomInBtn.addEventListener("click", () => {
    targetZoom = clampLoupeZoom(targetZoom + 0.5);
    zoomSlider.value = String(targetZoom);
    void applyZoom();
  });

  retryBtn.addEventListener("click", () => {
    void startLiveCamera();
  });

  const onVisChange = (): void => {
    if (disposed) return;
    if (document.visibilityState === "hidden") {
      if (!isFrozen) {
        pausedByBackground = true;
      }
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
    document.removeEventListener("visibilitychange", onVisChange);
    unsubNav();
    freezeCanvas.width = 0;
    freezeCanvas.height = 0;
    void teardownCameraAndTorch();
  };
}
