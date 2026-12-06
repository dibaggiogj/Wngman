import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { createTorchToggleController } from "@shared/lib/torch";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export const SMART_CAM_LEARN_VALUE = "__learn_new__";

export interface SmartCameraModeOption {
  readonly id: string;
  readonly label: string;
  readonly enableLiveFrame?: boolean;
  readonly enableShutter?: boolean;
  readonly statusHint?: string;
}

export interface SmartCameraRuntimeControls {
  readonly getModeId: () => string;
  readonly setStatus: (message: string) => void;
  readonly setExtraAction: (label: string | null, onTap?: () => void) => void;
  readonly setBusy: (busy: boolean, message?: string) => void;
  readonly closeCamera: () => void;
}

export interface OpenSmartCameraModalOptions {
  readonly ariaLabel: string;
  readonly modes: readonly SmartCameraModeOption[];
  readonly initialModeId?: string;
  readonly photoButtonLabel: string;
  readonly onSelectLearnNewFormat: (controls: SmartCameraRuntimeControls) => void;
  readonly onLiveFrame?: (
    frame: ImageData,
    video: HTMLVideoElement,
    controls: SmartCameraRuntimeControls
  ) => Promise<boolean> | boolean;
  readonly onCaptureImage: (
    blob: Blob,
    source: "shutter" | "photo",
    modeId: string,
    controls: SmartCameraRuntimeControls
  ) => Promise<void> | void;
}

function stopMediaTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track exceptions
    }
  }
}

function captureVideoBlob(video: HTMLVideoElement, maxDim = 1600): Promise<Blob> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    return Promise.reject(new Error("VIDEO_NOT_READY"));
  }
  const scale = Math.min(1, maxDim / Math.max(vw, vh, 1));
  const outW = Math.max(1, Math.round(vw * scale));
  const outH = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return Promise.reject(new Error("CANVAS_2D_UNAVAILABLE"));
  }
  ctx.drawImage(video, 0, 0, outW, outH);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        canvas.width = 0;
        canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new Error("ENCODE_FAILED"));
      },
      "image/jpeg",
      0.9
    );
  });
}

export function openSmartCameraModal(options: OpenSmartCameraModalOptions): void {
  let activeStream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let frameTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let busy = false;
  let handlingLiveFrame = false;
  let activeModeId =
    options.initialModeId ?? options.modes[0]?.id ?? "auto";
  const torchCtrl = createTorchToggleController("cam-torch-btn");

  const cleanupHardware = (): void => {
    stopped = true;
    if (frameTimer) {
      clearTimeout(frameTimer);
      frameTimer = null;
    }
    torchCtrl.reset();
    stopMediaTracks(activeStream);
    activeStream = null;
    if (videoEl) {
      videoEl.srcObject = null;
    }
  };

  let modalCloseRef: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      cleanupHardware();
      modalCloseRef?.();
    }
  };
  document.addEventListener("visibilitychange", onVisChange);

  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: false,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVisChange);
      cleanupHardware();
    },
    render: (bodyEl, handle) => {
      modalCloseRef = handle.close;

      const stage = document.createElement("div");
      stage.className = "cam-stage";
      stage.setAttribute("aria-label", options.ariaLabel);

      const video = document.createElement("video");
      video.className = "cam-video";
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "true");
      videoEl = video;

      const reticle = document.createElement("div");
      reticle.className = "smart-cam-reticle";

      const topBar = document.createElement("div");
      topBar.className = "smart-cam-top-bar";

      const modeSelect = document.createElement("select");
      modeSelect.id = "sel-smart-cam-mode";
      modeSelect.className = "smart-cam-mode-select";
      modeSelect.setAttribute("aria-label", "SMART CAMERA MODE");

      for (const m of options.modes) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label;
        modeSelect.appendChild(opt);
      }

      const learnOpt = document.createElement("option");
      learnOpt.value = SMART_CAM_LEARN_VALUE;
      learnOpt.textContent = "+ LEARN NEW FORMAT";
      modeSelect.appendChild(learnOpt);

      if (options.modes.some((m) => m.id === activeModeId)) {
        modeSelect.value = activeModeId;
      }

      const statusPill = document.createElement("div");
      statusPill.className = "smart-cam-status-pill";
      statusPill.id = "smart-cam-status";
      statusPill.textContent = "STARTING REAR CAMERA...";

      const extraBtn = document.createElement("button");
      extraBtn.type = "button";
      extraBtn.className = "btn-primary smart-cam-extra-btn hidden";
      extraBtn.id = "btn-smart-cam-extra";
      let extraTapCb: (() => void) | null = null;
      extraBtn.addEventListener("click", () => {
        extraTapCb?.();
      });

      topBar.append(modeSelect, statusPill, extraBtn);

      const busyOverlay = document.createElement("div");
      busyOverlay.className = "smart-cam-busy-overlay hidden";
      busyOverlay.id = "smart-cam-busy";

      const rail = document.createElement("div");
      rail.className = "cam-controls-rail smart-cam-rail";

      const shutterBtn = document.createElement("button");
      shutterBtn.type = "button";
      shutterBtn.className = "cam-shutter-btn";
      shutterBtn.id = "btn-smart-cam-shutter";
      shutterBtn.setAttribute("aria-label", "CAPTURE FOR SMART OCR");

      const photoBtn = document.createElement("button");
      photoBtn.type = "button";
      photoBtn.className = "cam-photo-btn";
      photoBtn.id = "btn-smart-cam-photo";
      photoBtn.textContent = options.photoButtonLabel;

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.id = "btn-smart-cam-close";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", () => {
        cleanupHardware();
        handle.close();
      });

      const controls: SmartCameraRuntimeControls = {
        getModeId: () => activeModeId,
        setStatus: (msg) => {
          statusPill.textContent = msg;
        },
        setExtraAction: (label, onTap) => {
          if (label && onTap) {
            extraBtn.textContent = label;
            extraTapCb = onTap;
            extraBtn.classList.remove("hidden");
          } else {
            extraTapCb = null;
            extraBtn.classList.add("hidden");
          }
        },
        setBusy: (nextBusy, msg) => {
          busy = nextBusy;
          shutterBtn.disabled = nextBusy;
          photoBtn.disabled = nextBusy;
          modeSelect.disabled = nextBusy;
          busyOverlay.classList.toggle("hidden", !nextBusy);
          if (msg) {
            busyOverlay.textContent = msg;
            statusPill.textContent = msg;
          }
        },
        closeCamera: () => {
          cleanupHardware();
          handle.close();
        }
      };

      const syncModeUi = (): void => {
        const spec = options.modes.find((m) => m.id === activeModeId);
        const allowShutter = spec?.enableShutter !== false;
        shutterBtn.classList.toggle("hidden", !allowShutter);
        if (spec?.statusHint) {
          statusPill.textContent = spec.statusHint;
        }
      };

      modeSelect.addEventListener("change", () => {
        const chosen = modeSelect.value;
        if (chosen === SMART_CAM_LEARN_VALUE) {
          cleanupHardware();
          handle.close();
          options.onSelectLearnNewFormat(controls);
          return;
        }
        activeModeId = chosen;
        syncModeUi();
      });

      shutterBtn.addEventListener("click", () => {
        if (busy) return;
        void (async () => {
          try {
            const blob = await captureVideoBlob(video, 1600);
            await options.onCaptureImage(blob, "shutter", activeModeId, controls);
          } catch {
            showToast("WAIT FOR CAMERA PREVIEW OR USE FROM PHOTO", "info");
          }
        })();
      });

      photoBtn.addEventListener("click", () => {
        if (busy) return;
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = "image/*";
        picker.id = "inp-smart-cam-file";
        picker.className = "hidden";
        document.body.appendChild(picker);
        picker.addEventListener(
          "change",
          () => {
            const file = picker.files?.[0];
            picker.remove();
            if (!file) return;
            void options.onCaptureImage(file, "photo", activeModeId, controls);
          },
          { once: true }
        );
        picker.click();
      });

      rail.append(torchCtrl.buttonEl, shutterBtn, photoBtn, closeBtn);
      stage.append(video, reticle, topBar, busyOverlay, rail);
      bodyEl.appendChild(stage);

      syncModeUi();

      const workCanvas = document.createElement("canvas");
      const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

      void (async () => {
        if (
          typeof navigator === "undefined" ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getUserMedia !== "function"
        ) {
          statusPill.textContent = `LIVE CAMERA UNAVAILABLE — TAP ${options.photoButtonLabel}`;
          return;
        }

        try {
          const media = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 }
            }
          });
          if (stopped || !stage.isConnected) {
            stopMediaTracks(media);
            return;
          }
          activeStream = media;
          video.srcObject = media;
          torchCtrl.attachStream(media);
          await video.play().catch(() => {});
          syncModeUi();

          const tick = async (): Promise<void> => {
            if (stopped) return;
            const curSpec = options.modes.find((m) => m.id === activeModeId);
            if (
              !busy &&
              !handlingLiveFrame &&
              options.onLiveFrame &&
              curSpec?.enableLiveFrame &&
              workCtx &&
              video.readyState >= 2 &&
              video.videoWidth > 0 &&
              video.videoHeight > 0
            ) {
              handlingLiveFrame = true;
              try {
                const scale = Math.min(
                  1,
                  1024 / Math.max(video.videoWidth, video.videoHeight)
                );
                const sw = Math.max(1, Math.round(video.videoWidth * scale));
                const sh = Math.max(1, Math.round(video.videoHeight * scale));
                workCanvas.width = sw;
                workCanvas.height = sh;
                workCtx.drawImage(video, 0, 0, sw, sh);
                const frame = workCtx.getImageData(0, 0, sw, sh);
                const finished = await options.onLiveFrame(
                  frame,
                  video,
                  controls
                );
                if (finished) {
                  return;
                }
              } catch {
                // Keep scanning subsequent frames quietly
              } finally {
                handlingLiveFrame = false;
              }
            }
            if (!stopped) {
              frameTimer = setTimeout(() => {
                void tick();
              }, 185);
            }
          };

          void tick();
        } catch {
          recordDiagnosticError("SMART_CAM", "CAMERA_PERMISSION_DENIED");
          statusPill.textContent =
            `CAMERA BLOCKED — TAP ${options.photoButtonLabel} OR CHECK PERMISSIONS ON PROFILE`;
        }
      })();
    }
  });
}
