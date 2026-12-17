import { formatWeatherAlertTriggerSummary } from "@entities/weather-alerts/schema";
import {
  openWeatherAlertDetailModal,
  synthesizePreviewSampleForRule
} from "@features/weather-alerts/weather-alert-modal";
import {
  mountStudioDocumentRamPreview,
  mountStudioTaskRamPreview,
  type StudioRamPreviewHandle
} from "@pages/studio/studio-preview-modal";
import type { ValidatedPackTaskEntry } from "@pages/studio/studio-schemas";
import type {
  StudioDocumentItem,
  StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildEmptyOperatedFleetsHintEl,
  studioBtn,
  studioEl
} from "@pages/studio/studio-tabs-view";
import { sortFleetCodes } from "@shared/config/fleets";
import {
  doesEtopsScopeMatchAircraft,
  formatEtopsScopeG2Label,
  resolveTaskEtopsSignificant
} from "@shared/lib/etops-rules";
import {
  openCustomModal,
  showToast,
  TOAST_CUE_MS
} from "@shared/ui/toast-modal";

type SimulatorSectionId =
  | "documents"
  | "quick_ref"
  | "tasks"
  | "phone_links"
  | "weather_alerts";
type DrillTarget =
  | { readonly kind: "doc"; readonly doc: StudioDocumentItem }
  | { readonly kind: "task"; readonly task: ValidatedPackTaskEntry };

export interface OpenStudioPreviewAsMechanicOptions {
  readonly readOnlyAudit?: boolean;
  readonly onCloseExtra?: () => void;
}

export function openStudioPreviewAsMechanicModal(
  pack: StudioWorkspacePack,
  options?: OpenStudioPreviewAsMechanicOptions
): void {
  const etopsEnabled = pack.etopsConfig.mode === "by_tail";
  const operatedFleets = sortFleetCodes(pack.companyProfile.companyFleets);
  let selectedTail = "";
  let selectedStation = pack.stations[0] ?? "ALL";
  let selectedFleet = operatedFleets[0] ?? "";
  let simIsEtops = false;
  let activeSection: SimulatorSectionId = "documents";
  let activeDirectoryCat = "ALL";
  let drillTarget: DrillTarget | null = null;
  let drillHandle: StudioRamPreviewHandle | null = null;

  const destroyDrill = (): void => {
    drillHandle?.destroy();
    drillHandle = null;
  };

  openCustomModal({
    id: "modal_studio_preview_mechanic",
    title: "PREVIEW AS MECHANIC",
    size: "xl",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const root = document.createElement("div");
      root.className = "studio-sim-root";

      const renderView = (): void => {
        destroyDrill();
        root.textContent = "";

        if (drillTarget) {
          const backBar = studioEl("div", "studio-sim-drill-bar");
          const ctxParts = [
            selectedTail ? `TAIL ${selectedTail}` : null,
            `STATION ${selectedStation}`,
            selectedFleet ? `FLEET ${selectedFleet}` : "NO FLEET",
            etopsEnabled ? (simIsEtops ? "ETOPS" : "NON-ETOPS") : null
          ].filter(Boolean);
          backBar.append(
            studioBtn(
              "← BACK TO PREVIEW LIST",
              "btn-secondary",
              () => {
                drillTarget = null;
                renderView();
              },
              "btn-studio-sim-back"
            ),
            studioEl("span", "studio-stat-readout slashed-nums", ctxParts.join(" • "))
          );
          const itemHeading = studioEl(
            "h3",
            "studio-pane-title",
            drillTarget.kind === "doc" ? drillTarget.doc.title : drillTarget.task.title
          );
          const previewHost = studioEl("div", "studio-preview-host");
          drillHandle =
            drillTarget.kind === "doc"
              ? mountStudioDocumentRamPreview(previewHost, pack, drillTarget.doc)
              : mountStudioTaskRamPreview(previewHost, pack, drillTarget.task, simIsEtops);
          root.append(backBar, itemHeading, previewHost);
          return;
        }

        const filterBar = document.createElement("div");
        filterBar.id = "studio-sim-filter-bar";
        filterBar.className = "studio-sim-filter-bar";

        const makeFilterCol = (
          label: string,
          control: HTMLElement
        ): HTMLElement => {
          const col = document.createElement("div");
          col.className = "field-group";
          const lbl = document.createElement("label");
          lbl.textContent = label;
          col.append(lbl, control);
          return col;
        };

        const stSel = document.createElement("select");
        stSel.id = "sel-studio-sim-station";
        for (const st of ["ALL", ...pack.stations]) {
          const opt = document.createElement("option");
          opt.value = st;
          opt.textContent = st === "ALL" ? "ALL STATIONS" : st;
          stSel.appendChild(opt);
        }
        stSel.value = selectedStation;
        stSel.addEventListener("change", () => {
          selectedStation = stSel.value;
          activeDirectoryCat = "ALL";
          renderView();
        });
        filterBar.appendChild(makeFilterCol("STATION", stSel));

        const flSel = document.createElement("select");
        flSel.id = "sel-studio-sim-fleet";
        if (operatedFleets.length === 0 && !selectedFleet) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "NO OPERATED FLEETS";
          flSel.appendChild(opt);
          flSel.disabled = true;
        } else {
          const fleetChoices =
            selectedFleet && !operatedFleets.includes(selectedFleet)
              ? [selectedFleet, ...operatedFleets]
              : operatedFleets;
          for (const fl of fleetChoices) {
            const opt = document.createElement("option");
            opt.value = fl;
            opt.textContent = operatedFleets.includes(fl)
              ? fl
              : `${fl} (NOT IN OPERATED FLEETS)`;
            flSel.appendChild(opt);
          }
          flSel.value = selectedFleet;
        }
        flSel.addEventListener("change", () => {
          selectedFleet = flSel.value;
          selectedTail = "";
          renderView();
        });
        filterBar.appendChild(makeFilterCol("FLEET TYPE", flSel));

        if (etopsEnabled) {
          const etopsSeg = document.createElement("div");
          etopsSeg.id = "studio-sim-etops-toggle";
          etopsSeg.className = "studio-chip-row";
          etopsSeg.setAttribute("role", "group");
          etopsSeg.setAttribute("aria-label", "ETOPS FILTER");
          for (const [flag, lbl, btnId] of [
            [true, "ETOPS", "btn-studio-sim-etops-yes"],
            [false, "NON-ETOPS", "btn-studio-sim-etops-no"]
          ] as const) {
            const b = document.createElement("button");
            b.type = "button";
            b.id = btnId;
            b.className =
              simIsEtops === flag
                ? "studio-choice-chip active"
                : "studio-choice-chip";
            b.textContent = lbl;
            b.setAttribute("aria-pressed", String(simIsEtops === flag));
            b.addEventListener("click", () => {
              if (simIsEtops === flag) return;
              simIsEtops = flag;
              selectedTail = "";
              renderView();
            });
            etopsSeg.appendChild(b);
          }
          filterBar.appendChild(makeFilterCol("ETOPS", etopsSeg));
        }

        if (pack.fleetRoster.length > 0) {
          const tailSel = document.createElement("select");
          tailSel.id = "sel-studio-sim-tail";
          const manualOpt = document.createElement("option");
          manualOpt.value = "";
          manualOpt.textContent = "MANUAL FILTER";
          tailSel.appendChild(manualOpt);
          for (const r of pack.fleetRoster) {
            const opt = document.createElement("option");
            opt.value = r.tail;
            opt.textContent = `${r.tail}${r.nose ? ` (${r.nose})` : ""} • ${r.fleet}${etopsEnabled && r.etops ? " • ETOPS" : ""}`;
            tailSel.appendChild(opt);
          }
          tailSel.value = selectedTail;
          tailSel.addEventListener("change", () => {
            selectedTail = tailSel.value;
            const hit = pack.fleetRoster.find((r) => r.tail === selectedTail);
            if (hit) {
              selectedFleet = hit.fleet;
              if (etopsEnabled) simIsEtops = Boolean(hit.etops);
            } else if (!operatedFleets.includes(selectedFleet)) {
              selectedFleet = operatedFleets[0] ?? "";
            }
            renderView();
          });
          filterBar.appendChild(makeFilterCol("TAIL / NOSE #", tailSel));
        }

        root.appendChild(filterBar);

        if (operatedFleets.length === 0) {
          root.appendChild(
            options?.readOnlyAudit
              ? studioEl(
                  "div",
                  "studio-g2-note",
                  "NO OPERATED FLEETS CONFIGURED IN THIS PACK."
                )
              : buildEmptyOperatedFleetsHintEl("btn-studio-sim-jump-profile")
          );
        }

        const matchesDoc = (d: StudioDocumentItem): boolean => {
          const fleetOk =
            d.allFleets ||
            (selectedFleet !== "" && d.fleets.includes(selectedFleet));
          if (!fleetOk) return false;
          if (!etopsEnabled || d.allFleets) return true;
          return doesEtopsScopeMatchAircraft(d.etopsScope, simIsEtops);
        };
        const filteredDocs = pack.documents.filter(
          (d) => d.kind !== "card" && matchesDoc(d)
        );
        const filteredCards = pack.documents.filter(
          (d) => d.kind === "card" && matchesDoc(d)
        );
        const filteredTasks = pack.tasks.filter((t) => {
          const fleetOk =
            t.allFleets ||
            (selectedFleet !== "" && t.fleets.includes(selectedFleet));
          if (!fleetOk) return false;
          return (
            !etopsEnabled || doesEtopsScopeMatchAircraft(t.etopsScope, simIsEtops)
          );
        });
        const matchesStation = (stations: readonly string[]): boolean =>
          selectedStation === "ALL" ||
          stations.includes("ALL") ||
          stations.includes(selectedStation);
        const stationPhones = pack.phoneBook.filter((p) =>
          matchesStation(p.stations)
        );
        const stationLinks = pack.links.filter((l) => matchesStation(l.stations));

        const secBar = document.createElement("div");
        secBar.className = "studio-subtabs-bar";
        for (const [id, label] of [
          ["documents", `DOCUMENTS (${filteredDocs.length})`],
          ["quick_ref", `QUICK REF (${filteredCards.length})`],
          ["tasks", `TASKS (${filteredTasks.length})`],
          [
            "phone_links",
            `PHONE & LINKS (${stationPhones.length + stationLinks.length})`
          ],
          [
            "weather_alerts",
            `WEATHER ALERTS (${pack.weatherAlerts.length})`
          ]
        ] as const) {
          const b = document.createElement("button");
          b.type = "button";
          b.id = `btn-studio-sim-tab-${id}`;
          b.className =
            activeSection === id
              ? "studio-subtab-btn active slashed-nums"
              : "studio-subtab-btn slashed-nums";
          b.textContent = label;
          b.addEventListener("click", () => {
            activeSection = id;
            renderView();
          });
          secBar.appendChild(b);
        }
        root.appendChild(secBar);

        const listEl = document.createElement("div");
        listEl.id = "studio-sim-results-list";
        listEl.className = "studio-divided-list";

        const appendSimRow = (
          primary: string,
          meta: string,
          onClick: () => void,
          packItemId?: string,
          showPreviewTag = false,
          slashedMeta = true
        ): void => {
          const row = studioBtn("", "studio-list-row is-selectable", onClick);
          if (packItemId) row.dataset.packItemId = packItemId;
          const body = studioEl("div", "studio-row-body");
          body.append(
            studioEl("div", "studio-row-primary", primary),
            studioEl(
              "div",
              slashedMeta ? "studio-row-meta slashed-nums" : "studio-row-meta",
              meta
            )
          );
          row.appendChild(body);
          if (showPreviewTag) {
            row.appendChild(studioEl("span", "studio-stat-readout", "PREVIEW ›"));
          }
          listEl.appendChild(row);
        };

        if (activeSection === "documents" || activeSection === "quick_ref") {
          const arr =
            activeSection === "documents" ? filteredDocs : filteredCards;
          if (arr.length === 0) {
            listEl.appendChild(
              studioEl("div", "studio-g2-note", "NO MATCHING ITEMS FOR THIS MECHANIC FILTER.")
            );
          } else {
            for (const d of arr) {
              const scopeTxt = d.allFleets ? "GENERAL" : d.fleets.join(", ");
              const ataAndScope =
                d.allFleets && d.ata === "GENERAL"
                  ? "GENERAL"
                  : `${d.ata} • ${scopeTxt}`;
              const etopsLbl =
                etopsEnabled && !d.allFleets ? formatEtopsScopeG2Label(d.etopsScope) : "";
              appendSimRow(
                d.title,
                `${d.kind.toUpperCase()} • ${ataAndScope}${etopsLbl ? ` • ${etopsLbl}` : ""}`,
                () => {
                  drillTarget = { kind: "doc", doc: d };
                  renderView();
                },
                d.packItemId,
                true
              );
            }
          }
        } else if (activeSection === "tasks") {
          if (filteredTasks.length === 0) {
            listEl.appendChild(
              studioEl("div", "studio-g2-note", "NO MATCHING TASKS FOR THIS MECHANIC FILTER.")
            );
          } else {
            for (const t of filteredTasks) {
              const sig =
                etopsEnabled &&
                simIsEtops &&
                resolveTaskEtopsSignificant({
                  etopsScope: t.etopsScope,
                  etopsSignificantOverride: t.etopsSignificantOverride,
                  ata: t.ata,
                  etopsAtaChapters: pack.etopsConfig.etopsAtaChapters
                }).effective;
              appendSimRow(
                t.title,
                `${t.ata} • ${t.allFleets ? "ALL FLEETS" : t.fleets.join(", ")} • ${t.lotoSteps.length} LOTO / ${t.cowlSteps.length} COWL${sig ? " • ETOPS SIGNIFICANT" : ""}`,
                () => {
                  drillTarget = { kind: "task", task: t };
                  renderView();
                },
                t.packItemId,
                true
              );
            }
          }
        } else {
          const activeCats = pack.categories.filter(
            (cat) =>
              stationPhones.some((p) => p.category === cat) ||
              stationLinks.some((l) => l.category === cat)
          );
          if (activeDirectoryCat !== "ALL" && !activeCats.includes(activeDirectoryCat)) {
            activeDirectoryCat = "ALL";
          }
          if (activeCats.length > 0) {
            const catStrip = studioEl("div", "studio-chip-row", undefined, "studio-sim-directory-cats");
            for (const cat of ["ALL", ...activeCats]) {
              catStrip.appendChild(
                studioBtn(
                  cat,
                  activeDirectoryCat === cat ? "studio-choice-chip active" : "studio-choice-chip",
                  () => {
                    activeDirectoryCat = cat;
                    renderView();
                  }
                )
              );
            }
            root.appendChild(catStrip);
          }

          const visPhones = stationPhones.filter(
            (p) => activeDirectoryCat === "ALL" || p.category === activeDirectoryCat
          );
          const visLinks = stationLinks.filter(
            (l) => activeDirectoryCat === "ALL" || l.category === activeDirectoryCat
          );
          if (visPhones.length === 0 && visLinks.length === 0) {
            listEl.appendChild(
              studioEl("div", "studio-g2-note", "NO STATION PHONE CONTACTS OR LINKS.")
            );
          } else {
            for (const p of visPhones) {
              appendSimRow(
                p.name,
                `PHONE • ${p.category} • ${p.number}`,
                () => showToast("PREVIEW ONLY — DIALS NUMBER ON MECHANIC DEVICE", "info", TOAST_CUE_MS)
              );
            }
            for (const l of visLinks) {
              appendSimRow(
                l.title,
                `HTTPS LINK • ${l.category} • ${l.url}`,
                () => showToast("PREVIEW ONLY — OPENS HTTPS LINK ON MECHANIC DEVICE", "info", TOAST_CUE_MS),
                undefined,
                false,
                false
              );
            }
          }
        }

        if (activeSection === "weather_alerts") {
          listEl.textContent = "";
          if (pack.weatherAlerts.length === 0) {
            listEl.appendChild(
              studioEl(
                "div",
                "studio-g2-note",
                "NO COMPANY WEATHER ALERTS CONFIGURED IN THIS PACK."
              )
            );
          } else {
            for (const w of pack.weatherAlerts) {
              const row = studioEl("div", "studio-list-row");
              row.dataset.packItemId = w.packItemId;
              const body = studioEl("div", "studio-row-body");
              body.append(
                studioEl(
                  "div",
                  "studio-row-primary",
                  `${w.alertType} • ${w.title}`
                ),
                studioEl(
                  "div",
                  "studio-row-meta slashed-nums",
                  `COMPANY-WIDE • ${w.matchMode} • ${formatWeatherAlertTriggerSummary(w)}${w.manualRef ? ` • ${w.manualRef}` : ""}`
                )
              );
              const testBtn = studioBtn(
                "TEST MODAL",
                "btn-secondary btn-xs",
                () => {
                  openWeatherAlertDetailModal({
                    entries: [
                      {
                        rule: w,
                        phase: "active",
                        upcomingTime24: null,
                        sample: synthesizePreviewSampleForRule(w)
                      }
                    ],
                    tempUnit: "F",
                    windUnit: "MPH",
                    stationRaw:
                      selectedStation !== "ALL" ? selectedStation : "DAL",
                    fetchedAt: Date.now(),
                    isStale: false
                  });
                }
              );
              testBtn.dataset.testWxModal = w.packItemId;
              row.append(body, testBtn);
              listEl.appendChild(row);
            }
          }
        }

        root.appendChild(listEl);
      };

      renderView();

      const actions = studioEl("div", "modal-actions");
      actions.appendChild(studioBtn("CLOSE", "btn-secondary", handle.close, "btn-studio-sim-close"));

      bodyEl.append(root, actions);
    },
    onClose: () => {
      destroyDrill();
      options?.onCloseExtra?.();
    }
  });
}
