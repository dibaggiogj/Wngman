import { strFromU8 } from "fflate";
import { z } from "zod";
import {
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync
} from "@features/backup-io/backup-zip.worker";
import {
  FLEET_ROSTER_FILENAME,
  MAX_ACTIVE_CHANGELOG_RELEASES,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  PACK_CHANGELOG_FILENAME,
  PackIdSchema,
  parseFleetRosterJsonStrict,
  parseStudioMasterManifestStrict,
  parseWithAuthGuard,
  type ValidatedFleetRosterEntry,
  type ValidatedStudioMasterManifest
} from "@pages/studio/studio-schemas";
import type { StudioWorkspacePack } from "@pages/studio/studio-state";
import { sortFleetCodes } from "@shared/config/fleets";

export const PACK_CHANGELOG_SCHEMA = "downlock_pack_changelog_v1" as const;
export const PACK_CHANGELOG_ARCHIVE_SCHEMA =
  "downlock_pack_changelog_archive_v1" as const;
export const MAX_ARCHIVE_CHANGELOG_RELEASES = 500;
export const MAX_CHANGELOG_ITEMS_PER_RELEASE = 300;
export const MAX_RELEASE_NOTES_LEN = 600;

export const CHANGELOG_CATEGORY_ORDER = [
  "company_profile",
  "documents",
  "tasks",
  "tail_roster",
  "loto_config",
  "phone_links"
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
  phone_links: "PHONE & LINKS"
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

export interface StudioComparableItemEntry {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly baseFingerprint: string;
  readonly etopsFingerprint: string;
  readonly fleets?: readonly string[];
  readonly stations?: readonly string[];
}

export interface StudioComparablePackSnapshot {
  readonly packId: string;
  readonly version: string;
  readonly companyFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly etopsMode: "none" | "by_tail";
  readonly etopsAtaChapters: readonly string[];
  readonly documents: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly tasks: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly tailRoster: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly lotoConfig: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly phoneLinks: ReadonlyMap<string, StudioComparableItemEntry>;
}

const formatScopeDetail = (allFleets: boolean, fleets: readonly string[]): string =>
  allFleets || fleets.length === 0 ? "ALL FLEETS" : fleets.join(" / ");

function buildLotoComparableMap(
  cfg: StudioWorkspacePack["lotoConfig"]
): Map<string, StudioComparableItemEntry> {
  const map = new Map<string, StudioComparableItemEntry>();
  map.set("loto:cb_fmt", {
    id: "loto:cb_fmt",
    label: "CIRCUIT BREAKER TABLE FORMAT",
    detail: cfg.cbFormatMode.toUpperCase(),
    baseFingerprint: cfg.cbFormatMode,
    etopsFingerprint: ""
  });
  for (const ct of cfg.customTypes) {
    map.set(`ltype:${ct.id}`, {
      id: `ltype:${ct.id}`,
      label: ct.label,
      detail: `ACTION TYPE • ${ct.category.toUpperCase()}`,
      baseFingerprint: `${ct.label}|${ct.category}`,
      etopsFingerprint: ""
    });
  }
  for (const cf of cfg.customFields) {
    map.set(`lfield:${cf.id}`, {
      id: `lfield:${cf.id}`,
      label: cf.label,
      detail: `CUSTOM FIELD • ${cf.placeholder}`,
      baseFingerprint: `${cf.label}|${cf.placeholder}`,
      etopsFingerprint: ""
    });
  }
  for (const cd of cfg.customDoors) {
    const fl = cd.allFleets ? [] : sortFleetCodes(cd.fleets);
    map.set(`ldoor:${cd.id}`, {
      id: `ldoor:${cd.id}`,
      label: cd.label,
      detail: `DOOR / PANEL • ${formatScopeDetail(cd.allFleets, fl)}`,
      baseFingerprint: `${cd.label}|${cd.allFleets}|${fl.join(",")}`,
      etopsFingerprint: "",
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }
  return map;
}

export function snapshotFromStudioPack(
  pack: StudioWorkspacePack
): StudioComparablePackSnapshot {
  const etopsMode = pack.etopsConfig.mode === "by_tail" ? "by_tail" : "none";
  const etopsAtaChapters =
    etopsMode === "by_tail"
      ? normalizeEtopsAtaChaptersList(pack.etopsConfig.etopsAtaChapters)
      : [];

  const documents = new Map<string, StudioComparableItemEntry>();
  for (const fld of pack.folders) {
    documents.set(`folder:${fld.packItemId}`, {
      id: `folder:${fld.packItemId}`,
      label: fld.name,
      detail: "FOLDER",
      baseFingerprint: `${fld.name}|${fld.parentId ?? ""}`,
      etopsFingerprint: ""
    });
  }
  for (const d of pack.documents) {
    const fl = d.allFleets ? [] : sortFleetCodes(d.fleets);
    const s =
      etopsMode === "by_tail" && !d.allFleets
        ? normalizeItemEtopsScope(d.etopsScope)
        : { etops: true, nonEtops: true };
    documents.set(`doc:${d.packItemId}`, {
      id: `doc:${d.packItemId}`,
      label: d.title,
      detail: `${d.kind.toUpperCase()} • ${d.ata} • ${d.allFleets ? "GENERAL" : formatScopeDetail(false, fl)}`,
      baseFingerprint: JSON.stringify([
        d.kind, d.title, d.ata, d.allFleets, fl, d.folderId ?? null,
        d.pinned, d.notes, d.kind === "card" ? d.cardBody : d.sha256
      ]),
      etopsFingerprint: `${s.etops}:${s.nonEtops}`,
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }

  const tasks = new Map<string, StudioComparableItemEntry>();
  for (const t of pack.tasks) {
    const fl = t.allFleets ? [] : sortFleetCodes(t.fleets);
    const s =
      etopsMode === "by_tail"
        ? normalizeItemEtopsScope(t.etopsScope)
        : { etops: true, nonEtops: true };
    const sig =
      etopsMode === "by_tail" ? (t.etopsSignificantOverride ?? "auto") : "auto";
    tasks.set(`task:${t.packItemId}`, {
      id: `task:${t.packItemId}`,
      label: t.title,
      detail: `${t.ata} • ${formatScopeDetail(t.allFleets, fl)}`,
      baseFingerprint: JSON.stringify([
        t.title, t.ata, t.allFleets, fl, t.lotoSteps, t.cowlSteps, t.noteSteps
      ]),
      etopsFingerprint: `${s.etops}:${s.nonEtops}:${sig}`,
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }

  const tailRoster = new Map<string, StudioComparableItemEntry>();
  for (const r of pack.fleetRoster) {
    const effEtops = etopsMode === "by_tail" ? Boolean(r.etops) : false;
    tailRoster.set(`tail:${r.tail}`, {
      id: `tail:${r.tail}`,
      label: r.tail,
      detail: `${r.nose ? `NOSE ${r.nose} • ` : ""}${r.fleet}${effEtops ? " • ETOPS" : ""}`,
      baseFingerprint: `${r.tail}|${r.nose ?? ""}|${r.fleet}`,
      etopsFingerprint: String(effEtops),
      fleets: [r.fleet]
    });
  }

  const phoneLinks = new Map<string, StudioComparableItemEntry>();
  for (const p of pack.phoneBook) {
    phoneLinks.set(`phone:${p.packItemId}`, {
      id: `phone:${p.packItemId}`,
      label: p.name,
      detail: `PHONE • ${p.category} • ${p.stations.join(", ")}`,
      baseFingerprint: JSON.stringify([p.name, p.number, p.description, p.category, p.stations]),
      etopsFingerprint: "",
      stations: [...p.stations]
    });
  }
  for (const l of pack.links) {
    phoneLinks.set(`link:${l.packItemId}`, {
      id: `link:${l.packItemId}`,
      label: l.title,
      detail: `LINK • ${l.category} • ${l.stations.join(", ")}`,
      baseFingerprint: JSON.stringify([l.title, l.url, l.description, l.category, l.stations]),
      etopsFingerprint: "",
      stations: [...l.stations]
    });
  }

  return {
    packId: pack.packId,
    version: pack.version.trim(),
    companyFleets: sortFleetCodes(pack.companyProfile.companyFleets),
    carrierFilter: pack.companyProfile.carrierFilter ?? null,
    etopsMode,
    etopsAtaChapters,
    documents,
    tasks,
    tailRoster,
    lotoConfig: buildLotoComparableMap(pack.lotoConfig),
    phoneLinks
  };
}

export function snapshotFromManifestAndRoster(
  manifest: ValidatedStudioMasterManifest,
  fleetRoster: readonly ValidatedFleetRosterEntry[]
): StudioComparablePackSnapshot {
  return snapshotFromStudioPack({
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: manifest.packId,
    packName: manifest.packName,
    version: manifest.version,
    categories: [...manifest.categories],
    stations: [...manifest.stations],
    companyProfile: manifest.companyProfile ?? { companyFleets: [], carrierFilter: null },
    etopsConfig: manifest.etopsConfig ?? { mode: "none", etopsAtaChapters: [] },
    fleetRoster: [...fleetRoster],
    folders: manifest.folders.map((f) => ({
      id: f.id, packItemId: f.packItemId, name: f.name, parentId: f.parentId
    })),
    documents: manifest.documents.map((d) => ({
      packItemId: d.packItemId,
      kind: d.meta.kind,
      title: d.meta.title,
      ata: d.meta.ataChapter,
      fleets: d.meta.isGeneral ? [] : d.meta.effectivity,
      allFleets: d.meta.isGeneral,
      ...(d.meta.etopsScope ? { etopsScope: d.meta.etopsScope } : {}),
      folderId: d.meta.folderId,
      pinned: d.meta.pinned,
      notes: d.meta.notes,
      cardBody: d.meta.cardBody,
      fileName: d.meta.fileName,
      mimeType: d.meta.mimeType,
      fileSize: d.meta.fileSize,
      sha256: d.sha256,
      binaryBytes: null
    })),
    tasks: [...manifest.tasks],
    lotoConfig: manifest.lotoConfig,
    phoneBook: [...manifest.phoneBook],
    links: [...manifest.links],
    changelogEntries: [],
    autoBaseline: null
  });
}

export function extractPass1ComparableBaselineFromZipBytes(
  archiveBytes: Uint8Array
): {
  readonly snapshot: StudioComparablePackSnapshot;
  readonly changelogEntries: PackChangelogReleaseEntry[];
} {
  const manifestBytes = executeUnzipPass1ManifestSync(archiveBytes);
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new Error("INVALID MANIFEST.JSON IN BASELINE .ZIP");
  }
  const manifest = parseStudioMasterManifestStrict(rawManifest);
  const sidecarPaths: string[] = [];
  if (manifest.fleetRosterFile === FLEET_ROSTER_FILENAME) sidecarPaths.push(FLEET_ROSTER_FILENAME);
  if (manifest.changelogFile === PACK_CHANGELOG_FILENAME) sidecarPaths.push(PACK_CHANGELOG_FILENAME);
  const sidecars =
    sidecarPaths.length > 0 ? executeUnzipPass2EntriesSync(archiveBytes, sidecarPaths) : {};
  const rosterBytes = sidecars[FLEET_ROSTER_FILENAME];
  const clBytes = sidecars[PACK_CHANGELOG_FILENAME];
  return {
    snapshot: snapshotFromManifestAndRoster(
      manifest,
      rosterBytes ? parseFleetRosterJsonStrict(JSON.parse(strFromU8(rosterBytes))) : []
    ),
    changelogEntries: clBytes ? parsePackChangelogJsonStrict(JSON.parse(strFromU8(clBytes))) : []
  };
}

export interface StudioComputedPackDiff {
  readonly baselineVersion: string | null;
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly retiredCount: number;
  readonly items: readonly PackChangelogDiffItem[];
}

export function computeStudioPackDiff(
  current: StudioComparablePackSnapshot,
  baseline: StudioComparablePackSnapshot | null
): StudioComputedPackDiff {
  const items: PackChangelogDiffItem[] = [];
  let addedCount = 0;
  let updatedCount = 0;
  let retiredCount = 0;

  const pushItem = (item: PackChangelogDiffItem): void => {
    if (item.change === "added") addedCount += 1;
    else if (item.change === "updated") updatedCount += 1;
    else retiredCount += 1;
    if (items.length < MAX_CHANGELOG_ITEMS_PER_RELEASE) items.push(item);
  };

  const pushProfile = (
    id: string,
    change: "added" | "updated",
    label: string,
    detail: string
  ): void => pushItem({ id, change, category: "company_profile", label, detail });

  if (!baseline) {
    if (current.companyFleets.length > 0) {
      pushProfile("profile:fleets", "added", "OPERATED FLEETS", current.companyFleets.join(", "));
    }
    if (current.carrierFilter) {
      pushProfile("profile:carrier", "added", "CARRIER FILTER", current.carrierFilter);
    }
    if (current.etopsMode === "by_tail") {
      pushProfile("profile:etops", "added", "ETOPS CONFIGURATION", "ETOPS ENABLED");
    }
  } else {
    if (current.companyFleets.join(",") !== baseline.companyFleets.join(",")) {
      pushProfile(
        "profile:fleets",
        "updated",
        "OPERATED FLEETS",
        `${baseline.companyFleets.join(", ") || "NONE"} -> ${current.companyFleets.join(", ") || "NONE"}`
      );
    }
    if ((current.carrierFilter ?? "") !== (baseline.carrierFilter ?? "")) {
      pushProfile(
        "profile:carrier",
        "updated",
        "CARRIER FILTER",
        `${baseline.carrierFilter ?? "NONE"} -> ${current.carrierFilter ?? "NONE"}`
      );
    }
    if (current.etopsMode !== baseline.etopsMode) {
      pushProfile(
        "profile:etops",
        "updated",
        "ETOPS CONFIGURATION",
        current.etopsMode === "by_tail"
          ? "ETOPS DISABLED -> ETOPS ENABLED"
          : "ETOPS ENABLED -> ETOPS DISABLED"
      );
    } else if (
      current.etopsMode === "by_tail" &&
      current.etopsAtaChapters.join(",") !== baseline.etopsAtaChapters.join(",")
    ) {
      pushProfile(
        "profile:etops_ata",
        "updated",
        "ETOPS ATA CHAPTERS",
        `${current.etopsAtaChapters.length} ACTIVE CHAPTERS`
      );
    }
  }

  const compareEtopsPerItem =
    Boolean(baseline) &&
    current.etopsMode === "by_tail" &&
    baseline?.etopsMode === "by_tail";

  const pushFromComparable = (
    change: "added" | "updated" | "retired",
    category: PackChangelogCategoryId,
    e: StudioComparableItemEntry
  ): void =>
    pushItem({
      id: e.id,
      change,
      category,
      label: e.label,
      detail: e.detail,
      ...(e.fleets ? { fleets: [...e.fleets] } : {}),
      ...(e.stations ? { stations: [...e.stations] } : {})
    });

  const diffCategoryMap = (
    category: PackChangelogCategoryId,
    curMap: ReadonlyMap<string, StudioComparableItemEntry>,
    baseMap: ReadonlyMap<string, StudioComparableItemEntry> | null,
    skipDefaultLotoFmtOnInitial = false
  ): void => {
    for (const [key, cur] of curMap.entries()) {
      if (!baseMap) {
        if (skipDefaultLotoFmtOnInitial && key === "loto:cb_fmt" && cur.baseFingerprint === "oem") {
          continue;
        }
        pushFromComparable("added", category, cur);
        continue;
      }
      const prev = baseMap.get(key);
      if (!prev) {
        pushFromComparable("added", category, cur);
      } else if (
        cur.baseFingerprint !== prev.baseFingerprint ||
        (compareEtopsPerItem && cur.etopsFingerprint !== prev.etopsFingerprint)
      ) {
        pushFromComparable("updated", category, cur);
      }
    }
    if (baseMap) {
      for (const [key, prev] of baseMap.entries()) {
        if (!curMap.has(key)) pushFromComparable("retired", category, prev);
      }
    }
  };

  diffCategoryMap("documents", current.documents, baseline?.documents ?? null);
  diffCategoryMap("tasks", current.tasks, baseline?.tasks ?? null);
  diffCategoryMap("tail_roster", current.tailRoster, baseline?.tailRoster ?? null);
  diffCategoryMap("loto_config", current.lotoConfig, baseline?.lotoConfig ?? null, true);
  diffCategoryMap("phone_links", current.phoneLinks, baseline?.phoneLinks ?? null);

  return {
    baselineVersion: baseline?.version ?? null,
    addedCount,
    updatedCount,
    retiredCount,
    items
  };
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
