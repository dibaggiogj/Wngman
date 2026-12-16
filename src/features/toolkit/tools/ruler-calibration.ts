import { onAppEvent } from "@shared/lib/events";

/**
 * ISO/IEC 7810 ID-1 card physical dimensions (airport SIDA badge, FAA A&P cert, bank card):
 * 85.60 mm × 53.98 mm (3.370" × 2.125").
 */
export const ISO_ID1_LONG_MM = 85.6;
export const ISO_ID1_SHORT_MM = 53.98;
export const ISO_ID1_LONG_IN = 3.37;

export const DEFAULT_CSS_PX_PER_MM = 96 / 25.4;
export const MIN_CSS_PX_PER_MM = 2.0;
export const MAX_CSS_PX_PER_MM = 10.0;

/**
 * Strictly device-local Web Storage key (never serialized into Workspace .json
 * or unified downlock-backup.zip archives; wiped cleanly on CLEAR LOCAL STORAGE).
 */
export const RULER_CAL_STORAGE_KEY = "downlock_ruler_cal_v1" as const;

export interface DisplayMetricsSnapshot {
  readonly dpr: number;
  readonly screenW: number;
  readonly screenH: number;
}

export interface RulerCalibrationRecord extends DisplayMetricsSnapshot {
  readonly pxPerMm: number;
  readonly calibratedAt: number;
}

let memoryFallbackCalibration: RulerCalibrationRecord | null = null;

export function clampPxPerMm(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_CSS_PX_PER_MM;
  return Math.min(MAX_CSS_PX_PER_MM, Math.max(MIN_CSS_PX_PER_MM, raw));
}

export function computePxPerMmFromCardCssPx(cardLongCssPx: number): number {
  if (!Number.isFinite(cardLongCssPx) || cardLongCssPx <= 0) {
    return DEFAULT_CSS_PX_PER_MM;
  }
  return clampPxPerMm(cardLongCssPx / ISO_ID1_LONG_MM);
}

export function computeCardCssPxFromPxPerMm(pxPerMm: number): number {
  return clampPxPerMm(pxPerMm) * ISO_ID1_LONG_MM;
}

const posNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

export function readCurrentDisplayMetrics(): DisplayMetricsSnapshot {
  const w = typeof window !== "undefined" ? window : undefined;
  const dpr = posNum(w?.devicePixelRatio) ? Number(w.devicePixelRatio.toFixed(4)) : 1;
  const screenW = posNum(w?.screen?.width) ? Math.round(w.screen.width) : 1024;
  const screenH = posNum(w?.screen?.height) ? Math.round(w.screen.height) : 768;
  return { dpr, screenW, screenH };
}

export function hasDisplayMetricsDrifted(
  cal: RulerCalibrationRecord,
  current: DisplayMetricsSnapshot = readCurrentDisplayMetrics()
): boolean {
  return (
    Math.abs(current.dpr - cal.dpr) > 0.01 ||
    Math.min(cal.screenW, cal.screenH) !== Math.min(current.screenW, current.screenH) ||
    Math.max(cal.screenW, cal.screenH) !== Math.max(current.screenW, current.screenH)
  );
}

function sanitizeCalibrationRecord(raw: unknown): RulerCalibrationRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Partial<RulerCalibrationRecord>;
  if (
    !posNum(o.pxPerMm) || o.pxPerMm < MIN_CSS_PX_PER_MM || o.pxPerMm > MAX_CSS_PX_PER_MM ||
    !posNum(o.dpr) || !posNum(o.screenW) || !posNum(o.screenH)
  ) {
    return null;
  }
  return {
    pxPerMm: clampPxPerMm(o.pxPerMm),
    dpr: Number(o.dpr.toFixed(4)),
    screenW: Math.round(o.screenW),
    screenH: Math.round(o.screenH),
    calibratedAt: posNum(o.calibratedAt) ? Math.floor(o.calibratedAt) : 0
  };
}

export function readRulerCalibration(): RulerCalibrationRecord | null {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(RULER_CAL_STORAGE_KEY);
      if (raw === null) {
        memoryFallbackCalibration = null;
        return null;
      }
      const parsed = sanitizeCalibrationRecord(JSON.parse(raw));
      memoryFallbackCalibration = parsed;
      return parsed;
    }
  } catch {
    // Restricted storage mode: fall back to session-only memory copy
  }
  return memoryFallbackCalibration;
}

export function saveRulerCalibration(
  pxPerMm: number,
  metrics: DisplayMetricsSnapshot = readCurrentDisplayMetrics(),
  nowMs = Date.now()
): RulerCalibrationRecord {
  const record: RulerCalibrationRecord = {
    pxPerMm: Number(clampPxPerMm(pxPerMm).toFixed(6)),
    dpr: Number(metrics.dpr.toFixed(4)),
    screenW: Math.round(metrics.screenW),
    screenH: Math.round(metrics.screenH),
    calibratedAt: Math.floor(nowMs)
  };
  memoryFallbackCalibration = record;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(RULER_CAL_STORAGE_KEY, JSON.stringify(record));
    }
  } catch {
    // Restricted storage mode: keep in-memory calibration for active session
  }
  return record;
}

export function clearRulerCalibration(): void {
  memoryFallbackCalibration = null;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(RULER_CAL_STORAGE_KEY);
    }
  } catch {
    // Ignore Web Storage access errors
  }
}

onAppEvent("storage_reset_pre_teardown", clearRulerCalibration);
