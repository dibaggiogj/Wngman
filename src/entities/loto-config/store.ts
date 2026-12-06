import {
  sanitizeHomeBoardFormat,
  type HomeBoardFormatProfile
} from "@entities/loto-config/home-formats";
import {
  BUILT_IN_LOTO_FORMATS,
  GENERIC_DEFAULT_LOTO_FORMAT,
  getBuiltInDefaultFormatForManufacturer,
  sanitizeCustomLotoFormat,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import { IDB_STORES } from "@shared/config/constants";
import {
  DEFAULT_DOOR_DEFINITIONS,
  getFleetEngineSpec,
  getFleetManufacturerId,
  normalizeFleetCode,
  normalizeManufacturerId,
  sortFleetCodes,
  type DoorCardDefinition
} from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { idbGet, idbPut } from "@shared/storage/idb";

export type LotoCategory = "cb" | "device";

export interface LotoActionTypeDef {
  readonly id: string;
  readonly label: string;
  readonly category: LotoCategory;
  readonly isBuiltIn?: boolean;
}

export interface LotoCustomFieldDef {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly appliesToTypes: readonly string[];
}

export interface LotoConfigRecord {
  readonly id: "singleton";
  readonly displayComponentId: boolean;
  readonly lotoTypes: readonly LotoActionTypeDef[];
  readonly customFields: readonly LotoCustomFieldDef[];
  readonly doorDefinitions: readonly DoorCardDefinition[];
  readonly customFormats: readonly LotoFormatProfile[];
  readonly activeFormatsByMfr: Readonly<Record<string, string>>;
  readonly homeFormats?: readonly HomeBoardFormatProfile[];
  readonly updatedAt: number;
}

export interface ResolvedCowlDoorCard {
  readonly id: string;
  readonly section: "ENGINES" | "DOORS";
  readonly groupLabel: string;
  readonly title: string;
  readonly fullLabel: string;
  readonly engineIndex?: number;
  readonly cowlRole?: "fan" | "fan_core" | "single";
  readonly coupledPeerId?: string;
  readonly doorDef?: DoorCardDefinition;
}

export const DEFAULT_LOTO_TYPES: readonly LotoActionTypeDef[] = [
  { id: "cb", label: "C/B", category: "cb", isBuiltIn: true },
  { id: "pin", label: "SAFETY / LOCK PIN", category: "device", isBuiltIn: true },
  { id: "switch", label: "SWITCH / VALVE", category: "device", isBuiltIn: true },
  { id: "collar", label: "COLLAR / TAG / COVER", category: "device", isBuiltIn: true }
];

function normalizeStoredLotoTypes(
  raw: readonly LotoActionTypeDef[] | undefined
): LotoActionTypeDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_LOTO_TYPES];
  return raw.map((t) =>
    t.id === "cb" ? { ...t, label: "C/B", category: "cb", isBuiltIn: true } : t
  );
}

function sanitizeActiveFormatsMap(
  raw: unknown,
  customFormats: readonly LotoFormatProfile[]
): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const validIds = new Set<string>([
    ...BUILT_IN_LOTO_FORMATS.map((f) => f.id),
    ...customFormats.map((f) => f.id)
  ]);
  const out: Record<string, string> = {};
  for (const [rawMfr, rawFmtId] of Object.entries(raw as Record<string, unknown>)) {
    const mfr = normalizeManufacturerId(rawMfr);
    const fmtId = typeof rawFmtId === "string" ? rawFmtId.trim() : "";
    if (mfr && fmtId && validIds.has(fmtId)) {
      out[mfr] = fmtId;
    }
  }
  return out;
}

function createDefaultLotoConfig(): LotoConfigRecord {
  return {
    id: "singleton",
    displayComponentId: false,
    lotoTypes: [...DEFAULT_LOTO_TYPES],
    customFields: [],
    doorDefinitions: [...DEFAULT_DOOR_DEFINITIONS],
    customFormats: [],
    activeFormatsByMfr: {},
    homeFormats: [],
    updatedAt: Date.now()
  };
}

let cachedConfig: LotoConfigRecord = createDefaultLotoConfig();

export function getLotoConfig(): LotoConfigRecord {
  return cachedConfig;
}

export async function initLotoConfigStore(): Promise<LotoConfigRecord> {
  const stored = await idbGet<LotoConfigRecord>(IDB_STORES.LOTO_CONFIG, "singleton");
  if (stored) {
    const sanitizedCustomFormats = Array.isArray(stored.customFormats)
      ? stored.customFormats
          .map((f) => sanitizeCustomLotoFormat(f))
          .filter((f): f is LotoFormatProfile => f !== null)
      : [];
    const sanitizedHomeFormats = Array.isArray(stored.homeFormats)
      ? stored.homeFormats
          .map((f) => sanitizeHomeBoardFormat(f))
          .filter((f): f is HomeBoardFormatProfile => f !== null)
      : [];
    cachedConfig = {
      id: "singleton",
      displayComponentId: Boolean(stored.displayComponentId),
      lotoTypes: normalizeStoredLotoTypes(stored.lotoTypes),
      customFields: Array.isArray(stored.customFields) ? stored.customFields : [],
      doorDefinitions: Array.isArray(stored.doorDefinitions)
        ? stored.doorDefinitions
        : [...DEFAULT_DOOR_DEFINITIONS],
      customFormats: sanitizedCustomFormats,
      activeFormatsByMfr: sanitizeActiveFormatsMap(
        stored.activeFormatsByMfr,
        sanitizedCustomFormats
      ),
      homeFormats: sanitizedHomeFormats,
      updatedAt: stored.updatedAt || Date.now()
    };
  } else {
    cachedConfig = createDefaultLotoConfig();
    await idbPut(IDB_STORES.LOTO_CONFIG, cachedConfig);
  }
  return cachedConfig;
}

async function persistConfig(next: LotoConfigRecord): Promise<LotoConfigRecord> {
  cachedConfig = { ...next, id: "singleton", updatedAt: Date.now() };
  await idbPut(IDB_STORES.LOTO_CONFIG, cachedConfig);
  emitAppEvent("library_changed", { scope: "loto_config" });
  return cachedConfig;
}

export function getLotoTypeById(typeId: string): LotoActionTypeDef {
  const found = cachedConfig.lotoTypes.find((t) => t.id === typeId);
  return found ?? DEFAULT_LOTO_TYPES[0]!;
}

export function getCustomFieldsForLotoType(typeId: string): LotoCustomFieldDef[] {
  return cachedConfig.customFields.filter(
    (f) => f.appliesToTypes.length === 0 || f.appliesToTypes.includes(typeId)
  );
}

export async function addCustomLotoType(
  labelRaw: string,
  category: LotoCategory
): Promise<LotoActionTypeDef | null> {
  const label = labelRaw.trim().toUpperCase().slice(0, 36);
  if (!label) return null;

  const duplicate = cachedConfig.lotoTypes.find((t) => t.label === label);
  if (duplicate) return duplicate;

  const created: LotoActionTypeDef = {
    id: makeId("ltype"),
    label,
    category,
    isBuiltIn: false
  };
  await persistConfig({
    ...cachedConfig,
    lotoTypes: [...cachedConfig.lotoTypes, created]
  });
  return created;
}

export async function removeLotoType(typeId: string): Promise<void> {
  const target = cachedConfig.lotoTypes.find((t) => t.id === typeId);
  if (!target || target.isBuiltIn) return;

  await persistConfig({
    ...cachedConfig,
    lotoTypes: cachedConfig.lotoTypes.filter((t) => t.id !== typeId)
  });
}

export async function addLotoCustomField(input: {
  readonly label: string;
  readonly placeholder?: string;
  readonly appliesToTypes?: readonly string[];
}): Promise<LotoCustomFieldDef | null> {
  const label = input.label.trim().toUpperCase().slice(0, 28);
  if (!label) return null;

  const placeholder = (input.placeholder ?? label).trim().toUpperCase().slice(0, 40);
  const created: LotoCustomFieldDef = {
    id: makeId("lfield"),
    label,
    placeholder,
    appliesToTypes: input.appliesToTypes ? [...input.appliesToTypes] : []
  };

  await persistConfig({
    ...cachedConfig,
    customFields: [...cachedConfig.customFields, created]
  });
  return created;
}

export async function removeLotoCustomField(fieldId: string): Promise<void> {
  await persistConfig({
    ...cachedConfig,
    customFields: cachedConfig.customFields.filter((f) => f.id !== fieldId)
  });
}

export async function addCustomDoorDefinition(input: {
  readonly label: string;
  readonly allFleets: boolean;
  readonly fleets: readonly string[];
}): Promise<DoorCardDefinition | null> {
  const label = input.label.trim().toUpperCase().slice(0, 36);
  if (!label) return null;

  const normalizedFleets = sortFleetCodes(input.fleets);
  if (!input.allFleets && normalizedFleets.length === 0) return null;

  const created: DoorCardDefinition = {
    id: makeId("door"),
    label,
    allFleets: input.allFleets,
    fleets: input.allFleets ? [] : normalizedFleets,
    isBuiltIn: false
  };

  await persistConfig({
    ...cachedConfig,
    doorDefinitions: [...cachedConfig.doorDefinitions, created]
  });
  return created;
}

export async function removeDoorDefinition(doorId: string): Promise<void> {
  await persistConfig({
    ...cachedConfig,
    doorDefinitions: cachedConfig.doorDefinitions.filter((d) => d.id !== doorId)
  });
}

export async function setDisplayComponentId(
  enabled: boolean
): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    displayComponentId: Boolean(enabled)
  });
}

export async function resetLotoItemsConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    displayComponentId: false,
    lotoTypes: [...DEFAULT_LOTO_TYPES],
    customFields: []
  });
}

export async function resetDoorDefinitionsToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    doorDefinitions: [...DEFAULT_DOOR_DEFINITIONS]
  });
}

export function getAllLotoFormats(): LotoFormatProfile[] {
  return [...BUILT_IN_LOTO_FORMATS, ...cachedConfig.customFormats];
}

export function getLotoFormatById(formatId: string): LotoFormatProfile | undefined {
  return getAllLotoFormats().find((f) => f.id === formatId);
}

export function getFormatsForManufacturer(mfrIdRaw: string): LotoFormatProfile[] {
  const mfrId = normalizeManufacturerId(mfrIdRaw);
  const builtInDefault = getBuiltInDefaultFormatForManufacturer(mfrId);
  const matchingCustom = cachedConfig.customFormats.filter(
    (f) => f.manufacturers.length === 0 || (mfrId && f.manufacturers.includes(mfrId))
  );
  const list: LotoFormatProfile[] = [builtInDefault, ...matchingCustom];
  if (!list.some((f) => f.id === GENERIC_DEFAULT_LOTO_FORMAT.id)) {
    list.push(GENERIC_DEFAULT_LOTO_FORMAT);
  }
  return list;
}

export function getActiveFormatForManufacturer(mfrIdRaw: string): LotoFormatProfile {
  const mfrId = normalizeManufacturerId(mfrIdRaw);
  if (!mfrId) return GENERIC_DEFAULT_LOTO_FORMAT;
  const chosenId = cachedConfig.activeFormatsByMfr[mfrId];
  if (chosenId) {
    const found = getLotoFormatById(chosenId);
    if (found) return found;
  }
  return getBuiltInDefaultFormatForManufacturer(mfrId);
}

export function getActiveFormatForFleet(fleetRaw: string): LotoFormatProfile {
  const mfrId = getFleetManufacturerId(fleetRaw);
  if (!mfrId) return GENERIC_DEFAULT_LOTO_FORMAT;
  return getActiveFormatForManufacturer(mfrId);
}

export async function setActiveFormatForManufacturer(
  mfrIdRaw: string,
  formatId: string
): Promise<LotoConfigRecord> {
  const mfrId = normalizeManufacturerId(mfrIdRaw);
  if (!mfrId) return cachedConfig;
  const nextActive = { ...cachedConfig.activeFormatsByMfr };
  const builtIn = getBuiltInDefaultFormatForManufacturer(mfrId);
  if (!formatId || formatId === builtIn.id) {
    delete nextActive[mfrId];
  } else if (getLotoFormatById(formatId)) {
    nextActive[mfrId] = formatId;
  }
  return persistConfig({
    ...cachedConfig,
    activeFormatsByMfr: nextActive
  });
}

export async function saveCustomLotoFormat(
  draft: Partial<LotoFormatProfile> & { readonly name: string },
  options: { readonly setActiveForLinkedMfrs?: boolean } = {}
): Promise<LotoFormatProfile | null> {
  const clean = sanitizeCustomLotoFormat(draft);
  if (!clean) return null;

  const existingIdx = cachedConfig.customFormats.findIndex((f) => f.id === clean.id);
  const nextFormats =
    existingIdx !== -1
      ? cachedConfig.customFormats.map((f, i) => (i === existingIdx ? clean : f))
      : [...cachedConfig.customFormats, clean];

  const nextActive = { ...cachedConfig.activeFormatsByMfr };
  if (options.setActiveForLinkedMfrs) {
    for (const mfr of clean.manufacturers) {
      nextActive[mfr] = clean.id;
    }
  } else {
    // Remove active mapping from manufacturers that were unlinked during edit
    for (const [mfr, activeId] of Object.entries(nextActive)) {
      if (activeId === clean.id && !clean.manufacturers.includes(mfr)) {
        delete nextActive[mfr];
      }
    }
  }

  await persistConfig({
    ...cachedConfig,
    customFormats: nextFormats,
    activeFormatsByMfr: nextActive
  });
  return clean;
}

export async function renameCustomLotoFormat(
  formatId: string,
  nextNameRaw: string
): Promise<LotoFormatProfile | null> {
  const existing = cachedConfig.customFormats.find((f) => f.id === formatId);
  const nextName = nextNameRaw.trim().toUpperCase().slice(0, 44);
  if (!existing || !nextName) return null;
  return saveCustomLotoFormat({ ...existing, name: nextName, updatedAt: Date.now() });
}

export async function deleteCustomLotoFormat(formatId: string): Promise<void> {
  const nextFormats = cachedConfig.customFormats.filter((f) => f.id !== formatId);
  const nextActive: Record<string, string> = {};
  for (const [mfr, activeId] of Object.entries(cachedConfig.activeFormatsByMfr)) {
    if (activeId !== formatId) nextActive[mfr] = activeId;
  }
  await persistConfig({
    ...cachedConfig,
    customFormats: nextFormats,
    activeFormatsByMfr: nextActive
  });
}

export async function resetLotoFormatsToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    customFormats: [],
    activeFormatsByMfr: {}
  });
}

export function getAllHomeBoardFormats(): HomeBoardFormatProfile[] {
  return [...(cachedConfig.homeFormats ?? [])];
}

export function getHomeBoardFormatById(
  formatId: string
): HomeBoardFormatProfile | undefined {
  return (cachedConfig.homeFormats ?? []).find((f) => f.id === formatId);
}

export async function saveHomeBoardFormat(
  draft: Partial<HomeBoardFormatProfile> & { readonly name: string }
): Promise<HomeBoardFormatProfile | null> {
  const clean = sanitizeHomeBoardFormat(draft);
  if (!clean) return null;
  const current = cachedConfig.homeFormats ?? [];
  const existingIdx = current.findIndex((f) => f.id === clean.id);
  const nextHome =
    existingIdx !== -1
      ? current.map((f, i) => (i === existingIdx ? clean : f))
      : [...current, clean];
  await persistConfig({ ...cachedConfig, homeFormats: nextHome });
  return clean;
}

export async function renameHomeBoardFormat(
  formatId: string,
  nextNameRaw: string
): Promise<HomeBoardFormatProfile | null> {
  const existing = getHomeBoardFormatById(formatId);
  const nextName = nextNameRaw.trim().toUpperCase().slice(0, 44);
  if (!existing || !nextName) return null;
  return saveHomeBoardFormat({ ...existing, name: nextName, updatedAt: Date.now() });
}

export async function deleteHomeBoardFormat(formatId: string): Promise<void> {
  const nextHome = (cachedConfig.homeFormats ?? []).filter((f) => f.id !== formatId);
  await persistConfig({ ...cachedConfig, homeFormats: nextHome });
}

export async function resetAllLotoConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig(createDefaultLotoConfig());
}

export async function mergeImportedLotoConfig(
  incoming: Partial<LotoConfigRecord>
): Promise<LotoConfigRecord> {
  const mergedTypes = [...cachedConfig.lotoTypes];
  for (const t of incoming.lotoTypes ?? []) {
    if (!t?.id || !t?.label) continue;
    const cleanLabel = t.id === "cb" ? "C/B" : t.label.trim().toUpperCase().slice(0, 36);
    if (!mergedTypes.some((m) => m.id === t.id || m.label === cleanLabel)) {
      mergedTypes.push({
        id: t.id,
        label: cleanLabel,
        category: t.category === "cb" ? "cb" : "device",
        isBuiltIn: Boolean(t.isBuiltIn)
      });
    }
  }

  const mergedFields = [...cachedConfig.customFields];
  for (const f of incoming.customFields ?? []) {
    if (!f?.id || !f?.label) continue;
    const cleanLabel = f.label.trim().toUpperCase().slice(0, 28);
    if (!mergedFields.some((m) => m.id === f.id || m.label === cleanLabel)) {
      mergedFields.push({
        id: f.id,
        label: cleanLabel,
        placeholder: (f.placeholder ?? cleanLabel).trim().toUpperCase().slice(0, 40),
        appliesToTypes: Array.isArray(f.appliesToTypes) ? f.appliesToTypes : []
      });
    }
  }

  const mergedDoors = [...cachedConfig.doorDefinitions];
  for (const d of incoming.doorDefinitions ?? []) {
    if (!d?.id || !d?.label) continue;
    const cleanLabel = d.label.trim().toUpperCase().slice(0, 36);
    const exists = mergedDoors.some(
      (m) =>
        m.id === d.id ||
        (m.label === cleanLabel && m.allFleets === Boolean(d.allFleets))
    );
    if (!exists) {
      mergedDoors.push({
        id: d.id,
        label: cleanLabel,
        allFleets: Boolean(d.allFleets),
        fleets: Array.isArray(d.fleets) ? sortFleetCodes(d.fleets) : [],
        isBuiltIn: Boolean(d.isBuiltIn)
      });
    }
  }

  const formatMap = new Map<string, LotoFormatProfile>();
  for (const f of cachedConfig.customFormats) {
    formatMap.set(f.id, f);
  }
  for (const rawFmt of incoming.customFormats ?? []) {
    const cleanFmt = sanitizeCustomLotoFormat(rawFmt);
    if (cleanFmt) {
      formatMap.set(cleanFmt.id, cleanFmt);
    }
  }
  const mergedFormats = Array.from(formatMap.values());
  const mergedActiveMap = sanitizeActiveFormatsMap(
    {
      ...cachedConfig.activeFormatsByMfr,
      ...(incoming.activeFormatsByMfr ?? {})
    },
    mergedFormats
  );

  const homeMap = new Map<string, HomeBoardFormatProfile>();
  for (const f of cachedConfig.homeFormats ?? []) {
    homeMap.set(f.id, f);
  }
  for (const rawHome of incoming.homeFormats ?? []) {
    const cleanHome = sanitizeHomeBoardFormat(rawHome);
    if (cleanHome) {
      homeMap.set(cleanHome.id, cleanHome);
    }
  }

  return persistConfig({
    ...cachedConfig,
    displayComponentId:
      incoming.displayComponentId !== undefined
        ? Boolean(incoming.displayComponentId)
        : cachedConfig.displayComponentId,
    lotoTypes: mergedTypes,
    customFields: mergedFields,
    doorDefinitions: mergedDoors,
    customFormats: mergedFormats,
    activeFormatsByMfr: mergedActiveMap,
    homeFormats: Array.from(homeMap.values())
  });
}

export function getCowlAndDoorCardsForFleet(
  fleetRaw: string,
  extraSyncedDoors: readonly DoorCardDefinition[] = []
): ResolvedCowlDoorCard[] {
  const normFleet = normalizeFleetCode(fleetRaw);
  const spec = getFleetEngineSpec(normFleet);
  const cards: ResolvedCowlDoorCard[] = [];

  if (spec.cowlMode === "SINGLE_ENGINE_COWL") {
    if (spec.engineCount === 1) {
      cards.push({
        id: "eng_1_single",
        section: "ENGINES",
        groupLabel: "",
        title: "ENGINE COWLS",
        fullLabel: "ENGINE COWLS",
        engineIndex: 1,
        cowlRole: "single"
      });
    } else {
      for (let i = 0; i < spec.engineCount; i++) {
        const engNum = i + 1;
        const groupLabel = spec.engineLabels[i] ?? `#${engNum} ENG`;
        cards.push({
          id: `eng_${engNum}_single`,
          section: "ENGINES",
          groupLabel,
          title: "ENGINE COWLS",
          fullLabel: `#${engNum} ENG COWLS`,
          engineIndex: engNum,
          cowlRole: "single"
        });
      }
    }
  } else {
    // Turbofan pair: render all FAN COWLS row(s) + coupled FAN / CORE COWLS row(s)
    for (let i = 0; i < spec.engineCount; i++) {
      const engNum = i + 1;
      const groupLabel = spec.engineLabels[i] ?? `#${engNum} ENG`;
      cards.push({
        id: `eng_${engNum}_fan`,
        section: "ENGINES",
        groupLabel,
        title: "FAN COWLS",
        fullLabel: `#${engNum} ENG FAN COWLS`,
        engineIndex: engNum,
        cowlRole: "fan",
        coupledPeerId: `eng_${engNum}_core`
      });
    }
    for (let i = 0; i < spec.engineCount; i++) {
      const engNum = i + 1;
      const groupLabel = spec.engineLabels[i] ?? `#${engNum} ENG`;
      cards.push({
        id: `eng_${engNum}_core`,
        section: "ENGINES",
        groupLabel,
        title: "FAN / CORE COWLS",
        fullLabel: `#${engNum} ENG FAN/CORE COWLS`,
        engineIndex: engNum,
        cowlRole: "fan_core",
        coupledPeerId: `eng_${engNum}_fan`
      });
    }
  }

  const combinedDoors = new Map<string, DoorCardDefinition>();
  for (const door of cachedConfig.doorDefinitions) {
    if (door.allFleets || (normFleet && door.fleets.includes(normFleet))) {
      combinedDoors.set(door.id, door);
    }
  }
  for (const extra of extraSyncedDoors) {
    if (!combinedDoors.has(extra.id)) {
      if (extra.allFleets || !normFleet || extra.fleets.includes(normFleet)) {
        combinedDoors.set(extra.id, extra);
      }
    }
  }

  for (const door of combinedDoors.values()) {
    cards.push({
      id: door.id,
      section: "DOORS",
      groupLabel: "",
      title: door.label,
      fullLabel: door.label,
      doorDef: door
    });
  }

  return cards;
}
