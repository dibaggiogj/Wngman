import type {
  PackChangelogCategoryId,
  PackChangelogDiffItem
} from "@pages/studio/studio-changelog";
import {
  extractPass1ComparableBaselineFromZipBytes,
  releaseStudioSnapshotBinaries,
  snapshotFromManifestAndRoster,
  snapshotFromStudioPack,
  type NormalizedStudioDocSnap,
  type NormalizedStudioFolderSnap,
  type NormalizedStudioLotoDoorSnap,
  type NormalizedStudioLotoFieldSnap,
  type NormalizedStudioLotoTypeSnap,
  type NormalizedStudioTailSnap,
  type NormalizedStudioTaskLotoStepSnap,
  type NormalizedStudioTaskSnap,
  type StudioBinaryDocLocator,
  type StudioComparableItemEntry,
  type StudioComparablePackSnapshot
} from "@pages/studio/studio-diff-snapshot";

export {
  extractPass1ComparableBaselineFromZipBytes,
  releaseStudioSnapshotBinaries,
  snapshotFromManifestAndRoster,
  snapshotFromStudioPack,
  type NormalizedStudioDocSnap,
  type NormalizedStudioFolderSnap,
  type NormalizedStudioLotoDoorSnap,
  type NormalizedStudioLotoFieldSnap,
  type NormalizedStudioLotoTypeSnap,
  type NormalizedStudioTailSnap,
  type NormalizedStudioTaskLotoStepSnap,
  type NormalizedStudioTaskSnap,
  type StudioBinaryDocLocator,
  type StudioComparableItemEntry,
  type StudioComparablePackSnapshot
};

export const MAX_CHANGELOG_ITEMS_PER_RELEASE = 300;

export type StudioReviewSectionId =
  | "profile"
  | "fleet"
  | "docs"
  | "tasks"
  | "loto"
  | "phone_links";

export type StudioReviewChangeKind = "added" | "modified" | "retired";

export interface StudioComputedPackDiff {
  readonly baselineVersion: string | null;
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly retiredCount: number;
  readonly items: readonly PackChangelogDiffItem[];
}

export type StudioReviewEntityKind =
  | "company_profile"
  | "tail"
  | "etops_ata"
  | "folder"
  | "doc"
  | "task"
  | "loto_cb_fmt"
  | "loto_type"
  | "loto_field"
  | "loto_door"
  | "phone"
  | "link"
  | "dir_config";

export interface StudioReviewDiffItem {
  readonly id: string;
  readonly jumpId: string;
  readonly section: StudioReviewSectionId;
  readonly entityKind: StudioReviewEntityKind;
  readonly change: StudioReviewChangeKind;
  readonly title: string;
  readonly meta: string;
  readonly etopsChanged: boolean;
  readonly reviewFingerprint: string;
  readonly entityKey: string;
}

export interface StudioComputedReviewDiff {
  readonly baselineVersion: string | null;
  readonly proposedVersion: string;
  readonly etopsEnabledAnywhere: boolean;
  readonly compareEtopsPerItem: boolean;
  readonly addedCount: number;
  readonly modifiedCount: number;
  readonly retiredCount: number;
  readonly items: readonly StudioReviewDiffItem[];
}

export type LcsAlignedRow<T> =
  | { readonly status: "unchanged"; readonly left: T; readonly right: T; readonly leftIndex: number; readonly rightIndex: number }
  | { readonly status: "modified"; readonly left: T; readonly right: T; readonly leftIndex: number; readonly rightIndex: number }
  | { readonly status: "added"; readonly left: null; readonly right: T; readonly leftIndex: null; readonly rightIndex: number }
  | { readonly status: "removed"; readonly left: T; readonly right: null; readonly leftIndex: number; readonly rightIndex: null };

function fastHashHex(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function alignOrderedItemsLcs<T>(
  leftItems: readonly T[],
  rightItems: readonly T[],
  exactKeyFn: (item: T) => string,
  pairIdentityFn?: (left: T, right: T) => boolean
): LcsAlignedRow<T>[] {
  const m = leftItems.length;
  const n = rightItems.length;
  if (m === 0 && n === 0) return [];

  const leftKeys = leftItems.map(exactKeyFn);
  const rightKeys = rightItems.map(exactKeyFn);
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    const rowCur = dp[i]!;
    const rowNext = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      rowCur[j] =
        leftKeys[i] === rightKeys[j]
          ? (rowNext[j + 1] ?? 0) + 1
          : Math.max(rowNext[j] ?? 0, rowCur[j + 1] ?? 0);
    }
  }

  const rawOps: (
    | { readonly kind: "same"; readonly li: number; readonly ri: number }
    | { readonly kind: "del"; readonly li: number }
    | { readonly kind: "add"; readonly ri: number }
  )[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (leftKeys[i] === rightKeys[j]) {
      rawOps.push({ kind: "same", li: i, ri: j });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      rawOps.push({ kind: "del", li: i });
      i += 1;
    } else {
      rawOps.push({ kind: "add", ri: j });
      j += 1;
    }
  }
  while (i < m) rawOps.push({ kind: "del", li: i++ });
  while (j < n) rawOps.push({ kind: "add", ri: j++ });

  const out: LcsAlignedRow<T>[] = [];
  let idx = 0;
  while (idx < rawOps.length) {
    const op = rawOps[idx]!;
    if (op.kind === "same") {
      out.push({
        status: "unchanged",
        left: leftItems[op.li]!,
        right: rightItems[op.ri]!,
        leftIndex: op.li,
        rightIndex: op.ri
      });
      idx += 1;
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    while (idx < rawOps.length && rawOps[idx]!.kind !== "same") {
      const cur = rawOps[idx]!;
      if (cur.kind === "del") dels.push(cur.li);
      else if (cur.kind === "add") adds.push(cur.ri);
      idx += 1;
    }
    const pairCount = Math.min(dels.length, adds.length);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      if (k < pairCount) {
        const li = dels[k]!;
        const ri = adds[k]!;
        const lVal = leftItems[li]!;
        const rVal = rightItems[ri]!;
        if (!pairIdentityFn || pairIdentityFn(lVal, rVal)) {
          out.push({ status: "modified", left: lVal, right: rVal, leftIndex: li, rightIndex: ri });
        } else {
          out.push({ status: "removed", left: lVal, right: null, leftIndex: li, rightIndex: null });
          out.push({ status: "added", left: null, right: rVal, leftIndex: null, rightIndex: ri });
        }
      } else if (k < dels.length) {
        const li = dels[k]!;
        out.push({ status: "removed", left: leftItems[li]!, right: null, leftIndex: li, rightIndex: null });
      } else {
        const ri = adds[k]!;
        out.push({ status: "added", left: null, right: rightItems[ri]!, leftIndex: null, rightIndex: ri });
      }
    }
  }
  return out;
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
    Boolean(baseline) && current.etopsMode === "by_tail" && baseline?.etopsMode === "by_tail";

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

export function computeStudioReviewDiff(
  proposed: StudioComparablePackSnapshot,
  baseline: StudioComparablePackSnapshot | null
): StudioComputedReviewDiff {
  const items: StudioReviewDiffItem[] = [];
  const etopsEnabledAnywhere =
    proposed.etopsMode === "by_tail" || baseline?.etopsMode === "by_tail";
  const compareEtopsPerItem =
    Boolean(baseline) && proposed.etopsMode === "by_tail" && baseline?.etopsMode === "by_tail";

  const addEntry = (entry: Omit<StudioReviewDiffItem, "reviewFingerprint"> & { readonly fpRaw: string }): void => {
    const { fpRaw, ...rest } = entry;
    items.push({ ...rest, reviewFingerprint: fastHashHex(`${rest.id}|${rest.change}|${fpRaw}`) });
  };

  // 1. PROFILE (substantive profile settings; blank untouched new pack & version-only bump stay quiet)
  const profileChangedParts: string[] = [];
  let profileEtopsChanged = false;
  if (!baseline) {
    if (proposed.packName.trim()) profileChangedParts.push("PACK NAME");
    if (proposed.packId && proposed.packId !== "company-pack") profileChangedParts.push("PACK ID");
    if (proposed.companyFleets.length > 0) profileChangedParts.push(`${proposed.companyFleets.length} FLEETS`);
    if (proposed.carrierFilter) profileChangedParts.push(`CARRIER ${proposed.carrierFilter}`);
    if (proposed.packDownloadUrl) profileChangedParts.push("DOWNLOAD URL");
    if (proposed.etopsMode === "by_tail") {
      profileChangedParts.push("ETOPS ENABLED");
      profileEtopsChanged = true;
    }
  } else {
    if (proposed.packName !== baseline.packName) profileChangedParts.push("PACK NAME");
    if (proposed.packId !== baseline.packId) profileChangedParts.push("PACK ID");
    if (proposed.companyFleets.join(",") !== baseline.companyFleets.join(",")) {
      profileChangedParts.push("OPERATED FLEETS");
    }
    if ((proposed.carrierFilter ?? "") !== (baseline.carrierFilter ?? "")) {
      profileChangedParts.push("CARRIER FILTER");
    }
    if ((proposed.packDownloadUrl ?? "") !== (baseline.packDownloadUrl ?? "")) {
      profileChangedParts.push("DOWNLOAD URL");
    }
    if (proposed.etopsMode !== baseline.etopsMode) {
      profileChangedParts.push(
        proposed.etopsMode === "by_tail" ? "ETOPS ENABLED" : "ETOPS DISABLED"
      );
      profileEtopsChanged = true;
    }
  }
  if (profileChangedParts.length > 0) {
    addEntry({
      id: "profile:company_profile",
      jumpId: profileEtopsChanged ? "profile:etops" : "profile:fleets",
      section: "profile",
      entityKind: "company_profile",
      change: baseline ? "modified" : "added",
      title: "COMPANY PROFILE",
      meta: profileChangedParts.join(" • "),
      etopsChanged: profileEtopsChanged && etopsEnabledAnywhere,
      entityKey: "company_profile",
      fpRaw: JSON.stringify([
        proposed.packName,
        proposed.packId,
        proposed.companyFleets,
        proposed.carrierFilter,
        proposed.packDownloadUrl,
        proposed.etopsMode,
        baseline?.packName ?? null,
        baseline?.packId ?? null,
        baseline?.companyFleets ?? null,
        baseline?.carrierFilter ?? null,
        baseline?.packDownloadUrl ?? null,
        baseline?.etopsMode ?? null
      ])
    });
  }

  // 2. FLEET (TAIL ROSTER + ETOPS ATA CHAPTERS strictly when ETOPS enabled)
  if (
    compareEtopsPerItem &&
    baseline &&
    proposed.etopsAtaChapters.join(",") !== baseline.etopsAtaChapters.join(",")
  ) {
    addEntry({
      id: "fleet:etops_ata",
      jumpId: "fleet:etops_ata",
      section: "fleet",
      entityKind: "etops_ata",
      change: "modified",
      title: "ETOPS ATA CHAPTERS",
      meta: `${baseline.etopsAtaChapters.length} -> ${proposed.etopsAtaChapters.length} CHAPTERS`,
      etopsChanged: true,
      entityKey: "etops_ata",
      fpRaw: `${baseline.etopsAtaChapters.join(",")}|${proposed.etopsAtaChapters.join(",")}`
    });
  }

  const diffComparableSection = (
    section: StudioReviewSectionId,
    curMap: ReadonlyMap<string, StudioComparableItemEntry>,
    baseMap: ReadonlyMap<string, StudioComparableItemEntry> | null,
    resolveKindAndKey: (id: string) => { readonly kind: StudioReviewEntityKind; readonly key: string },
    skipDefaultLotoFmt = false
  ): void => {
    for (const [id, cur] of curMap.entries()) {
      const { kind, key } = resolveKindAndKey(id);
      const isNonDefaultEtops =
        proposed.etopsMode === "by_tail" &&
        Boolean(cur.etopsFingerprint) &&
        cur.etopsFingerprint !== "true:true" &&
        cur.etopsFingerprint !== "true:true:auto" &&
        cur.etopsFingerprint !== "false";
      if (!baseMap) {
        if (skipDefaultLotoFmt && id === "loto:cb_fmt" && cur.baseFingerprint === "oem") continue;
        addEntry({
          id,
          jumpId: id,
          section,
          entityKind: kind,
          change: "added",
          title: cur.label,
          meta: cur.detail,
          etopsChanged: isNonDefaultEtops,
          entityKey: key,
          fpRaw: `${cur.baseFingerprint}|${proposed.etopsMode === "by_tail" ? cur.etopsFingerprint : ""}`
        });
        continue;
      }
      const prev = baseMap.get(id);
      if (!prev) {
        addEntry({
          id,
          jumpId: id,
          section,
          entityKind: kind,
          change: "added",
          title: cur.label,
          meta: cur.detail,
          etopsChanged: isNonDefaultEtops,
          entityKey: key,
          fpRaw: `${cur.baseFingerprint}|${proposed.etopsMode === "by_tail" ? cur.etopsFingerprint : ""}`
        });
        continue;
      }
      const baseChanged = cur.baseFingerprint !== prev.baseFingerprint;
      const etopsChanged = compareEtopsPerItem && cur.etopsFingerprint !== prev.etopsFingerprint;
      if (baseChanged || etopsChanged) {
        addEntry({
          id,
          jumpId: id,
          section,
          entityKind: kind,
          change: "modified",
          title: cur.label,
          meta: cur.detail,
          etopsChanged,
          entityKey: key,
          fpRaw: `${prev.baseFingerprint}|${cur.baseFingerprint}|${compareEtopsPerItem ? `${prev.etopsFingerprint}->${cur.etopsFingerprint}` : ""}`
        });
      }
    }
    if (baseMap) {
      for (const [id, prev] of baseMap.entries()) {
        if (curMap.has(id)) continue;
        const { kind, key } = resolveKindAndKey(id);
        addEntry({
          id,
          jumpId: id,
          section,
          entityKind: kind,
          change: "retired",
          title: prev.label,
          meta: prev.detail,
          etopsChanged: false,
          entityKey: key,
          fpRaw: prev.baseFingerprint
        });
      }
    }
  };

  diffComparableSection("fleet", proposed.tailRoster, baseline?.tailRoster ?? null, (id) => ({
    kind: "tail",
    key: id.slice("tail:".length)
  }));
  diffComparableSection("docs", proposed.documents, baseline?.documents ?? null, (id) =>
    id.startsWith("folder:")
      ? { kind: "folder", key: id.slice("folder:".length) }
      : { kind: "doc", key: id.slice("doc:".length) }
  );
  diffComparableSection("tasks", proposed.tasks, baseline?.tasks ?? null, (id) => ({
    kind: "task",
    key: id.slice("task:".length)
  }));
  diffComparableSection(
    "loto",
    proposed.lotoConfig,
    baseline?.lotoConfig ?? null,
    (id) =>
      id === "loto:cb_fmt"
        ? { kind: "loto_cb_fmt", key: "cb_fmt" }
        : id.startsWith("ltype:")
          ? { kind: "loto_type", key: id.slice("ltype:".length) }
          : id.startsWith("lfield:")
            ? { kind: "loto_field", key: id.slice("lfield:".length) }
            : { kind: "loto_door", key: id.slice("ldoor:".length) },
    true
  );

  // 6. PHONE & LINKS (categories/stations config + contacts + links)
  const dirCfgChanged = baseline
    ? proposed.categories.join("|") !== baseline.categories.join("|") ||
      proposed.stations.join("|") !== baseline.stations.join("|")
    : proposed.stations.length > 0 ||
      proposed.categories.join("|") !== "STATION|COMPANY|VENDOR|EMERGENCY";
  if (dirCfgChanged) {
    addEntry({
      id: "dir:config",
      jumpId: "dir:config",
      section: "phone_links",
      entityKind: "dir_config",
      change: baseline ? "modified" : "added",
      title: "CATEGORIES & STATIONS",
      meta: `${proposed.categories.length} CATEGORIES • ${proposed.stations.length} STATIONS`,
      etopsChanged: false,
      entityKey: "dir_config",
      fpRaw: `${baseline?.categories.join(",") ?? ""}|${proposed.categories.join(",")}|${baseline?.stations.join(",") ?? ""}|${proposed.stations.join(",")}`
    });
  }
  diffComparableSection("phone_links", proposed.phoneLinks, baseline?.phoneLinks ?? null, (id) =>
    id.startsWith("phone:")
      ? { kind: "phone", key: id.slice("phone:".length) }
      : { kind: "link", key: id.slice("link:".length) }
  );

  let addedCount = 0;
  let modifiedCount = 0;
  let retiredCount = 0;
  for (const item of items) {
    if (item.change === "added") addedCount += 1;
    else if (item.change === "modified") modifiedCount += 1;
    else retiredCount += 1;
  }

  return {
    baselineVersion: baseline?.version ?? null,
    proposedVersion: proposed.version,
    etopsEnabledAnywhere,
    compareEtopsPerItem,
    addedCount,
    modifiedCount,
    retiredCount,
    items
  };
}
