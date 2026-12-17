import { z } from "zod";
import { normalizeQuickRefCardBody } from "@entities/docs/folders";
import {
  MAX_PHONE_CONTACTS,
  MAX_QUICK_LINKS,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import { EtopsScopeSchema } from "@features/backup-io/backup-schemas";
import {
  dedupeAndSortFleetRoster,
  DEFAULT_ETOPS_ATA_PRESET,
  DEFAULT_STUDIO_CATEGORIES,
  findForbiddenAuthViolation as findBaseForbiddenAuthViolation,
  findMatchedEtopsAtaChapter,
  FLEET_ROSTER_FILENAME,
  FLEET_ROSTER_SCHEMA,
  FleetRosterEntrySchema,
  isDefaultAllEtopsScope,
  MASTER_PACK_ZIP_SCHEMA,
  MasterPackZipManifestSchema,
  MAX_WEATHER_ALERTS,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  normalizeOrderedCompanyCategories,
  normalizePackStationsList,
  PackAuditApprovalSchema,
  PackCompanyProfileSchema,
  PackDownloadUrlSchema,
  PackEtopsConfigSchema,
  PackIdSchema,
  PackItemIdSchema,
  PackLinkEntrySchema,
  PackLotoConfigSchema,
  PackPhoneEntrySchema,
  PackTaskEntrySchema,
  PackWeatherAlertEntrySchema,
  parseFleetRosterJsonStrict,
  parseMasterPackManifestStrict,
  resolveTaskEtopsSignificant,
  serializeFleetRosterJson,
  Sha256HexSchema,
  WEATHER_ALERTS_FILE_SCHEMA,
  WEATHER_ALERTS_FILENAME,
  WeatherAlertsFileEnvelopeSchema,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedMasterPackManifest,
  type ValidatedPackAuditApproval,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry
} from "@features/backup-io/pack-schemas";
import { sortFleetCodes } from "@shared/config/fleets";
import { toIcaoStation } from "@shared/lib/format";

export {
  dedupeAndSortFleetRoster,
  DEFAULT_ETOPS_ATA_PRESET,
  DEFAULT_STUDIO_CATEGORIES,
  findMatchedEtopsAtaChapter,
  FLEET_ROSTER_FILENAME,
  FLEET_ROSTER_SCHEMA,
  FleetRosterEntrySchema,
  isDefaultAllEtopsScope,
  MASTER_PACK_ZIP_SCHEMA,
  MasterPackZipManifestSchema,
  MAX_WEATHER_ALERTS,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  normalizeOrderedCompanyCategories,
  normalizePackStationsList,
  PackAuditApprovalSchema,
  PackCompanyProfileSchema,
  PackEtopsConfigSchema,
  PackIdSchema,
  PackItemIdSchema,
  PackLinkEntrySchema,
  PackLotoConfigSchema,
  PackPhoneEntrySchema,
  PackTaskEntrySchema,
  PackWeatherAlertEntrySchema,
  parseFleetRosterJsonStrict,
  parseMasterPackManifestStrict,
  resolveTaskEtopsSignificant,
  serializeFleetRosterJson,
  Sha256HexSchema,
  WEATHER_ALERTS_FILE_SCHEMA,
  WEATHER_ALERTS_FILENAME,
  WeatherAlertsFileEnvelopeSchema,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedMasterPackManifest,
  type ValidatedPackAuditApproval,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry
};

export const STUDIO_FOLDER_SCHEMA = "downlock_studio_v1" as const;
export const PACK_CHANGELOG_FILENAME = "changelog.json" as const;
export const PACK_CHANGELOG_ARCHIVE_REL_PATH =
  "RELEASES/changelog-archive.json" as const;
export const MAX_ACTIVE_CHANGELOG_RELEASES = 12;

export interface StudioManifestChangelogPointer {
  readonly changelogFile?: typeof PACK_CHANGELOG_FILENAME;
  readonly changelogSha256?: string;
  readonly changelogCount?: number;
}

const StudioManifestChangelogPointerSchema = z.object({
  changelogFile: z.literal(PACK_CHANGELOG_FILENAME).optional(),
  changelogSha256: Sha256HexSchema.optional(),
  changelogCount: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_ACTIVE_CHANGELOG_RELEASES)
    .optional()
});

export type ValidatedStudioMasterManifest = ValidatedMasterPackManifest &
  StudioManifestChangelogPointer;

const EMBEDDED_DL_AUTH_TOKEN_RE =
  /(?:DLCREW1:|DLSPACE1:|\bdl_(?:eyJ[A-Za-z0-9_.-]+|[A-Za-z0-9_-]{12,}))/i;

function scanEmbeddedAuthTokens(value: unknown, depth = 0): string | null {
  if (depth > 16 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    return EMBEDDED_DL_AUTH_TOKEN_RE.test(value)
      ? "LIVE CREW ACCESS TOKEN VALUE IS FORBIDDEN IN COMPANY PACKS"
      : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanEmbeddedAuthTokens(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === "object") {
    for (const val of Object.values(value as Record<string, unknown>)) {
      const hit = scanEmbeddedAuthTokens(val, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function findForbiddenAuthViolation(
  value: unknown,
  depth = 0
): string | null {
  return (
    findBaseForbiddenAuthViolation(value, depth) ??
    scanEmbeddedAuthTokens(value, depth)
  );
}

export function parseStudioMasterManifestStrict(
  rawInput: unknown
): ValidatedStudioMasterManifest {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    if ("changelog" in rawInput || "releaseHistory" in rawInput) {
      throw new Error(
        "CHANGELOG MUST BE STORED IN STANDALONE CHANGELOG.JSON OUTSIDE MANIFEST.JSON"
      );
    }
  }
  const authViolation = findForbiddenAuthViolation(rawInput);
  if (authViolation) {
    throw new Error(authViolation);
  }
  const base = parseMasterPackManifestStrict(rawInput);
  const ptr = StudioManifestChangelogPointerSchema.safeParse(rawInput);
  if (!ptr.success) {
    throw new Error(
      ptr.error.issues[0]?.message || "INVALID CHANGELOG METADATA IN MANIFEST.JSON"
    );
  }
  return {
    ...base,
    ...(ptr.data.changelogFile ? { changelogFile: ptr.data.changelogFile } : {}),
    ...(ptr.data.changelogSha256
      ? { changelogSha256: ptr.data.changelogSha256 }
      : {}),
    ...(ptr.data.changelogCount !== undefined
      ? { changelogCount: ptr.data.changelogCount }
      : {})
  };
}

export function parseWithAuthGuard<T>(
  schema: z.ZodType<T>,
  rawInput: unknown,
  fallbackError: string
): T {
  const authViolation = findForbiddenAuthViolation(rawInput);
  if (authViolation) {
    throw new Error(authViolation);
  }
  const res = schema.safeParse(rawInput);
  if (!res.success) {
    throw new Error(res.error.issues[0]?.message || fallbackError);
  }
  return res.data;
}

export const StudioProjectConfigSchema = z
  .object({
    schema: z.literal(STUDIO_FOLDER_SCHEMA),
    packId: PackIdSchema,
    packName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .transform((s) => sanitizeUpperTitleField(s, 80)),
    version: z.string().trim().min(1).max(32),
    categories: z
      .array(z.string().trim().min(1).max(32))
      .max(24)
      .optional()
      .transform((list) => normalizeOrderedCompanyCategories(list, true)),
    stations: z
      .array(z.string().trim().min(3).max(8))
      .max(200)
      .optional()
      .default([])
      .transform((list) => {
        const out: string[] = [];
        const seen = new Set<string>();
        for (const s of list) {
          if (s.trim().toUpperCase() === "ALL") continue;
          const icao = toIcaoStation(s);
          if (icao.length === 4 && !seen.has(icao)) {
            seen.add(icao);
            out.push(icao);
          }
        }
        return out;
      }),
    packDownloadUrl: PackDownloadUrlSchema.optional(),
    companyProfile: PackCompanyProfileSchema.optional(),
    etopsConfig: PackEtopsConfigSchema.optional()
  });

export type ValidatedStudioProjectConfig = z.infer<
  typeof StudioProjectConfigSchema
>;

export const StudioDocMetaSidecarSchema = z
  .object({
    packItemId: PackItemIdSchema,
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .transform((s) => sanitizeUpperTitleField(s, 80)),
    ata: z
      .string()
      .trim()
      .max(64)
      .optional()
      .default("GENERAL")
      .transform((s) => s.toUpperCase() || "GENERAL"),
    fleets: z.array(z.string().max(32)).max(128).optional().default([]),
    allFleets: z.boolean().optional(),
    etopsScope: EtopsScopeSchema.optional(),
    pinned: z.boolean().optional().default(false),
    notes: z
      .string()
      .max(2_000)
      .optional()
      .default("")
      .transform((s) => s.trim().toUpperCase().slice(0, 240))
  })
  .transform((meta) => {
    const fleets = sortFleetCodes(meta.fleets);
    const allFleets =
      meta.allFleets !== undefined ? meta.allFleets : fleets.length === 0;
    return {
      packItemId: meta.packItemId,
      title: meta.title,
      ata: meta.ata,
      fleets: allFleets ? [] : fleets,
      allFleets,
      ...(!allFleets && meta.etopsScope
        ? { etopsScope: normalizeItemEtopsScope(meta.etopsScope) }
        : {}),
      pinned: meta.pinned,
      notes: meta.notes
    };
  });

export type ValidatedStudioDocMetaSidecar = z.infer<
  typeof StudioDocMetaSidecarSchema
>;

export const StudioQuickRefCardFileSchema = z
  .object({
    packItemId: PackItemIdSchema.optional(),
    title: z.string().trim().max(80).optional(),
    ata: z.string().trim().max(64).optional(),
    fleets: z.array(z.string().max(32)).max(128).optional(),
    allFleets: z.boolean().optional(),
    etopsScope: EtopsScopeSchema.optional(),
    pinned: z.boolean().optional(),
    cardBody: z.string().max(40_000).optional().default(""),
    notes: z.string().max(2_000).optional().default("")
  })
  .transform((card) => ({
    ...(card.packItemId ? { packItemId: card.packItemId } : {}),
    ...(card.title ? { title: sanitizeUpperTitleField(card.title, 80) } : {}),
    ...(card.ata ? { ata: card.ata.trim().toUpperCase() } : {}),
    ...(card.fleets ? { fleets: sortFleetCodes(card.fleets) } : {}),
    ...(card.allFleets !== undefined ? { allFleets: card.allFleets } : {}),
    ...(card.etopsScope && card.allFleets !== true
      ? { etopsScope: normalizeItemEtopsScope(card.etopsScope) }
      : {}),
    ...(card.pinned !== undefined ? { pinned: card.pinned } : {}),
    cardBody: normalizeQuickRefCardBody(card.cardBody, 20_000),
    notes: card.notes.trim().toUpperCase().slice(0, 240)
  }));

export type ValidatedStudioQuickRefCardFile = z.infer<
  typeof StudioQuickRefCardFileSchema
>;

export const StudioPhoneBookFileSchema = z.object({
  entries: z.array(PackPhoneEntrySchema).max(MAX_PHONE_CONTACTS).default([])
});

export const StudioLinksFileSchema = z.object({
  entries: z.array(PackLinkEntrySchema).max(MAX_QUICK_LINKS).default([])
});

export function parseStudioJsonFile(
  raw: unknown
): ValidatedStudioProjectConfig {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if ("fleetRoster" in raw || "tailRoster" in raw) {
      throw new Error(
        "FLEET ROSTER MUST BE STORED IN STANDALONE FLEET-ROSTER.JSON OUTSIDE STUDIO.JSON"
      );
    }
    if ("changelog" in raw || "releaseHistory" in raw) {
      throw new Error(
        "CHANGELOG MUST BE STORED IN STANDALONE CHANGELOG.JSON OUTSIDE STUDIO.JSON"
      );
    }
    if ("weatherAlerts" in raw) {
      throw new Error(
        "WEATHER ALERTS MUST BE STORED IN STANDALONE WEATHER-ALERTS.JSON OUTSIDE STUDIO.JSON"
      );
    }
  }
  return parseWithAuthGuard(
    StudioProjectConfigSchema,
    raw,
    "INVALID STUDIO.JSON CONFIGURATION"
  );
}

export function parseStudioDocSidecar(
  raw: unknown
): ValidatedStudioDocMetaSidecar {
  return parseWithAuthGuard(
    StudioDocMetaSidecarSchema,
    raw,
    "INVALID DOCUMENT .META.JSON SIDECAR"
  );
}

export function parseStudioQuickRefCard(
  raw: unknown
): ValidatedStudioQuickRefCardFile {
  return parseWithAuthGuard(
    StudioQuickRefCardFileSchema,
    raw,
    "INVALID QUICK REF .CARD.JSON FILE"
  );
}

export function parseStudioTaskFile(raw: unknown): ValidatedPackTaskEntry {
  return parseWithAuthGuard(
    PackTaskEntrySchema,
    raw,
    "INVALID TASK .TASK.JSON FILE"
  );
}

export function parseStudioLotoConfigFile(
  raw: unknown
): ValidatedPackLotoConfig {
  return parseWithAuthGuard(
    PackLotoConfigSchema,
    raw,
    "INVALID LOTO-CONFIG.JSON FILE"
  );
}

export function parseStudioPhoneBookFile(
  raw: unknown
): readonly ValidatedPackPhoneEntry[] {
  return parseWithAuthGuard(
    StudioPhoneBookFileSchema,
    raw,
    "INVALID PHONE-BOOK.JSON FILE"
  ).entries;
}

export function parseStudioLinksFile(
  raw: unknown
): readonly ValidatedPackLinkEntry[] {
  return parseWithAuthGuard(
    StudioLinksFileSchema,
    raw,
    "INVALID LINKS.JSON FILE"
  ).entries;
}

export function parseStudioWeatherAlertsFile(
  raw: unknown
): PackWeatherAlertEntry[] {
  return [
    ...parseWithAuthGuard(
      WeatherAlertsFileEnvelopeSchema,
      raw,
      "INVALID WEATHER-ALERTS.JSON FILE"
    ).entries
  ];
}

export function serializeWeatherAlertsJson(
  entries: readonly PackWeatherAlertEntry[]
): string {
  return JSON.stringify(
    {
      schema: WEATHER_ALERTS_FILE_SCHEMA,
      entries
    },
    null,
    2
  );
}

/**
 * Serializes `studio.json` strictly from allowlisted fields (zero auth/token keys).
 */
export function serializeStudioJsonConfig(
  cfg: ValidatedStudioProjectConfig
): Record<string, unknown> {
  return {
    schema: STUDIO_FOLDER_SCHEMA,
    packId: cfg.packId,
    packName: sanitizeUpperTitleField(cfg.packName, 80),
    version: cfg.version.trim(),
    categories: normalizeOrderedCompanyCategories(cfg.categories, true),
    stations: [...cfg.stations],
    ...(cfg.packDownloadUrl ? { packDownloadUrl: cfg.packDownloadUrl } : {}),
    ...(cfg.companyProfile ? { companyProfile: cfg.companyProfile } : {}),
    ...(cfg.etopsConfig ? { etopsConfig: cfg.etopsConfig } : {})
  };
}

/**
 * Validates a relative path inside `DOCUMENTS/` enforcing the strict 2-level folder cap:
 * - Depth 0 (Root): `<file>`
 * - Depth 1: `<Folder>/<file>`
 * - Depth 2: `<Folder>/<Subfolder>/<file>`
 * Rejects `>= 3` nested folders (`<F1>/<F2>/<F3>/<file>`).
 */
export function parseStudioDocumentsRelativePath(relSegments: readonly string[]): {
  readonly folderSegments: readonly string[];
  readonly fileName: string;
} {
  const clean = relSegments
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== ".");
  if (clean.length === 0) {
    throw new Error("EMPTY DOCUMENTS PATH");
  }
  if (clean.some((s) => s === ".." || s.includes("\\") || s.includes("/"))) {
    throw new Error("UNSAFE PATH SEGMENT IN DOCUMENTS TREE");
  }
  const fileName = clean[clean.length - 1]!;
  const folderSegments = clean.slice(0, -1);
  if (folderSegments.length > 2) {
    throw new Error(
      `DOCUMENTS FOLDER DEPTH EXCEEDS 2-LEVEL MAXIMUM (${folderSegments.join(" / ")})`
    );
  }
  return { folderSegments, fileName };
}
