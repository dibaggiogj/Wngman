import { z } from "zod";
import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  WEATHER_CONDITION_VALUES,
  type WeatherConditionCode
} from "@entities/weather/store";
import {
  makeId,
  normalizeSmartInputText,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId
} from "@shared/lib/format";

export { WEATHER_CONDITION_VALUES, type WeatherConditionCode };

export const WEATHER_ALERTS_FILENAME = "weather-alerts.json" as const;
export const WEATHER_ALERTS_FILE_SCHEMA = "downlock_weather_alerts_v1" as const;
export const COMPANY_WEATHER_ALERTS_IDB_KEY =
  "company_weather_alerts_v1" as const;

export const MAX_WEATHER_ALERTS = 100;
export const MAX_WEATHER_ALERT_TITLE_LEN = 80;
export const MAX_WEATHER_ALERT_INSTRUCTIONS_LEN = 2_000;
export const MAX_WEATHER_ALERT_MANUAL_REF_LEN = 120;

export const WEATHER_ALERT_TYPES = ["OPS", "SAFETY"] as const;
export type WeatherAlertType = (typeof WEATHER_ALERT_TYPES)[number];

export const WEATHER_ALERT_MATCH_MODES = ["ALL", "ANY"] as const;
export type WeatherAlertMatchMode = (typeof WEATHER_ALERT_MATCH_MODES)[number];

export const WEATHER_ALERT_METRICS = [
  "TEMP",
  "DEW_POINT_SPREAD",
  "WIND",
  "GUST",
  "HUMIDITY",
  "WEATHER_CONDITION"
] as const;
export type WeatherAlertMetric = (typeof WEATHER_ALERT_METRICS)[number];

export const WEATHER_ALERT_NUMERIC_OPERATORS = ["<", "<=", ">", ">="] as const;
export type WeatherAlertNumericOperator =
  (typeof WEATHER_ALERT_NUMERIC_OPERATORS)[number];

export const WEATHER_ALERT_OPERATORS = ["<", "<=", ">", ">=", "IS"] as const;
export type WeatherAlertOperator = (typeof WEATHER_ALERT_OPERATORS)[number];

export const WEATHER_ALERT_TEMP_UNITS = ["F", "C"] as const;
export type WeatherAlertTempUnit = (typeof WEATHER_ALERT_TEMP_UNITS)[number];

export const WEATHER_ALERT_WIND_UNITS = ["MPH", "KTS"] as const;
export type WeatherAlertWindUnit = (typeof WEATHER_ALERT_WIND_UNITS)[number];

export type WeatherAlertCondition =
  | {
      readonly metric: "TEMP" | "DEW_POINT_SPREAD";
      readonly operator: WeatherAlertNumericOperator;
      readonly value: number;
      readonly unit: WeatherAlertTempUnit;
    }
  | {
      readonly metric: "WIND" | "GUST";
      readonly operator: WeatherAlertNumericOperator;
      readonly value: number;
      readonly unit: WeatherAlertWindUnit;
    }
  | {
      readonly metric: "HUMIDITY";
      readonly operator: WeatherAlertNumericOperator;
      readonly value: number;
    }
  | {
      readonly metric: "WEATHER_CONDITION";
      readonly operator: "IS";
      readonly value: WeatherConditionCode;
    };

export interface PackWeatherAlertEntry {
  readonly id?: string;
  readonly packId?: string;
  readonly packItemId: string;
  readonly packBaselineFingerprint?: string;
  readonly alertType: WeatherAlertType;
  readonly title: string;
  readonly matchMode: WeatherAlertMatchMode;
  readonly conditions: readonly WeatherAlertCondition[];
  readonly instructions: string;
  readonly manualRef?: string;
}

export interface CompanyWeatherAlertRule {
  readonly id: string;
  readonly packId: string;
  readonly packItemId: string;
  readonly packBaselineFingerprint: string;
  readonly alertType: WeatherAlertType;
  readonly title: string;
  readonly matchMode: WeatherAlertMatchMode;
  readonly conditions: readonly WeatherAlertCondition[];
  readonly instructions: string;
  readonly manualRef?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StoredCompanyWeatherAlertsRecord {
  readonly key: typeof COMPANY_WEATHER_ALERTS_IDB_KEY;
  readonly items: readonly CompanyWeatherAlertRule[];
  readonly updatedAt: number;
}

function stripControlCharacters(text: string, allowNewline: boolean): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (allowNewline && code === 0x0a) {
      out += "\n";
    } else if (code >= 0x20 && code !== 0x7f) {
      out += text[i];
    } else if (!allowNewline) {
      out += " ";
    }
  }
  return out;
}

export function sanitizeWeatherAlertInstructions(
  raw: unknown,
  maxLen = MAX_WEATHER_ALERT_INSTRUCTIONS_LEN
): string {
  if (typeof raw !== "string") return "";
  return stripControlCharacters(raw.replace(/\r\n?/g, "\n"), true)
    .trim()
    .slice(0, maxLen);
}

export function sanitizeWeatherAlertManualRef(
  raw: unknown,
  maxLen = MAX_WEATHER_ALERT_MANUAL_REF_LEN
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = stripControlCharacters(normalizeSmartInputText(raw), false)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
  return clean || undefined;
}

const PackItemIdFieldSchema = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[A-Za-z0-9][A-Za-z0-9.:/_-]*$/);

const RawConditionObjectSchema = z.object({
  metric: z.enum(WEATHER_ALERT_METRICS),
  operator: z.enum(WEATHER_ALERT_OPERATORS),
  value: z.union([z.number(), z.string()]).optional(),
  weatherCondition: z.string().optional(),
  unit: z.string().trim().toUpperCase().optional()
});

export const WeatherAlertConditionSchema: z.ZodType<WeatherAlertCondition> =
  RawConditionObjectSchema.superRefine((raw, ctx) => {
    if (raw.metric === "WEATHER_CONDITION") {
      if (raw.operator !== "IS") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "WEATHER_CONDITION REQUIRES OPERATOR IS"
        });
      }
      const condVal = String(raw.value ?? raw.weatherCondition ?? "")
        .trim()
        .toUpperCase();
      if (!(WEATHER_CONDITION_VALUES as readonly string[]).includes(condVal)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "INVALID WEATHER CONDITION SELECTION"
        });
      }
      return;
    }

    if (raw.operator === "IS") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${raw.metric} REQUIRES A NUMERIC COMPARISON OPERATOR`
      });
    }
    const numVal =
      typeof raw.value === "number"
        ? raw.value
        : typeof raw.value === "string" && raw.value.trim() !== ""
          ? Number(normalizeSmartInputText(raw.value.trim()))
          : Number.NaN;
    if (!Number.isFinite(numVal)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${raw.metric} REQUIRES A NUMERIC THRESHOLD VALUE`
      });
      return;
    }

    if (raw.metric === "TEMP" || raw.metric === "DEW_POINT_SPREAD") {
      if (raw.unit !== "F" && raw.unit !== "C") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${raw.metric} REQUIRES UNIT F OR C`
        });
      }
      if (raw.metric === "DEW_POINT_SPREAD" && numVal < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "DEW POINT SPREAD CANNOT BE NEGATIVE"
        });
      } else if (numVal < -150 || numVal > 250) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${raw.metric} VALUE OUT OF RANGE`
        });
      }
    } else if (raw.metric === "WIND" || raw.metric === "GUST") {
      if (raw.unit !== "MPH" && raw.unit !== "KTS" && raw.unit !== "KT") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${raw.metric} REQUIRES UNIT MPH OR KTS`
        });
      }
      if (numVal < 0 || numVal > 300) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${raw.metric} VALUE MUST BE BETWEEN 0 AND 300`
        });
      }
    } else if (raw.metric === "HUMIDITY" && (numVal < 0 || numVal > 100)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "HUMIDITY VALUE MUST BE BETWEEN 0 AND 100"
      });
    }
  }).transform((raw): WeatherAlertCondition => {
    if (raw.metric === "WEATHER_CONDITION") {
      const condVal = String(raw.value ?? raw.weatherCondition ?? "")
        .trim()
        .toUpperCase() as WeatherConditionCode;
      return { metric: "WEATHER_CONDITION", operator: "IS", value: condVal };
    }
    const op = raw.operator as WeatherAlertNumericOperator;
    const rawNum =
      typeof raw.value === "number"
        ? raw.value
        : Number(normalizeSmartInputText(String(raw.value ?? "").trim()));
    const cleanNum = Number(rawNum.toFixed(2));

    if (raw.metric === "TEMP" || raw.metric === "DEW_POINT_SPREAD") {
      return {
        metric: raw.metric,
        operator: op,
        value: cleanNum,
        unit: raw.unit === "C" ? "C" : "F"
      };
    }
    if (raw.metric === "WIND" || raw.metric === "GUST") {
      return {
        metric: raw.metric,
        operator: op,
        value: cleanNum,
        unit: raw.unit === "MPH" ? "MPH" : "KTS"
      };
    }
    return { metric: "HUMIDITY", operator: op, value: cleanNum };
  });

export function computeCanonicalWeatherAlertFingerprint(rule: {
  readonly alertType: WeatherAlertType;
  readonly title: string;
  readonly matchMode: WeatherAlertMatchMode;
  readonly conditions: readonly WeatherAlertCondition[];
  readonly instructions: string;
  readonly manualRef?: string;
}): string {
  return JSON.stringify({
    alertType: rule.alertType,
    title: rule.title,
    matchMode: rule.matchMode,
    conditions: rule.conditions,
    instructions: rule.instructions,
    manualRef: rule.manualRef ?? ""
  });
}

export const PackWeatherAlertEntrySchema: z.ZodType<PackWeatherAlertEntry> = z
  .object({
    id: z.string().trim().min(1).max(96).optional(),
    packId: z.string().trim().min(1).max(64).optional(),
    packItemId: PackItemIdFieldSchema,
    packBaselineFingerprint: z.string().max(16_384).optional(),
    alertType: z.enum(WEATHER_ALERT_TYPES),
    title: z.string().trim().min(1).max(MAX_WEATHER_ALERT_TITLE_LEN),
    matchMode: z.enum(WEATHER_ALERT_MATCH_MODES),
    conditions: z.array(WeatherAlertConditionSchema).min(1).max(3),
    instructions: z.string().min(1).max(4_000),
    manualRef: z.string().max(240).optional()
  })
  .superRefine((entry, ctx) => {
    if (!sanitizeUpperTitleField(entry.title, MAX_WEATHER_ALERT_TITLE_LEN)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "WEATHER ALERT BANNER TITLE IS REQUIRED"
      });
    }
    if (!sanitizeWeatherAlertInstructions(entry.instructions)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `WEATHER ALERT "${entry.title}" REQUIRES INSTRUCTIONS`
      });
    }
  })
  .transform((entry): PackWeatherAlertEntry => {
    const title = sanitizeUpperTitleField(
      entry.title,
      MAX_WEATHER_ALERT_TITLE_LEN
    );
    const instructions = sanitizeWeatherAlertInstructions(entry.instructions);
    const manualRef = sanitizeWeatherAlertManualRef(entry.manualRef);
    const packId = sanitizeOptionalPackId(entry.packId);
    const baseCore = {
      alertType: entry.alertType,
      title,
      matchMode: entry.matchMode,
      conditions: entry.conditions,
      instructions,
      ...(manualRef ? { manualRef } : {})
    };
    return {
      id: entry.id?.trim() || entry.packItemId,
      ...(packId ? { packId } : {}),
      packItemId: entry.packItemId,
      packBaselineFingerprint: computeCanonicalWeatherAlertFingerprint(baseCore),
      ...baseCore
    };
  });

export const WeatherAlertsFileEnvelopeSchema = z
  .object({
    schema: z.literal(WEATHER_ALERTS_FILE_SCHEMA).optional(),
    entries: z.array(PackWeatherAlertEntrySchema).max(MAX_WEATHER_ALERTS).default([])
  })
  .strict();

export function toCompanyWeatherAlertRule(
  entry: PackWeatherAlertEntry,
  packIdRaw: string,
  existingId?: string,
  createdAt = Date.now(),
  updatedAt = createdAt
): CompanyWeatherAlertRule {
  const packId = sanitizeOptionalPackId(packIdRaw) ?? "company-pack";
  const packItemId =
    sanitizeOptionalPackItemId(entry.packItemId) ?? makeId("wxalrt");
  const fp = computeCanonicalWeatherAlertFingerprint(entry);
  return {
    id: existingId || entry.id || makeId("wxa"),
    packId,
    packItemId,
    packBaselineFingerprint: fp,
    alertType: entry.alertType,
    title: entry.title,
    matchMode: entry.matchMode,
    conditions: [...entry.conditions],
    instructions: entry.instructions,
    ...(entry.manualRef ? { manualRef: entry.manualRef } : {}),
    createdAt,
    updatedAt
  };
}

function formatOperatorGlyph(op: WeatherAlertOperator): string {
  if (op === "<=") return "≤";
  if (op === ">=") return "≥";
  return op;
}

export function formatWeatherAlertMetricLabel(metric: WeatherAlertMetric): string {
  if (metric === "DEW_POINT_SPREAD") return "DEW POINT SPREAD";
  if (metric === "WEATHER_CONDITION") return "WEATHER CONDITION";
  return metric;
}

export function formatWeatherAlertConditionText(
  cond: WeatherAlertCondition
): string {
  if (cond.metric === "WEATHER_CONDITION") {
    return `WEATHER CONDITION IS ${cond.value}`;
  }
  const op = formatOperatorGlyph(cond.operator);
  if (cond.metric === "TEMP") {
    return `TEMP ${op} ${cond.value}°${cond.unit}`;
  }
  if (cond.metric === "DEW_POINT_SPREAD") {
    return `DEW POINT SPREAD (ΔT) ${op} ${cond.value}°${cond.unit}`;
  }
  if (cond.metric === "HUMIDITY") {
    return `HUMIDITY ${op} ${cond.value}%`;
  }
  return `${cond.metric} ${op} ${cond.value} ${cond.unit}`;
}

export function formatWeatherAlertTriggerSummary(rule: {
  readonly matchMode: WeatherAlertMatchMode;
  readonly conditions: readonly WeatherAlertCondition[];
}): string {
  const joiner = rule.matchMode === "ALL" ? " AND " : " OR ";
  return rule.conditions.map(formatWeatherAlertConditionText).join(joiner);
}
