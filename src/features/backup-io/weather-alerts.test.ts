import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { getAllDocuments, initDocsStore } from "@entities/docs/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { initTasksStore, saveTaskTemplate } from "@entities/tasks/store";
import type { WeatherStationSnapshot } from "@entities/weather/store";
import {
  WEATHER_ALERT_COOLDOWN_MS,
  createWeatherAlertRuntimeTracker,
  dismissWeatherAlertPhase,
  evaluateStationWeatherAlerts,
  evaluateWeatherAlertRuleOnSample,
  formatSampleReadingsForRule,
  resetWeatherAlertRuntimeTracker
} from "@entities/weather-alerts/evaluator";
import {
  PackWeatherAlertEntrySchema,
  WeatherAlertsFileEnvelopeSchema,
  toCompanyWeatherAlertRule
} from "@entities/weather-alerts/schema";
import {
  assertCompanyWeatherAlertReadOnly,
  clearCompanyWeatherAlertsMemory,
  getCompanyWeatherAlerts,
  initCompanyWeatherAlertsStore
} from "@entities/weather-alerts/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import {
  openCompanyPackPreviewModal,
  openRemoveMasterPackConfirmModal
} from "@features/backup-io/backup-modals";
import { buildZipArchiveAsync } from "@features/backup-io/backup-zip-client";
import {
  getInstalledCompanyPackCounts,
  removeInstalledMasterPack
} from "@features/backup-io/pack-remove";
import { IDB_STORES } from "@shared/config/constants";
import {
  COMPANY_PACK_OWNED_STORES,
  CompanyPackLockError
} from "@shared/lib/pack-ownership";
import { idbClear } from "@shared/storage/idb";

async function clearAllStores(): Promise<void> {
  for (const store of Object.values(IDB_STORES)) {
    await idbClear(store);
  }
}

function wrapZipBytesAsFile(bytes: Uint8Array, name: string): File {
  const f = new File([bytes as BlobPart], name, { type: "application/zip" });
  Object.defineProperty(f, "arrayBuffer", {
    value: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  });
  return f;
}

function makeSnapshot(
  overrides: Partial<WeatherStationSnapshot> = {}
): WeatherStationSnapshot {
  const baseMs = Date.UTC(2026, 11, 16, 18, 0, 0);
  return {
    station: "KDAL",
    station3: "DAL",
    lat: 32.8471,
    lon: -96.8518,
    tempC: 2,
    dewPointC: 0,
    humidityPct: 86,
    windSpeedKt: 12,
    windGustKt: 0,
    windDirDeg: 340,
    windVariable: false,
    altimeterInHg: 29.92,
    conditionCodes: [],
    attributionEnabled: true,
    alerts: [],
    hourly: Array.from({ length: 12 }, (_, idx) => ({
      timeIso: new Date(baseMs + (idx + 1) * 3_600_000).toISOString(),
      tempC: 4 - idx * 0.5,
      dewPointC: 1 - idx * 0.5,
      humidityPct: 80,
      windSpeedKt: 10,
      windGustKt: null,
      windDirDeg: 340,
      popPct: 10,
      shortForecast: "Clear",
      conditionCodes: []
    })),
    rawMetar: "KDAL 161753Z 34012KT 10SM CLR 02/00 A2992",
    fetchedAt: baseMs,
    ...overrides
  };
}

describe("Q16H.1: Weather Alerts Schema, ΔT Evaluator, Anti-Flap Cooldown & 8th packId Store", () => {
  beforeEach(async () => {
    document.body.innerHTML = "";
    await clearAllStores();
    clearCompanyWeatherAlertsMemory();
    await initProfileStore();
    await initDocsStore();
    await initTasksStore();
    await initCompanyWeatherAlertsStore();
  });

  it("validates weather-alerts.json strictly via Zod (1-3 conditions, operator/unit pairing, 5-item weather enum)", () => {
    const valid = WeatherAlertsFileEnvelopeSchema.safeParse({
      schema: "downlock_weather_alerts_v1",
      entries: [
        {
          packItemId: "wx-frost-1",
          alertType: "OPS",
          title: "COLD SOAK FROST CHECK",
          matchMode: "ALL",
          conditions: [
            { metric: "TEMP", operator: "<=", value: 40, unit: "F" },
            { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" }
          ],
          instructions: "Inspect upper wing skin.\nVerify fuel tank temp.",
          manualRef: "AMM 12-33-00"
        },
        {
          packItemId: "wx-ltg-1",
          alertType: "SAFETY",
          title: "RAMP LIGHTNING STOP",
          matchMode: "ANY",
          conditions: [
            {
              metric: "WEATHER_CONDITION",
              operator: "IS",
              value: "THUNDERSTORM / LIGHTNING"
            },
            { metric: "GUST", operator: ">=", value: 35, unit: "KTS" }
          ],
          instructions: "Suspend fueling and headset ops immediately."
        }
      ]
    });
    expect(valid.success).toBe(true);

    expect(
      PackWeatherAlertEntrySchema.safeParse({
        packItemId: "bad-1",
        alertType: "OPS",
        title: "BAD",
        matchMode: "ALL",
        conditions: [{ metric: "WIND", operator: ">", value: 20, unit: "F" }],
        instructions: "No"
      }).success
    ).toBe(false);

    expect(
      PackWeatherAlertEntrySchema.safeParse({
        packItemId: "bad-2",
        alertType: "SAFETY",
        title: "BAD ENUM OP",
        matchMode: "ALL",
        conditions: [
          {
            metric: "WEATHER_CONDITION",
            operator: ">=",
            value: "SNOW / SLEET"
          }
        ],
        instructions: "No"
      }).success
    ).toBe(false);
  });

  it("evaluates ΔT dew-point spread math (5°F === 2.7778°C), ALL/ANY logic, and null / GUST:NONE safety", () => {
    const frostRule = toCompanyWeatherAlertRule(
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-spread",
        alertType: "OPS",
        title: "FROST SPREAD WATCH",
        matchMode: "ALL",
        conditions: [
          { metric: "TEMP", operator: "<=", value: 40, unit: "F" },
          { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" }
        ],
        instructions: "Check frost."
      }),
      "apex-pack"
    );

    // 5°F spread = 2.7778°C: temp 3.0°C, dewPoint 0.3°C -> spread 2.7°C (4.86°F) -> TRUE
    expect(
      evaluateWeatherAlertRuleOnSample(frostRule, {
        tempC: 3.0,
        dewPointC: 0.3,
        humidityPct: 82,
        windSpeedKt: 8,
        windGustKt: null,
        conditionCodes: []
      })
    ).toBe(true);

    // temp 3.0°C, dewPoint 0.1°C -> spread 2.9°C (5.22°F > 5.0°F) -> FALSE (proves NEVER (5-32)*5/9 = -15°C!)
    expect(
      evaluateWeatherAlertRuleOnSample(frostRule, {
        tempC: 3.0,
        dewPointC: 0.1,
        humidityPct: 80,
        windSpeedKt: 8,
        windGustKt: null,
        conditionCodes: []
      })
    ).toBe(false);

    // Null dewPoint or sensor anomaly dewPoint > temp -> cleanly FALSE
    expect(
      evaluateWeatherAlertRuleOnSample(frostRule, {
        tempC: 2.0,
        dewPointC: null,
        humidityPct: null,
        windSpeedKt: 8,
        windGustKt: null,
        conditionCodes: []
      })
    ).toBe(false);
    expect(
      evaluateWeatherAlertRuleOnSample(frostRule, {
        tempC: 2.0,
        dewPointC: 3.0,
        humidityPct: 100,
        windSpeedKt: 8,
        windGustKt: null,
        conditionCodes: []
      })
    ).toBe(false);

    // GUST: NONE (0, null, or <= sustained windSpeedKt) evaluates cleanly to FALSE even for "< 50 MPH"
    const lowGustRule = toCompanyWeatherAlertRule(
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-gust",
        alertType: "SAFETY",
        title: "GUST CHECK",
        matchMode: "ANY",
        conditions: [{ metric: "GUST", operator: "<", value: 50, unit: "MPH" }],
        instructions: "Gust test."
      }),
      "apex-pack"
    );
    expect(
      evaluateWeatherAlertRuleOnSample(lowGustRule, {
        tempC: 15,
        dewPointC: 5,
        humidityPct: 50,
        windSpeedKt: 14,
        windGustKt: 0,
        conditionCodes: []
      })
    ).toBe(false);
    expect(
      evaluateWeatherAlertRuleOnSample(lowGustRule, {
        tempC: 15,
        dewPointC: 5,
        humidityPct: 50,
        windSpeedKt: 14,
        windGustKt: 22,
        conditionCodes: []
      })
    ).toBe(true);
  });

  it("enforces UPCOMING -> ACTIVE escalation overriding dismissal, 60-min anti-flap cooldown, station reset, and >60m stale retention", () => {
    const safetyRule = toCompanyWeatherAlertRule(
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-safety-ltg",
        alertType: "SAFETY",
        title: "LIGHTNING RAMP STOP",
        matchMode: "ANY",
        conditions: [
          {
            metric: "WEATHER_CONDITION",
            operator: "IS",
            value: "THUNDERSTORM / LIGHTNING"
          }
        ],
        instructions: "Stop ramp work."
      }),
      "apex-pack"
    );
    const opsRule = toCompanyWeatherAlertRule(
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-ops-wind",
        alertType: "OPS",
        title: "HIGH WIND COWL LATCH",
        matchMode: "ALL",
        conditions: [{ metric: "WIND", operator: ">=", value: 25, unit: "MPH" }],
        instructions: "Secure cowl latches."
      }),
      "apex-pack"
    );

    const t0 = Date.UTC(2026, 11, 16, 18, 0, 0);
    const baseHourly = makeSnapshot({ fetchedAt: t0 }).hourly;
    // 1. Storm is UPCOMING in hour +2 (<= 6h); OPS wind is upcoming in hour +8 (> 6h -> tile badge only, not upcoming alert)
    const snapUpcoming = makeSnapshot({
      fetchedAt: t0,
      hourly: baseHourly.map((h, i) =>
        i === 1
          ? { ...h, conditionCodes: ["THUNDERSTORM / LIGHTNING"] }
          : i === 7
            ? { ...h, windSpeedKt: 26 }
            : h
      )
    });

    const tracker = createWeatherAlertRuntimeTracker("KDAL");
    const eval1 = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapUpcoming,
      stationRaw: "KDAL",
      tracker,
      nowMs: t0 + 60_000
    });
    expect(eval1.railBadge).toBe("upcoming_safety");
    expect(eval1.allAlerts).toHaveLength(1);
    expect(eval1.allAlerts[0]?.phase).toBe("upcoming");
    expect(eval1.allAlerts[0]?.bannerHeadline).toMatch(
      /^UPCOMING \d{2}:\d{2} — LIGHTNING RAMP STOP$/
    );
    expect(eval1.undismissedRootAlerts).toHaveLength(1);
    expect(eval1.hourlyMatches[1]?.topSeverity).toBe("SAFETY");
    expect(eval1.hourlyMatches[7]?.topSeverity).toBe("OPS");

    // 2. Mechanic dismisses UPCOMING root banner -> root banner hides, WEATHER row + rail badge stay lit
    dismissWeatherAlertPhase(tracker, safetyRule.id, "upcoming");
    const evalDismissedUpcoming = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapUpcoming,
      stationRaw: "KDAL",
      tracker,
      nowMs: t0 + 120_000
    });
    expect(evalDismissedUpcoming.undismissedRootAlerts).toHaveLength(0);
    expect(evalDismissedUpcoming.allAlerts).toHaveLength(1);
    expect(evalDismissedUpcoming.railBadge).toBe("upcoming_safety");

    // 3. Storm arrives at station (UPCOMING -> ACTIVE): MUST override dismissedUpcoming and re-fire root banner!
    const snapActive = makeSnapshot({
      fetchedAt: t0 + 600_000,
      conditionCodes: ["THUNDERSTORM / LIGHTNING"]
    });
    const evalEscalated = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapActive,
      stationRaw: "KDAL",
      tracker,
      nowMs: t0 + 600_000
    });
    expect(evalEscalated.railBadge).toBe("active_safety");
    expect(evalEscalated.undismissedRootAlerts).toHaveLength(1);
    expect(evalEscalated.undismissedRootAlerts[0]?.phase).toBe("active");

    // 4. Dismiss ACTIVE banner, then clear for 30m (< 60m anti-flap), then re-trigger -> stays suppressed
    dismissWeatherAlertPhase(tracker, safetyRule.id, "active");
    const snapClear = makeSnapshot({ fetchedAt: t0 + 900_000, conditionCodes: [] });
    evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapClear,
      stationRaw: "KDAL",
      tracker,
      nowMs: t0 + 900_000
    });
    const evalFlap30m = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapActive,
      stationRaw: "KDAL",
      tracker,
      nowMs: t0 + 900_000 + 30 * 60_000
    });
    expect(evalFlap30m.undismissedRootAlerts).toHaveLength(0);
    expect(evalFlap30m.allAlerts).toHaveLength(1);

    // 5. Clear continuously for >= 60m, then re-trigger -> fresh incident fires root banner again!
    const clearAt = t0 + 3_600_000;
    evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapClear,
      stationRaw: "KDAL",
      tracker,
      nowMs: clearAt
    });
    evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapClear,
      stationRaw: "KDAL",
      tracker,
      nowMs: clearAt + WEATHER_ALERT_COOLDOWN_MS + 1_000
    });
    const evalFreshIncident = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapActive,
      stationRaw: "KDAL",
      tracker,
      nowMs: clearAt + WEATHER_ALERT_COOLDOWN_MS + 2_000
    });
    expect(evalFreshIncident.undismissedRootAlerts).toHaveLength(1);

    // 6. Stale > 60m offline retains active alerts with isStale = true, and station change resets tracker
    const evalStaleOffline = evaluateStationWeatherAlerts({
      rules: [opsRule, safetyRule],
      snapshot: snapActive,
      stationRaw: "KDAL",
      tracker,
      nowMs: snapActive.fetchedAt + 95 * 60_000
    });
    expect(evalStaleOffline.isStale).toBe(true);
    expect(evalStaleOffline.allAlerts).toHaveLength(1);

    resetWeatherAlertRuntimeTracker(tracker, "KMDW");
    expect(tracker.stationIcao).toBe("KMDW");
    expect(tracker.entries.size).toBe(0);

    const readings = formatSampleReadingsForRule(
      opsRule,
      {
        tempC: 20,
        dewPointC: 10,
        humidityPct: 55,
        windSpeedKt: 24,
        windGustKt: 32,
        conditionCodes: []
      },
      "F",
      "MPH"
    );
    expect(readings).toContain("MPH");
  });

  it("integrates as the 8th #16G packId-owned store across COMPANY PACK PREVIEW, read-only guard, downlock-backup.zip round-trip, and REMOVE MASTER PACK", async () => {
    expect(COMPANY_PACK_OWNED_STORES).toHaveLength(8);
    expect(COMPANY_PACK_OWNED_STORES).toContain("company_weather_alerts_v1");

    await updateProfile({
      lastName: "COLE",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["B737"] }
    });
    await saveTaskTemplate({
      title: "PERSONAL WALKAROUND NOTE",
      ataChapter: "05 — TIME LIMITS / MAINT CHECKS",
      allFleets: true,
      effectivity: [],
      lotoSteps: [],
      cowlSteps: [],
      noteSteps: [{ id: "n1", text: "PERSONAL ITEM" }]
    });

    const packZip = await buildZipArchiveAsync([
      {
        path: "manifest.json",
        data: strToU8(
          JSON.stringify({
            schema: "downlock_pack_zip_v1",
            packId: "southwest-line-pack",
            packName: "SOUTHWEST LINE OPS",
            version: "1.0",
            compiledAt: "2026-12-16T18:00:00.000Z",
            companyProfile: { companyFleets: ["B737"], carrierFilter: "WN" },
            etopsConfig: { mode: "none", etopsAtaChapters: [] },
            activeFolderIds: [],
            activeDocIds: [],
            activeTaskIds: [],
            activePhoneIds: [],
            activeLinkIds: [],
            activeWeatherAlertIds: ["wx-ramp-ltg", "wx-cold-frost"],
            folders: [],
            documents: [],
            tasks: [],
            lotoConfig: {
              cbFormatMode: "generic",
              customTypes: [],
              customFields: [],
              customDoors: []
            },
            categories: ["MCC"],
            phoneBook: [],
            links: [],
            weatherAlerts: [
              {
                packItemId: "wx-ramp-ltg",
                alertType: "SAFETY",
                title: "LIGHTNING RAMP STOP",
                matchMode: "ANY",
                conditions: [
                  {
                    metric: "WEATHER_CONDITION",
                    operator: "IS",
                    value: "THUNDERSTORM / LIGHTNING"
                  }
                ],
                instructions: "Suspend exterior ramp maintenance immediately.",
                manualRef: "GMM 4.12"
              },
              {
                packItemId: "wx-cold-frost",
                alertType: "OPS",
                title: "COLD SOAK FROST CHECK",
                matchMode: "ALL",
                conditions: [
                  { metric: "TEMP", operator: "<=", value: 40, unit: "F" },
                  { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" }
                ],
                instructions: "Inspect upper wing cold-soak frost area."
              }
            ]
          })
        ),
        compress: true
      }
    ]);

    const inspectedPack = await inspectBackupFile(
      wrapZipBytesAsFile(packZip, "southwest-line-pack.zip")
    );
    const previewPromise = openCompanyPackPreviewModal(inspectedPack);
    await new Promise((r) => setTimeout(r, 20));

    expect(
      document.getElementById("company-pack-preview-meta")?.textContent
    ).toContain("2 WEATHER ALERTS");
    expect(
      document.getElementById("company-pack-whats-inside")?.textContent
    ).toContain("2 WEATHER ALERTS");
    (document.getElementById("btn-company-pack-cancel") as HTMLButtonElement).click();
    await previewPromise;

    await applyCompanyPackRestore(inspectedPack.companyPack!);
    expect(getCompanyWeatherAlerts()).toHaveLength(2);
    expect(() =>
      assertCompanyWeatherAlertReadOnly(getCompanyWeatherAlerts()[0])
    ).toThrow(CompanyPackLockError);

    // Full downlock-backup.zip round-trip preserves weather alerts cleanly
    const backupZipBytes = await buildUnifiedFullBackupZipBytes();
    await clearAllStores();
    clearCompanyWeatherAlertsMemory();
    await initCompanyWeatherAlertsStore();
    expect(getCompanyWeatherAlerts()).toHaveLength(0);

    const inspectedFull = await inspectBackupFile(
      wrapZipBytesAsFile(backupZipBytes, "downlock-backup.zip")
    );
    await applyInspectedBackup(inspectedFull);
    expect(getCompanyWeatherAlerts()).toHaveLength(2);
    expect(getCompanyWeatherAlerts()[0]?.manualRef).toBe("GMM 4.12");

    // REMOVE MASTER PACK previews "<N> WEATHER ALERTS" and atomically deletes them while preserving personal items
    const counts = await getInstalledCompanyPackCounts();
    expect(counts.weatherAlerts).toBe(2);
    await openRemoveMasterPackConfirmModal();
    expect(
      document.getElementById("remove-pack-counts-summary")?.textContent
    ).toContain("2 WEATHER ALERTS");
    (document.getElementById("btn-remove-pack-cancel") as HTMLButtonElement).click();

    await removeInstalledMasterPack();
    expect(getCompanyWeatherAlerts()).toHaveLength(0);
    expect(getAllDocuments()).toHaveLength(0);
  });
});
