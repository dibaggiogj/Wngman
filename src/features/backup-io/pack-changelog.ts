import {
  ensurePhoneLinksPackMetaLoaded,
  getPhoneLinksPackMeta,
  type StoredPackReleaseNoteEntry
} from "@entities/docs/phone-links";
import { getProfile } from "@entities/profile/store";
import {
  MAX_PACK_CHANGELOG_RELEASES,
  PACK_CHANGELOG_FILENAME,
  PACK_CHANGELOG_SCHEMA,
  parsePackChangelogStrict,
  type PackDeltaChangeKind,
  type PackDeltaSectionId,
  type ValidatedPackChangelogEntry
} from "@features/backup-io/pack-etops-roster";
import {
  resolveActivePackItemIdSet,
  type InspectedCompanyPackPayload
} from "@features/backup-io/pack-schemas";
import { normalizeStation3, toIcaoStation } from "@shared/lib/format";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export {
  MAX_PACK_CHANGELOG_RELEASES,
  PACK_CHANGELOG_FILENAME,
  PACK_CHANGELOG_SCHEMA,
  parsePackChangelogStrict,
  type PackDeltaChangeKind,
  type PackDeltaSectionId,
  type ValidatedPackChangelogEntry
};

export interface CompanyPackLiveDeltaItem {
  readonly change: PackDeltaChangeKind;
  readonly section: PackDeltaSectionId;
  readonly label: string;
  readonly detail?: string;
  readonly fleets?: readonly string[];
  readonly stations?: readonly string[];
}

const normVer = (raw: string | null | undefined): string =>
  (raw ?? "").trim().replace(/^[vV]/, "").toUpperCase();

export const formatVerBadge = (raw: string): string => {
  const clean = raw.trim();
  return /^[vV]/.test(clean) ? clean.toUpperCase() : `V${clean.toUpperCase()}`;
};

export function selectStackedReleasesForUpdate(
  changelog: readonly ValidatedPackChangelogEntry[],
  installedVersion: string | null | undefined,
  incomingVersion: string
): ValidatedPackChangelogEntry[] {
  if (changelog.length === 0) return [];
  const inst = normVer(installedVersion);
  const inc = normVer(incomingVersion);
  if (!inst) return [changelog[0]!];
  if (inst === inc) {
    return normVer(changelog[0]?.version) === inc ? [changelog[0]!] : [];
  }
  const stacked: ValidatedPackChangelogEntry[] = [];
  for (const entry of changelog) {
    if (normVer(entry.version) === inst) break;
    stacked.push(entry);
    if (entry.previousVersion && normVer(entry.previousVersion) === inst) break;
  }
  return stacked;
}

export function buildStoredReleaseHistory(params: {
  readonly changelog: readonly ValidatedPackChangelogEntry[];
  readonly version: string;
  readonly compiledAt: string;
  readonly counts: { readonly added: number; readonly updated: number; readonly retired: number };
  readonly existingHistory?: readonly StoredPackReleaseNoteEntry[];
}): StoredPackReleaseNoteEntry[] {
  const out: StoredPackReleaseNoteEntry[] = [];
  const seen = new Set<string>();
  const push = (e: StoredPackReleaseNoteEntry): void => {
    const k = normVer(e.version);
    if (!k || seen.has(k) || out.length >= MAX_PACK_CHANGELOG_RELEASES) return;
    seen.add(k);
    out.push(e);
  };
  for (const entry of params.changelog) {
    push({
      version: entry.version,
      compiledAt: entry.compiledAt,
      previousVersion: entry.previousVersion,
      ...(entry.releaseNotes ? { releaseNotes: entry.releaseNotes } : {}),
      counts: entry.counts
    });
  }
  if (out.length === 0) {
    push({
      version: params.version,
      compiledAt: params.compiledAt,
      previousVersion: params.existingHistory?.[0]?.version ?? null,
      counts: params.counts
    });
  }
  for (const prev of params.existingHistory ?? []) push(prev);
  return out;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const RANK: Readonly<Record<PackDeltaChangeKind, number>> = { added: 0, updated: 1, retired: 2 };

function buildDeltaDetailsEl(
  id: string,
  summaryText: string,
  items: readonly CompanyPackLiveDeltaItem[],
  openByDefault: boolean
): HTMLDetailsElement {
  const det = el("details", "pack-changelog-details", undefined, id);
  det.open = openByDefault;
  const list = el("div", "pack-changelog-rows");
  for (const it of items) {
    const row = el("div", "pack-changelog-row");
    row.append(
      el(
        "span",
        `pack-changelog-tag is-${it.change}`,
        it.change === "added" ? "+NEW" : it.change === "updated" ? "~UPD" : "-RET"
      ),
      el(
        "span",
        "pack-changelog-row-text slashed-nums",
        it.detail ? `${it.label} (${it.detail})` : it.label
      )
    );
    list.appendChild(row);
  }
  det.append(el("summary", "pack-changelog-summary slashed-nums", summaryText), list);
  return det;
}

export function renderCompanyPackChangelogSection(params: {
  readonly isUpdateInstall: boolean;
  readonly installedVersion: string | null;
  readonly incomingVersion: string;
  readonly liveDeltaItems: readonly CompanyPackLiveDeltaItem[];
  readonly payload: InspectedCompanyPackPayload;
}): HTMLElement {
  const wrap = el("div", "pack-changelog-box", undefined, "company-pack-changelog-box");
  const changelog = params.payload.changelog ?? [];

  const appendReleaseNotesBox = (
    headText: string | null,
    entries: readonly { readonly version: string; readonly text: string }[]
  ): void => {
    if (entries.length === 0) return;
    const notesBox = el("div", "pack-changelog-notes", undefined, "company-pack-release-notes");
    if (headText) {
      notesBox.appendChild(el("div", "pack-changelog-notes-head slashed-nums", headText));
    }
    for (const entry of entries) {
      const line = el("div", "pack-changelog-note-entry");
      line.append(
        el("span", "pack-changelog-ver slashed-nums", formatVerBadge(entry.version)),
        el("p", "pack-changelog-prose", entry.text)
      );
      notesBox.appendChild(line);
    }
    wrap.appendChild(notesBox);
  };

  if (params.isUpdateInstall) {
    const stacked = selectStackedReleasesForUpdate(
      changelog,
      params.installedVersion,
      params.incomingVersion
    );
    appendReleaseNotesBox(
      params.installedVersion && stacked.length > 1
        ? `RELEASE NOTES (${formatVerBadge(params.installedVersion)} → ${formatVerBadge(params.incomingVersion)})`
        : null,
      stacked
        .filter((s) => Boolean(s.releaseNotes))
        .map((s) => ({ version: s.version, text: s.releaseNotes! }))
    );

    if (params.liveDeltaItems.length > 0) {
      const prof = getProfile();
      const sta3 = normalizeStation3(prof.station);
      const stationIcao = sta3 ? toIcaoStation(sta3) : "";
      const fleetSet = new Set(prof.myFleets.fleets);
      const hasFilter = Boolean(stationIcao || fleetSet.size > 0);
      const matching: CompanyPackLiveDeltaItem[] = [];
      const other: CompanyPackLiveDeltaItem[] = [];
      for (const item of [...params.liveDeltaItems].sort(
        (a, b) => RANK[a.change] - RANK[b.change]
      )) {
        const staOk =
          !stationIcao ||
          !item.stations?.length ||
          item.stations.includes("ALL") ||
          item.stations.some((s) => toIcaoStation(s) === stationIcao);
        const fltOk =
          fleetSet.size === 0 || !item.fleets?.length || item.fleets.some((f) => fleetSet.has(f));
        (staOk && fltOk ? matching : other).push(item);
      }
      if (matching.length > 0) {
        wrap.appendChild(
          buildDeltaDetailsEl(
            "company-pack-delta-matching",
            hasFilter
              ? `MATCHING YOUR STATION & FLEETS (${matching.length})`
              : `CHANGES IN THIS UPDATE (${matching.length})`,
            matching,
            true
          )
        );
      }
      if (other.length > 0) {
        wrap.appendChild(
          buildDeltaDetailsEl(
            "company-pack-delta-other",
            `OTHER STATIONS / FLEETS (${other.length})`,
            other,
            matching.length === 0
          )
        );
      }
    }
    return wrap;
  }

  if (changelog[0]?.releaseNotes) {
    appendReleaseNotesBox(null, [
      { version: params.incomingVersion, text: changelog[0].releaseNotes }
    ]);
  }

  const { manifest, fleetRoster } = params.payload;
  const pickActive = <T extends { readonly packItemId: string }>(
    ids: readonly string[],
    arr: readonly T[]
  ): T[] => {
    const s = resolveActivePackItemIdSet(ids, arr);
    return arr.filter((x) => s.has(x.packItemId));
  };
  const docs = pickActive(manifest.activeDocIds, manifest.documents);
  const tasks = pickActive(manifest.activeTaskIds, manifest.tasks);
  const phoneCnt = pickActive(manifest.activePhoneIds, manifest.phoneBook).length;
  const linkCnt = pickActive(manifest.activeLinkIds, manifest.links).length;
  const weatherAlerts = pickActive(manifest.activeWeatherAlertIds, manifest.weatherAlerts);

  if (
    docs.length + tasks.length + fleetRoster.length + phoneCnt + linkCnt + weatherAlerts.length >
    0
  ) {
    const inside = el("details", "pack-changelog-details", undefined, "company-pack-whats-inside");
    const tree = el("div", "pack-changelog-rows");
    for (const [title, rows] of [
      [
        `DOCUMENTS (${docs.length})`,
        docs.map(
          (d) =>
            `${d.meta.title.toUpperCase()} (${d.meta.kind.toUpperCase()} • ${d.meta.ataChapter})`
        )
      ],
      [`TASKS (${tasks.length})`, tasks.map((t) => `${t.title.toUpperCase()} (${t.ata})`)],
      [
        `WEATHER ALERTS (${weatherAlerts.length})`,
        weatherAlerts.map((w) => `${w.alertType} • ${w.title}`)
      ]
    ] as const) {
      if (rows.length === 0) continue;
      const sub = el("details", "pack-changelog-subdetails");
      sub.appendChild(el("summary", "pack-changelog-subsummary slashed-nums", title));
      const subRows = el("div", "pack-changelog-rows");
      for (const txt of rows.slice(0, 40)) {
        subRows.appendChild(el("div", "pack-changelog-row-text slashed-nums", txt));
      }
      sub.appendChild(subRows);
      tree.appendChild(sub);
    }
    if (fleetRoster.length > 0) {
      tree.appendChild(
        el(
          "div",
          "pack-changelog-row-text slashed-nums",
          `TAIL ROSTER: ${fleetRoster.length} AIRCRAFT`
        )
      );
    }
    if (phoneCnt > 0 || linkCnt > 0) {
      tree.appendChild(
        el(
          "div",
          "pack-changelog-row-text slashed-nums",
          `DIRECTORY: ${phoneCnt} PHONE • ${linkCnt} HTTPS LINKS (${manifest.categories.join(", ")})`
        )
      );
    }
    const wxPart = weatherAlerts.length > 0 ? ` • ${weatherAlerts.length} WEATHER ALERTS` : "";
    inside.append(
      el(
        "summary",
        "pack-changelog-summary slashed-nums",
        `WHAT'S INSIDE (${docs.length} DOCS • ${tasks.length} TASKS • ${fleetRoster.length} TAILS${wxPart})`
      ),
      tree
    );
    wrap.appendChild(inside);
  }
  return wrap;
}

export async function openInstalledCompanyPackReleaseNotesModal(packId?: string): Promise<void> {
  await ensurePhoneLinksPackMetaLoaded();
  const packs = [...getPhoneLinksPackMeta()].sort((a, b) => b.updatedAt - a.updatedAt);
  const target = packId
    ? packs.find((p) => p.packId === packId)
    : packs.find((p) => Boolean(p.version || p.releaseHistory?.length));
  if (!target) {
    showToast("NO INSTALLED PACK RELEASE NOTES FOUND", "info");
    return;
  }
  const history = target.releaseHistory ?? [];

  openCustomModal({
    id: "modal_company_pack_release_notes",
    title: "PACK RELEASE NOTES",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      bodyEl.appendChild(
        el(
          "div",
          "backup-preview-summary slashed-nums",
          target.version
            ? `${target.packName} • ${formatVerBadge(target.version)}`
            : target.packName,
          "pack-release-notes-header"
        )
      );
      if (history.length === 0) {
        bodyEl.appendChild(
          el("div", "backup-preview-file-meta", "NO RELEASE NOTES RECORDED FOR THIS PACK.")
        );
      } else {
        const stack = el("div", "pack-changelog-box", undefined, "pack-release-notes-list");
        history.forEach((entry, idx) => {
          const det = el("details", "pack-changelog-details");
          det.dataset.releaseVersion = entry.version;
          det.open = idx === 0;
          const datePart = entry.compiledAt ? ` • ${entry.compiledAt.slice(0, 10)}` : "";
          det.append(
            el(
              "summary",
              "pack-changelog-summary slashed-nums",
              `${formatVerBadge(entry.version)}${datePart} (+${entry.counts.added} • ~${entry.counts.updated} • -${entry.counts.retired})`
            ),
            el(
              "p",
              "pack-changelog-prose",
              entry.releaseNotes || "NO WRITTEN RELEASE NOTES FOR THIS VERSION."
            )
          );
          stack.appendChild(det);
        });
        bodyEl.appendChild(stack);
      }
      const actions = el("div", "modal-actions");
      const closeBtn = el("button", "btn-secondary", "CLOSE", "btn-pack-release-notes-close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);
      bodyEl.appendChild(actions);
    }
  });
}
