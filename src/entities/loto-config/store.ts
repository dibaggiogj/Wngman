import {
  GENERIC_DEFAULT_LOTO_FORMAT,
  getBuiltInDefaultFormatForManufacturer,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import { IDB_STORES } from "@shared/config/constants";
import {
  DEFAULT_DOOR_DEFINITIONS,
  getFleetEngineSpec,
  getFleetManufacturerId,
  normalizeFleetCode,
  sortFleetCodes,
  type DoorCardDefinition
} from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { idbGet, idbPut } from "@shared/storage/idb";

export type LotoCategory = "cb" | "device";
export type CbDisplayFormatMode = "oem" | "generic";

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
  readonly cbDisplayFormat: CbDisplayFormatMode;
  readonly lotoTypes: readonly LotoActionTypeDef[];
  readonly customFields: readonly LotoCustomFieldDef[];
  readonly doorDefinitions: readonly DoorCardDefinition[];
  readonly updatedAt: number;
}

export interface ResolvedCowlDoorCard {
  readonly id: string;
  readonly section: "ENGINES" | "DOORS" | "UNLISTED";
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
  { id: "pin", label: "PIN", category: "device", isBuiltIn: true },
  { id: "switch", label: "SWITCH", category: "device", isBuiltIn: true },
  { id: "valve", label: "VALVE", category: "device", isBuiltIn: true },
  { id: "collar", label: "TAG", category: "device", isBuiltIn: true }
];

const BUILT_IN_TYPE_BY_ID: ReadonlyMap<string, LotoActionTypeDef> = new Map(
  DEFAULT_LOTO_TYPES.map((t) => [t.id, t])
);

const LEGACY_DEFAULT_CUSTOM_FIELD_LABELS = new Set<string>([
  "GRID / ROW-COL",
  "TAG / LOCK #"
]);

const LEGACY_BUILTIN_DOOR_IDS = new Set<string>([
  "door_737_fwd_ee",
  "door_737_main_ee"
]);

function sanitizeCbDisplayFormat(raw: unknown): CbDisplayFormatMode {
  return raw === "generic" ? "generic" : "oem";
}

function migrateStoredLotoTypes(
  raw: readonly LotoActionTypeDef[] | undefined
): LotoActionTypeDef[] {
  const migratedBuiltIns: LotoActionTypeDef[] = DEFAULT_LOTO_TYPES.map((def) => ({
    ...def
  }));
  if (!Array.isArray(raw) || raw.length === 0) {
    return migratedBuiltIns;
  }

  const customTypes: LotoActionTypeDef[] = [];
  for (const item of raw) {
    if (!item?.id || BUILT_IN_TYPE_BY_ID.has(item.id) || item.isBuiltIn) {
      continue;
    }
    const cleanLabel = item.label.trim().toUpperCase().slice(0, 36);
    if (!cleanLabel) continue;
    if (customTypes.some((c) => c.id === item.id || c.label === cleanLabel)) {
      continue;
    }
    customTypes.push({
      id: item.id,
      label: cleanLabel,
      category: item.category === "cb" ? "cb" : "device",
      isBuiltIn: false
    });
  }

  return [...migratedBuiltIns, ...customTypes];
}

function migrateStoredCustomFields(
  raw: readonly LotoCustomFieldDef[] | undefined
): LotoCustomFieldDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: LotoCustomFieldDef[] = [];
  for (const f of raw) {
    if (!f?.id || !f?.label) continue;
    const cleanLabel = f.label.trim().toUpperCase().slice(0, 28);
    if (!cleanLabel || LEGACY_DEFAULT_CUSTOM_FIELD_LABELS.has(cleanLabel)) {
      continue;
    }
    out.push({
      id: f.id,
      label: cleanLabel,
      placeholder: (f.placeholder ?? cleanLabel).trim().toUpperCase().slice(0, 40),
      appliesToTypes: Array.isArray(f.appliesToTypes) ? f.appliesToTypes : []
    });
  }
  return out;
}

function migrateStoredDoors(
  raw: readonly DoorCardDefinition[] | undefined
): DoorCardDefinition[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: DoorCardDefinition[] = [];
  for (const d of raw) {
    if (!d?.id || !d?.label) continue;
    if (d.isBuiltIn || LEGACY_BUILTIN_DOOR_IDS.has(d.id)) {
      continue;
    }
    const cleanLabel = d.label.trim().toUpperCase().slice(0, 36);
    if (!cleanLabel) continue;
    out.push({
      id: d.id,
      label: cleanLabel,
      allFleets: Boolean(d.allFleets),
      fleets: Array.isArray(d.fleets) ? sortFleetCodes(d.fleets) : [],
      isBuiltIn: false
    });
  }
  return out;
}

function createDefaultLotoConfig(): LotoConfigRecord {
  return {
    id: "singleton",
    cbDisplayFormat: "oem",
    lotoTypes: [...DEFAULT_LOTO_TYPES],
    customFields: [],
    doorDefinitions: [...DEFAULT_DOOR_DEFINITIONS],
    updatedAt: Date.now()
  };
}

let cachedConfig: LotoConfigRecord = createDefaultLotoConfig();

export function getLotoConfig(): LotoConfigRecord {
  return cachedConfig;
}

export async function initLotoConfigStore(): Promise<LotoConfigRecord> {
  const stored = await idbGet<Partial<LotoConfigRecord>>(
    IDB_STORES.LOTO_CONFIG,
    "singleton"
  );
  if (stored) {
    const migratedTypes = migrateStoredLotoTypes(stored.lotoTypes);
    const migratedFields = migrateStoredCustomFields(stored.customFields);
    const migratedDoors = migrateStoredDoors(stored.doorDefinitions);
    const cbFmt = sanitizeCbDisplayFormat(stored.cbDisplayFormat);

    const needsMigrationSave =
      stored.cbDisplayFormat !== cbFmt ||
      JSON.stringify(stored.lotoTypes ?? []) !== JSON.stringify(migratedTypes) ||
      JSON.stringify(stored.customFields ?? []) !== JSON.stringify(migratedFields) ||
      JSON.stringify(stored.doorDefinitions ?? []) !== JSON.stringify(migratedDoors);

    cachedConfig = {
      id: "singleton",
      cbDisplayFormat: cbFmt,
      lotoTypes: migratedTypes,
      customFields: migratedFields,
      doorDefinitions: migratedDoors,
      updatedAt: stored.updatedAt || Date.now()
    };

    if (needsMigrationSave) {
      await idbPut(IDB_STORES.LOTO_CONFIG, cachedConfig);
    }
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
  return found ?? BUILT_IN_TYPE_BY_ID.get(typeId) ?? DEFAULT_LOTO_TYPES[0]!;
}

export function getCustomFieldsForLotoType(typeId: string): LotoCustomFieldDef[] {
  return cachedConfig.customFields.filter(
    (f) => f.appliesToTypes.length === 0 || f.appliesToTypes.includes(typeId)
  );
}

export async function setCbDisplayFormat(
  mode: CbDisplayFormatMode
): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    cbDisplayFormat: sanitizeCbDisplayFormat(mode)
  });
}

export function getActiveFormatForFleet(fleetRaw: string): LotoFormatProfile {
  if (cachedConfig.cbDisplayFormat === "generic") {
    return GENERIC_DEFAULT_LOTO_FORMAT;
  }
  const mfrId = getFleetManufacturerId(fleetRaw);
  if (!mfrId) return GENERIC_DEFAULT_LOTO_FORMAT;
  return getBuiltInDefaultFormatForManufacturer(mfrId);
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

export async function resetLotoItemsConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    cbDisplayFormat: "oem",
    lotoTypes: [...DEFAULT_LOTO_TYPES],
    customFields: []
  });
}

export async function resetAllLotoConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig(createDefaultLotoConfig());
}

export function planMergedLotoConfig(
  baseConfig: LotoConfigRecord,
  incoming: Partial<LotoConfigRecord>,
  nowMs = Date.now()
): LotoConfigRecord {
  const mergedTypes = migrateStoredLotoTypes([
    ...baseConfig.lotoTypes,
    ...(incoming.lotoTypes ?? [])
  ]);

  const mergedFields = [...baseConfig.customFields];
  for (const f of incoming.customFields ?? []) {
    if (mergedFields.length >= 32) break;
    if (!f || typeof f.id !== "string" || typeof f.label !== "string") continue;
    const cleanId = f.id.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
    const cleanLabel = f.label.trim().toUpperCase().slice(0, 28);
    if (!cleanId || !cleanLabel || LEGACY_DEFAULT_CUSTOM_FIELD_LABELS.has(cleanLabel)) {
      continue;
    }
    if (!mergedFields.some((m) => m.id === cleanId || m.label === cleanLabel)) {
      mergedFields.push({
        id: cleanId,
        label: cleanLabel,
        placeholder: String(f.placeholder ?? cleanLabel)
          .trim()
          .toUpperCase()
          .slice(0, 40),
        appliesToTypes: Array.isArray(f.appliesToTypes)
          ? f.appliesToTypes
              .filter((t): t is string => typeof t === "string")
              .map((t) => t.trim().slice(0, 48))
              .filter(Boolean)
              .slice(0, 32)
          : []
      });
    }
  }

  const mergedDoors = [...baseConfig.doorDefinitions];
  for (const d of incoming.doorDefinitions ?? []) {
    if (mergedDoors.length >= 64) break;
    if (!d || typeof d.id !== "string" || typeof d.label !== "string") continue;
    const cleanId = d.id.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
    if (!cleanId || d.isBuiltIn || LEGACY_BUILTIN_DOOR_IDS.has(cleanId)) continue;
    const cleanLabel = d.label.trim().toUpperCase().slice(0, 36);
    if (!cleanLabel) continue;
    const allFleets = Boolean(d.allFleets);
    const fleets = Array.isArray(d.fleets)
      ? sortFleetCodes(d.fleets.filter((fl): fl is string => typeof fl === "string"))
      : [];
    if (!allFleets && fleets.length === 0) continue;
    const exists = mergedDoors.some(
      (m) =>
        m.id === cleanId ||
        (m.label === cleanLabel && m.allFleets === allFleets)
    );
    if (!exists) {
      mergedDoors.push({
        id: cleanId,
        label: cleanLabel,
        allFleets,
        fleets: allFleets ? [] : fleets,
        isBuiltIn: false
      });
    }
  }

  return {
    id: "singleton",
    cbDisplayFormat:
      incoming.cbDisplayFormat !== undefined
        ? sanitizeCbDisplayFormat(incoming.cbDisplayFormat)
        : baseConfig.cbDisplayFormat,
    lotoTypes: mergedTypes,
    customFields: mergedFields,
    doorDefinitions: mergedDoors,
    updatedAt: nowMs
  };
}

export async function mergeImportedLotoConfig(
  incoming: Partial<LotoConfigRecord>
): Promise<LotoConfigRecord> {
  return persistConfig(planMergedLotoConfig(cachedConfig, incoming, Date.now()));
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
