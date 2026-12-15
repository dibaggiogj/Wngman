import {
  CHANGELOG_CATEGORY_LABELS,
  CHANGELOG_CATEGORY_ORDER,
  sanitizeReleaseNotesText,
  type PackChangelogDiffItem,
  type PackChangelogReleaseEntry
} from "@pages/studio/studio-changelog";
import {
  setStudioActiveTab,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { wrapInputWithClearButton } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  TOAST_CUE_MS
} from "@shared/ui/toast-modal";

export function formatReleaseEntryClipboardText(
  packName: string,
  entry: PackChangelogReleaseEntry
): string {
  const header = `${packName} — V${entry.version.toUpperCase()}${
    entry.previousVersion
      ? ` (VS V${entry.previousVersion.toUpperCase()})`
      : " (INITIAL RELEASE)"
  }`;
  const lines: string[] = [
    header,
    `+${entry.counts.added} NEW • ~${entry.counts.updated} UPDATED • -${entry.counts.retired} RETIRED`
  ];
  const cleanNotes = sanitizeReleaseNotesText(entry.releaseNotes);
  if (cleanNotes) lines.push("", cleanNotes);
  for (const cat of CHANGELOG_CATEGORY_ORDER) {
    const bucket = entry.items.filter((i) => i.category === cat);
    if (bucket.length === 0) continue;
    lines.push("", `[${CHANGELOG_CATEGORY_LABELS[cat]}]`);
    for (const item of bucket) {
      const sym =
        item.change === "added" ? "+" : item.change === "updated" ? "~" : "-";
      lines.push(
        `  ${sym} ${item.label}${item.detail ? ` (${item.detail})` : ""}`
      );
    }
  }
  return lines.join("\n");
}

export async function copyStudioPlainTextToClipboard(
  text: string,
  toastMessage: string
): Promise<void> {
  let copied = false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied && typeof document !== "undefined") {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "hidden";
    document.body.appendChild(ta);
    ta.select();
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    ta.remove();
  }
  showToast(toastMessage, "success", TOAST_CUE_MS);
}

export function focusStudioItemFromDiff(
  pack: StudioWorkspacePack,
  targetItem: { readonly id: string } | string
): void {
  const itemId = typeof targetItem === "string" ? targetItem : targetItem.id;
  const [prefix, rawKey = ""] = itemId.split(":", 2);
  let focusSelector = "";

  if (prefix === "profile") {
    setStudioActiveTab("company_profile");
    focusSelector =
      rawKey === "etops" || rawKey === "etops_ata"
        ? "#btn-studio-profile-etops-enabled"
        : "#inp-studio-profile-pack-name";
  } else if (prefix === "fleet" && rawKey === "etops_ata") {
    updateStudioSelection({ fleetSubTab: "etops" }, true);
    setStudioActiveTab("fleet");
    focusSelector = "#btn-studio-fleet-subtab-etops";
  } else if (prefix === "folder") {
    const fld = pack.folders.find((f) => f.packItemId === rawKey);
    updateStudioSelection({ selectedFolderId: fld?.id ?? null }, true);
    setStudioActiveTab("documents");
  } else if (prefix === "doc") {
    const doc = pack.documents.find((d) => d.packItemId === rawKey);
    updateStudioSelection(
      {
        selectedFolderId: doc?.folderId ?? null,
        selectedDocId: doc?.packItemId ?? rawKey
      },
      true
    );
    setStudioActiveTab("documents");
    focusSelector = `[data-doc-id="${rawKey}"]`;
  } else if (prefix === "task") {
    updateStudioSelection({ selectedTaskId: rawKey }, true);
    setStudioActiveTab("tasks");
    focusSelector = `[data-task-id="${rawKey}"]`;
  } else if (prefix === "tail") {
    updateStudioSelection(
      {
        fleetSubTab: "roster",
        fleetRosterSearch: rawKey,
        fleetRosterFleetFilter: "ALL",
        fleetRosterEtopsOnly: false
      },
      true
    );
    setStudioActiveTab("fleet");
    focusSelector = `[data-roster-tail="${rawKey}"]`;
  } else if (
    prefix === "loto" ||
    prefix === "ltype" ||
    prefix === "lfield" ||
    prefix === "ldoor"
  ) {
    setStudioActiveTab("loto");
    focusSelector =
      prefix === "ldoor"
        ? `[data-custom-door-id="${rawKey}"]`
        : prefix === "ltype"
          ? `[data-custom-type-id="${rawKey}"]`
          : "#btn-studio-cb-fmt-oem";
  } else if (prefix === "dir" && rawKey === "config") {
    updateStudioSelection({ directorySubTab: "config" }, true);
    setStudioActiveTab("phone_links");
    focusSelector = "#inp-studio-new-station";
  } else if (prefix === "phone" || prefix === "link") {
    updateStudioSelection(
      {
        directorySubTab: prefix === "phone" ? "phone" : "links",
        directoryStationFilter: "ALL",
        directoryCategoryFilter: "ALL"
      },
      true
    );
    setStudioActiveTab("phone_links");
    focusSelector =
      prefix === "phone"
        ? `[data-phone-id="${rawKey}"] button`
        : `[data-link-id="${rawKey}"] button`;
  }

  if (focusSelector && typeof window !== "undefined") {
    window.setTimeout(() => {
      const target = document.querySelector<HTMLElement>(focusSelector);
      target?.scrollIntoView?.({ block: "nearest" });
      target?.focus?.({ preventScroll: true });
    }, 0);
  }
}

function buildChangeTagEl(
  change: PackChangelogDiffItem["change"]
): HTMLElement {
  const tag = document.createElement("span");
  tag.className = `studio-diff-tag is-${change}`;
  tag.textContent =
    change === "added"
      ? "+ NEW"
      : change === "updated"
        ? "~ UPDATED"
        : "- RETIRED";
  return tag;
}

function buildDiffRowEl(
  item: PackChangelogDiffItem,
  metaPrefix?: string
): HTMLElement {
  const row = studioEl("div", "studio-list-row");
  row.dataset.diffItemId = item.id;
  const left = studioEl("div", "studio-row-body");
  const top = studioEl("div", "studio-diff-row-top");
  top.append(
    buildChangeTagEl(item.change),
    studioEl("span", "studio-row-primary", item.label)
  );
  left.appendChild(top);
  if (item.detail || metaPrefix) {
    const detTxt = metaPrefix
      ? item.detail
        ? `${metaPrefix} • ${item.detail}`
        : metaPrefix
      : item.detail!;
    left.appendChild(studioEl("div", "studio-row-meta slashed-nums", detTxt));
  }
  row.appendChild(left);
  return row;
}

export function openStudioReleaseHistoryModal(params: {
  readonly pack: StudioWorkspacePack;
  readonly loadArchiveEntries: () => Promise<readonly PackChangelogReleaseEntry[]>;
}): void {
  const { pack, loadArchiveEntries } = params;
  let activeSource: "active" | "archive" = "active";
  let archiveEntries: readonly PackChangelogReleaseEntry[] | null = null;
  let archiveLoading = false;
  let searchQuery = "";

  openCustomModal({
    id: "modal_studio_release_history",
    title: "RELEASE HISTORY",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const tabsHost = document.createElement("div");
      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.id = "inp-studio-history-search";
      searchInput.maxLength = 64;
      searchInput.autocomplete = "off";
      searchInput.placeholder = "FILTER VERSIONS, NOTES, OR ITEMS";
      searchInput.setAttribute("aria-label", "SEARCH RELEASE HISTORY");
      const clearSearch = wrapInputWithClearButton(
        searchInput,
        "CLEAR HISTORY SEARCH"
      );

      const listHost = document.createElement("div");
      listHost.id = "studio-release-history-list";
      listHost.className = "studio-divided-list";

      const renderEntries = (): void => {
        tabsHost.textContent = "";
        const knownArchiveTotal =
          archiveEntries !== null
            ? archiveEntries.length
            : (pack.knownArchiveCount ?? 0);

        if (knownArchiveTotal > 0) {
          const subBar = document.createElement("div");
          subBar.id = "studio-release-history-tabs";
          subBar.className = "studio-subtabs-bar";

          const actBtn = document.createElement("button");
          actBtn.type = "button";
          actBtn.id = "btn-studio-history-tab-active";
          actBtn.className =
            activeSource === "active"
              ? "studio-subtab-btn active slashed-nums"
              : "studio-subtab-btn slashed-nums";
          actBtn.textContent = `ACTIVE IN .ZIP (${(pack.changelogEntries ?? []).length})`;
          actBtn.addEventListener("click", () => {
            activeSource = "active";
            renderEntries();
          });

          const archBtn = document.createElement("button");
          archBtn.type = "button";
          archBtn.id = "btn-studio-history-tab-archive";
          archBtn.className =
            activeSource === "archive"
              ? "studio-subtab-btn active slashed-nums"
              : "studio-subtab-btn slashed-nums";
          archBtn.textContent = `ARCHIVE (${knownArchiveTotal})`;
          archBtn.addEventListener("click", () => {
            activeSource = "archive";
            if (archiveEntries === null && !archiveLoading) {
              archiveLoading = true;
              renderEntries();
              void loadArchiveEntries()
                .then((loaded) => {
                  archiveEntries = loaded;
                  pack.knownArchiveCount = loaded.length;
                })
                .catch((err: unknown) => {
                  archiveEntries = [];
                  showToast(
                    err instanceof Error
                      ? err.message
                      : "UNABLE TO READ ARCHIVE",
                    "error"
                  );
                })
                .finally(() => {
                  archiveLoading = false;
                  renderEntries();
                });
              return;
            }
            renderEntries();
          });

          subBar.append(actBtn, archBtn);
          tabsHost.appendChild(subBar);
        }

        listHost.textContent = "";
        if (activeSource === "archive" && archiveLoading) {
          const loadingEl = document.createElement("div");
          loadingEl.className = "studio-g2-note";
          loadingEl.textContent = "LOADING RELEASES/CHANGELOG-ARCHIVE.JSON...";
          listHost.appendChild(loadingEl);
          return;
        }

        const pool =
          activeSource === "active"
            ? (pack.changelogEntries ?? [])
            : (archiveEntries ?? []);
        const q = searchQuery.trim().toUpperCase();
        const filtered = !q
          ? pool
          : pool.filter(
              (e) =>
                e.version.toUpperCase().includes(q) ||
                (e.releaseNotes ?? "").toUpperCase().includes(q) ||
                e.items.some(
                  (it) =>
                    it.label.toUpperCase().includes(q) ||
                    (it.detail ?? "").toUpperCase().includes(q)
                )
            );

        if (filtered.length === 0) {
          const empty = document.createElement("div");
          empty.className = "studio-g2-note";
          empty.textContent = q
            ? "NO RELEASES MATCH THIS FILTER."
            : "NO RECORDED RELEASES.";
          listHost.appendChild(empty);
          return;
        }

        filtered.forEach((entry, idx) => {
          const details = studioEl("details", "studio-diff-details");
          details.dataset.releaseVersion = entry.version;
          details.open = idx === 0;

          const sumEl = studioEl("summary", "studio-diff-summary slashed-nums");
          sumEl.append(
            studioEl("span", undefined, `V${entry.version} • ${entry.compiledAt.slice(0, 10)}`),
            studioEl(
              "span",
              "studio-stat-readout",
              `+${entry.counts.added} • ~${entry.counts.updated} • -${entry.counts.retired}`
            )
          );
          details.appendChild(sumEl);

          const body = studioEl("div", "studio-release-entry-body");
          if (entry.releaseNotes) {
            body.appendChild(studioEl("p", "studio-release-notes-box", entry.releaseNotes));
          }
          if (entry.items.length > 0) {
            const rows = studioEl("div", "studio-divided-list");
            for (const item of entry.items) {
              rows.appendChild(
                buildDiffRowEl(item, CHANGELOG_CATEGORY_LABELS[item.category])
              );
            }
            body.appendChild(rows);
          }

          const copyEntryBtn = studioBtn("COPY ENTRY", "btn-secondary btn-xs", () => {
            void copyStudioPlainTextToClipboard(
              formatReleaseEntryClipboardText(pack.packName, entry),
              `COPIED V${entry.version} CHANGELOG`
            );
          });
          copyEntryBtn.dataset.copyReleaseVersion = entry.version;
          body.appendChild(copyEntryBtn);

          details.appendChild(body);
          listHost.appendChild(details);
        });
      };

      searchInput.addEventListener("input", () => {
        searchQuery = searchInput.value;
        renderEntries();
      });

      if (
        pack.knownArchiveCount === undefined &&
        (pack.readDirHandle || pack.dirHandle || pack.archiveFileBlob)
      ) {
        void loadArchiveEntries()
          .then((loaded) => {
            archiveEntries = loaded;
            pack.knownArchiveCount = loaded.length;
            if (listHost.isConnected) renderEntries();
          })
          .catch(() => {
            pack.knownArchiveCount = 0;
          });
      }

      renderEntries();

      const actions = studioEl("div", "modal-actions");
      actions.appendChild(
        studioBtn("CLOSE", "btn-secondary", handle.close, "btn-studio-history-close")
      );

      bodyEl.append(tabsHost, clearSearch.wrapEl, listHost, actions);
    }
  });
}
