import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  computeCanonicalWeatherAlertFingerprint,
  formatWeatherAlertTriggerSummary,
  MAX_WEATHER_ALERT_INSTRUCTIONS_LEN,
  MAX_WEATHER_ALERT_MANUAL_REF_LEN,
  MAX_WEATHER_ALERT_TITLE_LEN,
  MAX_WEATHER_ALERTS,
  sanitizeWeatherAlertInstructions,
  sanitizeWeatherAlertManualRef,
  WEATHER_ALERT_NUMERIC_OPERATORS,
  WEATHER_CONDITION_VALUES,
  type PackWeatherAlertEntry,
  type WeatherAlertCondition,
  type WeatherAlertMatchMode,
  type WeatherAlertMetric,
  type WeatherAlertNumericOperator,
  type WeatherAlertTempUnit,
  type WeatherAlertType,
  type WeatherAlertWindUnit,
  type WeatherConditionCode
} from "@entities/weather-alerts/schema";
import {
  openWeatherAlertDetailModal,
  synthesizePreviewSampleForRule
} from "@features/weather-alerts/weather-alert-modal";
import { commitStudioPackMutation, type StudioWorkspacePack } from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  buildStudioReorderButtons,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { makeId, normalizeSmartInputText } from "@shared/lib/format";
import { setNonLoginAutofillOff } from "@shared/ui/dom";
import { createStatusSilhouette, createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

let selectedWeatherAlertId: string | null = null;

const METRIC_OPTIONS: readonly { readonly value: WeatherAlertMetric; readonly label: string }[] = [
  { value: "TEMP", label: "TEMPERATURE" },
  { value: "DEW_POINT_SPREAD", label: "DEW POINT SPREAD (ΔT)" },
  { value: "WIND", label: "SUSTAINED WIND" },
  { value: "GUST", label: "PEAK GUST" },
  { value: "HUMIDITY", label: "HUMIDITY (%)" },
  { value: "WEATHER_CONDITION", label: "WEATHER CONDITION" }
];

function formatOpLabel(op: WeatherAlertNumericOperator): string {
  if (op === "<=") return "≤";
  if (op === ">=") return "≥";
  return op;
}

function defaultConditionForMetric(
  metric: WeatherAlertMetric,
  prev?: WeatherAlertCondition
): WeatherAlertCondition {
  if (metric === "WEATHER_CONDITION") {
    return { metric: "WEATHER_CONDITION", operator: "IS", value: "THUNDERSTORM / LIGHTNING" };
  }
  const op: WeatherAlertNumericOperator =
    prev && prev.metric !== "WEATHER_CONDITION" ? prev.operator : ">=";
  if (metric === "TEMP") return { metric: "TEMP", operator: "<=", value: 32, unit: "F" };
  if (metric === "DEW_POINT_SPREAD") {
    return { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" };
  }
  if (metric === "WIND" || metric === "GUST") {
    const unit = prev && (prev.metric === "WIND" || prev.metric === "GUST") ? prev.unit : "MPH";
    return { metric, operator: op, value: metric === "GUST" ? 30 : 25, unit };
  }
  return { metric: "HUMIDITY", operator: op, value: 85 };
}

function withRecomputedFingerprint(entry: PackWeatherAlertEntry): PackWeatherAlertEntry {
  const core = {
    alertType: entry.alertType,
    title: entry.title,
    matchMode: entry.matchMode,
    conditions: entry.conditions,
    instructions: entry.instructions,
    ...(entry.manualRef ? { manualRef: entry.manualRef } : {})
  };
  return { ...entry, packBaselineFingerprint: computeCanonicalWeatherAlertFingerprint(core) };
}

export function renderStudioWeatherAlertsTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const syncStat = (): void => {
    const safetyCount = pack.weatherAlerts.filter((w) => w.alertType === "SAFETY").length;
    const opsCount = pack.weatherAlerts.length - safetyCount;
    statReadout.textContent = `COMPANY-WIDE BROADCAST • ${pack.weatherAlerts.length} WEATHER ALERTS (${safetyCount} SAFETY • ${opsCount} OPS)`;
  };
  syncStat();

  const selected =
    pack.weatherAlerts.find((w) => w.packItemId === selectedWeatherAlertId) ??
    pack.weatherAlerts[0] ??
    null;
  selectedWeatherAlertId = selected?.packItemId ?? null;

  const updateSelectedRule = (
    patchFn: (cur: PackWeatherAlertEntry) => PackWeatherAlertEntry,
    silent = false
  ): void => {
    if (!selected) return;
    pack.weatherAlerts = pack.weatherAlerts.map((w) =>
      w.packItemId === selected.packItemId ? withRecomputedFingerprint(patchFn(w)) : w
    );
    commitStudioPackMutation(silent ? { silentRender: true } : undefined);
    syncStat();
  };

  const grid = studioEl("div", "studio-workbench-grid");
  const master = studioEl("div", "studio-master-pane");

  const actionBar = studioEl("div", "studio-action-bar");
  const newBtn = studioBtn(
    "",
    "btn-primary btn-with-icon",
    () => {
      if (pack.weatherAlerts.length >= MAX_WEATHER_ALERTS) {
        showToast(`MAXIMUM ${MAX_WEATHER_ALERTS} WEATHER ALERTS REACHED`, "error", TOAST_NOTICE_MS);
        return;
      }
      const packItemId = makeId("wx_alert").slice(0, 96);
      const created = withRecomputedFingerprint({
        id: packItemId,
        packItemId,
        alertType: "OPS",
        title: "NEW WEATHER ALERT",
        matchMode: "ALL",
        conditions: [{ metric: "WIND", operator: ">=", value: 25, unit: "MPH" }],
        instructions: "Verify ramp equipment tie-downs and cowl hold-open rods."
      });
      pack.weatherAlerts = [...pack.weatherAlerts, created];
      selectedWeatherAlertId = created.packItemId;
      commitStudioPackMutation();
      showToast("WEATHER ALERT CREATED", "success");
    },
    "btn-studio-new-weather-alert"
  );
  newBtn.append(createUiIcon("plus"), document.createTextNode("NEW WEATHER ALERT"));
  actionBar.appendChild(newBtn);
  master.appendChild(actionBar);

  const listEl = studioEl("div", "studio-divided-list", undefined, "studio-weather-alerts-list");
  const rowTitleMap = new Map<string, HTMLElement>();
  const rowMetaMap = new Map<string, HTMLElement>();

  if (pack.weatherAlerts.length === 0) {
    listEl.appendChild(
      studioEl("div", "empty-note", "NO WEATHER ALERTS CONFIGURED IN THIS PACK")
    );
  } else {
    pack.weatherAlerts.forEach((rule, idx) => {
      const rowWrap = studioEl("div", "studio-wx-list-item");
      const selectBtn = studioBtn(
        "",
        selected?.packItemId === rule.packItemId ? "studio-select-row active" : "studio-select-row",
        () => {
          selectedWeatherAlertId = rule.packItemId;
          paneHost.replaceChildren();
          renderStudioWeatherAlertsTab(paneHost, pack, statReadout);
        }
      );
      selectBtn.dataset.weatherAlertId = rule.packItemId;

      const topLine = studioEl("span", "studio-wx-row-head");
      const sevIcon = studioEl("span", `studio-wx-sev-icon is-${rule.alertType.toLowerCase()}`);
      sevIcon.appendChild(
        createStatusSilhouette(rule.alertType === "SAFETY" ? "warning" : "caution")
      );
      const titleSpan = studioEl("span", "studio-row-primary", rule.title);
      rowTitleMap.set(rule.packItemId, titleSpan);
      topLine.append(sevIcon, titleSpan);

      const metaSpan = studioEl(
        "span",
        "studio-row-meta slashed-nums",
        `${rule.alertType} • ${formatWeatherAlertTriggerSummary(rule)}`
      );
      rowMetaMap.set(rule.packItemId, metaSpan);
      selectBtn.append(topLine, metaSpan);

      rowWrap.append(
        selectBtn,
        buildStudioReorderButtons({
          index: idx,
          total: pack.weatherAlerts.length,
          itemLabel: rule.title,
          idPrefix: `btn-studio-wx-move-${idx}`,
          onMove: (delta) => {
            const targetIdx = idx + delta;
            if (targetIdx < 0 || targetIdx >= pack.weatherAlerts.length) return;
            const next = [...pack.weatherAlerts];
            const curItem = next[idx]!;
            next[idx] = next[targetIdx]!;
            next[targetIdx] = curItem;
            pack.weatherAlerts = next;
            commitStudioPackMutation();
          }
        })
      );
      listEl.appendChild(rowWrap);
    });
  }
  master.appendChild(listEl);

  const detail = studioEl("div", "studio-detail-pane", undefined, "studio-weather-alert-editor");

  if (!selected) {
    detail.appendChild(
      studioEl(
        "div",
        "studio-g2-note",
        "CREATE A COMPANY-WIDE WEATHER ALERT TO NOTIFY MECHANICS WHEN HOME STATION METAR OR 12-HOUR FORECAST CONDITIONS CROSS DEFINED THRESHOLDS."
      )
    );
    grid.append(master, detail);
    paneHost.appendChild(grid);
    return;
  }

  const headBar = studioEl("div", "studio-detail-bar");
  const headHeading = studioEl("h2", "studio-section-title", selected.title);
  const headActions = studioEl("div", "studio-inline-actions");
  headActions.append(
    studioBtn(
      "TEST MODAL",
      "btn-secondary",
      () => {
        const liveRule =
          pack.weatherAlerts.find((w) => w.packItemId === selected.packItemId) ?? selected;
        openWeatherAlertDetailModal({
          entries: [
            {
              rule: liveRule,
              phase: "active",
              upcomingTime24: null,
              sample: synthesizePreviewSampleForRule(liveRule)
            }
          ],
          tempUnit: "F",
          windUnit: "MPH",
          stationRaw: pack.stations[0] ?? "DAL",
          fetchedAt: Date.now(),
          isStale: false
        });
      },
      "btn-studio-wx-test-modal"
    ),
    studioBtn(
      "DELETE ALERT",
      "btn-secondary",
      () => {
        void openConfirmModal({
          title: "DELETE WEATHER ALERT?",
          message: `REMOVE "${selected.title}" FROM THIS MASTER PACK?`,
          cancelLabel: "CANCEL",
          confirmLabel: "DELETE ALERT",
          tone: "danger",
          closeOnBackdrop: false
        }).then((confirmed) => {
          if (!confirmed) return;
          pack.weatherAlerts = pack.weatherAlerts.filter(
            (w) => w.packItemId !== selected.packItemId
          );
          selectedWeatherAlertId = pack.weatherAlerts[0]?.packItemId ?? null;
          commitStudioPackMutation();
          showToast("WEATHER ALERT REMOVED", "info");
        });
      },
      "btn-studio-wx-delete-alert"
    )
  );
  headBar.append(headHeading, headActions);

  const scopeNote = studioEl(
    "div",
    "studio-g2-note",
    "COMPANY-WIDE BROADCAST — EVALUATES OFFLINE AGAINST EACH MECHANIC'S HOME STATION METAR & 12-HOUR FORECAST (NO PER-FLEET OR PER-STATION ROUTING)."
  );

  const typeRow = studioEl("div", "studio-chip-row");
  typeRow.setAttribute("role", "group");
  typeRow.setAttribute("aria-label", "ALERT TYPE");
  for (const [kind, label, sil] of [
    ["OPS", "OPS (AMBER)", "caution"],
    ["SAFETY", "SAFETY (RED)", "warning"]
  ] as const satisfies readonly [WeatherAlertType, string, "caution" | "warning"][]) {
    const isAct = selected.alertType === kind;
    const chip = studioBtn(
      "",
      isAct
        ? `studio-choice-chip studio-wx-type-chip is-${kind.toLowerCase()} active`
        : `studio-choice-chip studio-wx-type-chip is-${kind.toLowerCase()}`,
      () => {
        if (selected.alertType === kind) return;
        updateSelectedRule((cur) => ({ ...cur, alertType: kind }));
      },
      `btn-studio-wx-type-${kind.toLowerCase()}`
    );
    chip.setAttribute("aria-pressed", String(isAct));
    chip.append(createStatusSilhouette(sil), document.createTextNode(label));
    typeRow.appendChild(chip);
  }

  const titleInput = studioTextInput(
    "inp-studio-wx-title",
    MAX_WEATHER_ALERT_TITLE_LEN,
    "E.G., RAMP LIGHTNING STOP OR COLD SOAK FROST CHECK",
    selected.title
  );
  setNonLoginAutofillOff(titleInput);
  titleInput.addEventListener("input", () => {
    const clean =
      sanitizeUpperTitleField(titleInput.value, MAX_WEATHER_ALERT_TITLE_LEN) ||
      "UNTITLED WEATHER ALERT";
    updateSelectedRule((cur) => ({ ...cur, title: clean }), true);
    headHeading.textContent = clean;
    const rowTitle = rowTitleMap.get(selected.packItemId);
    if (rowTitle) rowTitle.textContent = clean;
  });
  titleInput.addEventListener("blur", () => {
    titleInput.value =
      sanitizeUpperTitleField(titleInput.value, MAX_WEATHER_ALERT_TITLE_LEN) ||
      "UNTITLED WEATHER ALERT";
  });

  const condSec = studioEl("div", "studio-wx-conditions-box");
  const condTopBar = studioEl("div", "studio-detail-bar");
  const matchGroup = studioEl("div", "studio-chip-row");
  matchGroup.setAttribute("role", "group");
  matchGroup.setAttribute("aria-label", "CONDITION MATCH MODE");
  for (const [mVal, mLbl] of [
    ["ALL", "MATCH: ALL (AND)"],
    ["ANY", "MATCH: ANY (OR)"]
  ] as const satisfies readonly [WeatherAlertMatchMode, string][]) {
    const active = selected.matchMode === mVal;
    const btn = studioBtn(
      mLbl,
      active ? "studio-choice-chip active" : "studio-choice-chip",
      () => {
        if (selected.matchMode === mVal) return;
        updateSelectedRule((cur) => ({ ...cur, matchMode: mVal }));
      },
      `btn-studio-wx-match-${mVal.toLowerCase()}`
    );
    btn.setAttribute("aria-pressed", String(active));
    matchGroup.appendChild(btn);
  }
  condTopBar.append(
    studioEl("span", "studio-stat-readout", `CONDITIONS (${selected.conditions.length} / 3)`),
    matchGroup
  );
  condSec.appendChild(condTopBar);

  selected.conditions.forEach((cond, cIdx) => {
    const cRow = studioEl("div", "studio-wx-cond-row");
    cRow.dataset.condIndex = String(cIdx);

    const metricSel = studioEl("select", undefined, undefined, `sel-studio-wx-metric-${cIdx}`);
    metricSel.setAttribute("aria-label", `CONDITION ${cIdx + 1} METRIC`);
    for (const optDef of METRIC_OPTIONS) {
      const opt = studioEl("option", undefined, optDef.label);
      opt.value = optDef.value;
      metricSel.appendChild(opt);
    }
    metricSel.value = cond.metric;
    metricSel.addEventListener("change", () => {
      const nextMetric = metricSel.value as WeatherAlertMetric;
      updateSelectedRule((cur) => ({
        ...cur,
        conditions: cur.conditions.map((item, i) =>
          i === cIdx ? defaultConditionForMetric(nextMetric, item) : item
        )
      }));
    });
    cRow.appendChild(metricSel);

    if (cond.metric === "WEATHER_CONDITION") {
      const opPill = studioEl("span", "studio-wx-op-is-pill", "IS");
      const wxSel = studioEl("select", undefined, undefined, `sel-studio-wx-cond-val-${cIdx}`);
      wxSel.setAttribute("aria-label", `CONDITION ${cIdx + 1} WEATHER PHENOMENON`);
      for (const wc of WEATHER_CONDITION_VALUES) {
        const opt = studioEl("option", undefined, wc);
        opt.value = wc;
        wxSel.appendChild(opt);
      }
      wxSel.value = cond.value;
      wxSel.addEventListener("change", () => {
        const nextVal = wxSel.value as WeatherConditionCode;
        updateSelectedRule((cur) => ({
          ...cur,
          conditions: cur.conditions.map((item, i) =>
            i === cIdx ? { metric: "WEATHER_CONDITION", operator: "IS", value: nextVal } : item
          )
        }));
      });
      cRow.append(opPill, wxSel);
    } else {
      const opSel = studioEl("select", "slashed-nums", undefined, `sel-studio-wx-op-${cIdx}`);
      opSel.setAttribute("aria-label", `CONDITION ${cIdx + 1} OPERATOR`);
      for (const op of WEATHER_ALERT_NUMERIC_OPERATORS) {
        const opt = studioEl("option", undefined, formatOpLabel(op));
        opt.value = op;
        opSel.appendChild(opt);
      }
      opSel.value = cond.operator;
      opSel.addEventListener("change", () => {
        const nextOp = opSel.value as WeatherAlertNumericOperator;
        updateSelectedRule((cur) => ({
          ...cur,
          conditions: cur.conditions.map((item, i) =>
            i === cIdx && item.metric !== "WEATHER_CONDITION"
              ? { ...item, operator: nextOp }
              : item
          )
        }));
      });

      const valInp = studioTextInput(`inp-studio-wx-val-${cIdx}`, 10, "0", String(cond.value));
      valInp.inputMode = "decimal";
      valInp.classList.add("slashed-nums");
      valInp.setAttribute("aria-label", `CONDITION ${cIdx + 1} THRESHOLD`);
      setNonLoginAutofillOff(valInp);
      const syncThresholdValue = (silent: boolean): void => {
        const parsed = Number(normalizeSmartInputText(valInp.value.trim()));
        if (!Number.isFinite(parsed)) return;
        const minV = cond.metric === "TEMP" ? -150 : 0;
        const maxV =
          cond.metric === "HUMIDITY"
            ? 100
            : cond.metric === "WIND" || cond.metric === "GUST"
              ? 300
              : 250;
        const clamped = Number(Math.min(maxV, Math.max(minV, parsed)).toFixed(2));
        updateSelectedRule(
          (cur) => ({
            ...cur,
            conditions: cur.conditions.map((item, i) =>
              i === cIdx && item.metric !== "WEATHER_CONDITION" ? { ...item, value: clamped } : item
            )
          }),
          silent
        );
        const liveRule = pack.weatherAlerts.find((w) => w.packItemId === selected.packItemId);
        const rowMeta = rowMetaMap.get(selected.packItemId);
        if (liveRule && rowMeta) {
          rowMeta.textContent = `${liveRule.alertType} • ${formatWeatherAlertTriggerSummary(liveRule)}`;
        }
      };
      valInp.addEventListener("input", () => syncThresholdValue(true));
      valInp.addEventListener("change", () => syncThresholdValue(false));
      cRow.append(opSel, valInp);

      if (cond.metric === "TEMP" || cond.metric === "DEW_POINT_SPREAD") {
        const unitWrap = studioEl("div", "studio-chip-row");
        for (const u of ["F", "C"] as const satisfies readonly WeatherAlertTempUnit[]) {
          const uBtn = studioBtn(
            `°${u}`,
            cond.unit === u ? "studio-choice-chip active" : "studio-choice-chip",
            () => {
              if (cond.unit === u) return;
              updateSelectedRule((cur) => ({
                ...cur,
                conditions: cur.conditions.map((item, i) =>
                  i === cIdx && (item.metric === "TEMP" || item.metric === "DEW_POINT_SPREAD")
                    ? { ...item, unit: u }
                    : item
                )
              }));
            },
            `btn-studio-wx-unit-${cIdx}-${u}`
          );
          uBtn.setAttribute("aria-pressed", String(cond.unit === u));
          unitWrap.appendChild(uBtn);
        }
        cRow.appendChild(unitWrap);
      } else if (cond.metric === "WIND" || cond.metric === "GUST") {
        const unitWrap = studioEl("div", "studio-chip-row");
        for (const u of ["MPH", "KTS"] as const satisfies readonly WeatherAlertWindUnit[]) {
          const uBtn = studioBtn(
            u,
            cond.unit === u ? "studio-choice-chip active" : "studio-choice-chip",
            () => {
              if (cond.unit === u) return;
              updateSelectedRule((cur) => ({
                ...cur,
                conditions: cur.conditions.map((item, i) =>
                  i === cIdx && (item.metric === "WIND" || item.metric === "GUST")
                    ? { ...item, unit: u }
                    : item
                )
              }));
            },
            `btn-studio-wx-unit-${cIdx}-${u}`
          );
          uBtn.setAttribute("aria-pressed", String(cond.unit === u));
          unitWrap.appendChild(uBtn);
        }
        cRow.appendChild(unitWrap);
      } else {
        cRow.appendChild(studioEl("span", "studio-wx-unit-pct", "%"));
      }
    }

    if (selected.conditions.length > 1) {
      const rmBtn = studioBtn(
        "✕",
        "btn-secondary btn-icon-sq",
        () => {
          updateSelectedRule((cur) => ({
            ...cur,
            conditions: cur.conditions.filter((_, i) => i !== cIdx)
          }));
        },
        `btn-studio-wx-remove-cond-${cIdx}`
      );
      rmBtn.setAttribute("aria-label", `REMOVE CONDITION ${cIdx + 1}`);
      cRow.appendChild(rmBtn);
    }
    condSec.appendChild(cRow);
  });

  if (selected.conditions.length < 3) {
    condSec.appendChild(
      studioBtn(
        "+ ADD CONDITION",
        "btn-secondary btn-xs",
        () => {
          updateSelectedRule((cur) => ({
            ...cur,
            conditions: [...cur.conditions, defaultConditionForMetric("DEW_POINT_SPREAD")].slice(
              0,
              3
            )
          }));
        },
        "btn-studio-wx-add-cond"
      )
    );
  }

  const instrArea = studioEl("textarea", "sentence-case", undefined, "inp-studio-wx-instructions");
  instrArea.rows = 4;
  instrArea.maxLength = MAX_WEATHER_ALERT_INSTRUCTIONS_LEN;
  instrArea.placeholder =
    "Plain-text instructions shown inside the mechanic Weather Alert Detail Modal...";
  instrArea.value = selected.instructions;
  instrArea.addEventListener("input", () => {
    const clean = sanitizeWeatherAlertInstructions(instrArea.value);
    if (!clean) return;
    updateSelectedRule((cur) => ({ ...cur, instructions: clean }), true);
  });

  const manualRefInp = studioTextInput(
    "inp-studio-wx-manual-ref",
    MAX_WEATHER_ALERT_MANUAL_REF_LEN,
    "E.G., GMM 4.12 / AMM 12-33-00",
    selected.manualRef ?? ""
  );
  manualRefInp.classList.add("sentence-case");
  setNonLoginAutofillOff(manualRefInp);
  manualRefInp.addEventListener("input", () => {
    const clean = sanitizeWeatherAlertManualRef(manualRefInp.value);
    updateSelectedRule(
      (cur) => {
        const { manualRef: _prev, ...rest } = cur;
        return clean ? { ...rest, manualRef: clean } : rest;
      },
      true
    );
  });

  const typeField = studioEl("div", "field-group");
  typeField.append(studioEl("label", undefined, "ALERT TYPE"), typeRow);

  detail.append(
    headBar,
    scopeNote,
    typeField,
    buildStudioLabeledField("BANNER TITLE", titleInput.id, titleInput),
    condSec,
    buildStudioLabeledField("INSTRUCTIONS", instrArea.id, instrArea),
    buildStudioLabeledField("MANUAL REF (OPTIONAL)", manualRefInp.id, manualRefInp)
  );

  grid.append(master, detail);
  paneHost.appendChild(grid);
}
