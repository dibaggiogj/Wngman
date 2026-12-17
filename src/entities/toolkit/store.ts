import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { idbGet, idbPut } from "@shared/storage/idb";

export const BUILT_IN_TOOL_IDS = [
  "calc",
  "torque",
  "units",
  "drill-frac",
  "tap-clear",
  "leak-rate",
  "mix-ratio",
  "interpolator",
  "spread-avg",
  "electrical",
  "timer-stopwatch",
  "ruler",
  "magnifier"
] as const;

export type ToolId = (typeof BUILT_IN_TOOL_IDS)[number];

export type ToolPlacement = "bar" | "bag" | "box" | "hide";

export type LibraryTab = "docs" | "tasks" | "toolbox";

export interface RequestedLibraryNavigation {
  readonly tab: LibraryTab;
  readonly toolboxConfig: boolean | null;
}

let requestedLibraryTabState: RequestedLibraryNavigation | null = null;

export function requestLibraryTab(
  tab: LibraryTab,
  options?: { readonly toolboxConfig?: boolean }
): void {
  requestedLibraryTabState = {
    tab,
    toolboxConfig:
      options?.toolboxConfig !== undefined ? options.toolboxConfig : null
  };
}

export function consumeRequestedLibraryTab(): RequestedLibraryNavigation | null {
  const next = requestedLibraryTabState;
  requestedLibraryTabState = null;
  return next;
}

export interface ToolLayoutSnapshot {
  readonly barIds: readonly ToolId[];
  readonly bagIds: readonly ToolId[];
  readonly hiddenIds: readonly ToolId[];
}

interface StoredToolLayoutRecord extends ToolLayoutSnapshot {
  readonly key: "tool_layout_v1";
  readonly updatedAt: number;
}

export interface ToolBagModalEntry {
  readonly id: ToolId;
  readonly source: "bar-overflow" | "bag";
  readonly barRank?: number;
}

export interface ToolbarPartitionResult {
  readonly maxBarSlots: number;
  readonly visibleBarIds: readonly ToolId[];
  readonly overflowBarIds: readonly ToolId[];
  readonly bagModalEntries: readonly ToolBagModalEntry[];
}

const TOOL_LAYOUT_IDB_KEY = "tool_layout_v1" as const;
const VALID_TOOL_ID_SET = new Set<string>(BUILT_IN_TOOL_IDS);

export const MOBILE_PORTRAIT_MAX_BAR_SLOTS = 3;

export function createDefaultToolLayout(): ToolLayoutSnapshot {
  return {
    barIds: [],
    bagIds: [],
    hiddenIds: []
  };
}

let cachedLayout: ToolLayoutSnapshot = createDefaultToolLayout();

function isValidToolId(raw: unknown): raw is ToolId {
  return typeof raw === "string" && VALID_TOOL_ID_SET.has(raw);
}

export function sanitizeToolLayout(raw: unknown): ToolLayoutSnapshot {
  if (!raw || typeof raw !== "object") {
    return createDefaultToolLayout();
  }
  const obj = raw as {
    readonly barIds?: unknown;
    readonly bagIds?: unknown;
    readonly hiddenIds?: unknown;
  };

  const claimed = new Set<ToolId>();
  const rawBarList = Array.isArray(obj.barIds) ? obj.barIds : [];
  const rawBarHadCalc = rawBarList.includes("calc");
  let customCalcInsertIdx = -1;
  const barIds: ToolId[] = [];

  for (const item of rawBarList) {
    if (item === "custom-calc" && !rawBarHadCalc && customCalcInsertIdx === -1) {
      customCalcInsertIdx = barIds.length;
      continue;
    }
    if (isValidToolId(item) && !claimed.has(item)) {
      claimed.add(item);
      barIds.push(item);
    }
  }

  if (
    customCalcInsertIdx !== -1 &&
    !claimed.has("calc") &&
    barIds.length < MOBILE_PORTRAIT_MAX_BAR_SLOTS
  ) {
    claimed.add("calc");
    barIds.splice(customCalcInsertIdx, 0, "calc");
  }

  const takeUnique = (list: unknown): ToolId[] => {
    if (!Array.isArray(list)) return [];
    const out: ToolId[] = [];
    for (const item of list) {
      if (isValidToolId(item) && !claimed.has(item)) {
        claimed.add(item);
        out.push(item);
      }
    }
    return out;
  };

  const bagIds = takeUnique(obj.bagIds);
  const hiddenIds = takeUnique(obj.hiddenIds);

  return { barIds, bagIds, hiddenIds };
}

async function persistToolLayout(next: ToolLayoutSnapshot): Promise<ToolLayoutSnapshot> {
  const clean = sanitizeToolLayout(next);
  const record: StoredToolLayoutRecord = {
    key: TOOL_LAYOUT_IDB_KEY,
    barIds: clean.barIds,
    bagIds: clean.bagIds,
    hiddenIds: clean.hiddenIds,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.PROFILE_PREFS, record);
  cachedLayout = clean;
  emitAppEvent("library_changed", { scope: "toolkit" });
  return clean;
}

export async function initToolLayoutStore(): Promise<ToolLayoutSnapshot> {
  const stored = await idbGet<Partial<StoredToolLayoutRecord>>(
    IDB_STORES.PROFILE_PREFS,
    TOOL_LAYOUT_IDB_KEY
  );
  const clean = sanitizeToolLayout(stored);
  cachedLayout = clean;
  if (
    stored &&
    (JSON.stringify(stored.barIds ?? []) !== JSON.stringify(clean.barIds) ||
      JSON.stringify(stored.bagIds ?? []) !== JSON.stringify(clean.bagIds) ||
      JSON.stringify(stored.hiddenIds ?? []) !== JSON.stringify(clean.hiddenIds))
  ) {
    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: TOOL_LAYOUT_IDB_KEY,
      barIds: clean.barIds,
      bagIds: clean.bagIds,
      hiddenIds: clean.hiddenIds,
      updatedAt: Date.now()
    } satisfies StoredToolLayoutRecord);
  }
  return cachedLayout;
}

export function getToolLayout(): ToolLayoutSnapshot {
  return cachedLayout;
}

export function isToolLayoutDefault(
  layout: ToolLayoutSnapshot = cachedLayout
): boolean {
  return (
    layout.barIds.length === 0 &&
    layout.bagIds.length === 0 &&
    layout.hiddenIds.length === 0
  );
}

export function getToolPlacement(
  toolId: ToolId,
  layout: ToolLayoutSnapshot = cachedLayout
): ToolPlacement {
  if (layout.barIds.includes(toolId)) return "bar";
  if (layout.bagIds.includes(toolId)) return "bag";
  if (layout.hiddenIds.includes(toolId)) return "hide";
  return "box";
}

export async function setToolPlacement(
  toolId: ToolId,
  placement: ToolPlacement
): Promise<ToolLayoutSnapshot> {
  if (!isValidToolId(toolId)) return cachedLayout;

  const barIds = cachedLayout.barIds.filter((id) => id !== toolId);
  const bagIds = cachedLayout.bagIds.filter((id) => id !== toolId);
  const hiddenIds = cachedLayout.hiddenIds.filter((id) => id !== toolId);

  if (placement === "bar") {
    barIds.push(toolId);
  } else if (placement === "bag") {
    bagIds.push(toolId);
  } else if (placement === "hide") {
    hiddenIds.push(toolId);
  }

  return persistToolLayout({ barIds, bagIds, hiddenIds });
}

export async function moveToolInBarOrder(
  toolId: ToolId,
  delta: -1 | 1
): Promise<ToolLayoutSnapshot> {
  const idx = cachedLayout.barIds.indexOf(toolId);
  if (idx === -1) return cachedLayout;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= cachedLayout.barIds.length) {
    return cachedLayout;
  }

  const nextBar = [...cachedLayout.barIds];
  const swapped = nextBar[targetIdx]!;
  nextBar[targetIdx] = toolId;
  nextBar[idx] = swapped;

  return persistToolLayout({
    barIds: nextBar,
    bagIds: cachedLayout.bagIds,
    hiddenIds: cachedLayout.hiddenIds
  });
}

export async function resetToolLayoutToDefaults(): Promise<ToolLayoutSnapshot> {
  return persistToolLayout(createDefaultToolLayout());
}

export function exportToolLayoutSnapshot(): ToolLayoutSnapshot {
  return {
    barIds: [...cachedLayout.barIds],
    bagIds: [...cachedLayout.bagIds],
    hiddenIds: [...cachedLayout.hiddenIds]
  };
}

export async function importToolLayoutSnapshot(
  raw: unknown
): Promise<ToolLayoutSnapshot> {
  return persistToolLayout(sanitizeToolLayout(raw));
}

export function computeToolbarPartition(
  layout: ToolLayoutSnapshot,
  options: {
    readonly isMobilePortrait: boolean;
    readonly availableMiddleWidthPx: number;
    readonly slotButtonWidthPx?: number;
    readonly slotGapPx?: number;
  }
): ToolbarPartitionResult {
  let maxBarSlots: number;

  if (options.isMobilePortrait) {
    maxBarSlots = MOBILE_PORTRAIT_MAX_BAR_SLOTS;
  } else {
    const slotW = Math.max(44, options.slotButtonWidthPx ?? 46);
    const gap = Math.max(0, options.slotGapPx ?? 6);
    if (options.availableMiddleWidthPx > 0) {
      maxBarSlots = Math.max(
        0,
        Math.floor((options.availableMiddleWidthPx + gap) / (slotW + gap))
      );
    } else {
      maxBarSlots = BUILT_IN_TOOL_IDS.length;
    }
  }

  const visibleBarIds = layout.barIds.slice(0, maxBarSlots);
  const overflowBarIds = layout.barIds.slice(maxBarSlots);

  const bagModalEntries: ToolBagModalEntry[] = [
    ...overflowBarIds.map((id, idx) => ({
      id,
      source: "bar-overflow" as const,
      barRank: maxBarSlots + idx + 1
    })),
    ...layout.bagIds.map((id) => ({
      id,
      source: "bag" as const
    }))
  ];

  return {
    maxBarSlots,
    visibleBarIds,
    overflowBarIds,
    bagModalEntries
  };
}
