import type { ToolId } from "@entities/toolkit/store";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import type { UiIconName } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  type ModalHandle
} from "@shared/ui/toast-modal";

export interface LazyToolModule {
  readonly hideDefaultHeader?: boolean;
  readonly renderTool: (bodyEl: HTMLElement, handle: ModalHandle) => void;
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
export const TOOL_REGISTRY: readonly ToolRegistryEntry[] = [
  {
    id: "torque",
    label: "TORQUE",
    purpose: "CROWFOOT & TORQUE-WRENCH EXTENSION SETTING (FAA AC 43.13-1B)",
    icon: "torqueWrench",
    load: () => import("./tools/torque")
  },
  {
    id: "units",
    label: "UNITS",
    purpose: "TORQUE, PRESSURE, TEMP, LENGTH, WEIGHT & VOLUME CONVERTER",
    icon: "unitSwap",
    load: () => import("./tools/units")
  },
  {
    id: "drill-frac",
    label: "DRILL / FRAC",
    purpose: "FRACTION, DECIMAL INCH, MM, NUMBER (#1–#60) & LETTER (A–Z) CHART",
    icon: "drillBit",
    load: () => import("./tools/drill-frac")
  },
  {
    id: "mix-ratio",
    label: "MIX RATIO",
    purpose: "SEALANT, PAINT & POTTING TWO-PART WEIGHT MIX CALCULATOR",
    icon: "mixScale",
    load: () => import("./tools/mix-ratio")
  },
  {
    id: "leak-rate",
    label: "LEAK RATE",
    purpose: "PNEUMATIC, HYDRAULIC & CABIN PRESSURE DROP (ΔPSI, PSI/MIN, PSI/HR)",
    icon: "pressureGauge",
    load: () => import("./tools/leak-rate")
  },
  {
    id: "electrical",
    label: "ELECTRICAL",
    purpose: "OHM'S LAW (28V / 115V), PARALLEL RESISTORS & 2-WAY DC WIRE DROP",
    icon: "boltZap",
    load: () => import("./tools/electrical")
  },
  {
    id: "hardware",
    label: "HARDWARE",
    purpose: "AN3–AN16 STANDARD BOLT SHANK, HEX WRENCH, UNF PITCH & GRIP REF",
    icon: "hexBolt",
    load: () => import("./tools/hardware")
  },
  {
    id: "sheet-metal",
    label: "SHEET METAL",
    purpose: "BEND ALLOWANCE, SETBACK, FLAT PATTERN & RIVET SHOP PROPORTIONS",
    icon: "sheetBend",
    load: () => import("./tools/sheet-metal")
  },
  {
    id: "density-alt",
    label: "DENSITY ALT",
    purpose: "PRESSURE ALTITUDE, ISA DEVIATION & DENSITY ALTITUDE CALCULATOR",
    icon: "densityAlt",
    load: () => import("./tools/density-alt")
  },
  {
    id: "custom-calc",
    label: "CUSTOM CALC",
    purpose: "SAVED USER EQUATIONS & DUAL-MODE FORMULA SOLVER (FULL OFFLINE)",
    icon: "fx",
    load: () => import("./tools/custom-calc")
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
    openCustomModal({
      id: `modal_tool_${entry.id}`,
      title: entry.label,
      ariaLabel: entry.label,
      hideHeader: Boolean(mod.hideDefaultHeader),
      size: "md",
      closeOnBackdrop: true,
      render: (bodyEl, handle) => {
        mod.renderTool(bodyEl, handle);
      }
    });
  } catch {
    recordDiagnosticError("TOOLKIT", `LOAD_ERR_${entry.id.toUpperCase()}`);
    showToast(`COULD NOT OPEN ${entry.label} TOOL`, "error");
  }
}
