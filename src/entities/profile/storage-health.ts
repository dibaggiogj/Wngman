import {
  getProfile,
  isProfileUnlocked,
  type ProfilePreferences
} from "@entities/profile/store";
import { IDB_STORES } from "@shared/config/constants";
import {
  registerStorageDiagnosticsProvider,
  type StorageDiagnosticsSnapshot
} from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import {
  detectBrowserFamily,
  detectDevicePlatform,
  getStationTimezone,
  type DetectedBrowserFamily,
  type DevicePlatformInfo
} from "@shared/lib/format";
import { idbGet, idbPut } from "@shared/storage/idb";

export const STORAGE_HEALTH_PREFS_KEY = "storage_health_v1" as const;
export const PRIVATE_MODE_QUOTA_THRESHOLD_BYTES = 128 * 1024 * 1024;
export const QUOTA_NEARLY_FULL_RATIO = 0.8;
const BACKUP_NUDGE_INTERVAL_MS = 30 * 86_400_000;
const GRAVEYARD_SHIFT_MIN_SILENCE_MS = 12 * 3_600_000;

export interface StorageHealthRecord {
  readonly key: typeof STORAGE_HEALTH_PREFS_KEY;
  readonly storagePersisted: boolean;
  readonly unsavedChanges: number;
  readonly lastBackupAt: number;
  readonly backupStripDismissedUntil: number;
  readonly softGateBypassed: boolean;
  readonly updatedAt: number;
}

export type StorageHealthTone = "neutral" | "amber" | "red";

export interface StorageEnvironmentSnapshot {
  readonly platform: DevicePlatformInfo;
  readonly browser: DetectedBrowserFamily;
  readonly usageBytes: number | null;
  readonly quotaBytes: number | null;
  readonly usedMb: string;
  readonly quotaRatio: number | null;
  readonly isLikelyPrivateMode: boolean;
  readonly isNearlyFull: boolean;
}

export interface StorageHealthIndicator {
  readonly tone: StorageHealthTone;
  readonly label: string;
  readonly detail: string;
  readonly env: StorageEnvironmentSnapshot;
  readonly record: StorageHealthRecord;
}

function createDefaultStorageHealthRecord(): StorageHealthRecord {
  return {
    key: STORAGE_HEALTH_PREFS_KEY,
    storagePersisted: false,
    unsavedChanges: 0,
    lastBackupAt: 0,
    backupStripDismissedUntil: 0,
    softGateBypassed: false,
    updatedAt: 0
  };
}

let cachedRecord: StorageHealthRecord = createDefaultStorageHealthRecord();
let cachedEnv: StorageEnvironmentSnapshot | null = null;
let listenersBound = false;
let trackingSuspendedCount = 0;
let persistRetriedAfterSave = false;
let lastDurableProfileSig = "";

function computeDurableProfileSignature(prof: ProfilePreferences): string {
  return JSON.stringify({
    lastName: prof.lastName,
    firstInitial: prof.firstInitial,
    station: prof.station,
    myFleets: prof.myFleets,
    carrierFilter: prof.carrierFilter,
    certifications: prof.certifications,
    runTaxiExp: prof.runTaxiExp,
    hasRunTaxiFront: prof.hasRunTaxiFront,
    hasRunTaxiBack: prof.hasRunTaxiBack,
    photoStampEnabled: prof.photoStampEnabled,
    theme: prof.theme,
    railIconsOnly: prof.railIconsOnly,
    uiScale: prof.uiScale,
    tempUnit: prof.tempUnit,
    windUnit: prof.windUnit,
    lockedCards: prof.lockedCards
  });
}

function sanitizeStorageHealthRecord(raw: unknown): StorageHealthRecord {
  const rec = (raw ?? {}) as Partial<StorageHealthRecord>;
  return {
    key: STORAGE_HEALTH_PREFS_KEY,
    storagePersisted: Boolean(rec.storagePersisted),
    unsavedChanges:
      typeof rec.unsavedChanges === "number" &&
      Number.isFinite(rec.unsavedChanges) &&
      rec.unsavedChanges > 0
        ? Math.floor(rec.unsavedChanges)
        : 0,
    lastBackupAt:
      typeof rec.lastBackupAt === "number" &&
      Number.isFinite(rec.lastBackupAt) &&
      rec.lastBackupAt > 0
        ? Math.floor(rec.lastBackupAt)
        : 0,
    backupStripDismissedUntil:
      typeof rec.backupStripDismissedUntil === "number" &&
      Number.isFinite(rec.backupStripDismissedUntil) &&
      rec.backupStripDismissedUntil > 0
        ? Math.floor(rec.backupStripDismissedUntil)
        : 0,
    softGateBypassed: Boolean(rec.softGateBypassed),
    updatedAt:
      typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
        ? Math.floor(rec.updatedAt)
        : 0
  };
}

async function persistRecord(next: StorageHealthRecord): Promise<void> {
  cachedRecord = next;
  try {
    await idbPut(IDB_STORES.PROFILE_PREFS, next);
  } catch {
    // Keep in-memory state intact even if storage quota is temporarily exhausted
  }
  emitAppEvent("storage_health_changed", {
    storagePersisted: next.storagePersisted,
    unsavedChanges: next.unsavedChanges,
    lastBackupAt: next.lastBackupAt
  });
}

export function isLikelyPrivateModeQuota(quotaBytes: unknown): boolean {
  return (
    typeof quotaBytes === "number" &&
    Number.isFinite(quotaBytes) &&
    quotaBytes > 0 &&
    quotaBytes < PRIVATE_MODE_QUOTA_THRESHOLD_BYTES
  );
}

export async function probeStorageEnvironment(): Promise<StorageEnvironmentSnapshot> {
  const platform = detectDevicePlatform();
  const browser = detectBrowserFamily();

  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;

  if (
    typeof navigator !== "undefined" &&
    navigator.storage &&
    typeof navigator.storage.estimate === "function"
  ) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === "number" && Number.isFinite(est.usage) && est.usage >= 0) {
        usageBytes = est.usage;
      }
      if (typeof est.quota === "number" && Number.isFinite(est.quota) && est.quota >= 0) {
        quotaBytes = est.quota;
      }
    } catch {
      // Ignore browser storage estimate failures
    }
  }

  const usedMb =
    usageBytes !== null ? (usageBytes / (1024 * 1024)).toFixed(1) : "UNKNOWN";
  const quotaRatio =
    usageBytes !== null && quotaBytes !== null && quotaBytes > 0
      ? Math.min(1, Math.max(0, usageBytes / quotaBytes))
      : null;
  const isLikelyPrivateMode = isLikelyPrivateModeQuota(quotaBytes);
  const isNearlyFull =
    !isLikelyPrivateMode &&
    quotaBytes !== null &&
    quotaBytes >= PRIVATE_MODE_QUOTA_THRESHOLD_BYTES &&
    quotaRatio !== null &&
    quotaRatio > QUOTA_NEARLY_FULL_RATIO;

  const snap: StorageEnvironmentSnapshot = {
    platform,
    browser,
    usageBytes,
    quotaBytes,
    usedMb,
    quotaRatio,
    isLikelyPrivateMode,
    isNearlyFull
  };
  cachedEnv = snap;
  return snap;
}

export function getCachedStorageEnvironment(): StorageEnvironmentSnapshot {
  if (cachedEnv) return cachedEnv;
  return {
    platform: detectDevicePlatform(),
    browser: detectBrowserFamily(),
    usageBytes: null,
    quotaBytes: null,
    usedMb: "UNKNOWN",
    quotaRatio: null,
    isLikelyPrivateMode: false,
    isNearlyFull: false
  };
}

export async function requestSilentPersistentStorage(): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.persist !== "function"
  ) {
    return cachedRecord.storagePersisted;
  }

  try {
    let granted = false;
    if (typeof navigator.storage.persisted === "function") {
      granted = Boolean(await navigator.storage.persisted());
    }
    if (!granted) {
      granted = Boolean(await navigator.storage.persist());
    }
    if (granted !== cachedRecord.storagePersisted) {
      await persistRecord({
        ...cachedRecord,
        storagePersisted: granted,
        updatedAt: Date.now()
      });
    }
    return granted;
  } catch {
    return cachedRecord.storagePersisted;
  }
}

function maybeRetryPersistAfterDurableActivity(): void {
  if (cachedRecord.storagePersisted || persistRetriedAfterSave) return;
  persistRetriedAfterSave = true;
  void requestSilentPersistentStorage();
}

export function getStorageHealthRecord(): StorageHealthRecord {
  return cachedRecord;
}

export async function markDurableUnsavedChange(delta = 1): Promise<void> {
  if (trackingSuspendedCount > 0) return;
  const inc = Math.max(1, Math.floor(delta));
  maybeRetryPersistAfterDurableActivity();
  await persistRecord({
    ...cachedRecord,
    unsavedChanges: cachedRecord.unsavedChanges + inc,
    updatedAt: Date.now()
  });
}

export async function runWithUnsavedTrackingSuspended<T>(
  fn: () => Promise<T>
): Promise<T> {
  trackingSuspendedCount += 1;
  try {
    return await fn();
  } finally {
    trackingSuspendedCount = Math.max(0, trackingSuspendedCount - 1);
    if (trackingSuspendedCount === 0) {
      lastDurableProfileSig = computeDurableProfileSignature(getProfile());
    }
  }
}

export async function recordCompletedFullBackup(
  nowMs = Date.now()
): Promise<void> {
  lastDurableProfileSig = computeDurableProfileSignature(getProfile());
  await persistRecord({
    ...cachedRecord,
    unsavedChanges: 0,
    lastBackupAt: Math.max(1, Math.floor(nowMs)),
    backupStripDismissedUntil: 0,
    updatedAt: Math.floor(nowMs)
  });
}

export function computeEndOfLocalStationDayMs(
  stationRaw: string,
  nowMs = Date.now()
): number {
  const tz = getStationTimezone(stationRaw);
  if (tz) {
    try {
      const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
      const parts = fmt.formatToParts(new Date(nowMs));
      const getNum = (type: string): number =>
        Number(parts.find((p) => p.type === type)?.value ?? "0");
      const hh = getNum("hour") % 24;
      const mm = getNum("minute");
      const ss = getNum("second");
      const elapsedTodayMs = (hh * 3600 + mm * 60 + ss) * 1000;
      const remainingMs = Math.max(1_000, 86_400_000 - elapsedTodayMs);
      return nowMs + remainingMs;
    } catch {
      // Fall back to device local midnight below
    }
  }

  const endLocal = new Date(nowMs);
  endLocal.setHours(24, 0, 0, 0);
  return endLocal.getTime();
}

export function computeGraveyardShiftSilenceUntil(
  stationRaw: string,
  nowMs = Date.now()
): number {
  const endOfStationDay = computeEndOfLocalStationDayMs(stationRaw, nowMs);
  return Math.max(endOfStationDay, nowMs + GRAVEYARD_SHIFT_MIN_SILENCE_MS);
}

export async function dismissBackupStripForShift(
  nowMs = Date.now()
): Promise<number> {
  const untilMs = computeGraveyardShiftSilenceUntil(getProfile().station, nowMs);
  await persistRecord({
    ...cachedRecord,
    backupStripDismissedUntil: untilMs,
    updatedAt: Math.floor(nowMs)
  });
  return untilMs;
}

export function isSoftGateBypassed(): boolean {
  return cachedRecord.softGateBypassed;
}

export async function setSoftGateBypassed(bypassed = true): Promise<void> {
  await persistRecord({
    ...cachedRecord,
    softGateBypassed: bypassed,
    updatedAt: Date.now()
  });
}

export function shouldShowInstallSoftGate(
  env: StorageEnvironmentSnapshot = getCachedStorageEnvironment()
): boolean {
  const { platform } = env;
  const isMobileOrTablet =
    platform.isIos || platform.isIpad || platform.isAndroid;
  if (!isMobileOrTablet || platform.isStandalone) return false;
  if (isProfileUnlocked()) return false;
  return !cachedRecord.softGateBypassed;
}

export function shouldShowRiskBasedBackupStrip(
  nowMs = Date.now(),
  env: StorageEnvironmentSnapshot = getCachedStorageEnvironment()
): boolean {
  if (!isProfileUnlocked()) return false;
  if (cachedRecord.unsavedChanges <= 0) return false;
  if (cachedRecord.backupStripDismissedUntil > nowMs) return false;

  const isHighRiskAppleTab =
    (env.platform.isIos || env.platform.isIpad) && !env.platform.isStandalone;
  if (isHighRiskAppleTab || env.isLikelyPrivateMode) {
    return true;
  }

  if (cachedRecord.lastBackupAt <= 0) {
    return true;
  }
  return nowMs - cachedRecord.lastBackupAt >= BACKUP_NUDGE_INTERVAL_MS;
}

export function formatLastBackupDaysAgo(
  lastBackupAt: number,
  nowMs = Date.now()
): string {
  if (!Number.isFinite(lastBackupAt) || lastBackupAt <= 0) return "NEVER";
  const days = Math.max(0, Math.floor((nowMs - lastBackupAt) / 86_400_000));
  return String(days);
}

export function computeStorageHealthIndicator(
  env: StorageEnvironmentSnapshot = getCachedStorageEnvironment(),
  record: StorageHealthRecord = cachedRecord
): StorageHealthIndicator {
  if (env.isLikelyPrivateMode) {
    return {
      tone: "red",
      label: "TEMPORARY / PRIVATE MODE",
      detail: "STORAGE WIPES WHEN TAB CLOSES — EXPORT BACKUP BEFORE EXITING",
      env,
      record
    };
  }

  if (env.isNearlyFull) {
    const pct =
      env.quotaRatio !== null ? `${(env.quotaRatio * 100).toFixed(0)}%` : ">80%";
    return {
      tone: "amber",
      label: "STORAGE NEARLY FULL",
      detail: `${env.usedMb} MB USED (${pct}) — EXPORT BACKUP OR CLEAR OLD MEDIA`,
      env,
      record
    };
  }

  if ((env.platform.isIos || env.platform.isIpad) && !env.platform.isStandalone) {
    return {
      tone: "amber",
      label: "SAFARI TAB — 7-DAY IDLE LIMIT",
      detail: "INSTALL HOME SCREEN APP OR SAVE BACKUP (.ZIP) AFTER CHANGES",
      env,
      record
    };
  }

  if (env.platform.isStandalone) {
    return {
      tone: "neutral",
      label: "PROTECTED — INSTALLED APP",
      detail:
        env.usedMb !== "UNKNOWN"
          ? `${env.usedMb} MB ON THIS DEVICE`
          : "STORED ON THIS DEVICE",
      env,
      record
    };
  }

  return {
    tone: "neutral",
    label: record.storagePersisted
      ? "PROTECTED — PERSISTENT STORAGE"
      : "LOCAL BROWSER STORAGE",
    detail:
      env.usedMb !== "UNKNOWN"
        ? `${env.usedMb} MB ON THIS DEVICE`
        : "STORED ON THIS DEVICE",
    env,
    record
  };
}

function bindStorageHealthListenersOnce(): void {
  if (listenersBound) return;
  listenersBound = true;

  onAppEvent("profile_changed", ({ unlocked }) => {
    const nextSig = computeDurableProfileSignature(getProfile());
    const changed = nextSig !== lastDurableProfileSig;
    lastDurableProfileSig = nextSig;

    if (unlocked && !cachedRecord.storagePersisted) {
      maybeRetryPersistAfterDurableActivity();
    }
    if (changed && trackingSuspendedCount === 0) {
      void markDurableUnsavedChange(1);
    }
  });

  onAppEvent("library_changed", () => {
    if (trackingSuspendedCount === 0) {
      void markDurableUnsavedChange(1);
    }
  });
}

async function buildLiveStorageDiagnostics(): Promise<StorageDiagnosticsSnapshot> {
  const env = await probeStorageEnvironment();
  return {
    storagePersisted: cachedRecord.storagePersisted,
    displayMode: env.platform.isStandalone ? "STANDALONE" : "BROWSER_TAB",
    usedMb: env.usedMb,
    lastBackupDaysAgo: formatLastBackupDaysAgo(cachedRecord.lastBackupAt)
  };
}

export async function initStorageHealthStore(): Promise<StorageHealthRecord> {
  persistRetriedAfterSave = false;
  lastDurableProfileSig = computeDurableProfileSignature(getProfile());
  bindStorageHealthListenersOnce();
  registerStorageDiagnosticsProvider(buildLiveStorageDiagnostics);

  const stored = await idbGet<StorageHealthRecord>(
    IDB_STORES.PROFILE_PREFS,
    STORAGE_HEALTH_PREFS_KEY
  );
  cachedRecord = stored
    ? sanitizeStorageHealthRecord(stored)
    : createDefaultStorageHealthRecord();

  await probeStorageEnvironment();
  void requestSilentPersistentStorage();

  emitAppEvent("storage_health_changed", {
    storagePersisted: cachedRecord.storagePersisted,
    unsavedChanges: cachedRecord.unsavedChanges,
    lastBackupAt: cachedRecord.lastBackupAt
  });
  return cachedRecord;
}
