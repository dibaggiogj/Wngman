import { z } from "zod";
import {
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import {
  computeStudioPackDiff,
  extractPass1ComparableBaselineFromZipBytes as extractPass1Raw,
  snapshotFromManifestAndRoster,
  snapshotFromStudioPack,
  type StudioComparableItemEntry,
  type StudioComparablePackSnapshot,
  type StudioComputedPackDiff
} from "@pages/studio/studio-diff-engine";
import {
  MAX_ACTIVE_CHANGELOG_RELEASES,
  PackAuditApprovalSchema,
  PackIdSchema,
  parseWithAuthGuard
} from "@pages/studio/studio-schemas";
import { sortFleetCodes } from "@shared/config/fleets";

export {
  computeStudioPackDiff,
  snapshotFromManifestAndRoster,
  snapshotFromStudioPack,
  type StudioComparableItemEntry,
  type StudioComparablePackSnapshot,
  type StudioComputedPackDiff
};

export const MAX_CHANGELOG_ITEMS_PER_RELEASE = 300;

export const PACK_CHANGELOG_SCHEMA = "downlock_pack_changelog_v1" as const;
export const PACK_CHANGELOG_ARCHIVE_SCHEMA =
  "downlock_pack_changelog_archive_v1" as const;
export const MAX_ARCHIVE_CHANGELOG_RELEASES = 500;
export const MAX_RELEASE_NOTES_LEN = 600;

export const CHANGELOG_CATEGORY_ORDER = [
  "company_profile",
  "documents",
  "tasks",
  "tail_roster",
  "loto_config",
  "phone_links",
  "weather_alerts"
] as const;

export type PackChangelogCategoryId = (typeof CHANGELOG_CATEGORY_ORDER)[number];

export const CHANGELOG_CATEGORY_LABELS: Readonly<
  Record<PackChangelogCategoryId, string>
> = {
  company_profile: "COMPANY PROFILE",
  documents: "DOCUMENTS",
  tasks: "TASKS",
  tail_roster: "TAIL ROSTER",
  loto_config: "LOTO CONFIG",
  phone_links: "PHONE & LINKS",
  weather_alerts: "WEATHER ALERTS"
};

export function sanitizeReleaseNotesText(raw: unknown): string {
  return sanitizeProseDescription(raw, MAX_RELEASE_NOTES_LEN);
}

export const PackChangelogDiffItemSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    change: z.enum(["added", "updated", "retired"]),
    category: z.enum(CHANGELOG_CATEGORY_ORDER),
    label: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .transform((s) => sanitizeUpperTitleField(s, 120)),
    detail: z
      .string()
      .trim()
      .max(200)
      .optional()
      .transform((s) => (s ? sanitizeUpperTitleField(s, 200) : undefined)),
    fleets: z.array(z.string().trim().min(1).max(32)).max(128).optional(),
    stations: z.array(z.string().trim().min(2).max(8)).max(200).optional()
  })
  .strict()
  .transform((item) => ({
    id: item.id,
    change: item.change,
    category: item.category,
    label: item.label || "ITEM",
    ...(item.detail ? { detail: item.detail } : {}),
    ...(item.fleets?.length ? { fleets: sortFleetCodes(item.fleets) } : {}),
    ...(item.stations?.length ? { stations: [...item.stations] } : {})
  }));

export type PackChangelogDiffItem = z.infer<typeof PackChangelogDiffItemSchema>;

export const PackChangelogReleaseEntrySchema = z
  .object({
    version: z.string().trim().min(1).max(32),
    compiledAt: z.string().trim().min(1).max(64),
    previousVersion: z.string().trim().min(1).max(32).nullable().default(null),
    releaseNotes: z
      .string()
      .max(2_000)
      .optional()
      .transform((s) => sanitizeReleaseNotesText(s) || undefined),
    auditApproval: PackAuditApprovalSchema.optional(),
    counts: z
      .object({
        added: z.number().int().nonnegative().max(50_000),
        updated: z.number().int().nonnegative().max(50_000),
        retired: z.number().int().nonnegative().max(50_000)
      })
      .strict(),
    items: z
      .array(PackChangelogDiffItemSchema)
      .max(MAX_CHANGELOG_ITEMS_PER_RELEASE)
      .default([])
  })
  .strict()
  .transform((entry) => ({
    version: entry.version,
    compiledAt: entry.compiledAt,
    previousVersion: entry.previousVersion,
    ...(entry.releaseNotes ? { releaseNotes: entry.releaseNotes } : {}),
    ...(entry.auditApproval ? { auditApproval: entry.auditApproval } : {}),
    counts: entry.counts,
    items: entry.items
  }));

export type PackChangelogReleaseEntry = z.infer<
  typeof PackChangelogReleaseEntrySchema
>;

export const PackChangelogFileSchema = z
  .object({
    schema: z.literal(PACK_CHANGELOG_SCHEMA),
    packId: PackIdSchema,
    entries: z
      .array(PackChangelogReleaseEntrySchema)
      .max(MAX_ACTIVE_CHANGELOG_RELEASES)
      .default([])
  })
  .strict();

export const PackChangelogArchiveFileSchema = z
  .object({
    schema: z.literal(PACK_CHANGELOG_ARCHIVE_SCHEMA),
    packId: PackIdSchema,
    entries: z
      .array(PackChangelogReleaseEntrySchema)
      .max(MAX_ARCHIVE_CHANGELOG_RELEASES)
      .default([])
  })
  .strict();

export function parsePackChangelogJsonStrict(
  raw: unknown
): PackChangelogReleaseEntry[] {
  return parseWithAuthGuard(
    PackChangelogFileSchema,
    raw,
    "INVALID CHANGELOG.JSON FILE"
  ).entries;
}

export function parsePackChangelogArchiveJsonStrict(
  raw: unknown
): PackChangelogReleaseEntry[] {
  return parseWithAuthGuard(
    PackChangelogArchiveFileSchema,
    raw,
    "INVALID CHANGELOG-ARCHIVE.JSON FILE"
  ).entries;
}

export function serializePackChangelogJson(
  packId: string,
  entries: readonly PackChangelogReleaseEntry[]
): string {
  return JSON.stringify(
    {
      schema: PACK_CHANGELOG_SCHEMA,
      packId,
      entries: entries.slice(0, MAX_ACTIVE_CHANGELOG_RELEASES)
    },
    null,
    2
  );
}

export function serializePackChangelogArchiveJson(
  packId: string,
  entries: readonly PackChangelogReleaseEntry[]
): string {
  return JSON.stringify(
    {
      schema: PACK_CHANGELOG_ARCHIVE_SCHEMA,
      packId,
      entries: entries.slice(0, MAX_ARCHIVE_CHANGELOG_RELEASES)
    },
    null,
    2
  );
}

export function extractPass1ComparableBaselineFromZipBytes(
  archiveBytes: Uint8Array
): {
  readonly snapshot: StudioComparablePackSnapshot;
  readonly changelogEntries: PackChangelogReleaseEntry[];
} {
  return extractPass1Raw(archiveBytes, parsePackChangelogJsonStrict);
}

export function planChangelogOnCompile(params: {
  readonly version: string;
  readonly compiledAt: string;
  readonly releaseNotes?: string;
  readonly currentSnap: StudioComparablePackSnapshot;
  readonly autoBaselineSnap: StudioComparablePackSnapshot | null;
  readonly previousBaselineSnap?: StudioComparablePackSnapshot | null;
  readonly existingActiveEntries: readonly PackChangelogReleaseEntry[];
}): {
  readonly activeEntries: PackChangelogReleaseEntry[];
  readonly overflowEntries: PackChangelogReleaseEntry[];
  readonly latestEntry: PackChangelogReleaseEntry;
} {
  const cleanVersion = params.version.trim();
  const top = params.existingActiveEntries[0];
  const isSameTop = Boolean(top && top.version === cleanVersion);
  const cleanNotes = sanitizeReleaseNotesText(params.releaseNotes);

  let latestEntry: PackChangelogReleaseEntry;
  if (isSameTop && top) {
    const canRecompute =
      top.previousVersion === null ||
      params.previousBaselineSnap !== undefined ||
      (params.autoBaselineSnap !== null && params.autoBaselineSnap.version !== cleanVersion);
    const base =
      top.previousVersion === null
        ? null
        : params.previousBaselineSnap !== undefined
          ? params.previousBaselineSnap
          : params.autoBaselineSnap;
    const notes = cleanNotes || top.releaseNotes;
    if (canRecompute) {
      const d = computeStudioPackDiff(params.currentSnap, base);
      latestEntry = {
        version: cleanVersion,
        compiledAt: params.compiledAt,
        previousVersion: top.previousVersion,
        ...(notes ? { releaseNotes: notes } : {}),
        counts: { added: d.addedCount, updated: d.updatedCount, retired: d.retiredCount },
        items: [...d.items]
      };
    } else {
      const delta = computeStudioPackDiff(params.currentSnap, params.autoBaselineSnap);
      const byId = new Map(top.items.map((i) => [i.id, i]));
      for (const item of delta.items) byId.set(item.id, item);
      const merged = Array.from(byId.values()).slice(0, MAX_CHANGELOG_ITEMS_PER_RELEASE);
      latestEntry = {
        version: cleanVersion,
        compiledAt: params.compiledAt,
        previousVersion: top.previousVersion,
        ...(notes ? { releaseNotes: notes } : {}),
        counts: {
          added: merged.filter((i) => i.change === "added").length,
          updated: merged.filter((i) => i.change === "updated").length,
          retired: merged.filter((i) => i.change === "retired").length
        },
        items: merged
      };
    }
  } else {
    const d = computeStudioPackDiff(params.currentSnap, params.autoBaselineSnap);
    latestEntry = {
      version: cleanVersion,
      compiledAt: params.compiledAt,
      previousVersion: params.autoBaselineSnap?.version ?? top?.version ?? null,
      ...(cleanNotes ? { releaseNotes: cleanNotes } : {}),
      counts: { added: d.addedCount, updated: d.updatedCount, retired: d.retiredCount },
      items: [...d.items]
    };
  }

  const combined = isSameTop
    ? [latestEntry, ...params.existingActiveEntries.slice(1)]
    : [latestEntry, ...params.existingActiveEntries.filter((e) => e.version !== cleanVersion)];

  return {
    activeEntries: combined.slice(0, MAX_ACTIVE_CHANGELOG_RELEASES),
    overflowEntries: combined.slice(MAX_ACTIVE_CHANGELOG_RELEASES),
    latestEntry
  };
}
