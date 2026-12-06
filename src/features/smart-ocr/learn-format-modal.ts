import type { HomeBoardFormatProfile } from "@entities/loto-config/home-formats";
import type { LotoFormatProfile } from "@entities/loto-config/oem-formats";
import {
  saveCustomLotoFormat,
  saveHomeBoardFormat
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  autoGuessWordRoles,
  buildLearnedHomeBlueprint,
  buildLearnedLotoBlueprint,
  computeLiveLearnerPreview,
  getRolePillsForScope,
  getShortBadgeForRole,
  type LearnScope,
  type LearnTagRole
} from "@features/smart-ocr/format-learner-logic";
import {
  runLocalOcr,
  type OcrResultPayload
} from "@features/smart-ocr/ocr-engine";
import {
  prepareVolatileOcrSample,
  type PreprocessedOcrSample
} from "@features/smart-ocr/ocr-preprocess";
import {
  ALL_OEM_GROUPS,
  getFleetManufacturerId
} from "@shared/config/fleets";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { createTorchToggleController } from "@shared/lib/torch";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export interface OpenLearnFormatModalOptions {
  readonly scope: LearnScope;
  readonly initialImageBlob?: Blob;
  readonly defaultMfrIds?: readonly string[];
  readonly onSaved?: (
    saved: LotoFormatProfile | HomeBoardFormatProfile
  ) => void;
}

function resolveInitialManufacturerSet(
  explicitMfrIds?: readonly string[]
): Set<string> {
  const out = new Set<string>();
  for (const id of explicitMfrIds ?? []) {
    if (id) out.add(id);
  }
  if (out.size === 0) {
    for (const fl of getProfile().myFleets.fleets) {
      const mfr = getFleetManufacturerId(fl);
      if (mfr) out.add(mfr);
    }
  }
  if (out.size === 0) {
    out.add("BOEING");
  }
  return out;
}

function stopMediaStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

function openVolatileSnapCameraModal(
  onCapturedBlob: (blob: Blob) => void
): void {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    showToast("LIVE CAMERA UNAVAILABLE — USE FROM PHOTO / SCREENSHOT", "info");
    return;
  }

  let stream: MediaStream | null = null;
  let capturing = false;
  const torchCtrl = createTorchToggleController("cam-torch-btn");

  const teardown = (): void => {
    torchCtrl.reset();
    stopMediaStreamTracks(stream);
    stream = null;
  };

  let closeRef: (() => void) | null = null;
  const onVis = (): void => {
    if (document.visibilityState === "hidden") {
      teardown();
      closeRef?.();
    }
  };
  document.addEventListener("visibilitychange", onVis);

  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: false,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVis);
      teardown();
    },
    render: (bodyEl, handle) => {
      closeRef = handle.close;
      const stage = document.createElement("div");
      stage.className = "cam-stage";

      const video = document.createElement("video");
      video.className = "cam-video";
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "true");

      const reticle = document.createElement("div");
      reticle.className = "smart-cam-reticle";

      const rail = document.createElement("div");
      rail.className = "cam-controls-rail";

      const shutterBtn = document.createElement("button");
      shutterBtn.type = "button";
      shutterBtn.className = "cam-shutter-btn";
      shutterBtn.setAttribute("aria-label", "SNAP SAMPLE FORMAT");

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CANCEL";
      closeBtn.addEventListener("click", handle.close);

      shutterBtn.addEventListener("click", () => {
        if (capturing || !video.videoWidth || !video.videoHeight) return;
        capturing = true;
        const c = document.createElement("canvas");
        c.width = video.videoWidth;
        c.height = video.videoHeight;
        const ctx = c.getContext("2d");
        if (!ctx) {
          capturing = false;
          return;
        }
        ctx.drawImage(video, 0, 0);
        teardown();
        handle.close();
        c.toBlob(
          (blob) => {
            c.width = 0;
            c.height = 0;
            if (blob) onCapturedBlob(blob);
          },
          "image/jpeg",
          0.9
        );
      });

      rail.append(torchCtrl.buttonEl, shutterBtn, closeBtn);
      stage.append(video, reticle, rail);
      bodyEl.appendChild(stage);

      void (async () => {
        try {
          const media = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 }
            }
          });
          if (!stage.isConnected) {
            stopMediaStreamTracks(media);
            return;
          }
          stream = media;
          video.srcObject = media;
          torchCtrl.attachStream(media);
          await video.play().catch(() => {});
        } catch {
          recordDiagnosticError("OCR_LEARN", "CAMERA_DENIED");
          handle.close();
          showToast(
            "CAMERA ACCESS BLOCKED — USE FROM PHOTO / SCREENSHOT",
            "info"
          );
        }
      })();
    }
  });
}

export function openLearnFormatModal(options: OpenLearnFormatModalOptions): void {
  const { scope } = options;
  const rolePills = getRolePillsForScope(scope);
  let activeRole: LearnTagRole = rolePills[0]!.role;
  let volatileSample: PreprocessedOcrSample | null = null;
  let ocrData: OcrResultPayload | null = null;
  let wordTags = new Map<string, LearnTagRole>();
  const selectedMfrs = resolveInitialManufacturerSet(options.defaultMfrIds);
  let setActiveFormat = true;

  const disposeVolatileRam = (): void => {
    if (volatileSample) {
      volatileSample.dispose();
      volatileSample = null;
    }
  };

  let closeModalRef: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      disposeVolatileRam();
    }
  };
  document.addEventListener("visibilitychange", onVisChange);

  openCustomModal({
    title:
      scope === "home"
        ? "LEARN NEW FORMAT — HOME ASSIGNMENT BOARD"
        : "LEARN NEW FORMAT — LOTO TASK CARD",
    size: "lg",
    closeOnBackdrop: false,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVisChange);
      disposeVolatileRam();
      ocrData = null;
      wordTags.clear();
    },
    render: (bodyEl, handle) => {
      closeModalRef = handle.close;

      const sourceBar = document.createElement("div");
      sourceBar.className = "learn-fmt-source-bar";

      const sourceBtns = document.createElement("div");
      sourceBtns.className = "learn-fmt-source-btns";

      const snapCamBtn = document.createElement("button");
      snapCamBtn.type = "button";
      snapCamBtn.className = "btn-secondary btn-xs";
      snapCamBtn.id = "btn-learn-snap-camera";
      snapCamBtn.textContent = "SNAP CAMERA";

      const fromPhotoBtn = document.createElement("button");
      fromPhotoBtn.type = "button";
      fromPhotoBtn.className = "btn-primary btn-xs";
      fromPhotoBtn.id = "btn-learn-from-photo";
      fromPhotoBtn.textContent = "FROM PHOTO / SCREENSHOT";

      sourceBtns.append(snapCamBtn, fromPhotoBtn);

      const zeroNote = document.createElement("span");
      zeroNote.className = "learn-fmt-zero-note";
      zeroNote.textContent = "RAM-ONLY SAMPLE — PHOTO DISCARDED ON SAVE / CANCEL";

      sourceBar.append(sourceBtns, zeroNote);

      const statusBanner = document.createElement("div");
      statusBanner.className = "empty-note";
      statusBanner.id = "learn-fmt-status";
      statusBanner.textContent =
        "LOAD A SAMPLE PHOTO / SCREENSHOT TO AUTO-DETECT & TAG COLUMNS";

      const roleStrip = document.createElement("div");
      roleStrip.className = "learn-fmt-role-strip";
      roleStrip.id = "learn-fmt-role-strip";

      const overlayWrap = document.createElement("div");
      overlayWrap.className = "learn-overlay-wrap hidden";
      const overlayStage = document.createElement("div");
      overlayStage.className = "learn-overlay-stage";
      const previewCanvasHost = document.createElement("canvas");
      previewCanvasHost.className = "learn-overlay-canvas";
      const boxesLayer = document.createElement("div");
      overlayStage.append(previewCanvasHost, boxesLayer);
      overlayWrap.appendChild(overlayStage);

      const livePreviewCard = document.createElement("div");
      livePreviewCard.className = "card";
      const liveHead = document.createElement("h3");
      liveHead.textContent = "LIVE TEST PREVIEW (2–3 PARSED ROWS)";
      const liveList = document.createElement("div");
      liveList.className = "learn-preview-list";
      liveList.id = "learn-live-preview";
      livePreviewCard.append(liveHead, liveList);

      const savePanel = document.createElement("div");
      savePanel.className = "card learn-save-panel";

      const nameGroup = document.createElement("div");
      nameGroup.className = "field-group";
      const nameLbl = document.createElement("label");
      nameLbl.htmlFor = "inp-learn-fmt-name";
      nameLbl.textContent = "FORMAT NAME";
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.id = "inp-learn-fmt-name";
      nameInput.maxLength = 44;
      nameInput.placeholder =
        scope === "home"
          ? "E.G., HANGAR LINE RON BOARD..."
          : "E.G., CARRIER MIXED-FLEET TASK CARD...";
      nameGroup.append(nameLbl, nameInput);
      savePanel.appendChild(nameGroup);

      if (scope === "loto") {
        const mfrGroup = document.createElement("div");
        mfrGroup.className = "field-group";
        const mfrLbl = document.createElement("label");
        mfrLbl.textContent = "APPLICABLE MANUFACTURERS";
        const mfrGrid = document.createElement("div");
        mfrGrid.className = "fmt-mfr-check-grid";
        mfrGrid.id = "learn-mfr-grid";

        for (const grp of ALL_OEM_GROUPS) {
          const itemLbl = document.createElement("label");
          itemLbl.className = "loto-toggle-check-row fmt-mfr-check-item";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.value = grp.id;
          cb.checked = selectedMfrs.has(grp.id);
          cb.addEventListener("change", () => {
            if (cb.checked) selectedMfrs.add(grp.id);
            else selectedMfrs.delete(grp.id);
          });
          const txt = document.createElement("span");
          txt.textContent = grp.label;
          itemLbl.append(cb, txt);
          mfrGrid.appendChild(itemLbl);
        }
        mfrGroup.append(mfrLbl, mfrGrid);

        const activeRow = document.createElement("label");
        activeRow.className = "loto-toggle-check-row";
        const activeCb = document.createElement("input");
        activeCb.type = "checkbox";
        activeCb.id = "chk-learn-fmt-set-active";
        activeCb.checked = true;
        activeCb.addEventListener("change", () => {
          setActiveFormat = activeCb.checked;
        });
        const activeTxt = document.createElement("span");
        activeTxt.textContent = "SET AS ACTIVE DISPLAY FORMAT";
        activeRow.append(activeCb, activeTxt);

        savePanel.append(mfrGroup, activeRow);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-cancel-learned-format";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", () => {
        disposeVolatileRam();
        previewCanvasHost.width = 0;
        previewCanvasHost.height = 0;
        closeModalRef?.();
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.id = "btn-save-learned-format";
      saveBtn.textContent = "SAVE FORMAT";

      actions.append(cancelBtn, saveBtn);

      const renderRolePills = (): void => {
        roleStrip.innerHTML = "";
        for (const pill of rolePills) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            pill.role === activeRole ? "learn-role-pill active" : "learn-role-pill";
          btn.dataset.learnRole = pill.role;
          btn.textContent = pill.label;
          btn.addEventListener("click", () => {
            activeRole = pill.role;
            renderRolePills();
          });
          roleStrip.appendChild(btn);
        }
      };

      const renderOverlayAndPreview = (): void => {
        boxesLayer.innerHTML = "";
        liveList.innerHTML = "";

        if (!ocrData) {
          const row = document.createElement("div");
          row.className = "learn-preview-row";
          row.textContent =
            "NO SAMPLE LOADED YET — TAP 'FROM PHOTO / SCREENSHOT' OR 'SNAP CAMERA'";
          liveList.appendChild(row);
          return;
        }

        for (const wd of ocrData.words) {
          const btn = document.createElement("button");
          btn.type = "button";
          const taggedRole = wordTags.get(wd.id);
          const classes = ["learn-word-box"];
          if (taggedRole) {
            classes.push(
              taggedRole === "ignore" || taggedRole === "skip"
                ? "is-skip"
                : "is-tagged"
            );
          }
          btn.className = classes.join(" ");
          btn.dataset.ocrWordId = wd.id;
          const cxPct = ((wd.box.x0 + wd.box.x1) / 2) * 100;
          const cyPct = ((wd.box.y0 + wd.box.y1) / 2) * 100;
          btn.style.left = `${cxPct.toFixed(2)}%`;
          btn.style.top = `${cyPct.toFixed(2)}%`;
          btn.title = wd.text;
          btn.textContent = taggedRole
            ? `${getShortBadgeForRole(scope, taggedRole)}: ${wd.text.slice(0, 10)}`
            : wd.text.slice(0, 10);

          btn.addEventListener("click", () => {
            if (wordTags.get(wd.id) === activeRole) {
              wordTags.delete(wd.id);
            } else {
              wordTags.set(wd.id, activeRole);
            }
            renderOverlayAndPreview();
          });
          boxesLayer.appendChild(btn);
        }

        const previewRows = computeLiveLearnerPreview({
          scope,
          ocr: ocrData,
          tags: wordTags
        });
        for (const line of previewRows) {
          const item = document.createElement("div");
          item.className = "learn-preview-row";
          item.textContent = line;
          liveList.appendChild(item);
        }
      };

      const loadVolatileImageBlob = async (blob: Blob): Promise<void> => {
        disposeVolatileRam();
        statusBanner.classList.remove("hidden");
        statusBanner.textContent = "PREPROCESSING SAMPLE & RUNNING LOCAL /OCR/...";
        try {
          volatileSample = await prepareVolatileOcrSample(blob, 1400);
          previewCanvasHost.width = volatileSample.width;
          previewCanvasHost.height = volatileSample.height;
          const ctx = previewCanvasHost.getContext("2d");
          ctx?.drawImage(volatileSample.previewCanvas, 0, 0);

          const ocrRes = await runLocalOcr(volatileSample.ocrCanvas, {
            keepSampleAlive: true,
            onProgress: (pct, label) => {
              statusBanner.textContent = `${pct}% — ${label}`;
            }
          });

          // Release intermediate preprocessed buffers immediately; only transient display canvas remains until modal close
          disposeVolatileRam();

          if (!ocrRes.ok) {
            previewCanvasHost.width = 0;
            previewCanvasHost.height = 0;
            overlayWrap.classList.add("hidden");
            statusBanner.textContent = ocrRes.error;
            showToast(ocrRes.error, "error");
            return;
          }

          ocrData = ocrRes.result;
          wordTags = autoGuessWordRoles(
            ocrData,
            scope,
            getProfile().lastName
          );
          overlayWrap.classList.remove("hidden");
          statusBanner.textContent =
            "TAP A ROLE PILL BELOW, THEN TAP BOUNDING BOXES ON THE PREVIEW TO TAG COLUMNS:";
          renderOverlayAndPreview();
        } catch {
          disposeVolatileRam();
          previewCanvasHost.width = 0;
          previewCanvasHost.height = 0;
          statusBanner.textContent = "COULD NOT READ SAMPLE IMAGE";
          showToast("COULD NOT READ SAMPLE IMAGE", "error");
        }
      };

      snapCamBtn.addEventListener("click", () => {
        openVolatileSnapCameraModal((blob) => {
          void loadVolatileImageBlob(blob);
        });
      });

      fromPhotoBtn.addEventListener("click", () => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = "image/*";
        picker.id = "inp-learn-file-picker";
        picker.className = "hidden";
        document.body.appendChild(picker);
        picker.addEventListener(
          "change",
          () => {
            const file = picker.files?.[0];
            picker.remove();
            if (file) {
              void loadVolatileImageBlob(file);
            }
          },
          { once: true }
        );
        picker.click();
      });

      saveBtn.addEventListener("click", () => {
        const cleanName = nameInput.value.trim();
        if (!cleanName) {
          showToast("ENTER A FORMAT NAME", "error");
          nameInput.focus();
          return;
        }
        if (!ocrData || wordTags.size === 0) {
          showToast("LOAD A SAMPLE AND TAG COLUMNS BEFORE SAVING", "error");
          return;
        }

        void (async () => {
          if (scope === "home") {
            const draft = buildLearnedHomeBlueprint({
              name: cleanName,
              ocr: ocrData,
              tags: wordTags
            });
            if (!draft) {
              showToast("TAG THE 'TAIL / NOSE' COLUMN BEFORE SAVING", "error");
              return;
            }
            const saved = await saveHomeBoardFormat(draft);
            disposeVolatileRam();
            previewCanvasHost.width = 0;
            previewCanvasHost.height = 0;
            if (!saved) {
              showToast("COULD NOT SAVE HOME FORMAT", "error");
              return;
            }
            showToast(`SAVED HOME FORMAT: ${saved.name}`, "success");
            handle.close();
            options.onSaved?.(saved);
            return;
          }

          const draftLoto = buildLearnedLotoBlueprint({
            name: cleanName,
            manufacturers: Array.from(selectedMfrs),
            ocr: ocrData,
            tags: wordTags
          });
          if (!draftLoto) {
            showToast("TAG AT LEAST ONE LOTO COLUMN BEFORE SAVING", "error");
            return;
          }
          const savedLoto = await saveCustomLotoFormat(draftLoto, {
            setActiveForLinkedMfrs: setActiveFormat
          });
          disposeVolatileRam();
          previewCanvasHost.width = 0;
          previewCanvasHost.height = 0;
          if (!savedLoto) {
            showToast("COULD NOT SAVE LOTO FORMAT", "error");
            return;
          }
          showToast(`SAVED LOTO FORMAT: ${savedLoto.name}`, "success");
          handle.close();
          options.onSaved?.(savedLoto);
        })();
      });

      renderRolePills();
      renderOverlayAndPreview();

      bodyEl.append(
        sourceBar,
        statusBanner,
        roleStrip,
        overlayWrap,
        livePreviewCard,
        savePanel,
        actions
      );

      if (options.initialImageBlob) {
        void loadVolatileImageBlob(options.initialImageBlob);
      }
    }
  });
}
