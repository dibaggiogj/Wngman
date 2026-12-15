import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeGraveyardShiftSilenceUntil,
  computeStorageHealthIndicator,
  dismissBackupStripForShift,
  getStorageHealthRecord,
  initStorageHealthStore,
  isLikelyPrivateModeQuota,
  markDurableUnsavedChange,
  PRIVATE_MODE_QUOTA_THRESHOLD_BYTES,
  recordCompletedFullBackup,
  setSoftGateBypassed,
  shouldShowInstallSoftGate,
  shouldShowRiskBasedBackupStrip,
  type StorageEnvironmentSnapshot
} from "@entities/profile/storage-health";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  clearWeatherMemoryCache,
  getCachedWeather,
  initWeatherStore
} from "@entities/weather/store";
import { IDB_STORES } from "@shared/config/constants";
import { getStorageDiagnosticsProvider } from "@shared/lib/diagnostics";
import { detectDevicePlatform } from "@shared/lib/format";
import { idbClear, idbPut } from "@shared/storage/idb";
import { deleteLocalPrefix, resetOpfsClientForTests } from "@shared/storage/opfs";

function makeEnv(
  overrides: Omit<Partial<StorageEnvironmentSnapshot>, "platform"> & {
    readonly platform?: Partial<StorageEnvironmentSnapshot["platform"]>;
  } = {}
): StorageEnvironmentSnapshot {
  return {
    platform: {
      os: "desktop",
      isIpad: false,
      isIos: false,
      isAndroid: false,
      isStandalone: false,
      ...(overrides.platform ?? {})
    },
    browser: overrides.browser ?? "safari",
    usageBytes: overrides.usageBytes ?? 12 * 1024 * 1024,
    quotaBytes: overrides.quotaBytes ?? 1024 * 1024 * 1024,
    usedMb: overrides.usedMb ?? "12.0",
    quotaRatio: overrides.quotaRatio ?? 0.012,
    isLikelyPrivateMode: overrides.isLikelyPrivateMode ?? false,
    isNearlyFull: overrides.isNearlyFull ?? false
  };
}

describe("Q20.1 — Storage Persistence, Soft-Gate, Dark Cockpit Health & Clear Hardening", () => {
  beforeEach(async () => {
    resetOpfsClientForTests();
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initStorageHealthStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("detects modern iPadOS Safari 'Macintosh' UA with maxTouchPoints > 1", () => {
    const uaSpy = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"
      );
    const origMaxTouch = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
    Object.defineProperty(navigator, "maxTouchPoints", {
      configurable: true,
      value: 5
    });

    try {
      const detected = detectDevicePlatform();
      expect(detected.isIpad).toBe(true);
      expect(detected.isIos).toBe(true);
      expect(detected.os).toBe("ipados");
    } finally {
      uaSpy.mockRestore();
      if (origMaxTouch) {
        Object.defineProperty(navigator, "maxTouchPoints", origMaxTouch);
      } else {
        delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
      }
    }
  });

  it("applies the < 128 MB Private Mode heuristic and Dark Cockpit Storage Health color rules", () => {
    expect(isLikelyPrivateModeQuota(0)).toBe(false);
    expect(isLikelyPrivateModeQuota(null)).toBe(false);
    expect(isLikelyPrivateModeQuota(64 * 1024 * 1024)).toBe(true);
    expect(isLikelyPrivateModeQuota(PRIVATE_MODE_QUOTA_THRESHOLD_BYTES)).toBe(false);

    const installedInd = computeStorageHealthIndicator(
      makeEnv({ platform: { os: "ipados", isIpad: true, isIos: true, isStandalone: true } })
    );
    expect(installedInd.tone).toBe("neutral");
    expect(installedInd.label).toBe("PROTECTED — INSTALLED APP");

    const safariTabInd = computeStorageHealthIndicator(
      makeEnv({ platform: { os: "ipados", isIpad: true, isIos: true, isStandalone: false } })
    );
    expect(safariTabInd.tone).toBe("amber");
    expect(safariTabInd.label).toBe("SAFARI TAB — 7-DAY IDLE LIMIT");

    const nearlyFullInd = computeStorageHealthIndicator(
      makeEnv({ isNearlyFull: true, quotaRatio: 0.86, usedMb: "880.0" })
    );
    expect(nearlyFullInd.tone).toBe("amber");
    expect(nearlyFullInd.label).toBe("STORAGE NEARLY FULL");

    const privateInd = computeStorageHealthIndicator(
      makeEnv({ isLikelyPrivateMode: true, quotaBytes: 50 * 1024 * 1024 })
    );
    expect(privateInd.tone).toBe("red");
    expect(privateInd.label).toBe("TEMPORARY / PRIVATE MODE");
  });

  it("shows Day-1 install soft-gate on uninstalled mobile tabs until MDM bypass or profile unlock", async () => {
    const ipadTabEnv = makeEnv({
      platform: { os: "ipados", isIpad: true, isIos: true, isStandalone: false }
    });
    expect(shouldShowInstallSoftGate(ipadTabEnv)).toBe(true);

    await setSoftGateBypassed(true);
    expect(shouldShowInstallSoftGate(ipadTabEnv)).toBe(false);

    await setSoftGateBypassed(false);
    expect(shouldShowInstallSoftGate(ipadTabEnv)).toBe(true);

    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DFW",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    expect(shouldShowInstallSoftGate(ipadTabEnv)).toBe(false);
  });

  it("tracks durable unsavedChanges only, ignores token check-ins, obeys risk-based strip & graveyard-shift silence, and appends diagnostics fields", async () => {
    await updateProfile({
      lastName: "JONES",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    const afterDurableUnlock = getStorageHealthRecord().unsavedChanges;
    expect(afterDurableUnlock).toBeGreaterThan(0);

    // Non-durable token/check-in mutations must NOT bump unsavedChanges
    await updateProfile({
      crewToken: "tok_non_durable_test",
      crewGroupId: "grp_1",
      lastDeviceCheckinAt: Date.now()
    });
    expect(getStorageHealthRecord().unsavedChanges).toBe(afterDurableUnlock);

    const nowMs = Date.UTC(2026, 11, 9, 22, 0, 0);
    const ipadTab = makeEnv({
      platform: { os: "ipados", isIpad: true, isIos: true, isStandalone: false }
    });
    const installedPwa = makeEnv({
      platform: { os: "ipados", isIpad: true, isIos: true, isStandalone: true }
    });

    // First durable edit before any backup triggers strip on both high-risk tab and installed PWA
    expect(shouldShowRiskBasedBackupStrip(nowMs, ipadTab)).toBe(true);
    expect(shouldShowRiskBasedBackupStrip(nowMs, installedPwa)).toBe(true);

    // Completed backup clears unsavedChanges & stamps lastBackupAt
    await recordCompletedFullBackup(nowMs);
    expect(getStorageHealthRecord().unsavedChanges).toBe(0);
    expect(shouldShowRiskBasedBackupStrip(nowMs + 1_000, ipadTab)).toBe(false);

    // Subsequent edit within 30 days triggers strip on iPad Safari tab, NOT on installed PWA
    await markDurableUnsavedChange(1);
    expect(shouldShowRiskBasedBackupStrip(nowMs + 86_400_000, ipadTab)).toBe(true);
    expect(shouldShowRiskBasedBackupStrip(nowMs + 86_400_000, installedPwa)).toBe(false);
    expect(
      shouldShowRiskBasedBackupStrip(nowMs + 31 * 86_400_000, installedPwa)
    ).toBe(true);

    // Dismissing silences for Math.max(endOfLocalStationDayMs, nowMs + 12h)
    const silenceAt = Date.UTC(2026, 11, 10, 4, 30, 0); // 22:30 local CST -> <12h to midnight, so +12h wins
    const expectedMinUntil = silenceAt + 12 * 3_600_000;
    expect(computeGraveyardShiftSilenceUntil("DAL", silenceAt)).toBeGreaterThanOrEqual(
      expectedMinUntil
    );
    const untilMs = await dismissBackupStripForShift(silenceAt);
    expect(untilMs).toBeGreaterThanOrEqual(expectedMinUntil);
    expect(shouldShowRiskBasedBackupStrip(silenceAt + 6 * 3_600_000, ipadTab)).toBe(
      false
    );
    expect(shouldShowRiskBasedBackupStrip(untilMs + 1_000, ipadTab)).toBe(true);

    const provider = getStorageDiagnosticsProvider();
    expect(provider).not.toBeNull();
    const diag = await provider!();
    expect(["STANDALONE", "BROWSER_TAB"]).toContain(diag.displayMode);
    expect(typeof diag.storagePersisted).toBe("boolean");
    expect(typeof diag.usedMb).toBe("string");
    expect(diag.lastBackupDaysAgo).toMatch(/^\d+$/);
    expect(diag.lastBackupDaysNum).toBe(Number(diag.lastBackupDaysAgo));
  });

  it("clears in-memory weather cache via clearWeatherMemoryCache()", async () => {
    await idbPut(IDB_STORES.WEATHER_CACHE, {
      station: "KDAL",
      station3: "DAL",
      lat: 32.84,
      lon: -96.85,
      tempC: 22,
      humidityPct: 45,
      windDirDeg: 180,
      windSpeedKt: 12,
      windGustKt: null,
      altimeterInHg: 29.98,
      rawMetar: "KDAL 091853Z 18012KT 10SM CLR 22/09 A2998",
      alerts: [],
      hourly: [],
      fetchedAt: Date.now()
    });
    await initWeatherStore("KDAL");
    expect(getCachedWeather("KDAL")).not.toBeNull();
    clearWeatherMemoryCache();
    expect(getCachedWeather("KDAL")).toBeNull();
  });
});
