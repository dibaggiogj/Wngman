import { beforeEach, describe, expect, it } from "vitest";
import { PackWeatherAlertEntrySchema } from "@entities/weather-alerts/schema";
import { mountStudioPage } from "@pages/studio/desktop-studio-page";
import { computeStudioReviewDiff, snapshotFromStudioPack } from "@pages/studio/studio-diff-engine";
import {
  compileMasterPackZipWithChangelog,
  loadStudioPackFromZipBytes,
  parseStudioFolderVirtualFiles,
  serializeStudioPackToFolderTextFiles
} from "@pages/studio/studio-fs";
import {
  formatStudioReviewQaSummaryText,
  STUDIO_REVIEW_SECTION_ORDER
} from "@pages/studio/studio-review-print";
import {
  parseStudioJsonFile,
  parseStudioWeatherAlertsFile,
  WEATHER_ALERTS_FILENAME
} from "@pages/studio/studio-schemas";
import {
  createBlankStudioPack,
  isStudioReviewItemReviewed,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioActiveTab,
  toggleStudioReviewItemReviewed
} from "@pages/studio/studio-state";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q16H.3: DownLock Studio WEATHER ALERTS Sub-Tab, weather-alerts.json, 7th AUDIT Diff Family & TEST MODAL", () => {
  beforeEach(() => {
    closeAllModals();
    resetStudioVolatileState();
    document.body.innerHTML = "";
  });

  it("persists weather-alerts.json in shared folder, blocks inline studio.json weatherAlerts, diffs 7th AUDIT family (+ADDED/~MODIFIED/-RETIRED + MARK REVIEWED auto-invalidation + QA summary), and previews TEST MODAL offline", async () => {
    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "test-pack",
        packName: "TEST PACK",
        version: "1.0",
        weatherAlerts: []
      })
    ).toThrow(/WEATHER-ALERTS\.JSON/);

    expect(() =>
      parseStudioWeatherAlertsFile({
        schema: "downlock_weather_alerts_v1",
        entries: [
          {
            packItemId: "wx-leak",
            alertType: "OPS",
            title: "TOKEN LEAK",
            matchMode: "ALL",
            conditions: [{ metric: "WIND", operator: ">", value: 20, unit: "MPH" }],
            instructions: "DLCREW1:secret_token_should_block"
          }
        ]
      })
    ).toThrow(/FORBIDDEN/);

    expect(STUDIO_REVIEW_SECTION_ORDER).toContain("weather_alerts");

    const v1 = createBlankStudioPack("SOUTHWEST LINE OPS");
    v1.packId = "southwest-line-ops";
    v1.version = "1.0";
    v1.weatherAlerts = [
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-ltg",
        alertType: "SAFETY",
        title: "RAMP LIGHTNING STOP",
        matchMode: "ANY",
        conditions: [
          {
            metric: "WEATHER_CONDITION",
            operator: "IS",
            value: "THUNDERSTORM / LIGHTNING"
          }
        ],
        instructions: "Suspend exterior ramp ops.\nMove crew under cover.",
        manualRef: "GMM 4.12"
      }),
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-frost",
        alertType: "OPS",
        title: "COLD SOAK FROST CHECK",
        matchMode: "ALL",
        conditions: [
          { metric: "TEMP", operator: "<=", value: 40, unit: "F" },
          { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" }
        ],
        instructions: "Inspect upper wing skin."
      })
    ];

    // Shared folder text serialization & reload round-trip
    const folderFiles = serializeStudioPackToFolderTextFiles(v1);
    expect(folderFiles[WEATHER_ALERTS_FILENAME]).toContain(
      "downlock_weather_alerts_v1"
    );
    const virtualEntries = Object.entries(folderFiles).map(([rel, text]) => ({
      relativePathSegments: rel.split("/"),
      file: new Blob([text], { type: "application/json" })
    }));
    const reloadedFolderPack = await parseStudioFolderVirtualFiles(
      virtualEntries,
      "folder_ro"
    );
    expect(reloadedFolderPack.weatherAlerts).toHaveLength(2);
    expect(reloadedFolderPack.weatherAlerts[0]?.manualRef).toBe("GMM 4.12");

    // Compile v1 .zip and reload in memory
    const compiledV1 = await compileMasterPackZipWithChangelog(v1);
    const loadedZipV1 = await loadStudioPackFromZipBytes(compiledV1.zipBytes);
    expect(loadedZipV1.weatherAlerts).toHaveLength(2);

    // Build v2: modify wx-ltg, retire wx-frost, add wx-wind -> verify 7th AUDIT diff family & MARK REVIEWED invalidation
    const v2 = createBlankStudioPack("SOUTHWEST LINE OPS");
    v2.packId = "southwest-line-ops";
    v2.version = "2.0";
    v2.weatherAlerts = [
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-ltg",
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
        instructions: "Suspend exterior ramp ops and fueling.",
        manualRef: "GMM 4.12 REV B"
      }),
      PackWeatherAlertEntrySchema.parse({
        packItemId: "wx-wind",
        alertType: "OPS",
        title: "HIGH WIND COWL LATCH",
        matchMode: "ALL",
        conditions: [{ metric: "WIND", operator: ">=", value: 25, unit: "MPH" }],
        instructions: "Verify fan cowl hold-open rods."
      })
    ];

    const baseSnap = snapshotFromStudioPack(loadedZipV1);
    const propSnap = snapshotFromStudioPack(v2);
    const diff = computeStudioReviewDiff(propSnap, baseSnap);
    const wxItems = diff.items.filter((i) => i.section === "weather_alerts");
    expect(wxItems.map((i) => `${i.change}:${i.entityKey}`).sort()).toEqual([
      "added:wx-wind",
      "modified:wx-ltg",
      "retired:wx-frost"
    ]);

    const modItem = wxItems.find((i) => i.entityKey === "wx-ltg")!;
    toggleStudioReviewItemReviewed(modItem.id, modItem.reviewFingerprint);
    expect(
      isStudioReviewItemReviewed(modItem.id, modItem.reviewFingerprint)
    ).toBe(true);

    // Editing wx-ltg instructions changes reviewFingerprint -> auto-invalidates MARK REVIEWED!
    v2.weatherAlerts[0] = PackWeatherAlertEntrySchema.parse({
      ...v2.weatherAlerts[0],
      instructions: "Updated instructions after QA feedback."
    });
    const diffAfterEdit = computeStudioReviewDiff(
      snapshotFromStudioPack(v2),
      baseSnap
    );
    const modAfterEdit = diffAfterEdit.items.find(
      (i) => i.entityKey === "wx-ltg"
    )!;
    expect(
      isStudioReviewItemReviewed(
        modAfterEdit.id,
        modAfterEdit.reviewFingerprint
      )
    ).toBe(false);

    const qaSummary = formatStudioReviewQaSummaryText({
      packName: v2.packName,
      packId: v2.packId,
      baselineLabel: "VS V1.0",
      proposedVersion: "2.0",
      modeLabel: "AUTHORING AUDIT",
      diff: diffAfterEdit,
      isReviewedFn: () => false
    });
    expect(qaSummary).toContain("[WEATHER ALERTS]");
    expect(qaSummary).toContain("~ RAMP LIGHTNING STOP");
    expect(qaSummary).toContain("+ HIGH WIND COWL LATCH");
    expect(qaSummary).toContain("- COLD SOAK FROST CHECK");

    // Mount Studio UI -> open WEATHER ALERTS sub-tab -> click TEST MODAL -> verify Class 2A modal with 0 disclaimer
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const ctrl = mountStudioPage({
      hostEl,
      onExitToMechanicApp: () => {}
    });
    openStudioPackInMemory(v2, "weather_alerts");
    setStudioActiveTab("weather_alerts");
    await new Promise((r) => setTimeout(r, 20));

    expect(
      document.getElementById("studio-weather-alert-editor")
    ).not.toBeNull();
    (
      document.getElementById("btn-studio-wx-test-modal") as HTMLButtonElement
    ).click();
    const modal = document.querySelector(
      '[data-modal-id="modal_weather_alert_detail"]'
    );
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain(
      "Updated instructions after QA feedback."
    );
    expect(modal?.textContent?.toLowerCase()).not.toContain(
      "informational only"
    );
    closeAllModals();
    ctrl.unmount();
  });
});
