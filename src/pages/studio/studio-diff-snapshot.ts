import { strFromU8 } from "fflate";
import { normalizeQuickRefCardBody } from "@entities/docs/folders";
import {
  computeCanonicalWeatherAlertFingerprint,
  formatWeatherAlertTriggerSummary
} from "@entities/weather-alerts/schema";
import { isSafeRelativeZipEntryPath } from "@features/backup-io/backup-schemas";
import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync
} from "@features/backup-io/backup-zip.worker";
import type { PackChangelogReleaseEntry } from "@pages/studio/studio-changelog";
import { formatStudioFolderTrail } from "@pages/studio/studio-docs-folders";
import { getLiveStudioLotoActionTypes } from "@pages/studio/studio-loto-modals";
import {
  FLEET_ROSTER_FILENAME,
  MAX_ACTIVE_CHANGELOG_RELEASES,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  PACK_CHANGELOG_FILENAME,
  parseFleetRosterJsonStrict,
  parseStudioMasterManifestStrict,
  resolveTaskEtopsSignificant,
  type PackWeatherAlertEntry,
  type ValidatedFleetRosterEntry,
  type ValidatedPackLinkEntry,
  type ValidatedPackPhoneEntry,
  type ValidatedStudioMasterManifest
} from "@pages/studio/studio-schemas";
import type { StudioWorkspacePack } from "@pages/studio/studio-state";
import { BACKUP_LIMITS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import type { EtopsScopeValue } from "@shared/lib/etops-rules";

export interface StudioBinaryDocLocator {
  readonly packItemId: string;
  readonly kind: "pdf" | "image";
  readonly title: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly zipEntryPath: string;
  readonly memoryBytes: Uint8Array | null;
}

export interface StudioMutableBinaryHolder {
  archiveBytes: Uint8Array | null;
  locators: Map<string, StudioBinaryDocLocator>;
}

export interface NormalizedStudioFolderSnap {
  readonly id: string;
  readonly packItemId: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly trail: string;
}

export interface NormalizedStudioDocSnap {
  readonly packItemId: string;
  readonly kind: "pdf" | "image" | "card";
  readonly title: string;
  readonly ata: string;
  readonly allFleets: boolean;
  readonly fleets: readonly string[];
  readonly folderId: string | null;
  readonly folderTrail: string;
  readonly pinned: boolean;
  readonly notes: string;
  readonly cardBody: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly contentKey: string;
  readonly etopsScope: EtopsScopeValue;
}

export interface NormalizedStudioTaskLotoStepSnap {
  readonly typeId: string;
  readonly typeLabel: string;
  readonly location: string;
  readonly description: string;
  readonly customSummary: string;
  readonly key: string;
}

export interface NormalizedStudioTaskSnap {
  readonly packItemId: string;
  readonly title: string;
  readonly ata: string;
  readonly allFleets: boolean;
  readonly fleets: readonly string[];
  readonly etopsScope: EtopsScopeValue;
  readonly etopsSignificantOverride: "auto" | "on" | "off";
  readonly effectiveEtopsSignificant: boolean;
  readonly autoMatchedAta: string | null;
  readonly lotoSteps: readonly NormalizedStudioTaskLotoStepSnap[];
  readonly cowlSteps: readonly { readonly cardId: string; readonly label: string }[];
  readonly noteSteps: readonly { readonly text: string }[];
}

export interface NormalizedStudioTailSnap {
  readonly tail: string;
  readonly nose: string;
  readonly fleet: string;
  readonly etops: boolean;
}

export interface NormalizedStudioLotoTypeSnap {
  readonly id: string;
  readonly label: string;
  readonly category: string;
}

export interface NormalizedStudioLotoFieldSnap {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
}

export interface NormalizedStudioLotoDoorSnap {
  readonly id: string;
  readonly label: string;
  readonly allFleets: boolean;
  readonly fleets: readonly string[];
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
  readonly packName: string;
  readonly version: string;
  readonly compiledAt: string | null;
  readonly packDownloadUrl: string | null;
  readonly categories: readonly string[];
  readonly stations: readonly string[];
  readonly companyFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly etopsMode: "none" | "by_tail";
  readonly etopsAtaChapters: readonly string[];
  readonly cbFormatMode: "oem" | "generic";
  readonly foldersMap: ReadonlyMap<string, NormalizedStudioFolderSnap>;
  readonly docsMap: ReadonlyMap<string, NormalizedStudioDocSnap>;
  readonly tasksMap: ReadonlyMap<string, NormalizedStudioTaskSnap>;
  readonly rosterMap: ReadonlyMap<string, NormalizedStudioTailSnap>;
  readonly lotoTypesMap: ReadonlyMap<string, NormalizedStudioLotoTypeSnap>;
  readonly lotoFieldsMap: ReadonlyMap<string, NormalizedStudioLotoFieldSnap>;
  readonly lotoDoorsMap: ReadonlyMap<string, NormalizedStudioLotoDoorSnap>;
  readonly phonesMap: ReadonlyMap<string, ValidatedPackPhoneEntry>;
  readonly linksMap: ReadonlyMap<string, ValidatedPackLinkEntry>;
  readonly weatherAlertsMap: ReadonlyMap<string, PackWeatherAlertEntry>;
  readonly documents: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly tasks: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly tailRoster: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly lotoConfig: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly phoneLinks: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly weatherAlerts: ReadonlyMap<string, StudioComparableItemEntry>;
  readonly binaryHolder: StudioMutableBinaryHolder;
}

function fallbackBytesContentKey(bytes: Uint8Array | null, fileSize: number): string {
  if (!bytes || bytes.byteLength === 0) return `len:${fileSize}`;
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(bytes.byteLength / 512));
  for (let i = 0; i < bytes.byteLength; i += step) {
    h = Math.imul(h ^ (bytes[i] ?? 0), 0x01000193) >>> 0;
  }
  return `mem:${bytes.byteLength}:${h.toString(16).padStart(8, "0")}`;
}

const formatScopeDetail = (allFleets: boolean, fleets: readonly string[]): string =>
  allFleets || fleets.length === 0 ? "ALL FLEETS" : fleets.join(" / ");

export function releaseStudioSnapshotBinaries(
  snap: StudioComparablePackSnapshot | null | undefined
): void {
  if (!snap) return;
  snap.binaryHolder.archiveBytes = null;
  snap.binaryHolder.locators.clear();
}

export function snapshotFromStudioPack(
  pack: StudioWorkspacePack,
  meta?: {
    readonly compiledAt?: string | null;
    readonly archiveBytes?: Uint8Array | null;
    readonly zipPathByDocId?: ReadonlyMap<string, string>;
  }
): StudioComparablePackSnapshot {
  const etopsMode = pack.etopsConfig.mode === "by_tail" ? "by_tail" : "none";
  const etopsAtaChapters =
    etopsMode === "by_tail" ? normalizeEtopsAtaChaptersList(pack.etopsConfig.etopsAtaChapters) : [];

  const foldersMap = new Map<string, NormalizedStudioFolderSnap>();
  const documents = new Map<string, StudioComparableItemEntry>();
  for (const fld of pack.folders) {
    const trail = formatStudioFolderTrail(pack.folders, fld.id);
    foldersMap.set(fld.packItemId, {
      id: fld.id,
      packItemId: fld.packItemId,
      name: fld.name,
      parentId: fld.parentId,
      trail
    });
    documents.set(`folder:${fld.packItemId}`, {
      id: `folder:${fld.packItemId}`,
      label: fld.name,
      detail: "FOLDER",
      baseFingerprint: `${fld.name}|${fld.parentId ?? ""}`,
      etopsFingerprint: ""
    });
  }

  const docsMap = new Map<string, NormalizedStudioDocSnap>();
  const locators = new Map<string, StudioBinaryDocLocator>();
  for (const d of pack.documents) {
    const fl = d.allFleets ? [] : sortFleetCodes(d.fleets);
    const s =
      etopsMode === "by_tail" && !d.allFleets
        ? normalizeItemEtopsScope(d.etopsScope)
        : { etops: true, nonEtops: true };
    const normCard = d.kind === "card" ? normalizeQuickRefCardBody(d.cardBody, 20_000) : "";
    const cleanSha = d.sha256.trim().toLowerCase();
    const contentKey =
      d.kind === "card" ? normCard : cleanSha || fallbackBytesContentKey(d.binaryBytes, d.fileSize);
    const folderTrail = formatStudioFolderTrail(pack.folders, d.folderId);
    docsMap.set(d.packItemId, {
      packItemId: d.packItemId,
      kind: d.kind,
      title: d.title,
      ata: d.ata,
      allFleets: d.allFleets,
      fleets: fl,
      folderId: d.folderId,
      folderTrail,
      pinned: d.pinned,
      notes: d.notes,
      cardBody: normCard,
      fileName: d.fileName,
      mimeType: d.mimeType,
      fileSize: d.fileSize,
      sha256: cleanSha,
      contentKey,
      etopsScope: s
    });
    if (d.kind !== "card") {
      locators.set(d.packItemId, {
        packItemId: d.packItemId,
        kind: d.kind,
        title: d.title,
        fileName: d.fileName,
        mimeType: d.mimeType,
        fileSize: d.fileSize,
        sha256: cleanSha,
        zipEntryPath: meta?.zipPathByDocId?.get(d.packItemId) ?? "",
        memoryBytes: d.binaryBytes
      });
    }
    documents.set(`doc:${d.packItemId}`, {
      id: `doc:${d.packItemId}`,
      label: d.title,
      detail: `${d.kind.toUpperCase()} • ${d.ata} • ${d.allFleets ? "GENERAL" : formatScopeDetail(false, fl)}`,
      baseFingerprint: JSON.stringify([
        d.kind,
        d.title,
        d.ata,
        d.allFleets,
        fl,
        d.folderId ?? null,
        d.pinned,
        d.notes,
        contentKey
      ]),
      etopsFingerprint: `${s.etops}:${s.nonEtops}`,
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }

  const liveTypes = getLiveStudioLotoActionTypes(pack.lotoConfig);
  const lotoTypeById = new Map(liveTypes.map((lt) => [lt.id, lt.label]));
  const tasksMap = new Map<string, NormalizedStudioTaskSnap>();
  const tasks = new Map<string, StudioComparableItemEntry>();
  for (const t of pack.tasks) {
    const fl = t.allFleets ? [] : sortFleetCodes(t.fleets);
    const s =
      etopsMode === "by_tail"
        ? normalizeItemEtopsScope(t.etopsScope)
        : { etops: true, nonEtops: true };
    const sig = etopsMode === "by_tail" ? (t.etopsSignificantOverride ?? "auto") : "auto";
    const resolvedSig =
      etopsMode === "by_tail"
        ? resolveTaskEtopsSignificant({
            etopsScope: s,
            etopsSignificantOverride: sig,
            ata: t.ata,
            etopsAtaChapters
          })
        : { effective: false, autoMatchedAta: null, override: "auto" as const };
    const normLotoSteps: NormalizedStudioTaskLotoStepSnap[] = t.lotoSteps.map((st) => {
      const customPairs = Object.entries(st.custom ?? {})
        .filter(([k, v]) => Boolean(v) && k.trim().toUpperCase() !== "_ETOPS_SIG")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}: ${v}`)
        .join(" • ");
      return {
        typeId: st.type,
        typeLabel: lotoTypeById.get(st.type) ?? st.type.toUpperCase(),
        location: st.location,
        description: st.description,
        customSummary: customPairs,
        key: `${st.type}|${st.location}|${st.description}|${customPairs}`
      };
    });
    tasksMap.set(t.packItemId, {
      packItemId: t.packItemId,
      title: t.title,
      ata: t.ata,
      allFleets: t.allFleets,
      fleets: fl,
      etopsScope: s,
      etopsSignificantOverride: sig,
      effectiveEtopsSignificant: resolvedSig.effective,
      autoMatchedAta: resolvedSig.autoMatchedAta,
      lotoSteps: normLotoSteps,
      cowlSteps: t.cowlSteps.map((c) => ({ cardId: c.cardId, label: c.label })),
      noteSteps: t.noteSteps.map((n) => ({ text: n.text }))
    });
    tasks.set(`task:${t.packItemId}`, {
      id: `task:${t.packItemId}`,
      label: t.title,
      detail: `${t.ata} • ${formatScopeDetail(t.allFleets, fl)}`,
      baseFingerprint: JSON.stringify([
        t.title,
        t.ata,
        t.allFleets,
        fl,
        t.lotoSteps,
        t.cowlSteps,
        t.noteSteps
      ]),
      etopsFingerprint: `${s.etops}:${s.nonEtops}:${sig}`,
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }

  const rosterMap = new Map<string, NormalizedStudioTailSnap>();
  const tailRoster = new Map<string, StudioComparableItemEntry>();
  for (const r of pack.fleetRoster) {
    const effEtops = etopsMode === "by_tail" ? Boolean(r.etops) : false;
    rosterMap.set(r.tail, { tail: r.tail, nose: r.nose ?? "", fleet: r.fleet, etops: effEtops });
    tailRoster.set(`tail:${r.tail}`, {
      id: `tail:${r.tail}`,
      label: r.tail,
      detail: `${r.nose ? `NOSE ${r.nose} • ` : ""}${r.fleet}${effEtops ? " • ETOPS" : ""}`,
      baseFingerprint: `${r.tail}|${r.nose ?? ""}|${r.fleet}`,
      etopsFingerprint: String(effEtops),
      fleets: [r.fleet]
    });
  }

  const lotoConfig = new Map<string, StudioComparableItemEntry>();
  const lotoTypesMap = new Map<string, NormalizedStudioLotoTypeSnap>();
  const lotoFieldsMap = new Map<string, NormalizedStudioLotoFieldSnap>();
  const lotoDoorsMap = new Map<string, NormalizedStudioLotoDoorSnap>();
  lotoConfig.set("loto:cb_fmt", {
    id: "loto:cb_fmt",
    label: "CIRCUIT BREAKER TABLE FORMAT",
    detail: pack.lotoConfig.cbFormatMode.toUpperCase(),
    baseFingerprint: pack.lotoConfig.cbFormatMode,
    etopsFingerprint: ""
  });
  for (const ct of pack.lotoConfig.customTypes) {
    lotoTypesMap.set(ct.id, { id: ct.id, label: ct.label, category: ct.category });
    lotoConfig.set(`ltype:${ct.id}`, {
      id: `ltype:${ct.id}`,
      label: ct.label,
      detail: `ACTION TYPE • ${ct.category.toUpperCase()}`,
      baseFingerprint: `${ct.label}|${ct.category}`,
      etopsFingerprint: ""
    });
  }
  for (const cf of pack.lotoConfig.customFields) {
    lotoFieldsMap.set(cf.id, { id: cf.id, label: cf.label, placeholder: cf.placeholder });
    lotoConfig.set(`lfield:${cf.id}`, {
      id: `lfield:${cf.id}`,
      label: cf.label,
      detail: `CUSTOM FIELD • ${cf.placeholder}`,
      baseFingerprint: `${cf.label}|${cf.placeholder}`,
      etopsFingerprint: ""
    });
  }
  for (const cd of pack.lotoConfig.customDoors) {
    const fl = cd.allFleets ? [] : sortFleetCodes(cd.fleets);
    lotoDoorsMap.set(cd.id, { id: cd.id, label: cd.label, allFleets: cd.allFleets, fleets: fl });
    lotoConfig.set(`ldoor:${cd.id}`, {
      id: `ldoor:${cd.id}`,
      label: cd.label,
      detail: `DOOR / PANEL • ${formatScopeDetail(cd.allFleets, fl)}`,
      baseFingerprint: `${cd.label}|${cd.allFleets}|${fl.join(",")}`,
      etopsFingerprint: "",
      ...(fl.length > 0 ? { fleets: fl } : {})
    });
  }

  const phonesMap = new Map<string, ValidatedPackPhoneEntry>();
  const linksMap = new Map<string, ValidatedPackLinkEntry>();
  const phoneLinks = new Map<string, StudioComparableItemEntry>();
  for (const p of pack.phoneBook) {
    phonesMap.set(p.packItemId, p);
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
    linksMap.set(l.packItemId, l);
    phoneLinks.set(`link:${l.packItemId}`, {
      id: `link:${l.packItemId}`,
      label: l.title,
      detail: `LINK • ${l.category} • ${l.stations.join(", ")}`,
      baseFingerprint: JSON.stringify([l.title, l.url, l.description, l.category, l.stations]),
      etopsFingerprint: "",
      stations: [...l.stations]
    });
  }

  const weatherAlertsMap = new Map<string, PackWeatherAlertEntry>();
  const weatherAlerts = new Map<string, StudioComparableItemEntry>();
  for (const w of pack.weatherAlerts) {
    weatherAlertsMap.set(w.packItemId, w);
    weatherAlerts.set(`wx:${w.packItemId}`, {
      id: `wx:${w.packItemId}`,
      label: w.title,
      detail: `${w.alertType} • ${formatWeatherAlertTriggerSummary(w)}`,
      baseFingerprint: computeCanonicalWeatherAlertFingerprint(w),
      etopsFingerprint: ""
    });
  }

  return {
    packId: pack.packId,
    packName: pack.packName,
    version: pack.version.trim(),
    compiledAt: meta?.compiledAt ?? null,
    packDownloadUrl: pack.packDownloadUrl?.trim() || null,
    categories: [...pack.categories],
    stations: [...pack.stations],
    companyFleets: sortFleetCodes(pack.companyProfile.companyFleets),
    carrierFilter: pack.companyProfile.carrierFilter ?? null,
    etopsMode,
    etopsAtaChapters,
    cbFormatMode: pack.lotoConfig.cbFormatMode,
    foldersMap,
    docsMap,
    tasksMap,
    rosterMap,
    lotoTypesMap,
    lotoFieldsMap,
    lotoDoorsMap,
    phonesMap,
    linksMap,
    weatherAlertsMap,
    documents,
    tasks,
    tailRoster,
    lotoConfig,
    phoneLinks,
    weatherAlerts,
    binaryHolder: { archiveBytes: meta?.archiveBytes ?? null, locators }
  };
}

export function snapshotFromManifestAndRoster(
  manifest: ValidatedStudioMasterManifest,
  fleetRoster: readonly ValidatedFleetRosterEntry[],
  archiveBytes?: Uint8Array | null
): StudioComparablePackSnapshot {
  const zipPathByDocId = new Map<string, string>();
  for (const d of manifest.documents) {
    if (d.meta.kind !== "card" && d.zipEntryPath) {
      if (!isSafeRelativeZipEntryPath(d.zipEntryPath)) {
        throw new Error("UNSAFE FILE PATH IN .ZIP MANIFEST BLOCKED");
      }
      zipPathByDocId.set(d.packItemId, d.zipEntryPath);
    }
  }
  return snapshotFromStudioPack(
    {
      sourceMode: "zip_memory",
      dirHandle: null,
      packId: manifest.packId,
      packName: manifest.packName,
      version: manifest.version,
      categories: [...manifest.categories],
      stations: [...manifest.stations],
      ...(manifest.packDownloadUrl ? { packDownloadUrl: manifest.packDownloadUrl } : {}),
      companyProfile: manifest.companyProfile ?? { companyFleets: [], carrierFilter: null },
      etopsConfig: manifest.etopsConfig ?? { mode: "none", etopsAtaChapters: [] },
      fleetRoster: [...fleetRoster],
      folders: manifest.folders.map((f) => ({
        id: f.id,
        packItemId: f.packItemId,
        name: f.name,
        parentId: f.parentId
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
      weatherAlerts: [...manifest.weatherAlerts],
      changelogEntries: [],
      autoBaseline: null
    },
    { compiledAt: manifest.compiledAt ?? null, archiveBytes: archiveBytes ?? null, zipPathByDocId }
  );
}

export function extractPass1ComparableBaselineFromZipBytes(
  archiveBytes: Uint8Array,
  parseChangelogFn?: (raw: unknown) => PackChangelogReleaseEntry[]
): {
  readonly snapshot: StudioComparablePackSnapshot;
  readonly changelogEntries: PackChangelogReleaseEntry[];
} {
  if (archiveBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
  }
  const manifestBytes = executeUnzipPass1ManifestSync(archiveBytes);
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new Error("INVALID MANIFEST.JSON IN .ZIP ARCHIVE");
  }
  const manifest = parseStudioMasterManifestStrict(rawManifest);
  if (
    manifest.changelogCount !== undefined &&
    manifest.changelogCount > MAX_ACTIVE_CHANGELOG_RELEASES
  ) {
    throw new Error("CHANGELOG COUNT EXCEEDS ACTIVE RELEASE LIMIT");
  }
  const sidecarPaths: string[] = [];
  if (manifest.fleetRosterFile === FLEET_ROSTER_FILENAME) sidecarPaths.push(FLEET_ROSTER_FILENAME);
  if (parseChangelogFn && manifest.changelogFile === PACK_CHANGELOG_FILENAME) {
    sidecarPaths.push(PACK_CHANGELOG_FILENAME);
  }
  const sidecars =
    sidecarPaths.length > 0 ? executeUnzipPass2EntriesSync(archiveBytes, sidecarPaths) : {};
  const rosterBytes = sidecars[FLEET_ROSTER_FILENAME];
  const clBytes = sidecars[PACK_CHANGELOG_FILENAME];
  let roster: ValidatedFleetRosterEntry[] = [];
  if (rosterBytes) {
    let rawRoster: unknown;
    try {
      rawRoster = JSON.parse(strFromU8(rosterBytes));
    } catch {
      throw new Error("INVALID FLEET-ROSTER.JSON IN .ZIP ARCHIVE");
    }
    roster = parseFleetRosterJsonStrict(rawRoster);
  }
  let changelogEntries: PackChangelogReleaseEntry[] = [];
  if (clBytes && parseChangelogFn) {
    let rawCl: unknown;
    try {
      rawCl = JSON.parse(strFromU8(clBytes));
    } catch {
      throw new Error("INVALID CHANGELOG.JSON IN .ZIP ARCHIVE");
    }
    changelogEntries = parseChangelogFn(rawCl);
  }
  return {
    snapshot: snapshotFromManifestAndRoster(manifest, roster, archiveBytes),
    changelogEntries
  };
}
