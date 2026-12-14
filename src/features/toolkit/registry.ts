import type { ToolId } from "@entities/toolkit/store";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import type { UiIconName } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  type ModalHandle,
  type ModalSize
} from "@shared/ui/toast-modal";

export interface LazyToolModule {
  readonly hideDefaultHeader?: boolean;
  readonly modalSize?: ModalSize;
  readonly renderTool: (bodyEl: HTMLElement, handle: ModalHandle) => void | (() => void);
}

export interface ToolRegistryEntry {
  readonly id: ToolId;
  readonly label: string;
  readonly purpose: string;
  readonly icon: UiIconName;
  readonly load: () => Promise<LazyToolModule>;
}

/**
 * Lightweight (~1 KB) metadata-only registry.
 * Each tool implementation lives in its own dynamically imported lazy chunk
 * precached by Workbox so Core JS boot stays lean and Airplane Mode works 100%.
 */
const loadBuiltIn = <K extends ToolId>(key: K) =>
  () =>
    import("./tools/classic-tools-lazy").then(
      (m) => m.BUILTIN_TOOL_MODULES[key]
    );

const TOOL_DEFS: readonly (readonly [ToolId, string, UiIconName, string])[] = [
  ["torque", "TORQUE", "torqueWrench", "Crowfoot & torque-wrench extension setting (FAA AC 43.13-1B)"],
  ["units", "UNITS", "unitSwap", "Torque, pressure, temp, length, weight & volume converter"],
  ["drill-frac", "DRILL / FRAC", "drillBit", "Fraction, decimal inch, MM, number (#1–#60) & letter (A–Z) chart"],
  ["mix-ratio", "MIX RATIO", "mixScale", "Sealant, paint & potting two-part weight mix calculator"],
  ["leak-rate", "LEAK RATE", "pressureGauge", "Pneumatic, hydraulic & cabin pressure drop (ΔPSI, PSI/MIN, PSI/HR)"],
  ["electrical", "ELECTRICAL", "boltZap", "Ohm's law (28V / 115V), parallel resistors & 2-way DC wire drop"],
  ["hardware", "HARDWARE", "hexBolt", "AN3–AN16 standard bolt shank, hex wrench, UNF pitch & grip ref"],
  ["sheet-metal", "SHEET METAL", "sheetBend", "Bend allowance, setback, flat pattern & rivet shop proportions"],
  ["density-alt", "DENSITY ALT", "densityAlt", "Pressure altitude, ISA deviation & density altitude calculator"],
  ["custom-calc", "CUSTOM CALC", "fx", "Saved user equations & dual-mode formula solver (full offline)"],
  ["calc", "CALC", "calculator", "Keypad scratchpad calculator & imperial fraction / MM math"],
  ["interpolator", "INTERPOLATOR", "interpolator", "2-point linear X \u2194 Y interpolator & span percentage table"],
  ["spread-avg", "SPREAD / AVG", "spreadAvg", "2\u201312 reading average, min, max, spread & signed \u0394 from avg"],
  ["tap-clear", "TAP & CLEAR", "tapThread", "UNC / UNF (#4\u20131\") & metric (M3\u2013M16) tap & clearance drill guide"],
  ["timer-stopwatch", "TIMER / STOPWATCH", "stopwatch", "Personal bench countdown timer & UTC drift-free split stopwatch"],
  ["magnifier", "MAGNIFIER", "magnifier", "1\u00d7\u20138\u00d7 rear-camera data-plate loupe with flashlight & freeze"],
  ["ruler", "RULER", "ruler", "ID-card-calibrated on-screen inch (1/16\" / 1/32\") & MM ruler"]
];

export const TOOL_REGISTRY: readonly ToolRegistryEntry[] = TOOL_DEFS.map(
  ([id, label, icon, purpose]) => ({
    id,
    label,
    purpose,
    icon,
    load: loadBuiltIn(id)
  })
);

const REGISTRY_BY_ID = new Map<ToolId, ToolRegistryEntry>(
  TOOL_REGISTRY.map((entry) => [entry.id, entry])
);

export function getToolRegistryEntry(
  toolId: ToolId
): ToolRegistryEntry | undefined {
  return REGISTRY_BY_ID.get(toolId);
}

export async function openToolModal(toolId: ToolId): Promise<void> {
  const entry = REGISTRY_BY_ID.get(toolId);
  if (!entry) return;

  try {
    const mod = await loadLazyChunk(
      `TOOL_${entry.id.toUpperCase()}`,
      entry.load
    );
    let teardownFn: (() => void) | void;
    openCustomModal({
      id: `modal_tool_${entry.id}`,
      title: entry.label,
      ariaLabel: entry.label,
      hideHeader: Boolean(mod.hideDefaultHeader),
      size: mod.modalSize ?? "md",
      closeOnBackdrop: true,
      onClose: () => {
        teardownFn?.();
      },
      render: (bodyEl, handle) => {
        teardownFn = mod.renderTool(bodyEl, handle);
      }
    });
  } catch {
    recordDiagnosticError("TOOLKIT", `LOAD_ERR_${entry.id.toUpperCase()}`);
    showToast(`COULD NOT OPEN ${entry.label} TOOL`, "error");
  }
}
