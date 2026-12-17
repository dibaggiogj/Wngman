import type { TempUnit, WindUnit } from "@entities/profile/store";
import {
  convertKnotsToUnit,
  formatTempValue,
  type WeatherConditionCode,
  type WeatherHourlyPoint,
  type WeatherStationSnapshot
} from "@entities/weather/store";
import type {
  CompanyWeatherAlertRule,
  PackWeatherAlertEntry,
  WeatherAlertCondition,
  WeatherAlertNumericOperator,
  WeatherAlertType
} from "@entities/weather-alerts/schema";
import {
  formatTime24,
  getStationTimezone,
  toIcaoStation
} from "@shared/lib/format";

export const WEATHER_ALERT_COOLDOWN_MS = 60 * 60_000;
export const WEATHER_ALERT_STALE_MS = 60 * 60_000;
export const WEATHER_ALERT_UPCOMING_WINDOW_MS = 6 * 60 * 60_000;
export const WEATHER_ALERT_UPCOMING_MAX_SLOTS = 6;

export type WeatherAlertPhase = "active" | "upcoming";

export type LeftRailWeatherBadgeState =
  | "active_safety"
  | "active_ops"
  | "upcoming_safety"
  | "upcoming_ops"
  | "none";

export interface WeatherEvaluationSample {
  readonly tempC: number | null;
  readonly dewPointC: number | null;
  readonly humidityPct: number | null;
  readonly windSpeedKt: number | null;
  readonly windGustKt: number | null;
  readonly conditionCodes: readonly WeatherConditionCode[];
  readonly shortForecast?: string;
}

export interface EvaluatedWeatherAlert {
  readonly rule: CompanyWeatherAlertRule;
  readonly phase: WeatherAlertPhase;
  readonly dismissed: boolean;
  readonly upcomingHourIndex: number | null;
  readonly upcomingTime24: string | null;
  readonly bannerHeadline: string;
  readonly sample: WeatherEvaluationSample;
}

export interface ForecastHourAlertMatch {
  readonly hourIndex: number;
  readonly hour: WeatherHourlyPoint;
  readonly time24: string;
  readonly sample: WeatherEvaluationSample;
  readonly matchingRules: readonly CompanyWeatherAlertRule[];
  readonly matchingRuleIds: readonly string[];
  readonly topSeverity: WeatherAlertType | null;
}

export interface StationWeatherAlertEvaluation {
  readonly stationIcao: string;
  readonly hasWeatherSnapshot: boolean;
  readonly isStale: boolean;
  readonly fetchedAt: number | null;
  readonly railBadge: LeftRailWeatherBadgeState;
  readonly allAlerts: readonly EvaluatedWeatherAlert[];
  readonly undismissedRootAlerts: readonly EvaluatedWeatherAlert[];
  readonly hourlyMatches: readonly ForecastHourAlertMatch[];
}

interface RuleDismissCooldownEntry {
  dismissedActive: boolean;
  dismissedUpcoming: boolean;
  activeClearedAtMs: number | null;
  upcomingClearedAtMs: number | null;
}

export interface WeatherAlertRuntimeTracker {
  stationIcao: string;
  readonly entries: Map<string, RuleDismissCooldownEntry>;
}

const FLOAT_EPS = 1e-6;

function compareNumeric(
  actual: number,
  operator: WeatherAlertNumericOperator,
  threshold: number
): boolean {
  if (operator === "<") return actual < threshold - FLOAT_EPS;
  if (operator === "<=") return actual <= threshold + FLOAT_EPS;
  if (operator === ">") return actual > threshold + FLOAT_EPS;
  return actual >= threshold - FLOAT_EPS;
}

function resolveEffectiveGustKt(sample: WeatherEvaluationSample): number | null {
  const g = sample.windGustKt;
  if (g === null || !Number.isFinite(g) || g <= 0) return null;
  if (
    sample.windSpeedKt !== null &&
    Number.isFinite(sample.windSpeedKt) &&
    g <= sample.windSpeedKt
  ) {
    return null;
  }
  return g;
}

export function sampleFromCurrentSnapshot(
  snap: WeatherStationSnapshot
): WeatherEvaluationSample {
  return {
    tempC: snap.tempC,
    dewPointC: snap.dewPointC ?? null,
    humidityPct: snap.humidityPct,
    windSpeedKt: snap.windSpeedKt,
    windGustKt: snap.windGustKt,
    conditionCodes: snap.conditionCodes ?? []
  };
}

export function sampleFromHourlyPoint(
  hour: WeatherHourlyPoint
): WeatherEvaluationSample {
  return {
    tempC: hour.tempC,
    dewPointC: hour.dewPointC ?? null,
    humidityPct: hour.humidityPct ?? null,
    windSpeedKt: hour.windSpeedKt,
    windGustKt: hour.windGustKt ?? null,
    conditionCodes: hour.conditionCodes ?? [],
    shortForecast: hour.shortForecast
  };
}

export function evaluateSingleWeatherCondition(
  cond: WeatherAlertCondition,
  sample: WeatherEvaluationSample
): boolean {
  if (cond.metric === "WEATHER_CONDITION") {
    return (sample.conditionCodes ?? []).includes(cond.value);
  }

  if (cond.metric === "TEMP") {
    if (sample.tempC === null || !Number.isFinite(sample.tempC)) return false;
    const actual =
      cond.unit === "F" ? (sample.tempC * 9) / 5 + 32 : sample.tempC;
    return compareNumeric(actual, cond.operator, cond.value);
  }

  if (cond.metric === "DEW_POINT_SPREAD") {
    if (
      sample.tempC === null ||
      !Number.isFinite(sample.tempC) ||
      sample.dewPointC === null ||
      !Number.isFinite(sample.dewPointC)
    ) {
      return false;
    }
    // Temperature delta (ΔT): 5°F spread = 2.7778°C (NEVER (5 - 32) * 5 / 9)
    const spreadC = sample.tempC - sample.dewPointC;
    if (spreadC < -FLOAT_EPS) return false;
    const actualSpread = cond.unit === "F" ? (spreadC * 9) / 5 : spreadC;
    return compareNumeric(actualSpread, cond.operator, cond.value);
  }

  if (cond.metric === "WIND") {
    if (sample.windSpeedKt === null || !Number.isFinite(sample.windSpeedKt)) {
      return false;
    }
    const actual =
      cond.unit === "MPH"
        ? sample.windSpeedKt * 1.15078
        : sample.windSpeedKt;
    return compareNumeric(actual, cond.operator, cond.value);
  }

  if (cond.metric === "GUST") {
    const gustKt = resolveEffectiveGustKt(sample);
    if (gustKt === null) return false;
    const actual = cond.unit === "MPH" ? gustKt * 1.15078 : gustKt;
    return compareNumeric(actual, cond.operator, cond.value);
  }

  if (sample.humidityPct === null || !Number.isFinite(sample.humidityPct)) {
    return false;
  }
  return compareNumeric(sample.humidityPct, cond.operator, cond.value);
}

export function evaluateWeatherAlertRuleOnSample(
  rule: Pick<PackWeatherAlertEntry, "matchMode" | "conditions">,
  sample: WeatherEvaluationSample
): boolean {
  if (rule.conditions.length === 0) return false;
  return rule.matchMode === "ALL"
    ? rule.conditions.every((c) => evaluateSingleWeatherCondition(c, sample))
    : rule.conditions.some((c) => evaluateSingleWeatherCondition(c, sample));
}

export function createWeatherAlertRuntimeTracker(
  initialStationRaw = ""
): WeatherAlertRuntimeTracker {
  return {
    stationIcao: toIcaoStation(initialStationRaw),
    entries: new Map<string, RuleDismissCooldownEntry>()
  };
}

export function resetWeatherAlertRuntimeTracker(
  tracker: WeatherAlertRuntimeTracker,
  nextStationRaw = ""
): void {
  tracker.stationIcao = toIcaoStation(nextStationRaw);
  tracker.entries.clear();
}

export function dismissWeatherAlertPhase(
  tracker: WeatherAlertRuntimeTracker,
  ruleId: string,
  phase: WeatherAlertPhase
): void {
  let rec = tracker.entries.get(ruleId);
  if (!rec) {
    rec = {
      dismissedActive: false,
      dismissedUpcoming: false,
      activeClearedAtMs: null,
      upcomingClearedAtMs: null
    };
    tracker.entries.set(ruleId, rec);
  }
  if (phase === "active") {
    rec.dismissedActive = true;
    rec.activeClearedAtMs = null;
  } else {
    rec.dismissedUpcoming = true;
    rec.upcomingClearedAtMs = null;
  }
}

function advancePhaseAntiFlap(
  rec: RuleDismissCooldownEntry,
  phase: WeatherAlertPhase,
  currentlyMatched: boolean,
  nowMs: number
): boolean {
  if (phase === "active") {
    if (
      rec.dismissedActive &&
      rec.activeClearedAtMs !== null &&
      nowMs - rec.activeClearedAtMs >= WEATHER_ALERT_COOLDOWN_MS
    ) {
      rec.dismissedActive = false;
      rec.activeClearedAtMs = null;
    }
    if (currentlyMatched) {
      rec.activeClearedAtMs = null;
      return rec.dismissedActive;
    }
    if (rec.dismissedActive && rec.activeClearedAtMs === null) {
      rec.activeClearedAtMs = nowMs;
    }
    return false;
  }

  if (
    rec.dismissedUpcoming &&
    rec.upcomingClearedAtMs !== null &&
    nowMs - rec.upcomingClearedAtMs >= WEATHER_ALERT_COOLDOWN_MS
  ) {
    rec.dismissedUpcoming = false;
    rec.upcomingClearedAtMs = null;
  }
  if (currentlyMatched) {
    rec.upcomingClearedAtMs = null;
    return rec.dismissedUpcoming;
  }
  if (rec.dismissedUpcoming && rec.upcomingClearedAtMs === null) {
    rec.upcomingClearedAtMs = nowMs;
  }
  return false;
}

function alertPriorityRank(item: EvaluatedWeatherAlert): number {
  if (item.phase === "active" && item.rule.alertType === "SAFETY") return 0;
  if (item.phase === "active" && item.rule.alertType === "OPS") return 1;
  if (item.phase === "upcoming" && item.rule.alertType === "SAFETY") return 2;
  return 3;
}

export function computeLeftRailBadgeFromAlerts(
  allAlerts: readonly EvaluatedWeatherAlert[]
): LeftRailWeatherBadgeState {
  if (allAlerts.some((a) => a.phase === "active" && a.rule.alertType === "SAFETY")) {
    return "active_safety";
  }
  if (allAlerts.some((a) => a.phase === "active" && a.rule.alertType === "OPS")) {
    return "active_ops";
  }
  if (allAlerts.some((a) => a.phase === "upcoming" && a.rule.alertType === "SAFETY")) {
    return "upcoming_safety";
  }
  if (allAlerts.some((a) => a.phase === "upcoming" && a.rule.alertType === "OPS")) {
    return "upcoming_ops";
  }
  return "none";
}

export function evaluateStationWeatherAlerts(params: {
  readonly rules: readonly CompanyWeatherAlertRule[];
  readonly snapshot: WeatherStationSnapshot | null;
  readonly stationRaw: string;
  readonly tracker: WeatherAlertRuntimeTracker;
  readonly nowMs?: number;
}): StationWeatherAlertEvaluation {
  const nowMs = params.nowMs ?? Date.now();
  const stationIcao = toIcaoStation(params.stationRaw);

  if (params.tracker.stationIcao !== stationIcao) {
    resetWeatherAlertRuntimeTracker(params.tracker, stationIcao);
  }

  const snap =
    params.snapshot && toIcaoStation(params.snapshot.station) === stationIcao
      ? params.snapshot
      : null;

  if (!stationIcao || params.rules.length === 0 || !snap) {
    return {
      stationIcao,
      hasWeatherSnapshot: Boolean(snap),
      isStale: Boolean(snap && nowMs - snap.fetchedAt > WEATHER_ALERT_STALE_MS),
      fetchedAt: snap?.fetchedAt ?? null,
      railBadge: "none",
      allAlerts: [],
      undismissedRootAlerts: [],
      hourlyMatches: []
    };
  }

  const tz = getStationTimezone(snap.station3 || stationIcao);
  const currentSample = sampleFromCurrentSnapshot(snap);
  const hourly = snap.hourly.slice(0, 12);

  const hourlyMatches: ForecastHourAlertMatch[] = hourly.map((h, hourIndex) => {
    const parsedMs = Date.parse(h.timeIso);
    const time24 = Number.isFinite(parsedMs)
      ? formatTime24(parsedMs, tz)
      : h.timeIso.slice(11, 16) || "--:--";
    const sample = sampleFromHourlyPoint(h);
    const matched = params.rules
      .filter((r) => evaluateWeatherAlertRuleOnSample(r, sample))
      .sort((a, b) => {
        if (a.alertType === b.alertType) return 0;
        return a.alertType === "SAFETY" ? -1 : 1;
      });
    const topSeverity: WeatherAlertType | null = matched.some(
      (r) => r.alertType === "SAFETY"
    )
      ? "SAFETY"
      : matched.length > 0
        ? "OPS"
        : null;
    return {
      hourIndex,
      hour: h,
      time24,
      sample,
      matchingRules: matched,
      matchingRuleIds: matched.map((r) => r.id),
      topSeverity
    };
  });

  const upcomingCandidates = hourlyMatches
    .slice(0, WEATHER_ALERT_UPCOMING_MAX_SLOTS)
    .filter((hm) => {
      const hourMs = Date.parse(hm.hour.timeIso);
      if (!Number.isFinite(hourMs) || !Number.isFinite(snap.fetchedAt)) {
        return true;
      }
      return (
        hourMs >= snap.fetchedAt - 3_600_000 &&
        hourMs - snap.fetchedAt <= WEATHER_ALERT_UPCOMING_WINDOW_MS
      );
    });

  const evaluated: { readonly order: number; readonly alert: EvaluatedWeatherAlert }[] = [];
  const validRuleIds = new Set<string>();

  params.rules.forEach((rule, order) => {
    validRuleIds.add(rule.id);
    let rec = params.tracker.entries.get(rule.id);
    if (!rec) {
      rec = {
        dismissedActive: false,
        dismissedUpcoming: false,
        activeClearedAtMs: null,
        upcomingClearedAtMs: null
      };
      params.tracker.entries.set(rule.id, rec);
    }

    const isActive = evaluateWeatherAlertRuleOnSample(rule, currentSample);
    const firstUpcoming = !isActive
      ? upcomingCandidates.find((hm) => hm.matchingRuleIds.includes(rule.id))
      : undefined;
    const isUpcoming = Boolean(firstUpcoming);

    const dismissedActive = advancePhaseAntiFlap(rec, "active", isActive, nowMs);
    const dismissedUpcoming = advancePhaseAntiFlap(
      rec,
      "upcoming",
      isUpcoming,
      nowMs
    );

    if (isActive) {
      evaluated.push({
        order,
        alert: {
          rule,
          phase: "active",
          dismissed: dismissedActive,
          upcomingHourIndex: null,
          upcomingTime24: null,
          bannerHeadline: rule.title,
          sample: currentSample
        }
      });
    } else if (firstUpcoming) {
      evaluated.push({
        order,
        alert: {
          rule,
          phase: "upcoming",
          dismissed: dismissedUpcoming,
          upcomingHourIndex: firstUpcoming.hourIndex,
          upcomingTime24: firstUpcoming.time24,
          bannerHeadline: `UPCOMING ${firstUpcoming.time24} — ${rule.title}`,
          sample: firstUpcoming.sample
        }
      });
    }
  });

  for (const existingKey of Array.from(params.tracker.entries.keys())) {
    if (!validRuleIds.has(existingKey)) {
      params.tracker.entries.delete(existingKey);
    }
  }

  evaluated.sort((a, b) => {
    const rankDiff = alertPriorityRank(a.alert) - alertPriorityRank(b.alert);
    return rankDiff !== 0 ? rankDiff : a.order - b.order;
  });

  const allAlerts = evaluated.map((e) => e.alert);
  return {
    stationIcao,
    hasWeatherSnapshot: true,
    isStale: nowMs - snap.fetchedAt > WEATHER_ALERT_STALE_MS,
    fetchedAt: snap.fetchedAt,
    railBadge: computeLeftRailBadgeFromAlerts(allAlerts),
    allAlerts,
    undismissedRootAlerts: allAlerts.filter((a) => !a.dismissed),
    hourlyMatches
  };
}

export function formatSampleReadingsForRule(
  rule: Pick<PackWeatherAlertEntry, "conditions">,
  sample: WeatherEvaluationSample,
  tempUnit: TempUnit,
  windUnit: WindUnit
): string {
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const cond of rule.conditions) {
    if (seen.has(cond.metric)) continue;
    seen.add(cond.metric);

    if (cond.metric === "TEMP") {
      parts.push(`TEMP ${formatTempValue(sample.tempC, tempUnit)}`);
    } else if (cond.metric === "DEW_POINT_SPREAD") {
      if (sample.tempC !== null && sample.dewPointC !== null) {
        const spreadC = sample.tempC - sample.dewPointC;
        const val = tempUnit === "F" ? (spreadC * 9) / 5 : spreadC;
        parts.push(`SPREAD (ΔT) ${val.toFixed(1)}°${tempUnit}`);
      } else {
        parts.push(`SPREAD (ΔT) --°${tempUnit}`);
      }
    } else if (cond.metric === "WIND") {
      parts.push(
        sample.windSpeedKt !== null
          ? `WIND ${convertKnotsToUnit(sample.windSpeedKt, windUnit)} ${windUnit}`
          : "WIND --"
      );
    } else if (cond.metric === "GUST") {
      const g = resolveEffectiveGustKt(sample);
      parts.push(
        g !== null
          ? `GUST ${convertKnotsToUnit(g, windUnit)} ${windUnit}`
          : "GUST NONE"
      );
    } else if (cond.metric === "HUMIDITY") {
      parts.push(
        sample.humidityPct !== null
          ? `HUMIDITY ${Math.round(sample.humidityPct)}%`
          : "HUMIDITY --%"
      );
    } else {
      const label =
        sample.conditionCodes.length > 0
          ? sample.conditionCodes.join(", ")
          : sample.shortForecast || "CLEAR / NOMINAL";
      parts.push(`CONDITION ${label}`);
    }
  }

  return parts.join(" • ");
}
