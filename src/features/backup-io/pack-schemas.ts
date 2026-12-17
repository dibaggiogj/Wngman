import { z } from "zod";
import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS,
  normalizeAndValidateQuickLinkUrl,
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import { normalizeQuickRefCardBody } from "@entities/docs/folders";
import {
  computeCanonicalPackContentHashFromParts,
  loadTrustedOrgSigningPolicy,
  UNVERIFIED_ORG_PACK_RESULT,
  verifyMasterPackOrgTrustOffline,
  type CanonicalBinaryEntryDigest,
  type OfflineOrgPackVerificationResult
} from "@features/backup-io/pack-ecdsa-verify";
import {
  MAX_WEATHER_ALERTS,
  PackWeatherAlertEntrySchema,
  WEATHER_ALERTS_FILENAME,
  WEATHER_ALERTS_FILE_SCHEMA,
  WeatherAlertsFileEnvelopeSchema,
  type PackWeatherAlertEntry
} from "@entities/weather-alerts/schema";
import {
  EtopsScopeSchema,
  EtopsSignificantOverrideSchema,
  LocalDocMetaSchema,
  LotoConfigSchema,
  TaskLotoStepSchema,
  TaskTemplateSchema
} from "@features/backup-io/backup-schemas";
import {
  dedupeAndSortFleetRoster,
  DEFAULT_ETOPS_ATA_PRESET,
  extractLeadingAtaChapterCodes,
  findMatchedEtopsAtaChapter,
  findPackAuthViolation,
  FLEET_ROSTER_FILENAME,
  FLEET_ROSTER_SCHEMA,
  FleetRosterEntrySchema,
  isDefaultAllEtopsScope,
  MAX_PACK_CHANGELOG_RELEASES,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  PACK_CHANGELOG_FILENAME,
  PackAuditApprovalSchema,
  PackCompanyProfileSchema,
  PackEtopsConfigSchema,
  parseFleetRosterJsonStrict,
  parsePackChangelogStrict,
  resolveTaskEtopsSignificant,
  serializeFleetRosterJson,
  Sha256HexSchema,
  type ValidatedFleetRosterEntry,
  type ValidatedPackAuditApproval,
  type ValidatedPackChangelogEntry,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig
} from "@features/backup-io/pack-etops-roster";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { sha256Hex, toIcaoStation } from "@shared/lib/format";

export {
  dedupeAndSortFleetRoster,
  DEFAULT_ETOPS_ATA_PRESET,
  extractLeadingAtaChapterCodes,
  findMatchedEtopsAtaChapter,
  FLEET_ROSTER_FILENAME,
  FLEET_ROSTER_SCHEMA,
  FleetRosterEntrySchema,
  isDefaultAllEtopsScope,
  MAX_WEATHER_ALERTS,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  PACK_CHANGELOG_FILENAME,
  PackAuditApprovalSchema,
  PackCompanyProfileSchema,
  PackEtopsConfigSchema,
  PackWeatherAlertEntrySchema,
  parseFleetRosterJsonStrict,
  parsePackChangelogStrict,
  resolveTaskEtopsSignificant,
  serializeFleetRosterJson,
  Sha256HexSchema,
  WEATHER_ALERTS_FILENAME,
  WEATHER_ALERTS_FILE_SCHEMA,
  WeatherAlertsFileEnvelopeSchema,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedPackAuditApproval,
  type ValidatedPackChangelogEntry,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig
};

export const MASTER_PACK_ZIP_SCHEMA = "downlock_pack_zip_v1" as const;

export const DEFAULT_STUDIO_CATEGORIES = [
  "STATION",
  "COMPANY",
  "VENDOR",
  "EMERGENCY"
] as const;

export function findForbiddenAuthViolation(
  value: unknown,
  depth = 0
): string | null {
  return findPackAuthViolation(value, depth);
}

export function normalizeCompanyCategoryName(raw: unknown): string {
  const clean = sanitizeUpperTitleField(raw, 32);
  if (!clean || clean === "ALL") return "";
  return clean;
}

export function normalizeOrderedCompanyCategories(
  rawList: readonly string[] | undefined,
  fallbackToDefaults = true
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList ?? []) {
    const cat = normalizeCompanyCategoryName(item);
    if (!cat || cat === "PERSONAL" || seen.has(cat)) continue;
    seen.add(cat);
    out.push(cat);
    if (out.length >= 24) break;
  }
  if (out.length === 0 && fallbackToDefaults) {
    return [...DEFAULT_STUDIO_CATEGORIES];
  }
  return out;
}

export function normalizePackStationsList(
  rawStations: readonly string[] | undefined
): string[] {
  if (!rawStations || rawStations.length === 0) return ["ALL"];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawStations) {
    const trimmed = String(raw ?? "").trim().toUpperCase();
    if (!trimmed) continue;
    if (trimmed === "ALL") return ["ALL"];
    const icao = toIcaoStation(trimmed);
    if (icao.length === 4 && !seen.has(icao)) {
      seen.add(icao);
      out.push(icao);
    }
  }
  return out.length > 0 ? out : ["ALL"];
}

export function validateSafePackDownloadZipUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  const checked = normalizeAndValidateQuickLinkUrl(trimmed);
  if (!checked.ok) return null;
  try {
    const parsed = new URL(checked.url);
    const tailSeg = (parsed.pathname.split("/").pop() ?? "").toLowerCase();
    if (tailSeg === ".zip") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export const PackIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const PackItemIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9.:/_-]*$/);

export const PackDownloadUrlSchema = z
  .string()
  .trim()
  .max(MAX_LINK_URL_LEN)
  .refine((u) => validateSafePackDownloadZipUrl(u) !== null, {
    message: "PACK DOWNLOAD URL MUST BE A STRICT HTTPS PORT 443 URL"
  })
  .transform((u) => validateSafePackDownloadZipUrl(u)!);

export const PackFolderEntrySchema = z.object({
  id: PackItemIdSchema,
  packItemId: PackItemIdSchema,
  name: z.string().trim().min(1).max(80),
  parentId: PackItemIdSchema.nullable().optional().default(null)
});

export const PackDocMetaSchema = LocalDocMetaSchema.omit({
  sha256: true,
  opfsPath: true,
  lastPage: true,
  createdAt: true,
  updatedAt: true
})
  .extend({
    id: z.string().trim().min(1).max(96),
    folderId: PackItemIdSchema.nullable().optional().default(null)
  })
  .transform((m) => {
    if (m.isGeneral) {
      const copy = { ...m };
      delete copy.etopsScope;
      return copy;
    }
    return m;
  });

export const PackManifestDocEntrySchema = z.object({
  packItemId: PackItemIdSchema,
  zipEntryPath: z.string().max(220).default(""),
  sha256: Sha256HexSchema,
  meta: PackDocMetaSchema
});

export const PackTaskLotoStepSchema = TaskLotoStepSchema;

export const PackTaskEntrySchema = z
  .object({
    packItemId: PackItemIdSchema,
    title: z.string().trim().min(1).max(120),
    ata: z.string().trim().max(64).optional(),
    ataChapter: z.string().trim().max(64).optional(),
    fleets: z.array(z.string().max(32)).max(128).optional(),
    effectivity: z.array(z.string().max(32)).max(128).optional(),
    allFleets: z.boolean().optional(),
    etopsScope: EtopsScopeSchema.optional(),
    etopsSignificantOverride: EtopsSignificantOverrideSchema.optional(),
    lotoSteps: z.array(PackTaskLotoStepSchema).max(120).optional().default([]),
    cowlSteps: TaskTemplateSchema.shape.cowlSteps,
    noteSteps: TaskTemplateSchema.shape.noteSteps
  })
  .transform((t) => {
    const fleets = sortFleetCodes(t.fleets ?? t.effectivity ?? []);
    const allFleets =
      t.allFleets !== undefined ? t.allFleets : fleets.length === 0;
    return {
      packItemId: t.packItemId,
      title: t.title.trim().toUpperCase().slice(0, 72),
      ata:
        (t.ata ?? t.ataChapter ?? "GENERAL").trim().toUpperCase() || "GENERAL",
      fleets: allFleets ? [] : fleets,
      allFleets,
      ...(t.etopsScope
        ? { etopsScope: normalizeItemEtopsScope(t.etopsScope) }
        : {}),
      ...(t.etopsSignificantOverride && t.etopsSignificantOverride !== "auto"
        ? { etopsSignificantOverride: t.etopsSignificantOverride }
        : {}),
      lotoSteps: t.lotoSteps,
      cowlSteps: t.cowlSteps,
      noteSteps: t.noteSteps
    };
  });

export const PackLotoConfigSchema = LotoConfigSchema.extend({
  cbFormatMode: z.enum(["oem", "generic"]).optional(),
  customTypes: LotoConfigSchema.shape.lotoTypes.default([]),
  customFields: LotoConfigSchema.shape.customFields.default([]),
  customDoors: LotoConfigSchema.shape.doorDefinitions.default([])
}).transform((cfg) => ({
  cbFormatMode: cfg.cbFormatMode ?? cfg.cbDisplayFormat ?? "oem",
  customTypes: cfg.customTypes ?? [],
  customFields: cfg.customFields ?? [],
  customDoors: cfg.customDoors ?? []
}));

const packDirBaseShape = {
  packItemId: PackItemIdSchema,
  description: z.string().max(MAX_QUICK_ITEM_DESC_LEN).optional().default(""),
  category: z.string().trim().min(1).max(32),
  stations: z.array(z.string().trim().min(2).max(8)).min(1).max(200)
};

function assertNonPersonalPackCat(categoryRaw: string, noun: string, ctx: z.RefinementCtx): void {
  const cat = normalizeCompanyCategoryName(categoryRaw);
  if (!cat || cat === "PERSONAL") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `COMPANY ${noun} ENTRY REQUIRES A NON-PERSONAL CATEGORY`
    });
  }
}

const finishPackDirMeta = (entry: {
  readonly packItemId: string;
  readonly description: string;
  readonly category: string;
  readonly stations: readonly string[];
}) => ({
  packItemId: entry.packItemId,
  description: sanitizeProseDescription(entry.description),
  category: normalizeCompanyCategoryName(entry.category),
  stations: normalizePackStationsList(entry.stations)
});

export const PackPhoneEntrySchema = z
  .object({
    ...packDirBaseShape,
    name: z.string().trim().min(1).max(MAX_PHONE_NAME_LEN),
    number: z.string().trim().min(1).max(MAX_PHONE_NUMBER_LEN)
  })
  .superRefine((entry, ctx) => {
    const formatted = formatPhoneDisplay(entry.number);
    if (!formatted || !buildSafeTelHref(formatted)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `INVALID PHONE NUMBER FOR "${entry.name}"` });
    }
    assertNonPersonalPackCat(entry.category, "PHONE", ctx);
  })
  .transform((entry) => ({
    ...finishPackDirMeta(entry),
    name: sanitizeUpperTitleField(entry.name, MAX_PHONE_NAME_LEN),
    number: formatPhoneDisplay(entry.number)
  }));

export const PackLinkEntrySchema = z
  .object({
    ...packDirBaseShape,
    title: z.string().trim().min(1).max(MAX_LINK_TITLE_LEN),
    url: z.string().trim().min(1).max(MAX_LINK_URL_LEN)
  })
  .superRefine((entry, ctx) => {
    const checked = normalizeAndValidateQuickLinkUrl(entry.url);
    if (!checked.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `INVALID HTTPS LINK FOR "${entry.title}": ${checked.error}` });
    }
    assertNonPersonalPackCat(entry.category, "LINK", ctx);
  })
  .transform((entry) => {
    const checked = normalizeAndValidateQuickLinkUrl(entry.url);
    return {
      ...finishPackDirMeta(entry),
      title: sanitizeUpperTitleField(entry.title, MAX_LINK_TITLE_LEN),
      url: checked.ok ? checked.url : entry.url
    };
  });

export const MasterPackZipManifestSchema = z.object({
  schema: z.literal(MASTER_PACK_ZIP_SCHEMA),
  packId: PackIdSchema,
  packName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .transform((s) => sanitizeUpperTitleField(s, 80)),
  version: z.string().trim().min(1).max(32),
  compiledAt: z.string().trim().min(1).max(64),
  packDownloadUrl: PackDownloadUrlSchema.optional(),
  companyProfile: PackCompanyProfileSchema.optional(),
  etopsConfig: PackEtopsConfigSchema.optional(),
  fleetRosterFile: z.literal(FLEET_ROSTER_FILENAME).optional(),
  fleetRosterSha256: Sha256HexSchema.optional(),
  fleetRosterCount: z.number().int().nonnegative().max(10_000).optional(),
  etopsTailCount: z.number().int().nonnegative().max(10_000).optional(),
  changelogFile: z.literal(PACK_CHANGELOG_FILENAME).optional(),
  changelogSha256: Sha256HexSchema.optional(),
  changelogCount: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_PACK_CHANGELOG_RELEASES)
    .optional(),
  auditApproval: PackAuditApprovalSchema.optional(),
  categories: z
    .array(z.string().trim().min(1).max(32))
    .max(24)
    .optional()
    .transform((list) => normalizeOrderedCompanyCategories(list, true)),
  stations: z
    .array(z.string().trim().min(2).max(8))
    .max(200)
    .optional()
    .default([]),
  activeFolderIds: z.array(PackItemIdSchema).max(200).default([]),
  activeDocIds: z.array(PackItemIdSchema).max(500).default([]),
  activeTaskIds: z.array(PackItemIdSchema).max(500).default([]),
  activePhoneIds: z.array(PackItemIdSchema).max(500).default([]),
  activeLinkIds: z.array(PackItemIdSchema).max(500).default([]),
  activeWeatherAlertIds: z.array(PackItemIdSchema).max(MAX_WEATHER_ALERTS).default([]),
  folders: z.array(PackFolderEntrySchema).max(200).default([]),
  documents: z.array(PackManifestDocEntrySchema).max(500).default([]),
  lotoConfig: PackLotoConfigSchema.optional().default({
    cbFormatMode: "oem",
    customTypes: [],
    customFields: [],
    customDoors: []
  }),
  tasks: z.array(PackTaskEntrySchema).max(500).default([]),
  phoneBook: z.array(PackPhoneEntrySchema).max(MAX_PHONE_CONTACTS).default([]),
  links: z.array(PackLinkEntrySchema).max(MAX_QUICK_LINKS).default([]),
  weatherAlerts: z.array(PackWeatherAlertEntrySchema).max(MAX_WEATHER_ALERTS).default([])
});

export type ValidatedMasterPackManifest = z.infer<
  typeof MasterPackZipManifestSchema
>;
export type ValidatedPackTaskEntry = z.infer<typeof PackTaskEntrySchema>;
export type ValidatedPackLotoConfig = z.infer<typeof PackLotoConfigSchema>;
export type ValidatedPackPhoneEntry = z.infer<typeof PackPhoneEntrySchema>;
export type ValidatedPackLinkEntry = z.infer<typeof PackLinkEntrySchema>;

export function parseMasterPackManifestStrict(
  rawInput: unknown
): ValidatedMasterPackManifest {
  const authViolation = findForbiddenAuthViolation(rawInput);
  if (authViolation) {
    throw new Error(authViolation);
  }
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    if ("fleetRoster" in rawInput || "tailRoster" in rawInput) {
      throw new Error(
        "FLEET ROSTER MUST BE STORED IN STANDALONE FLEET-ROSTER.JSON OUTSIDE MANIFEST.JSON"
      );
    }
    if ("changelog" in rawInput || "releaseHistory" in rawInput) {
      throw new Error(
        "CHANGELOG MUST BE STORED IN STANDALONE CHANGELOG.JSON OUTSIDE MANIFEST.JSON"
      );
    }
  }
  const parsed = MasterPackZipManifestSchema.safeParse(rawInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new Error(
      firstIssue?.message || "INVALID DOWNLOCK MASTER PACK MANIFEST"
    );
  }
  return parsed.data;
}

export interface InspectedCompanyPackPayload {
  readonly manifest: ValidatedMasterPackManifest;
  readonly binaryByEntryPath: Readonly<Record<string, Uint8Array>>;
  readonly fleetRoster: readonly ValidatedFleetRosterEntry[];
  readonly changelog?: readonly ValidatedPackChangelogEntry[];
  readonly canonicalContentHash?: string;
  readonly orgVerification?: OfflineOrgPackVerificationResult;
}

export function resolveActivePackItemIdSet<
  T extends { readonly packItemId: string }
>(explicitActiveIds: readonly string[], items: readonly T[]): Set<string> {
  return explicitActiveIds.length > 0
    ? new Set(explicitActiveIds)
    : new Set(items.map((item) => item.packItemId));
}

export async function validateAndBuildMasterPackPayload(
  rawManifestObj: unknown,
  files: Readonly<Record<string, Uint8Array>>
): Promise<InspectedCompanyPackPayload> {
  const trustedOrg = await loadTrustedOrgSigningPolicy();
  const manifest = parseMasterPackManifestStrict(rawManifestObj);
  const activeDocSet = resolveActivePackItemIdSet(
    manifest.activeDocIds,
    manifest.documents
  );
  const binaryByEntryPath: Record<string, Uint8Array> = {};
  const binaryDigests: CanonicalBinaryEntryDigest[] = [];
  const needFullCanonicalDigest = Boolean(manifest.auditApproval || trustedOrg);

  for (const entry of manifest.documents) {
    const isActive = activeDocSet.has(entry.packItemId);
    if (!isActive && !needFullCanonicalDigest) continue;
    if (entry.meta.kind === "card") {
      const normalizedBody = normalizeQuickRefCardBody(
        entry.meta.cardBody,
        40_000
      );
      const normBytes = new TextEncoder().encode(normalizedBody);
      const [cardSha, rawSha] = await Promise.all([
        sha256Hex(normBytes),
        sha256Hex(new TextEncoder().encode(entry.meta.cardBody))
      ]);
      if (cardSha !== entry.sha256 && rawSha !== entry.sha256) {
        throw new Error(
          `CHECKSUM MISMATCH FOR QUICK REF CARD "${entry.meta.title}"`
        );
      }
      binaryDigests.push({
        packItemId: entry.packItemId,
        kind: "card",
        zipEntryPath: "",
        sha256: cardSha,
        byteLength: normBytes.byteLength
      });
      continue;
    }
    const bytes = entry.zipEntryPath ? files[entry.zipEntryPath] : undefined;
    if (
      !bytes ||
      bytes.byteLength === 0 ||
      bytes.byteLength > LIMITS.MAX_DOC_BYTES
    ) {
      throw new Error(
        `MISSING OR OVERSIZED DOCUMENT BINARY FOR "${entry.meta.title}"`
      );
    }
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(`CHECKSUM MISMATCH FOR "${entry.meta.title}"`);
    }
    if (isActive) {
      binaryByEntryPath[entry.zipEntryPath] = bytes;
    }
    binaryDigests.push({
      packItemId: entry.packItemId,
      kind: entry.meta.kind,
      zipEntryPath: entry.zipEntryPath,
      sha256: actualSha,
      byteLength: bytes.byteLength
    });
  }

  const loadJsonSidecar = async <T>(
    enabled: boolean,
    fileName: string,
    expectedSha: string | undefined,
    parseFn: (raw: unknown) => T[]
  ): Promise<T[]> => {
    if (!enabled) return [];
    const bytes = files[fileName];
    const upper = fileName.toUpperCase();
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES) {
      throw new Error(`MISSING OR OVERSIZED ${upper} IN MASTER PACK`);
    }
    if (expectedSha && (await sha256Hex(bytes)) !== expectedSha) {
      throw new Error(`CHECKSUM MISMATCH FOR ${upper}`);
    }
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error(`INVALID JSON IN ${upper}`);
    }
    return parseFn(rawJson);
  };

  const fleetRoster = await loadJsonSidecar(
    manifest.fleetRosterFile === FLEET_ROSTER_FILENAME,
    FLEET_ROSTER_FILENAME,
    manifest.fleetRosterSha256,
    parseFleetRosterJsonStrict
  );
  const changelog = await loadJsonSidecar(
    manifest.changelogFile === PACK_CHANGELOG_FILENAME,
    PACK_CHANGELOG_FILENAME,
    manifest.changelogSha256,
    parsePackChangelogStrict
  );

  let canonicalContentHash: string | undefined;
  let orgVerification = UNVERIFIED_ORG_PACK_RESULT;

  if (needFullCanonicalDigest) {
    canonicalContentHash = await computeCanonicalPackContentHashFromParts({
      manifest,
      binaryDigests,
      fleetRoster,
      changelogEntries: changelog
    });
    orgVerification = await verifyMasterPackOrgTrustOffline({
      packId: manifest.packId,
      version: manifest.version,
      computedCanonicalHash: canonicalContentHash,
      auditApproval: manifest.auditApproval,
      trustedOrg
    });
  }

  return {
    manifest,
    binaryByEntryPath,
    fleetRoster,
    changelog,
    ...(canonicalContentHash ? { canonicalContentHash } : {}),
    orgVerification
  };
}
