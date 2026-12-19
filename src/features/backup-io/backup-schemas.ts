import { z } from "zod";
import {
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS
} from "@entities/docs/phone-links";
import type {
  CertificationCardPortable,
  FavoriteLobbyRecord,
  MyFleetsSelection,
  ProfileCardId,
  ProfilePreferences,
  TempUnit,
  ThemeMode,
  WindUnit,
  WorkHistoryEntry
} from "@entities/profile/store";
import {
  QUICK_PING_COLORS,
  QUICK_PING_MAX_CHARS,
  MAX_QUICK_PINGS
} from "@entities/profile/quick-pings";
import { MAX_WEATHER_ALERTS } from "@entities/weather-alerts/schema";
import { sanitizeCarrierFilterCodes } from "@shared/config/carriers";
import { LIMITS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { normalizeStation3 } from "@shared/lib/format";

export const FULL_BACKUP_SCHEMAS = ["downlock_full_backup_zip_v1"] as const;

export const LIBRARY_ZIP_SCHEMAS = ["downlock_library_zip_v2"] as const;

export const WORKSPACE_JSON_SCHEMAS = ["downlock_workspace_v2"] as const;

const FORBIDDEN_PROFILE_KEYS = new Set<string>([
  "key",
  "deviceId",
  "crewToken",
  "crewGroupId",
  "crewSharePayload",
  "crewGraceExpiresAt",
  "lastDeviceCheckinAt"
]);

const VALID_CARD_IDS = new Set<ProfileCardId>([
  "identity",
  "certifications",
  "fleets",
  "display",
  "permissions",
  "workspace",
  "history"
]);

export type SafeProfilePreferencePatch = Partial<
  Pick<
    ProfilePreferences,
    | "lastName"
    | "firstInitial"
    | "station"
    | "myFleets"
    | "carrierFilter"
    | "runTaxiExp"
    | "photoStampEnabled"
    | "theme"
    | "railIconsOnly"
    | "uiScale"
    | "tempUnit"
    | "windUnit"
    | "lockedCards"
  >
>;

const sMax = (n: number) => z.string().max(n);
const sReq = (n: number) => z.string().min(1).max(n);
const sDef = (n: number, d = "") => sMax(n).optional().default(d);
const bDef = (d = false) => z.boolean().optional().default(d);
const nPos = (m: number) => z.number().finite().positive().max(m);
const nFin = () => z.number().finite().optional();
const oArr = <T extends z.ZodTypeAny>(s: T, cap: number) => z.array(s).max(cap).optional();
const dArr = <T extends z.ZodTypeAny>(s: T, cap: number) =>
  z.array(s).max(cap).optional().default([]);

export const PortableCertCardSchema = z.object({
  id: sReq(64),
  label: sReq(64),
  expDate: sDef(16),
  isBuiltIn: bDef(false)
});

export const LocalDocFolderSchema = z.object({
  id: sReq(80),
  name: sReq(80),
  parentId: sMax(80).nullable().optional().default(null),
  packId: sMax(64).optional(),
  packItemId: sMax(96).optional(),
  createdAt: nFin(),
  updatedAt: nFin()
});

export const EtopsScopeSchema = z
  .object({ etops: z.boolean(), nonEtops: z.boolean() })
  .strict()
  .refine((s) => s.etops || s.nonEtops, {
    message: "ETOPS SCOPE MUST INCLUDE ETOPS, NON-ETOPS, OR BOTH"
  });

export type EtopsScope = z.infer<typeof EtopsScopeSchema>;

export const EtopsSignificantOverrideSchema = z.enum(["auto", "on", "off"]);
export type EtopsSignificantOverride = z.infer<typeof EtopsSignificantOverrideSchema>;

export const LocalDocMetaSchema = z.object({
  id: sReq(80),
  kind: z.enum(["pdf", "image", "card"]),
  title: sReq(140),
  ataChapter: sDef(64, "GENERAL"),
  isGeneral: bDef(true),
  effectivity: dArr(sMax(32), 128),
  etopsScope: EtopsScopeSchema.optional(),
  folderId: sMax(80).nullable().optional().default(null),
  pinned: bDef(false),
  lastPage: z.number().int().min(1).max(10_000).optional(),
  packId: sMax(64).optional(),
  packItemId: sMax(96).optional(),
  notes: sDef(4_000),
  cardBody: sDef(40_000),
  fileName: sDef(180),
  mimeType: sDef(80),
  fileSize: z.number().nonnegative().max(LIMITS.MAX_DOC_BYTES).optional().default(0),
  sha256: sDef(128),
  opfsPath: sDef(200),
  createdAt: nFin(),
  updatedAt: nFin()
});

export const ZipManifestDocEntrySchema = z.object({
  meta: LocalDocMetaSchema,
  zipEntryPath: sMax(220).default("")
});

export const ZipWalletPhotoEntrySchema = z.object({
  cardId: sReq(64),
  side: z.enum(["front", "back"]),
  mimeType: sMax(64).default("image/webp"),
  zipEntryPath: sReq(220)
});

export const TaskLotoStepSchema = z.object({
  id: sMax(80).optional(),
  type: sMax(40).default("cb"),
  location: sMax(64).default(""),
  description: sMax(160).default(""),
  panel: sMax(32).optional(),
  gridRow: sMax(16).optional(),
  gridCol: sMax(16).optional(),
  gridLoc: sMax(24).optional(),
  custom: z.record(sMax(48), sMax(80)).optional().default({})
});

export const TaskTemplateSchema = z.object({
  id: sMax(80).optional(),
  title: sReq(120),
  ataChapter: sDef(64, "GENERAL"),
  allFleets: z.boolean().optional(),
  effectivity: dArr(sMax(32), 128),
  etopsScope: EtopsScopeSchema.optional(),
  etopsSignificantOverride: EtopsSignificantOverrideSchema.optional(),
  lotoSteps: dArr(TaskLotoStepSchema, 120),
  cowlSteps: dArr(z.object({ id: sMax(80).optional(), cardId: sReq(80), label: sReq(80) }), 64),
  noteSteps: dArr(z.object({ id: sMax(80).optional(), text: sReq(600) }), 120),
  packId: sMax(64).optional(),
  packItemId: sMax(96).optional(),
  packBaselineFingerprint: sMax(65_536).optional(),
  updatedAt: nFin()
});

const lotoItemBase = { id: sReq(64), label: sReq(64), packId: sMax(64).optional() };

export const LotoConfigSchema = z.object({
  id: sMax(32).optional(),
  cbDisplayFormat: z.enum(["oem", "generic"]).optional(),
  lotoTypes: oArr(
    z.object({
      ...lotoItemBase,
      category: z.enum(["cb", "device"]),
      isBuiltIn: z.boolean().optional()
    }),
    64
  ),
  customFields: oArr(
    z.object({ ...lotoItemBase, placeholder: sDef(80), appliesToTypes: dArr(sMax(64), 64) }),
    32
  ),
  doorDefinitions: oArr(
    z.object({
      ...lotoItemBase,
      allFleets: bDef(false),
      fleets: dArr(sMax(32), 128),
      isBuiltIn: z.boolean().optional()
    }),
    64
  ),
  updatedAt: nFin()
});

const KnownTailSchema = z.object({
  tail: z.string().min(2).max(16),
  etops: bDef(false),
  fleetOverride: sDef(32),
  updatedAt: z.number().finite().optional().default(0)
});

const HomeNoteSchema = z.object({
  id: sReq(80),
  text: sReq(600),
  done: bDef(false),
  by: sDef(40, "MECH"),
  doneBy: sDef(40),
  createdAt: z.number().finite().optional().default(0),
  updatedAt: nFin(),
  doneAt: z.number().finite().optional().default(0),
  updatedBy: sMax(40).optional(),
  openedBy: sMax(40).optional()
});

const ToolLayoutSchema = z.object({
  barIds: dArr(sMax(32), 32),
  bagIds: dArr(sMax(32), 32),
  hiddenIds: dArr(sMax(32), 32)
});

export const QuickPingChipSchema = z.object({
  id: sReq(48),
  label: sReq(QUICK_PING_MAX_CHARS),
  color: z.enum(QUICK_PING_COLORS)
});

const FavoriteLobbySchema = z.object({
  roomId: z.string().min(3).max(120),
  station: z.string().min(3).max(8),
  lobbyName: sReq(40),
  starred: bDef(true),
  lastReadTs: z.number().finite().optional().default(0),
  updatedAt: z.number().finite().optional().default(0)
});

const WorkHistorySchema = z.object({
  id: sReq(80),
  tail: z.string().min(2).max(16),
  station: z.string().min(3).max(8),
  dateKey: z.string().min(4).max(16),
  closedAt: z.number().finite()
});

const BoundedCustomCalcsSchema = z
  .array(z.record(sMax(48), z.unknown()))
  .max(32)
  .refine((val) => JSON.stringify(val).length <= 65_536, {
    message: "CUSTOM CALCULATORS EXCEED 64 KB SAFETY CAP"
  });
const presetBase = { id: sReq(48), name: sReq(32) };
const lenUnitEnum = z.enum(["IN", "MM"]);
const tqUnitEnum = z.enum(["IN-LBS", "FT-LBS", "N·M"]);
const mixUnitEnum = z.enum(["G", "OZ", "LBS", "KG"]);

const presetArr = <T extends z.ZodRawShape>(shape: T) =>
  oArr(z.object({ ...presetBase, ...shape }).strict(), 24);

export const ToolPresetsBackupSchema = z
  .object({
    interpolator: presetArr({
      xLabel: sMax(16).optional(),
      yLabel: sMax(16).optional(),
      x1: nFin(),
      y1: nFin(),
      x2: nFin(),
      y2: nFin()
    }),
    torque: presetArr({
      lengthL: nPos(10_000),
      lengthUnit: lenUnitEnum,
      torqueUnit: tqUnitEnum.optional()
    }),
    mixRatio: presetArr({
      ratioA: nPos(100_000),
      ratioB: nPos(100_000),
      unit: mixUnitEnum.optional()
    }),
    electrical: presetArr({ voltage: nPos(1_000_000), ac: z.boolean().optional() }),
    torqueLast: z
      .object({
        activePresetId: sMax(48).optional(),
        lengthL: sMax(16).optional(),
        lengthUnit: lenUnitEnum,
        torqueUnit: tqUnitEnum,
        mode: z.enum(["set_wrench", "check_applied"]).optional()
      })
      .strict()
      .optional(),
    mixLast: z
      .object({
        activePresetId: sMax(48).optional(),
        ratioA: sMax(16),
        ratioB: sMax(16),
        unit: mixUnitEnum,
        mode: z.enum(["target_total", "given_part_a"]).optional()
      })
      .strict()
      .optional()
  })
  .strict();

const dirBackupMetaShape = {
  id: sReq(80).optional(),
  description: sDef(MAX_QUICK_ITEM_DESC_LEN),
  category: sMax(32).optional(),
  stations: z.array(sMax(16)).max(128).optional(),
  packId: sMax(64).optional(),
  packItemId: sMax(96).optional(),
  createdAt: nFin(),
  updatedAt: nFin()
};

export const PhoneBookBackupEntrySchema = z.object({
  ...dirBackupMetaShape,
  name: sReq(MAX_PHONE_NAME_LEN),
  number: sReq(MAX_PHONE_NUMBER_LEN)
});

export const QuickLinkBackupEntrySchema = z.object({
  ...dirBackupMetaShape,
  title: sReq(MAX_LINK_TITLE_LEN),
  url: sReq(MAX_LINK_URL_LEN)
});

export const PhoneLinksPackMetaBackupEntrySchema = z.object({
  packId: sReq(64),
  packName: sReq(80),
  categories: z.array(sMax(32)).max(24).optional().default([]),
  version: sMax(32).optional(),
  releaseHistory: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
  updatedAt: nFin()
});

export const LocalDocPrefsBackupSchema = z
  .object({
    pinnedByKey: z.record(sMax(180), z.boolean()).optional().default({}),
    lastPageByKey: z
      .record(
        sMax(180),
        z.object({ page: z.number().int().min(1).max(10_000), sha256: sReq(128) }).strict()
      )
      .optional()
      .default({})
  })
  .strict();

const unkRec = () => z.record(z.string(), z.unknown());

export const WorkspaceBackupJsonSchema = z.object({
  schema: z.enum(WORKSPACE_JSON_SCHEMAS),
  appVersion: sDef(32),
  exportedAt: sDef(64),
  profile: unkRec().optional(),
  knownTails: oArr(KnownTailSchema, 5_000),
  openAircraft: oArr(unkRec(), 24),
  homeNotes: oArr(HomeNoteSchema, 250),
  tasks: oArr(TaskTemplateSchema, 500),
  lotoConfig: LotoConfigSchema.optional(),
  toolLayout: ToolLayoutSchema.optional(),
  workScreenTips: z.enum(["show", "hide"]).optional(),
  quickPings: oArr(QuickPingChipSchema, MAX_QUICK_PINGS),
  customCalcs: BoundedCustomCalcsSchema.optional(),
  toolPresets: ToolPresetsBackupSchema.optional(),
  phoneBook: oArr(PhoneBookBackupEntrySchema, MAX_PHONE_CONTACTS),
  quickLinks: oArr(QuickLinkBackupEntrySchema, MAX_QUICK_LINKS),
  phoneLinksPackMeta: oArr(PhoneLinksPackMetaBackupEntrySchema, 32),
  companyFleetRoster: oArr(unkRec(), 10_000),
  companyEtopsPrefs: unkRec().optional(),
  companyWeatherAlerts: oArr(unkRec(), MAX_WEATHER_ALERTS),
  localDocPrefs: LocalDocPrefsBackupSchema.optional(),
  favorites: oArr(FavoriteLobbySchema, 50),
  workHistory: oArr(WorkHistorySchema, 500)
});

export const LibraryZipManifestSchema = z.object({
  schema: z.enum(LIBRARY_ZIP_SCHEMAS),
  appVersion: sDef(32),
  exportedAt: sDef(64),
  folders: dArr(LocalDocFolderSchema, 200),
  documents: z.array(ZipManifestDocEntrySchema).max(500).default([]),
  tasks: dArr(TaskTemplateSchema, 500),
  lotoConfig: LotoConfigSchema.optional()
});

export const UnifiedFullBackupManifestSchema = z.object({
  schema: z.enum(FULL_BACKUP_SCHEMAS),
  appVersion: sDef(32),
  exportedAt: sDef(64),
  workspaceEntryPath: z.literal("workspace.json").default("workspace.json"),
  includeCertPhotos: bDef(false),
  folders: dArr(LocalDocFolderSchema, 200),
  documents: z.array(ZipManifestDocEntrySchema).max(500).default([]),
  walletPhotos: dArr(ZipWalletPhotoEntrySchema, 16)
});

export type ValidatedWorkspaceJson = z.infer<typeof WorkspaceBackupJsonSchema>;
export type ValidatedLibraryManifest = z.infer<typeof LibraryZipManifestSchema>;
export type ValidatedFullBackupManifest = z.infer<typeof UnifiedFullBackupManifestSchema>;

export function isSafeRelativeZipEntryPath(entryPath: string): boolean {
  if (!entryPath || entryPath.length > 220) return false;
  if (entryPath.startsWith("/") || entryPath.includes("\\") || entryPath.includes("..")) {
    return false;
  }
  for (let i = 0; i < entryPath.length; i++) {
    const code = entryPath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return /^(?:workspace\.json|fleet-roster\.json|changelog\.json|weather-alerts\.json|files\/[A-Za-z0-9._-]+|wallet\/[A-Za-z0-9_-]+\/(?:front|back)\.[A-Za-z0-9]+)$/.test(
    entryPath
  );
}

/**
 * Enforces an explicit safe-preference profile key allowlist BEFORE mutating
 * IDB or calling `updateProfile()`. Explicitly blocks `crewToken`,
 * `crewGroupId`, `crewSharePayload`, `crewGraceExpiresAt`, `deviceId`, and any
 * device-local `rulerCalibration*` keys.
 */
export function pickSafeImportedProfilePreferences(rawProfile: unknown): {
  readonly safePatch: SafeProfilePreferencePatch;
  readonly certifications: readonly CertificationCardPortable[] | undefined;
} {
  if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) {
    return { safePatch: {}, certifications: undefined };
  }

  const src = rawProfile as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(src)) {
    if (FORBIDDEN_PROFILE_KEYS.has(key) || /^rulerCalibration/i.test(key)) continue;
    if (key === "lastName" && typeof val === "string") {
      patch.lastName = val.trim().toUpperCase().slice(0, 32);
    } else if (key === "firstInitial" && typeof val === "string") {
      patch.firstInitial = val
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 1);
    } else if (key === "station" && typeof val === "string") {
      patch.station = normalizeStation3(val);
    } else if (key === "myFleets" && val && typeof val === "object" && !Array.isArray(val)) {
      const mf = val as Partial<MyFleetsSelection>;
      patch.myFleets = {
        commercialEnabled: typeof mf.commercialEnabled === "boolean" ? mf.commercialEnabled : true,
        gaEnabled: typeof mf.gaEnabled === "boolean" ? mf.gaEnabled : false,
        fleets: Array.isArray(mf.fleets)
          ? sortFleetCodes(mf.fleets.filter((f): f is string => typeof f === "string"))
          : []
      };
    } else if (key === "carrierFilter" && Array.isArray(val)) {
      patch.carrierFilter = sanitizeCarrierFilterCodes(val);
    } else if (key === "runTaxiExp" && typeof val === "string") {
      patch.runTaxiExp = val.trim().slice(0, 16);
    } else if (
      (key === "photoStampEnabled" || key === "railIconsOnly") &&
      typeof val === "boolean"
    ) {
      patch[key] = val;
    } else if (
      key === "theme" &&
      (val === "dark" || val === "light" || val === "stealth" || val === "red")
    ) {
      patch.theme = (val === "red" ? "stealth" : val) as ThemeMode;
    } else if (key === "uiScale" && typeof val === "number" && Number.isFinite(val)) {
      const snapped = Math.round(val / LIMITS.UI_SCALE_STEP) * LIMITS.UI_SCALE_STEP;
      patch.uiScale = Math.min(LIMITS.UI_SCALE_MAX, Math.max(LIMITS.UI_SCALE_MIN, snapped));
    } else if (key === "tempUnit" && (val === "F" || val === "C")) {
      patch.tempUnit = val as TempUnit;
    } else if (key === "windUnit" && (val === "MPH" || val === "KT")) {
      patch.windUnit = val as WindUnit;
    } else if (key === "lockedCards" && Array.isArray(val)) {
      patch.lockedCards = Array.from(
        new Set(
          val.filter(
            (id): id is ProfileCardId =>
              typeof id === "string" && VALID_CARD_IDS.has(id as ProfileCardId)
          )
        )
      );
    }
  }

  let certifications: readonly CertificationCardPortable[] | undefined;
  if (Array.isArray(src.certifications)) {
    const parsedCerts = z.array(PortableCertCardSchema).max(16).safeParse(src.certifications);
    if (parsedCerts.success) {
      certifications = parsedCerts.data;
    }
  }

  return {
    safePatch: patch as SafeProfilePreferencePatch,
    certifications
  };
}

export function sanitizeFavoritesForRestore(
  raw: readonly z.infer<typeof FavoriteLobbySchema>[]
): FavoriteLobbyRecord[] {
  return raw.slice(0, LIMITS.MAX_FAVORITE_LOBBIES).map((f) => ({
    roomId: f.roomId.trim(),
    station: f.station.trim().toUpperCase(),
    lobbyName: f.lobbyName.trim().toUpperCase().slice(0, LIMITS.LOBBY_NAME_MAX_LEN),
    starred: Boolean(f.starred),
    lastReadTs: Math.max(0, Math.floor(f.lastReadTs)),
    updatedAt: f.updatedAt > 0 ? Math.floor(f.updatedAt) : Date.now()
  }));
}

export function sanitizeWorkHistoryForRestore(
  raw: readonly z.infer<typeof WorkHistorySchema>[]
): WorkHistoryEntry[] {
  return raw.slice(0, 500).map((h) => ({
    id: h.id.trim(),
    tail: h.tail.trim().toUpperCase(),
    station: h.station.trim().toUpperCase(),
    dateKey: h.dateKey.trim(),
    closedAt: Math.floor(h.closedAt)
  }));
}
