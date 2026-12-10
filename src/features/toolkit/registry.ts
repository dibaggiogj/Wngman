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
const loadBuiltIn = <K extends Exclude<ToolId, "custom-calc">>(key: K) =>
  () =>
    import("./tools/classic-tools-lazy").then(
      (m) => m.BUILTIN_TOOL_MODULES[key]
    );

export const TOOL_REGISTRY: readonly ToolRegistryEntry[] = [
  {
    id: "torque",
    label: "TORQUE",
    purpose: "Crowfoot & torque-wrench extension setting (FAA AC 43.13-1B)",
    icon: "torqueWrench",
    load: loadBuiltIn("torque")
  },
  {
    id: "units",
    label: "UNITS",
    purpose: "Torque, pressure, temp, length, weight & volume converter",
    icon: "unitSwap",
    load: loadBuiltIn("units")
  },
  {
    id: "drill-frac",
    label: "DRILL / FRAC",
    purpose: "Fraction, decimal inch, MM, number (#1–#60) & letter (A–Z) chart",
    icon: "drillBit",
    load: loadBuiltIn("drill-frac")
  },
  {
    id: "mix-ratio",
    label: "MIX RATIO",
    purpose: "Sealant, paint & potting two-part weight mix calculator",
    icon: "mixScale",
    load: loadBuiltIn("mix-ratio")
  },
  {
    id: "leak-rate",
    label: "LEAK RATE",
    purpose: "Pneumatic, hydraulic & cabin pressure drop (ΔPSI, PSI/MIN, PSI/HR)",
    icon: "pressureGauge",
    load: loadBuiltIn("leak-rate")
  },
  {
    id: "electrical",
    label: "ELECTRICAL",
    purpose: "Ohm's law (28V / 115V), parallel resistors & 2-way DC wire drop",
    icon: "boltZap",
    load: loadBuiltIn("electrical")
  },
  {
    id: "hardware",
    label: "HARDWARE",
    purpose: "AN3–AN16 standard bolt shank, hex wrench, UNF pitch & grip ref",
    icon: "hexBolt",
    load: loadBuiltIn("hardware")
  },
  {
    id: "sheet-metal",
    label: "SHEET METAL",
    purpose: "Bend allowance, setback, flat pattern & rivet shop proportions",
    icon: "sheetBend",
    load: loadBuiltIn("sheet-metal")
  },
  {
    id: "density-alt",
    label: "DENSITY ALT",
    purpose: "Pressure altitude, ISA deviation & density altitude calculator",
    icon: "densityAlt",
    load: loadBuiltIn("density-alt")
  },
  {
    id: "custom-calc",
    label: "CUSTOM CALC",
    purpose: "Saved user equations & dual-mode formula solver (full offline)",
    icon: "fx",
    load: () => import("./tools/custom-calc")
  },
  {
    id: "calc",
    label: "CALC",
    purpose: "Keypad scratchpad calculator & imperial fraction / MM math",
    icon: "calculator",
    load: loadBuiltIn("calc")
  },
  {
    id: "interpolator",
    label: "INTERPOLATOR",
    purpose: "2-point linear X \u2194 Y interpolator & span percentage table",
    icon: "interpolator",
    load: loadBuiltIn("interpolator")
  },
  {
    id: "spread-avg",
    label: "SPREAD / AVG",
    purpose: "2\u201312 reading average, min, max, spread & signed \u0394 from avg",
    icon: "spreadAvg",
    load: loadBuiltIn("spread-avg")
  },
  {
    id: "tap-clear",
    label: "TAP & CLEAR",
    purpose: "UNC / UNF (#4\u20131\") & metric (M3\u2013M16) tap & clearance drill guide",
    icon: "tapThread",
    load: loadBuiltIn("tap-clear")
  },
  {
    id: "timer-stopwatch",
    label: "TIMER / STOPWATCH",
    purpose: "Personal bench countdown timer & UTC drift-free split stopwatch",
    icon: "stopwatch",
    load: loadBuiltIn("timer-stopwatch")
  },
  {
    id: "magnifier",
    label: "MAGNIFIER",
    purpose: "1\u00d7\u20138\u00d7 rear-camera data-plate loupe with flashlight & freeze",
    icon: "magnifier",
    load: loadBuiltIn("magnifier")
  },
  {
    id: "ruler",
    label: "RULER",
    purpose: "ID-card-calibrated on-screen inch (1/16\" / 1/32\") & MM ruler",
    icon: "ruler",
    load: loadBuiltIn("ruler")
  }
];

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
