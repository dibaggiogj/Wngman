import {
  COMPANY_WEATHER_ALERTS_IDB_KEY,
  MAX_WEATHER_ALERTS,
  PackWeatherAlertEntrySchema,
  toCompanyWeatherAlertRule,
  type CompanyWeatherAlertRule,
  type StoredCompanyWeatherAlertsRecord
} from "@entities/weather-alerts/schema";
import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { sanitizeOptionalPackId } from "@shared/lib/format";
import { assertNotCompanyPackOwned } from "@shared/lib/pack-ownership";
import { idbGet } from "@shared/storage/idb";

export {
  COMPANY_WEATHER_ALERTS_IDB_KEY,
  type CompanyWeatherAlertRule,
  type StoredCompanyWeatherAlertsRecord
};

let cachedWeatherAlerts: CompanyWeatherAlertRule[] = [];
let loadedOnce = false;
let loadPromise: Promise<void> | null = null;
const alertStoreListeners = new Set<() => void>();

function notifyWeatherAlertsChanged(): void {
  for (const fn of Array.from(alertStoreListeners)) {
    try {
      fn();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function onCompanyWeatherAlertsChange(
  listener: () => void
): () => void {
  alertStoreListeners.add(listener);
  return (): void => {
    alertStoreListeners.delete(listener);
  };
}

export function clearCompanyWeatherAlertsMemory(): void {
  cachedWeatherAlerts = [];
  loadedOnce = false;
  loadPromise = null;
  notifyWeatherAlertsChanged();
}

onAppEvent("storage_reset_pre_teardown", clearCompanyWeatherAlertsMemory);

export function sanitizeCompanyWeatherAlertsForRestore(
  rawList: unknown,
  fallbackPackId?: string,
  nowMs = Date.now()
): CompanyWeatherAlertRule[] {
  if (!Array.isArray(rawList)) return [];
  const out: CompanyWeatherAlertRule[] = [];
  const seenKeys = new Set<string>();

  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const parsed = PackWeatherAlertEntrySchema.safeParse(obj);
    if (!parsed.success) continue;

    const packId =
      sanitizeOptionalPackId(obj.packId) ??
      sanitizeOptionalPackId(fallbackPackId);
    if (!packId) continue;

    const dedupeKey = `${packId}:${parsed.data.packItemId}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const createdAt =
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
        ? Math.floor(obj.createdAt)
        : nowMs;
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
        ? Math.floor(obj.updatedAt)
        : nowMs;

    out.push(
      toCompanyWeatherAlertRule(
        parsed.data,
        packId,
        typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : undefined,
        createdAt,
        updatedAt
      )
    );
    if (out.length >= MAX_WEATHER_ALERTS) break;
  }

  return out;
}

export async function initCompanyWeatherAlertsStore(): Promise<void> {
  const stored = await idbGet<Partial<StoredCompanyWeatherAlertsRecord>>(
    IDB_STORES.PROFILE_PREFS,
    COMPANY_WEATHER_ALERTS_IDB_KEY
  );
  cachedWeatherAlerts = sanitizeCompanyWeatherAlertsForRestore(
    stored?.items ?? [],
    undefined,
    stored?.updatedAt ?? 0
  );
  loadedOnce = true;
  loadPromise = null;
  notifyWeatherAlertsChanged();
}

export async function ensureCompanyWeatherAlertsLoaded(): Promise<void> {
  if (loadedOnce) return;
  if (!loadPromise) {
    loadPromise = initCompanyWeatherAlertsStore().finally(() => {
      loadPromise = null;
    });
  }
  await loadPromise;
}

export function getCompanyWeatherAlerts(): readonly CompanyWeatherAlertRule[] {
  return cachedWeatherAlerts;
}

export function hasInstalledWeatherAlerts(): boolean {
  return cachedWeatherAlerts.length > 0;
}

export function exportCompanyWeatherAlertsSnapshot(): readonly CompanyWeatherAlertRule[] {
  return [...cachedWeatherAlerts];
}

/**
 * Enforces strict `#16G` / `#16H` mechanic-device read-only governance on
 * `packId`-owned Master Pack weather alerts.
 */
export function assertCompanyWeatherAlertReadOnly(
  rule: CompanyWeatherAlertRule | null | undefined
): void {
  assertNotCompanyPackOwned(rule, "WEATHER ALERT");
}
