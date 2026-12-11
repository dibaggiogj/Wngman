import {
  compileMasterPackZipBytes,
  formatMasterPackReleaseFilename
} from "@pages/studio/studio-fs";
import {
  formatStudioSourceModeLabel,
  setStudioVolatileTheme,
  type StudioTabId,
  type StudioThemeMode,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { formatByteSize } from "@shared/lib/format";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";

export const STUDIO_TABS: readonly {
  readonly id: StudioTabId;
  readonly btnId: string;
  readonly label: string;
}[] = [
  { id: "documents", btnId: "btn-studio-tab-documents", label: "DOCUMENTS" },
  { id: "tasks", btnId: "btn-studio-tab-tasks", label: "TASKS" },
  { id: "loto", btnId: "btn-studio-tab-loto", label: "LOTO CONFIG" },
  {
    id: "phone_links",
    btnId: "btn-studio-tab-phone-links",
    label: "PHONE & LINKS"
  },
  { id: "publish", btnId: "btn-studio-tab-publish", label: "PUBLISH" }
];

export function buildThemeSwitchEl(activeTheme: StudioThemeMode): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "studio-theme-switch";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "STUDIO THEME");

  for (const mode of ["dark", "light"] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-theme-${mode}`;
    btn.className =
      activeTheme === mode ? "studio-theme-btn active" : "studio-theme-btn";
    btn.textContent = mode.toUpperCase();
    btn.setAttribute("aria-pressed", String(activeTheme === mode));
    btn.addEventListener("click", () => {
      setStudioVolatileTheme(mode);
    });
    wrap.appendChild(btn);
  }
  return wrap;
}

export function buildBrandLogoEl(): HTMLElement {
  const logoWrap = document.createElement("div");
  logoWrap.className = "studio-brand-logo";
  const darkImg = document.createElement("img");
  darkImg.src = "/logo-dark.jpg";
  darkImg.alt = "DownLock HUD";
  darkImg.className = "brand-logo-img brand-logo-dark";
  const lightImg = document.createElement("img");
  lightImg.src = "/logo-light.jpg";
  lightImg.alt = "DownLock HUD";
  lightImg.className = "brand-logo-img brand-logo-light";
  logoWrap.append(darkImg, lightImg);
  return logoWrap;
}

function buildListRow(primaryText: string, metaText: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "studio-list-row";
  const left = document.createElement("span");
  left.className = "studio-row-primary";
  left.textContent = primaryText;
  const right = document.createElement("span");
  right.className = "studio-row-meta slashed-nums";
  right.textContent = metaText;
  row.append(left, right);
  return row;
}

export function renderActiveStudioTabPane(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  activeTab: StudioTabId
): void {
  paneHost.textContent = "";
  const statStrip = document.createElement("div");
  statStrip.className = "studio-stat-strip";
  const statReadout = document.createElement("div");
  statReadout.className = "studio-stat-readout";
  statStrip.appendChild(statReadout);
  paneHost.appendChild(statStrip);

  if (activeTab === "documents") {
    const pdfImgCount = pack.documents.filter((d) => d.kind !== "card").length;
    const cardCount = pack.documents.filter((d) => d.kind === "card").length;
    const totalBytes = pack.documents.reduce((sum, d) => sum + d.fileSize, 0);
    statReadout.textContent = `${pack.folders.length} FOLDERS • ${pdfImgCount} PDF / IMAGES • ${cardCount} QUICK REF CARDS • ${formatByteSize(totalBytes)}`;

    if (pack.folders.length === 0 && pack.documents.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO DOCUMENTS LOADED IN THIS PACK";
      paneHost.appendChild(empty);
      return;
    }
    const list = document.createElement("div");
    list.className = "studio-divided-list";
    for (const fld of pack.folders) {
      list.appendChild(
        buildListRow(
          `FOLDER: ${fld.name}`,
          fld.parentId ? "SUBFOLDER (LEVEL 2)" : "ROOT FOLDER (LEVEL 1)"
        )
      );
    }
    for (const doc of pack.documents) {
      const scope = doc.allFleets ? "ALL FLEETS" : doc.fleets.join(" / ");
      list.appendChild(
        buildListRow(
          doc.title,
          `${doc.kind.toUpperCase()} • ${doc.ata} • ${scope} • ${formatByteSize(doc.fileSize)}`
        )
      );
    }
    paneHost.appendChild(list);
    return;
  }

  if (activeTab === "tasks") {
    const lotoCount = pack.tasks.reduce((s, t) => s + t.lotoSteps.length, 0);
    const cowlCount = pack.tasks.reduce((s, t) => s + t.cowlSteps.length, 0);
    const noteCount = pack.tasks.reduce((s, t) => s + t.noteSteps.length, 0);
    statReadout.textContent = `${pack.tasks.length} TASKS • ${lotoCount} LOTO STEPS • ${cowlCount} COWL / DOOR STEPS • ${noteCount} NOTE STEPS`;

    if (pack.tasks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO TASKS LOADED IN THIS PACK";
      paneHost.appendChild(empty);
      return;
    }
    const list = document.createElement("div");
    list.className = "studio-divided-list";
    for (const t of pack.tasks) {
      const scope = t.allFleets ? "ALL FLEETS" : t.fleets.join(" / ");
      list.appendChild(
        buildListRow(
          t.title,
          `${t.ata} • ${scope} • ${t.lotoSteps.length} LOTO • ${t.cowlSteps.length} COWL • ${t.noteSteps.length} NOTE`
        )
      );
    }
    paneHost.appendChild(list);
    return;
  }

  if (activeTab === "loto") {
    const cfg = pack.lotoConfig;
    statReadout.textContent = `C/B FORMAT: ${cfg.cbFormatMode.toUpperCase()} • ${cfg.customTypes.length} CUSTOM TYPES • ${cfg.customFields.length} CUSTOM FIELDS • ${cfg.customDoors.length} CUSTOM DOORS`;

    const list = document.createElement("div");
    list.className = "studio-divided-list";
    list.appendChild(
      buildListRow(
        "DEFAULT CIRCUIT BREAKER TABLE FORMAT",
        cfg.cbFormatMode === "generic" ? "GENERIC" : "OEM"
      )
    );
    for (const ct of cfg.customTypes) {
      list.appendChild(
        buildListRow(`ACTION TYPE: ${ct.label}`, ct.category.toUpperCase())
      );
    }
    for (const cf of cfg.customFields) {
      list.appendChild(buildListRow(`CUSTOM FIELD: ${cf.label}`, cf.id));
    }
    for (const cd of cfg.customDoors) {
      const scope = cd.allFleets ? "ALL FLEETS" : cd.fleets.join(" / ");
      list.appendChild(buildListRow(`DOOR / PANEL: ${cd.label}`, scope));
    }
    paneHost.appendChild(list);
    return;
  }

  if (activeTab === "phone_links") {
    const stationsSummary =
      pack.stations.length > 0 ? pack.stations.join(", ") : "ALL STATIONS";
    statReadout.textContent = `CATEGORIES: ${pack.categories.join(" • ")} | STATIONS: ${stationsSummary} | ${pack.phoneBook.length} CONTACTS • ${pack.links.length} HTTPS LINKS`;

    if (pack.phoneBook.length === 0 && pack.links.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "NO COMPANY PHONE CONTACTS OR HTTPS LINKS IN THIS PACK";
      paneHost.appendChild(empty);
      return;
    }
    const list = document.createElement("div");
    list.className = "studio-divided-list";
    for (const p of pack.phoneBook) {
      list.appendChild(
        buildListRow(
          `${p.name} • ${p.number}`,
          `${p.category} • ${p.stations.join(", ")}`
        )
      );
    }
    for (const l of pack.links) {
      list.appendChild(
        buildListRow(l.title, `${l.category} • ${l.stations.join(", ")}`)
      );
    }
    paneHost.appendChild(list);
    return;
  }

  const releaseFile = formatMasterPackReleaseFilename(pack);
  statReadout.textContent = `PACK ID: ${pack.packId.toUpperCase()} • VERSION: ${pack.version} • OUTPUT: ${releaseFile.toUpperCase()}`;

  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.id = "btn-studio-download-zip";
  exportBtn.className = "btn-primary btn-with-icon";
  exportBtn.append(
    createUiIcon("save"),
    document.createTextNode("DOWNLOAD MASTER PACK (.ZIP)")
  );
  exportBtn.addEventListener("click", () => {
    exportBtn.disabled = true;
    void compileMasterPackZipBytes(pack)
      .then((zipped) => {
        downloadBlobWithTtl(
          new Blob([zipped as BlobPart], { type: "application/zip" }),
          releaseFile
        );
        showToast(`COMPILED ${releaseFile.toUpperCase()}`, "success");
      })
      .catch((err: unknown) => {
        showToast(
          err instanceof Error ? err.message : "PACK EXPORT FAILED",
          "error"
        );
      })
      .finally(() => {
        exportBtn.disabled = false;
      });
  });
  statStrip.appendChild(exportBtn);

  const summaryList = document.createElement("div");
  summaryList.className = "studio-divided-list";
  summaryList.append(
    buildListRow("SOURCE MODE", formatStudioSourceModeLabel(pack.sourceMode)),
    buildListRow(
      "FOLDERS & DOCUMENTS",
      `${pack.folders.length} FOLDERS • ${pack.documents.length} ITEMS`
    ),
    buildListRow("COMPANY TASKS", `${pack.tasks.length} TASKS`),
    buildListRow(
      "LOTO & DOOR DEFINITIONS",
      `${pack.lotoConfig.customTypes.length} TYPES • ${pack.lotoConfig.customDoors.length} DOORS`
    ),
    buildListRow(
      "STATION PHONE & HTTPS LINKS",
      `${pack.phoneBook.length} CONTACTS • ${pack.links.length} LINKS`
    )
  );
  paneHost.appendChild(summaryList);
}
