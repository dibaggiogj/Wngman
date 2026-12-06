import type { AircraftLotoItem } from "@entities/aircraft/model";
import { formatOcrLinesForLotoFormat } from "@entities/loto-config/oem-formats";
import { getLotoConfig, getLotoFormatById } from "@entities/loto-config/store";
import {
  openPasteLotoModal,
  type PasteLotoConfirmPayload
} from "@features/loto-paste/paste-loto-modal";
import { openLearnFormatModal } from "@features/smart-ocr/learn-format-modal";
import { runLocalOcr } from "@features/smart-ocr/ocr-engine";
import {
  openSmartCameraModal,
  type SmartCameraModeOption
} from "@features/smart-ocr/smart-camera-modal";
import { getFleetManufacturerId } from "@shared/config/fleets";
import { showToast } from "@shared/ui/toast-modal";

export interface OpenLotoSmartScannerOptions {
  readonly mode: "loto_status" | "task_builder";
  readonly fleet?: string;
  readonly fleets?: readonly string[];
  readonly existingLoto?: readonly Pick<
    AircraftLotoItem,
    "location" | "description"
  >[];
  readonly onOpenFormatsConfig?: () => void;
  readonly onConfirm: (
    selected: PasteLotoConfirmPayload
  ) => Promise<void> | void;
}

function resolveContextManufacturerIds(
  fleet?: string,
  fleets?: readonly string[]
): string[] {
  const mfrSet = new Set<string>();
  if (fleet) {
    const m = getFleetManufacturerId(fleet);
    if (m) mfrSet.add(m);
  }
  for (const fl of fleets ?? []) {
    const m = getFleetManufacturerId(fl);
    if (m) mfrSet.add(m);
  }
  return Array.from(mfrSet);
}

export function openLotoSmartScanner(options: OpenLotoSmartScannerOptions): void {
  const customLotoFormats = getLotoConfig().customFormats;
  const contextMfrIds = resolveContextManufacturerIds(
    options.fleet,
    options.fleets
  );

  const modes: SmartCameraModeOption[] = [
    {
      id: "auto",
      label: "AUTO",
      enableLiveFrame: false,
      enableShutter: true,
      statusHint: "ALIGN C/B TABLE OR ISOLATION STEPS AND TAP SHUTTER"
    },
    ...customLotoFormats.map(
      (fmt): SmartCameraModeOption => ({
        id: fmt.id,
        label: fmt.name,
        enableLiveFrame: false,
        enableShutter: true,
        statusHint: `SCANNING WITH FORMAT: ${fmt.name}`
      })
    )
  ];

  openSmartCameraModal({
    ariaLabel: "LOTO SMART CAMERA",
    modes,
    initialModeId: "auto",
    photoButtonLabel: "FROM PHOTO / SCREENSHOT",
    onSelectLearnNewFormat: () => {
      openLearnFormatModal({
        scope: "loto",
        defaultMfrIds: contextMfrIds
      });
    },
    onCaptureImage: async (blob, _source, modeId, controls) => {
      controls.setBusy(true, "RUNNING OFFLINE TASK CARD OCR...");
      const ocrRes = await runLocalOcr(blob, {
        onProgress: (pct, label) => {
          controls.setBusy(true, `${pct}% — ${label}`);
        }
      });
      controls.setBusy(false);

      if (!ocrRes.ok) {
        controls.setStatus(ocrRes.error);
        showToast(ocrRes.error, "error");
        return;
      }

      const chosenFormat =
        modeId !== "auto" ? getLotoFormatById(modeId) : undefined;
      const initialText = formatOcrLinesForLotoFormat(
        ocrRes.result.lines,
        chosenFormat
      );

      controls.closeCamera();
      openPasteLotoModal({
        mode: options.mode,
        fleet: options.fleet,
        fleets: options.fleets,
        existingLoto: options.existingLoto,
        initialText: initialText || ocrRes.result.rawText,
        initialFormatId: modeId,
        ocrLines: ocrRes.result.lines,
        onOpenFormatsConfig: options.onOpenFormatsConfig,
        onConfirm: options.onConfirm
      });
    }
  });
}
