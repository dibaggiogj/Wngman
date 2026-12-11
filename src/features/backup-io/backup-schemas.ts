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
import { sanitizeCarrierFilterCodes } from "@shared/config/carriers";
import { LIMITS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { normalizeStation3 } from "@shared/lib/format";

export const FULL_BACKUP_SCHEMAS = [
  "downlock_full_backup_zip_v1",
  "wngman_full_backup_zip_v1"
] as const;

export const LIBRARY_ZIP_SCHEMAS = [
  "downlock_library_zip_v2",
  "downlock_library_zip_v1",
  "wngman_library_zip_v2",
  "wngman_library_zip_v1"
] as const;

export const WORKSPACE_JSON_SCHEMAS = [
  "downlock_workspace_v2",
  "wngman_workspace_v2"
] as const;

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

export const PortableCertCardSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  expDate: z.string().max(16).optional().default(""),
  isBuiltIn: z.boolean().optional().default(false)
});

export const LocalDocFolderSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  parentId: z.string().max(80).nullable().optional().default(null),
  packId: z.string().max(64).optional(),
  packItemId: z.string().max(96).optional(),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional()
});

export const EtopsScopeSchema = z
  .object({
    etops: z.boolean(),
    nonEtops: z.boolean()
  })
  .strict()
  .refine((s) => s.etops || s.nonEtops, {
    message: "ETOPS SCOPE MUST INCLUDE ETOPS, NON-ETOPS, OR BOTH"
  });

export type EtopsScope = z.infer<typeof EtopsScopeSchema>;

export const EtopsSignificantOverrideSchema = z.enum(["auto", "on", "off"]);
export type EtopsSignificantOverride = z.infer<
  typeof EtopsSignificantOverrideSchema
>;

export const LocalDocMetaSchema = z.object({
  id: z.string().min(1).max(80),
  kind: z.enum(["pdf", "image", "card"]),
  title: z.string().min(1).max(140),
  ataChapter: z.string().max(64).optional().default("GENERAL"),
  isGeneral: z.boolean().optional().default(true),
  effectivity: z.array(z.string().max(32)).max(128).optional().default([]),
  etopsScope: EtopsScopeSchema.optional(),
  folderId: z.string().max(80).nullable().optional().default(null),
  pinned: z.boolean().optional().default(false),
  lastPage: z.number().int().min(1).max(10_000).optional(),
  packId: z.string().max(64).optional(),
  packItemId: z.string().max(96).optional(),
  notes: z.string().max(4_000).optional().default(""),
  cardBody: z.string().max(40_000).optional().default(""),
  fileName: z.string().max(180).optional().default(""),
  mimeType: z.string().max(80).optional().default(""),
  fileSize: z.number().nonnegative().max(LIMITS.MAX_DOC_BYTES).optional().default(0),
  sha256: z.string().max(128).optional().default(""),
  opfsPath: z.string().max(200).optional().default(""),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional()
});

export const ZipManifestDocEntrySchema = z.object({
  meta: LocalDocMetaSchema,
  zipEntryPath: z.string().max(220).default("")
});

export const ZipWalletPhotoEntrySchema = z.object({
  cardId: z.string().min(1).max(64),
  side: z.enum(["front", "back"]),
  mimeType: z.string().max(64).default("image/webp"),
  zipEntryPath: z.string().min(1).max(220)
});

export const TaskLotoStepSchema = z.object({
  id: z.string().max(80).optional(),
  type: z.string().max(40).default("cb"),
  location: z.string().max(64).default(""),
  description: z.string().max(160).default(""),
  panel: z.string().max(32).optional(),
  gridRow: z.string().max(16).optional(),
  gridCol: z.string().max(16).optional(),
  gridLoc: z.string().max(24).optional(),
  custom: z.record(z.string().max(48), z.string().max(80)).optional().default({})
});

export const TaskTemplateSchema = z.object({
  id: z.string().max(80).optional(),
  title: z.string().min(1).max(120),
  ataChapter: z.string().max(64).optional().default("GENERAL"),
  allFleets: z.boolean().optional(),
  effectivity: z.array(z.string().max(32)).max(128).optional().default([]),
  etopsScope: EtopsScopeSchema.optional(),
  etopsSignificantOverride: EtopsSignificantOverrideSchema.optional(),
  lotoSteps: z.array(TaskLotoStepSchema).max(120).optional().default([]),
  cowlSteps: z
    .array(
      z.object({
        id: z.string().max(80).optional(),
        cardId: z.string().min(1).max(80),
        label: z.string().min(1).max(80)
      })
    )
    .max(64)
    .optional()
    .default([]),
  noteSteps: z
    .array(
      z.object({
        id: z.string().max(80).optional(),
        text: z.string().min(1).max(600)
      })
    )
    .max(120)
    .optional()
    .default([]),
  packId: z.string().max(64).optional(),
  packItemId: z.string().max(96).optional(),
  packBaselineFingerprint: z.string().max(65_536).optional(),
  updatedAt: z.number().finite().optional()
});

export const LotoConfigSchema = z.object({
  id: z.string().max(32).optional(),
  cbDisplayFormat: z.enum(["oem", "generic"]).optional(),
  lotoTypes: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(64),
        category: z.enum(["cb", "device"]),
        isBuiltIn: z.boolean().optional()
      })
    )
    .max(64)
    .optional(),
  customFields: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(64),
        placeholder: z.string().max(80).optional().default(""),
        appliesToTypes: z.array(z.string().max(64)).max(64).optional().default([])
      })
    )
    .max(32)
    .optional(),
  doorDefinitions: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(64),
        allFleets: z.boolean().optional().default(false),
        fleets: z.array(z.string().max(32)).max(128).optional().default([]),
        isBuiltIn: z.boolean().optional()
      })
    )
    .max(64)
    .optional(),
  updatedAt: z.number().finite().optional()
});

const KnownTailSchema = z.object({
  tail: z.string().min(2).max(16),
  etops: z.boolean().optional().default(false),
  fleetOverride: z.string().max(32).optional().default(""),
  updatedAt: z.number().finite().optional().default(0)
});

const HomeNoteSchema = z.object({
  id: z.string().min(1).max(80),
  text: z.string().min(1).max(600),
  done: z.boolean().optional().default(false),
  by: z.string().max(40).optional().default("MECH"),
  doneBy: z.string().max(40).optional().default(""),
  createdAt: z.number().finite().optional().default(0),
  updatedAt: z.number().finite().optional(),
  doneAt: z.number().finite().optional().default(0),
  updatedBy: z.string().max(40).optional(),
  openedBy: z.string().max(40).optional()
});

const ToolLayoutSchema = z.object({
  barIds: z.array(z.string().max(32)).max(32).optional().default([]),
  bagIds: z.array(z.string().max(32)).max(32).optional().default([]),
  hiddenIds: z.array(z.string().max(32)).max(32).optional().default([])
});

export const QuickPingChipSchema = z.object({
  id: z.string().min(1).max(48),
  label: z.string().min(1).max(QUICK_PING_MAX_CHARS),
  color: z.enum(QUICK_PING_COLORS)
});

const FavoriteLobbySchema = z.object({
  roomId: z.string().min(3).max(120),
  station: z.string().min(3).max(8),
  lobbyName: z.string().min(1).max(40),
  starred: z.boolean().optional().default(true),
  lastReadTs: z.number().finite().optional().default(0),
  updatedAt: z.number().finite().optional().default(0)
});

const WorkHistorySchema = z.object({
  id: z.string().min(1).max(80),
  tail: z.string().min(2).max(16),
  station: z.string().min(3).max(8),
  dateKey: z.string().min(4).max(16),
  closedAt: z.number().finite()
});

const BoundedCustomCalcsSchema = z
  .array(z.record(z.string().max(48), z.unknown()))
  .max(32)
  .refine((val) => JSON.stringify(val).length <= 65_536, {
    message: "CUSTOM CALCULATORS EXCEED 64 KB SAFETY CAP"
  });

export const PhoneBookBackupEntrySchema = z.object({
  id: z.string().min(1).max(80).optional(),
  name: z.string().min(1).max(MAX_PHONE_NAME_LEN),
  number: z.string().min(1).max(MAX_PHONE_NUMBER_LEN),
  description: z.string().max(MAX_QUICK_ITEM_DESC_LEN).optional().default(""),
  category: z.string().max(32).optional(),
  stations: z.array(z.string().max(16)).max(128).optional(),
  packId: z.string().max(64).optional(),
  packItemId: z.string().max(96).optional(),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional()
});

export const QuickLinkBackupEntrySchema = z.object({
  id: z.string().min(1).max(80).optional(),
  title: z.string().min(1).max(MAX_LINK_TITLE_LEN),
  url: z.string().min(1).max(MAX_LINK_URL_LEN),
  description: z.string().max(MAX_QUICK_ITEM_DESC_LEN).optional().default(""),
  category: z.string().max(32).optional(),
  stations: z.array(z.string().max(16)).max(128).optional(),
  packId: z.string().max(64).optional(),
  packItemId: z.string().max(96).optional(),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional()
});

export const PhoneLinksPackMetaBackupEntrySchema = z.object({
  packId: z.string().min(1).max(64),
  packName: z.string().min(1).max(80),
  categories: z.array(z.string().max(32)).max(24).optional().default([]),
  updatedAt: z.number().finite().optional()
});

export const WorkspaceBackupJsonSchema = z.object({
  schema: z.enum(WORKSPACE_JSON_SCHEMAS),
  appVersion: z.string().max(32).optional().default(""),
  exportedAt: z.string().max(64).optional().default(""),
  profile: z.record(z.string(), z.unknown()).optional(),
  knownTails: z.array(KnownTailSchema).max(5_000).optional(),
  openAircraft: z.array(z.record(z.string(), z.unknown())).max(24).optional(),
  homeNotes: z.array(HomeNoteSchema).max(250).optional(),
  tasks: z.array(TaskTemplateSchema).max(500).optional(),
  lotoConfig: LotoConfigSchema.optional(),
  toolLayout: ToolLayoutSchema.optional(),
  workScreenTips: z.enum(["show", "hide"]).optional(),
  quickPings: z.array(QuickPingChipSchema).max(MAX_QUICK_PINGS).optional(),
  customCalcs: BoundedCustomCalcsSchema.optional(),
  phoneBook: z.array(PhoneBookBackupEntrySchema).max(MAX_PHONE_CONTACTS).optional(),
  quickLinks: z.array(QuickLinkBackupEntrySchema).max(MAX_QUICK_LINKS).optional(),
  phoneLinksPackMeta: z.array(PhoneLinksPackMetaBackupEntrySchema).max(32).optional(),
  companyFleetRoster: z.array(z.record(z.string(), z.unknown())).max(10_000).optional(),
  companyEtopsPrefs: z.record(z.string(), z.unknown()).optional(),
  favorites: z.array(FavoriteLobbySchema).max(50).optional(),
  workHistory: z.array(WorkHistorySchema).max(500).optional()
});

export const LibraryZipManifestSchema = z.object({
  schema: z.enum(LIBRARY_ZIP_SCHEMAS),
  appVersion: z.string().max(32).optional().default(""),
  exportedAt: z.string().max(64).optional().default(""),
  folders: z.array(LocalDocFolderSchema).max(200).optional().default([]),
  documents: z.array(ZipManifestDocEntrySchema).max(500).default([]),
  tasks: z.array(TaskTemplateSchema).max(500).optional().default([]),
  lotoConfig: LotoConfigSchema.optional()
});

export const UnifiedFullBackupManifestSchema = z.object({
  schema: z.enum(FULL_BACKUP_SCHEMAS),
  appVersion: z.string().max(32).optional().default(""),
  exportedAt: z.string().max(64).optional().default(""),
  workspaceEntryPath: z.literal("workspace.json").default("workspace.json"),
  includeCertPhotos: z.boolean().optional().default(false),
  folders: z.array(LocalDocFolderSchema).max(200).optional().default([]),
  documents: z.array(ZipManifestDocEntrySchema).max(500).default([]),
  walletPhotos: z.array(ZipWalletPhotoEntrySchema).max(16).optional().default([])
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
  return /^(?:workspace\.json|fleet-roster\.json|files\/[A-Za-z0-9._-]+|wallet\/[A-Za-z0-9_-]+\/(?:front|back)\.[A-Za-z0-9]+)$/.test(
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

  for (const key of Object.keys(src)) {
    if (FORBIDDEN_PROFILE_KEYS.has(key) || /^rulerCalibration/i.test(key)) {
      continue;
    }

    const val = src[key];
    switch (key) {
      case "lastName":
        if (typeof val === "string") {
          patch.lastName = val.trim().toUpperCase().slice(0, 32);
        }
        break;
      case "firstInitial":
        if (typeof val === "string") {
          patch.firstInitial = val
            .trim()
            .toUpperCase()
            .replace(/[^A-Z]/g, "")
            .slice(0, 1);
        }
        break;
      case "station":
        if (typeof val === "string") {
          patch.station = normalizeStation3(val);
        }
        break;
      case "myFleets":
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const mf = val as Partial<MyFleetsSelection>;
          const fleets = Array.isArray(mf.fleets)
            ? sortFleetCodes(mf.fleets.filter((f): f is string => typeof f === "string"))
            : [];
          patch.myFleets = {
            commercialEnabled:
              typeof mf.commercialEnabled === "boolean" ? mf.commercialEnabled : true,
            gaEnabled: typeof mf.gaEnabled === "boolean" ? mf.gaEnabled : false,
            fleets
          };
        }
        break;
      case "carrierFilter":
        if (Array.isArray(val)) {
          patch.carrierFilter = sanitizeCarrierFilterCodes(val);
        }
        break;
      case "runTaxiExp":
        if (typeof val === "string") {
          patch.runTaxiExp = val.trim().slice(0, 16);
        }
        break;
      case "photoStampEnabled":
        if (typeof val === "boolean") {
          patch.photoStampEnabled = val;
        }
        break;
      case "theme":
        if (val === "dark" || val === "light" || val === "red") {
          patch.theme = val as ThemeMode;
        }
        break;
      case "railIconsOnly":
        if (typeof val === "boolean") {
          patch.railIconsOnly = val;
        }
        break;
      case "uiScale":
        if (typeof val === "number" && Number.isFinite(val)) {
          const snapped = Math.round(val / LIMITS.UI_SCALE_STEP) * LIMITS.UI_SCALE_STEP;
          patch.uiScale = Math.min(
            LIMITS.UI_SCALE_MAX,
            Math.max(LIMITS.UI_SCALE_MIN, snapped)
          );
        }
        break;
      case "tempUnit":
        if (val === "F" || val === "C") {
          patch.tempUnit = val as TempUnit;
        }
        break;
      case "windUnit":
        if (val === "MPH" || val === "KT") {
          patch.windUnit = val as WindUnit;
        }
        break;
      case "lockedCards":
        if (Array.isArray(val)) {
          patch.lockedCards = Array.from(
            new Set(
              val.filter(
                (id): id is ProfileCardId =>
                  typeof id === "string" && VALID_CARD_IDS.has(id as ProfileCardId)
              )
            )
          );
        }
        break;
      default:
        break;
    }
  }

  let certifications: readonly CertificationCardPortable[] | undefined;
  if (Array.isArray(src.certifications)) {
    const parsedCerts = z
      .array(PortableCertCardSchema)
      .max(16)
      .safeParse(src.certifications);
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
