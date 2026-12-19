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
import { makeId, sanitizeOptionalPackId } from "@shared/lib/format";
import {
  assertNotCompanyPackOwned,
  CompanyPackLockError,
  hasCompanyPackOwnership
} from "@shared/lib/pack-ownership";
import { idbGet, idbPut } from "@shared/storage/idb";

export type LotoCategory = "cb" | "device";
export type CbDisplayFormatMode = "oem" | "generic";

export interface LotoActionTypeDef {
  readonly id: string;
  readonly label: string;
  readonly category: LotoCategory;
  readonly isBuiltIn?: boolean;
  readonly packId?: string;
}

export interface LotoCustomFieldDef {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly appliesToTypes: readonly string[];
  readonly packId?: string;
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

const LEGACY_DEFAULT_CUSTOM_FIELD_LABELS = new Set<string>(["GRID / ROW-COL", "TAG / LOCK #"]);

const LEGACY_BUILTIN_DOOR_IDS = new Set<string>(["door_737_fwd_ee", "door_737_main_ee"]);

function sanitizeCbDisplayFormat(raw: unknown): CbDisplayFormatMode {
  return raw === "generic" ? "generic" : "oem";
}

function cleanLotoId(raw: unknown): string {
  return typeof raw === "string"
    ? raw
        .trim()
        .replace(/[^A-Za-z0-9_-]/g, "")
        .slice(0, 48)
    : "";
}

const cleanLotoLbl = (raw: string, max: number): string => raw.trim().toUpperCase().slice(0, max);

function migrateStoredLotoTypes(
  raw: readonly LotoActionTypeDef[] | undefined
): LotoActionTypeDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_LOTO_TYPES];
  const customTypes: LotoActionTypeDef[] = [];
  for (const item of raw) {
    const cleanId = cleanLotoId(item?.id);
    const cleanLabel = cleanLotoLbl(String(item?.label ?? ""), 36);
    if (
      !cleanId ||
      !cleanLabel ||
      BUILT_IN_TYPE_BY_ID.has(cleanId) ||
      item?.isBuiltIn ||
      customTypes.some((c) => c.id === cleanId || c.label === cleanLabel)
    ) {
      continue;
    }
    const packId = sanitizeOptionalPackId(item.packId);
    customTypes.push({
      id: cleanId,
      label: cleanLabel,
      category: item.category === "cb" ? "cb" : "device",
      isBuiltIn: false,
      ...(packId ? { packId } : {})
    });
  }
  return [...DEFAULT_LOTO_TYPES, ...customTypes];
}

function migrateStoredCustomFields(
  raw: readonly LotoCustomFieldDef[] | undefined
): LotoCustomFieldDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: LotoCustomFieldDef[] = [];
  for (const f of raw) {
    if (out.length >= 32) break;
    const cleanId = cleanLotoId(f?.id);
    const cleanLabel = typeof f?.label === "string" ? cleanLotoLbl(f.label, 28) : "";
    if (
      !cleanId ||
      !cleanLabel ||
      LEGACY_DEFAULT_CUSTOM_FIELD_LABELS.has(cleanLabel) ||
      out.some((m) => m.id === cleanId || m.label === cleanLabel)
    ) {
      continue;
    }
    const packId = sanitizeOptionalPackId(f.packId);
    out.push({
      id: cleanId,
      label: cleanLabel,
      placeholder: cleanLotoLbl(String(f.placeholder ?? cleanLabel), 40),
      appliesToTypes: Array.isArray(f.appliesToTypes)
        ? f.appliesToTypes
            .filter((t: unknown): t is string => typeof t === "string")
            .map((t: string) => t.trim().slice(0, 48))
            .filter(Boolean)
            .slice(0, 32)
        : [],
      ...(packId ? { packId } : {})
    });
  }
  return out;
}

function migrateStoredDoors(raw: readonly DoorCardDefinition[] | undefined): DoorCardDefinition[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: DoorCardDefinition[] = [];
  for (const d of raw) {
    if (out.length >= 64) break;
    const cleanId = cleanLotoId(d?.id);
    const cleanLabel = typeof d?.label === "string" ? cleanLotoLbl(d.label, 36) : "";
    if (!cleanId || !cleanLabel || d?.isBuiltIn || LEGACY_BUILTIN_DOOR_IDS.has(cleanId)) continue;
    const allFleets = Boolean(d.allFleets);
    const fleets = Array.isArray(d.fleets)
      ? sortFleetCodes(d.fleets.filter((fl: unknown): fl is string => typeof fl === "string"))
      : [];
    if (
      (!allFleets && fleets.length === 0) ||
      out.some((m) => m.id === cleanId || (m.label === cleanLabel && m.allFleets === allFleets))
    ) {
      continue;
    }
    const packId = sanitizeOptionalPackId(d.packId);
    out.push({
      id: cleanId,
      label: cleanLabel,
      allFleets,
      fleets: allFleets ? [] : fleets,
      isBuiltIn: false,
      ...(packId ? { packId } : {})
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
  const stored = await idbGet<Partial<LotoConfigRecord>>(IDB_STORES.LOTO_CONFIG, "singleton");
  if (!stored) {
    cachedConfig = createDefaultLotoConfig();
    await idbPut(IDB_STORES.LOTO_CONFIG, cachedConfig);
    return cachedConfig;
  }
  const lotoTypes = migrateStoredLotoTypes(stored.lotoTypes);
  const customFields = migrateStoredCustomFields(stored.customFields);
  const doorDefinitions = migrateStoredDoors(stored.doorDefinitions);
  const cbDisplayFormat = sanitizeCbDisplayFormat(stored.cbDisplayFormat);
  cachedConfig = {
    id: "singleton",
    cbDisplayFormat,
    lotoTypes,
    customFields,
    doorDefinitions,
    updatedAt: stored.updatedAt || Date.now()
  };
  if (
    stored.cbDisplayFormat !== cbDisplayFormat ||
    JSON.stringify([
      stored.lotoTypes ?? [],
      stored.customFields ?? [],
      stored.doorDefinitions ?? []
    ]) !== JSON.stringify([lotoTypes, customFields, doorDefinitions])
  ) {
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
  if (found) return found;
  const builtIn = BUILT_IN_TYPE_BY_ID.get(typeId);
  if (builtIn) return builtIn;
  if (!typeId || typeId === "cb") return DEFAULT_LOTO_TYPES[0]!;
  return {
    id: typeId,
    label: "CUSTOM LOTO",
    category: "device",
    isBuiltIn: false
  };
}

export function getCustomFieldsForLotoType(typeId: string): LotoCustomFieldDef[] {
  return cachedConfig.customFields.filter(
    (f) => f.appliesToTypes.length === 0 || f.appliesToTypes.includes(typeId)
  );
}

export async function setCbDisplayFormat(mode: CbDisplayFormatMode): Promise<LotoConfigRecord> {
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
  const label = cleanLotoLbl(labelRaw, 36);
  if (!label) return null;
  const dup = cachedConfig.lotoTypes.find((t) => t.label === label);
  if (dup) {
    assertNotCompanyPackOwned(dup, "LOTO ACTION TYPE");
    return dup;
  }
  const created: LotoActionTypeDef = { id: makeId("ltype"), label, category, isBuiltIn: false };
  await persistConfig({ ...cachedConfig, lotoTypes: [...cachedConfig.lotoTypes, created] });
  return created;
}

export async function removeLotoType(typeId: string): Promise<void> {
  const target = cachedConfig.lotoTypes.find((t) => t.id === typeId);
  if (!target || target.isBuiltIn) return;
  assertNotCompanyPackOwned(target, "LOTO ACTION TYPE");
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
  const label = cleanLotoLbl(input.label, 28);
  if (!label) return null;
  assertNotCompanyPackOwned(
    cachedConfig.customFields.find((f) => f.label === label),
    "LOTO FIELD"
  );
  const created: LotoCustomFieldDef = {
    id: makeId("lfield"),
    label,
    placeholder: cleanLotoLbl(input.placeholder ?? label, 40),
    appliesToTypes: input.appliesToTypes ? [...input.appliesToTypes] : []
  };
  await persistConfig({ ...cachedConfig, customFields: [...cachedConfig.customFields, created] });
  return created;
}

export async function removeLotoCustomField(fieldId: string): Promise<void> {
  assertNotCompanyPackOwned(
    cachedConfig.customFields.find((f) => f.id === fieldId),
    "LOTO FIELD"
  );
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
  const label = cleanLotoLbl(input.label, 36);
  const normalizedFleets = sortFleetCodes(input.fleets);
  if (!label || (!input.allFleets && normalizedFleets.length === 0)) return null;
  assertNotCompanyPackOwned(
    cachedConfig.doorDefinitions.find((d) => d.label === label),
    "DOOR CARD"
  );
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
  assertNotCompanyPackOwned(
    cachedConfig.doorDefinitions.find((d) => d.id === doorId),
    "DOOR CARD"
  );
  await persistConfig({
    ...cachedConfig,
    doorDefinitions: cachedConfig.doorDefinitions.filter((d) => d.id !== doorId)
  });
}

function buildResetItemsFields(): Pick<
  LotoConfigRecord,
  "cbDisplayFormat" | "lotoTypes" | "customFields"
> {
  return {
    cbDisplayFormat: "oem",
    lotoTypes: [
      ...DEFAULT_LOTO_TYPES,
      ...cachedConfig.lotoTypes.filter((t) => !t.isBuiltIn && hasCompanyPackOwnership(t))
    ],
    customFields: cachedConfig.customFields.filter(hasCompanyPackOwnership)
  };
}

export async function resetLotoItemsConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({ ...cachedConfig, ...buildResetItemsFields() });
}

export async function resetAllLotoConfigToDefault(): Promise<LotoConfigRecord> {
  return persistConfig({
    ...cachedConfig,
    ...buildResetItemsFields(),
    doorDefinitions: [
      ...DEFAULT_DOOR_DEFINITIONS,
      ...cachedConfig.doorDefinitions.filter((d) => !d.isBuiltIn && hasCompanyPackOwnership(d))
    ]
  });
}

export function planMergedLotoConfig(
  baseConfig: LotoConfigRecord,
  incoming: Partial<LotoConfigRecord>,
  nowMs = Date.now()
): LotoConfigRecord {
  return {
    id: "singleton",
    cbDisplayFormat:
      incoming.cbDisplayFormat !== undefined
        ? sanitizeCbDisplayFormat(incoming.cbDisplayFormat)
        : baseConfig.cbDisplayFormat,
    lotoTypes: migrateStoredLotoTypes([...baseConfig.lotoTypes, ...(incoming.lotoTypes ?? [])]),
    customFields: migrateStoredCustomFields([
      ...baseConfig.customFields,
      ...(incoming.customFields ?? [])
    ]),
    doorDefinitions: [
      ...baseConfig.doorDefinitions.filter((d) => Boolean(d.isBuiltIn)),
      ...migrateStoredDoors([...baseConfig.doorDefinitions, ...(incoming.doorDefinitions ?? [])])
    ],
    updatedAt: nowMs
  };
}

export function findCollidingCompanyLotoLabels(incoming: Partial<LotoConfigRecord>): string[] {
  const hits = new Set<string>();
  const check = (
    incList:
      | readonly {
          readonly id: string;
          readonly label: string;
          readonly isBuiltIn?: boolean;
          readonly packId?: unknown;
        }[]
      | undefined,
    exList: readonly { readonly id: string; readonly label: string; readonly packId?: unknown }[],
    maxLen: number
  ): void => {
    for (const item of incList ?? []) {
      if (!item || item.isBuiltIn || hasCompanyPackOwnership(item)) continue;
      const clean = String(item.label ?? "")
        .trim()
        .toUpperCase()
        .slice(0, maxLen);
      const match = exList.find(
        (ex) =>
          hasCompanyPackOwnership(ex) &&
          (ex.id === item.id || (Boolean(clean) && ex.label === clean))
      );
      if (match) hits.add(match.label);
    }
  };
  check(incoming.lotoTypes, cachedConfig.lotoTypes, 36);
  check(incoming.customFields, cachedConfig.customFields, 28);
  check(incoming.doorDefinitions, cachedConfig.doorDefinitions, 36);
  return Array.from(hits);
}

export async function applyPlannedLotoConfig(next: LotoConfigRecord): Promise<LotoConfigRecord> {
  return persistConfig(next);
}

export async function mergeImportedLotoConfig(
  incoming: Partial<LotoConfigRecord>
): Promise<LotoConfigRecord> {
  if (findCollidingCompanyLotoLabels(incoming).length > 0) {
    throw new CompanyPackLockError("COMPANY PACK LOTO ITEM IS READ-ONLY");
  }
  return persistConfig(planMergedLotoConfig(cachedConfig, incoming, Date.now()));
}

export function getCowlAndDoorCardsForFleet(
  fleetRaw: string,
  extraSyncedDoors: readonly DoorCardDefinition[] = []
): ResolvedCowlDoorCard[] {
  const normFleet = normalizeFleetCode(fleetRaw);
  const spec = getFleetEngineSpec(normFleet);
  const cards: ResolvedCowlDoorCard[] = [];

  const pushEng = (
    id: string,
    groupLabel: string,
    title: string,
    fullLabel: string,
    engineIndex: number,
    cowlRole: "fan" | "fan_core" | "single",
    coupledPeerId?: string
  ): void => {
    cards.push({
      id,
      section: "ENGINES",
      groupLabel,
      title,
      fullLabel,
      engineIndex,
      cowlRole,
      ...(coupledPeerId ? { coupledPeerId } : {})
    });
  };

  if (spec.cowlMode === "SINGLE_ENGINE_COWL") {
    if (spec.engineCount === 1) {
      pushEng("eng_1_single", "", "ENGINE COWLS", "ENGINE COWLS", 1, "single");
    } else {
      for (let i = 0; i < spec.engineCount; i++) {
        const n = i + 1;
        pushEng(
          `eng_${n}_single`,
          spec.engineLabels[i] ?? `#${n} ENG`,
          "ENGINE COWLS",
          `#${n} ENG COWLS`,
          n,
          "single"
        );
      }
    }
  } else {
    for (const [role, peer, title, suffix] of [
      ["fan", "core", "FAN COWLS", "FAN COWLS"],
      ["fan_core", "fan", "FAN / CORE COWLS", "FAN/CORE COWLS"]
    ] as const) {
      for (let i = 0; i < spec.engineCount; i++) {
        const n = i + 1;
        pushEng(
          `eng_${n}_${role === "fan" ? "fan" : "core"}`,
          spec.engineLabels[i] ?? `#${n} ENG`,
          title,
          `#${n} ENG ${suffix}`,
          n,
          role,
          `eng_${n}_${peer}`
        );
      }
    }
  }

  const seenDoors = new Set<string>();
  for (const door of [...cachedConfig.doorDefinitions, ...extraSyncedDoors]) {
    if (
      !seenDoors.has(door.id) &&
      (door.allFleets || !normFleet || door.fleets.includes(normFleet)) &&
      (normFleet || door.allFleets || extraSyncedDoors.includes(door))
    ) {
      seenDoors.add(door.id);
      cards.push({
        id: door.id,
        section: "DOORS",
        groupLabel: "",
        title: door.label,
        fullLabel: door.label,
        doorDef: door
      });
    }
  }

  return cards;
}
