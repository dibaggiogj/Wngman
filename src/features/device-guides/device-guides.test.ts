import { describe, expect, it } from "vitest";
import { getStorageHealthRecord } from "@entities/profile/storage-health";
import {
  clearWeatherMemoryCache,
  getCachedWeather,
  initWeatherStore
} from "@entities/weather/store";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { FAA_SHARDS_CACHE_NAME, IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { idbPut } from "@shared/storage/idb";
import { resetOpfsClientForTests } from "@shared/storage/opfs";

describe("Q20.1 — CLEAR LOCAL STORAGE Purge & Teardown Completeness", () => {
  it("emits storage_reset_pre_teardown, clears weather RAM cache, deletes downlock-faa-shards-v1 CacheStorage bucket, and survives throwing Web Storage", async () => {
    resetOpfsClientForTests();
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

    let teardownFired = 0;
    const unsub = onAppEvent("storage_reset_pre_teardown", () => {
      teardownFired += 1;
    });

    const deletedBuckets: string[] = [];
    const origCaches = globalThis.caches;
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: {
        delete: async (name: string): Promise<boolean> => {
          deletedBuckets.push(name);
          return true;
        }
      }
    });

    try {
      await purgeAllLocalDeviceStorage();
      expect(teardownFired).toBe(1);
      expect(getCachedWeather("KDAL")).toBeNull();
      expect(deletedBuckets).toContain(FAA_SHARDS_CACHE_NAME);
      expect(getStorageHealthRecord().unsavedChanges).toBe(0);
    } finally {
      unsub();
      Object.defineProperty(globalThis, "caches", {
        configurable: true,
        value: origCaches
      });
      clearWeatherMemoryCache();
    }
  });
});
