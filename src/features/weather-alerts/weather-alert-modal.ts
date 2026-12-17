import type { TempUnit, WindUnit } from "@entities/profile/store";
import {
  formatWeatherLastUpdated,
  type WeatherConditionCode
} from "@entities/weather/store";
import {
  formatSampleReadingsForRule,
  type WeatherAlertPhase,
  type WeatherEvaluationSample
} from "@entities/weather-alerts/evaluator";
import {
  formatWeatherAlertTriggerSummary,
  type PackWeatherAlertEntry,
  type WeatherAlertType
} from "@entities/weather-alerts/schema";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  createStatusSilhouette,
  type StatusSilhouetteKind
} from "@shared/ui/icons";
import { openCustomModal } from "@shared/ui/toast-modal";

export interface WeatherAlertModalEntry {
  readonly rule: PackWeatherAlertEntry;
  readonly phase: WeatherAlertPhase;
  readonly upcomingTime24: string | null;
  readonly sample: WeatherEvaluationSample;
}

export interface OpenWeatherAlertDetailModalOptions {
  readonly entries: readonly WeatherAlertModalEntry[];
  readonly tempUnit: TempUnit;
  readonly windUnit: WindUnit;
  readonly stationRaw: string;
  readonly fetchedAt: number | null;
  readonly isStale: boolean;
}

export function resolveWeatherAlertSilhouetteKind(
  alertType: WeatherAlertType,
  phase: WeatherAlertPhase
): StatusSilhouetteKind {
  if (alertType === "SAFETY") {
    return phase === "active" ? "warning" : "warningHollow";
  }
  return phase === "active" ? "caution" : "cautionHollow";
}

/**
 * Synthesizes a deterministic matching sample so `/#studio` `TEST MODAL` can
 * preview the exact Class 2A Alert Detail Modal 100% offline in volatile RAM.
 */
export function synthesizePreviewSampleForRule(
  rule: Pick<PackWeatherAlertEntry, "conditions">
): WeatherEvaluationSample {
  let tempC = 18;
  let spreadC = 4;
  let humidityPct = 62;
  let windSpeedKt = 12;
  let windGustKt: number | null = null;
  const condCodes: WeatherConditionCode[] = [];

  for (const cond of rule.conditions) {
    if (cond.metric === "WEATHER_CONDITION") {
      if (!condCodes.includes(cond.value)) condCodes.push(cond.value);
    } else if (cond.metric === "TEMP") {
      const target =
        cond.operator === "<"
          ? cond.value - 2
          : cond.operator === ">"
            ? cond.value + 2
            : cond.value;
      tempC = cond.unit === "F" ? ((target - 32) * 5) / 9 : target;
    } else if (cond.metric === "DEW_POINT_SPREAD") {
      const target =
        cond.operator === "<"
          ? Math.max(0.5, cond.value - 0.8)
          : cond.operator === ">"
            ? cond.value + 1
            : cond.value;
      spreadC = cond.unit === "F" ? (target * 5) / 9 : target;
    } else if (cond.metric === "WIND") {
      const target =
        cond.operator === "<"
          ? Math.max(2, cond.value - 3)
          : cond.operator === ">"
            ? cond.value + 3
            : cond.value;
      windSpeedKt = cond.unit === "MPH" ? target / 1.15078 : target;
    } else if (cond.metric === "GUST") {
      const target =
        cond.operator === "<"
          ? Math.max(16, cond.value - 3)
          : cond.operator === ">"
            ? cond.value + 3
            : Math.max(18, cond.value);
      windGustKt = cond.unit === "MPH" ? target / 1.15078 : target;
      if (windSpeedKt >= windGustKt) {
        windSpeedKt = Math.max(5, windGustKt - 6);
      }
    } else if (cond.metric === "HUMIDITY") {
      humidityPct =
        cond.operator === "<"
          ? Math.max(10, cond.value - 5)
          : cond.operator === ">"
            ? Math.min(100, cond.value + 5)
            : cond.value;
    }
  }

  return {
    tempC: Number(tempC.toFixed(1)),
    dewPointC: Number((tempC - spreadC).toFixed(1)),
    humidityPct: Math.round(humidityPct),
    windSpeedKt: Number(windSpeedKt.toFixed(2)),
    windGustKt: windGustKt !== null ? Number(windGustKt.toFixed(2)) : null,
    conditionCodes: condCodes
  };
}

/**
 * Class 2A Read-Only Weather Alert Detail Modal (Global UI Standards v3.0).
 * Strictly zero weather disclaimers appear inside this company-authored modal.
 */
export function openWeatherAlertDetailModal(
  options: OpenWeatherAlertDetailModalOptions
): void {
  if (options.entries.length === 0) return;

  const sorted = [...options.entries].sort((a, b) => {
    if (a.rule.alertType !== b.rule.alertType) {
      return a.rule.alertType === "SAFETY" ? -1 : 1;
    }
    if (a.phase !== b.phase) {
      return a.phase === "active" ? -1 : 1;
    }
    return 0;
  });

  openCustomModal({
    id: "modal_weather_alert_detail",
    title: sorted.length > 1 ? "WEATHER ALERTS" : "WEATHER ALERT",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const stack = createDomEl(
        "div",
        "wx-alert-modal-stack",
        undefined,
        "wx-alert-modal-stack"
      );

      if (options.isStale && options.fetchedAt !== null) {
        const staleRow = createDomEl(
          "div",
          "wx-alert-modal-stale slashed-nums",
          formatWeatherLastUpdated(options.fetchedAt, options.stationRaw),
          "wx-alert-modal-stale-flag"
        );
        stack.appendChild(staleRow);
      }

      for (const entry of sorted) {
        const itemEl = createDomEl(
          "article",
          `wx-alert-modal-item is-${entry.rule.alertType.toLowerCase()}`
        );
        itemEl.dataset.alertId = entry.rule.packItemId;
        itemEl.dataset.alertType = entry.rule.alertType;
        itemEl.dataset.alertPhase = entry.phase;

        const metaRow = createDomEl("div", "wx-alert-modal-meta-row");
        const sevBadge = createDomEl(
          "span",
          `wx-alert-sev-badge is-${entry.rule.alertType.toLowerCase()} slashed-nums`
        );
        const phaseText =
          entry.phase === "active"
            ? "ACTIVE"
            : `UPCOMING ${entry.upcomingTime24 ?? "--:--"}`;
        sevBadge.append(
          createStatusSilhouette(
            resolveWeatherAlertSilhouetteKind(entry.rule.alertType, entry.phase)
          ),
          createDomEl("span", undefined, `${entry.rule.alertType} • ${phaseText}`)
        );

        const companyPill = createDomEl("span", "wx-company-pill", "COMPANY");
        metaRow.append(sevBadge, companyPill);

        const titleEl = createDomEl(
          "h3",
          "wx-alert-modal-title",
          entry.rule.title
        );

        const readingLabel =
          entry.phase === "active"
            ? "LIVE READING"
            : `FORECAST ${entry.upcomingTime24 ?? ""} READING`.trim();
        const readingText = formatSampleReadingsForRule(
          entry.rule,
          entry.sample,
          options.tempUnit,
          options.windUnit
        );
        const readingRow = createDomEl(
          "div",
          "wx-alert-modal-telemetry slashed-nums",
          `${readingLabel}: ${readingText}`
        );

        const triggerRow = createDomEl(
          "div",
          "wx-alert-modal-trigger slashed-nums",
          `TRIGGER (${entry.rule.matchMode}): ${formatWeatherAlertTriggerSummary(entry.rule)}`
        );

        const instrEl = createDomEl(
          "pre",
          "wx-alert-modal-instructions sentence-case"
        );
        instrEl.textContent = entry.rule.instructions;

        itemEl.append(metaRow, titleEl, readingRow, triggerRow, instrEl);

        if (entry.rule.manualRef) {
          itemEl.appendChild(
            createDomEl(
              "div",
              "wx-alert-modal-ref slashed-nums",
              `MANUAL REF: ${entry.rule.manualRef}`
            )
          );
        }

        stack.appendChild(itemEl);
      }

      const actions = createDomEl("div", "modal-actions");
      const closeBtn = createDomBtn(
        "btn-secondary btn-full",
        "CLOSE",
        handle.close,
        "btn-wx-alert-modal-close"
      );
      actions.appendChild(closeBtn);
      bodyEl.append(stack, actions);
    }
  });
}
