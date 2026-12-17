import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

test.describe("DownLock HUD Build Queue #16C — DownLock Studio 7-Tab Company Profile, Unified Fleet (TAIL ROSTER | ETOPS), Pre-Lock Onboarding, Priority-1 Lookup & Live ETOPS SIGNIFICANT", () => {
  test("authors 7-tab Company Master Pack in /#studio (COMPANY PROFILE, CSV/TSV TAIL ROSTER with C-FGDT, ETOPS preset, ETOPS-scoped Doc & ETOPS SIGNIFICANT Task), installs pre-lock on blank PROFILE, verifies Priority-1 HOME lookup, QUICK REF/TASKS filtering, LIBRARY SORT: ETOPS, deferred 5s UNDO ETOPS SIGNIFICANT across 5 viewports x 3 themes, and NO ETOPS v2 unlock preserving SHOW", async ({
    page
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const studioPostLoadRequests: string[] = [];
    let recordStudioRequests = false;
    page.on("request", (req) => {
      if (!recordStudioRequests) return;
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        studioPostLoadRequests.push(url);
      }
    });

    // =========================================================================
    // PHASE 1: AUTHOR 7-TAB ETOPS COMPANY MASTER PACK IN /#studio
    // =========================================================================
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await page.waitForTimeout(150);
    recordStudioRequests = true;

    // Brand upgrade: DownLock Studio, 0 profile lock, DARK | LIGHT | STEALTH (0 RED)
    await expect(page.locator("#studio-root")).toContainText("DOWNLOCK STUDIO");
    await expect(page.locator("#btn-studio-theme-dark")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-light")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-stealth")).toBeVisible();
    await expect(
      page.locator("#studio-root").getByRole("button", { name: "RED" })
    ).toHaveCount(0);

    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // Verify all 7 CREATE sub-tabs in exact order
    const tabLabels = await page
      .locator("#studio-tabs-bar .studio-tab-btn")
      .allTextContents();
    expect(tabLabels).toEqual([
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "WEATHER ALERTS",
      "PACKAGE"
    ]);

    // 1A. Tab 1 — COMPANY PROFILE: PACK NAME, PACK ID, MY FLEETS, CARRIER FILTER
    await expect(
      page.locator("#studio-company-meta-section")
    ).toBeVisible();
    await page.fill("#inp-studio-profile-pack-name", "apex line etops");
    await page.fill("#inp-studio-profile-pack-id", "apex-line-etops");
    await page.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
    await expect(page.locator("#studio-pack-name-readout")).toHaveText(
      "APEX LINE ETOPS"
    );

    await page.selectOption("#sel-studio-carrier-filter", "AA");
    const profileFleetsSec = page.locator("#studio-company-fleets-section");
    await profileFleetsSec
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await profileFleetsSec
      .getByRole("button", { name: "737-MAX 8", exact: true })
      .click();
    await expect(page.locator("#studio-root")).toContainText(
      "Last Name, First Initial, Station"
    );

    // 1B. Verify FLEET hides ETOPS sub-tab bar & ETOPS controls while ETOPS DISABLED, then enable ETOPS in COMPANY PROFILE
    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#studio-fleet-subtabs")).toHaveCount(0);
    await expect(page.locator("#btn-studio-fleet-subtab-etops")).toHaveCount(0);
    await expect(page.locator("#btn-studio-roster-new-etops")).toHaveCount(0);

    await page.click("#btn-studio-tab-company-profile");
    await page.click("#btn-studio-profile-etops-enabled");

    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#studio-fleet-subtabs")).toBeVisible();
    await page.click("#btn-studio-fleet-subtab-etops");
    await expect(page.locator("#studio-etops-preset-notice")).toHaveText(
      "COMMON ETOPS ATA PRESET — EDIT TO MATCH OPERATOR ESSL / CMP"
    );
    await expect(
      page.locator('#studio-etops-ata-grid [data-etops-ata="79"]')
    ).toHaveAttribute("aria-pressed", "true");

    await page.click("#btn-studio-fleet-subtab-roster");
    // Verify FLEET TYPE dropdown is scoped to companyFleets[] (737-800, 737-MAX 8)
    const scopedFleetOptions = await page
      .locator("#sel-studio-roster-fleet option")
      .allTextContents();
    expect(scopedFleetOptions).toEqual(["737-800", "737-MAX 8"]);

    // Open BULK IMPORT modal: verify invalid row blocks IMPORT AIRCRAFT, then import US + foreign C-FGDT
    await page.click("#btn-studio-roster-bulk-import");
    const bulkModal = page.locator('[data-modal-id="modal_studio_bulk_fleet"]');
    await expect(bulkModal).toBeVisible();
    await page.fill(
      "#inp-studio-fleet-bulk-paste",
      "N11111, 111, UNKNOWN-FLEET, YES"
    );
    await expect(page.locator("#btn-studio-fleet-bulk-confirm")).toBeDisabled();

    await page.fill(
      "#inp-studio-fleet-bulk-paste",
      [
        "Tail, Nose, Fleet, ETOPS",
        "N891SW, 8910, 737-MAX 8, NO",
        "N8712M\t963\t737-800\tNO",
        "C-FGDT, 3501, 737-MAX 8, Y"
      ].join("\n")
    );
    await expect(page.locator("#studio-fleet-bulk-status")).toContainText(
      "3 VALID • 0 ERROR(S)"
    );
    await page.click("#btn-studio-fleet-bulk-confirm");
    await expect(bulkModal).toHaveCount(0);

    // Toggle N891SW ETOPS flag ON directly inside TAIL ROSTER table
    const n891Row = page.locator('[data-roster-tail="N891SW"]');
    await expect(n891Row).toBeVisible();
    await page.click('[data-toggle-etops-tail="N891SW"]');

    // Verify ETOPS sub-tab summary readout & 1-tap VIEW ETOPS TAILS filter
    await page.click("#btn-studio-fleet-subtab-etops");
    await expect(page.locator("#studio-etops-roster-summary")).toHaveText(
      "2 OF 3 ROSTER TAILS FLAGGED ETOPS"
    );
    await page.click("#btn-studio-view-etops-tails");
    await expect(
      page.locator("#studio-fleet-roster-table [data-roster-tail]")
    ).toHaveCount(2);

    // 1C. Tab 3 — DOCUMENTS: ETOPS-only card, NON-ETOPS-only card, and GENERAL (NON-FLEET) card
    await page.click("#btn-studio-tab-documents");
    await page.click("#btn-studio-new-card");
    await page.fill("#inp-studio-doc-title", "ETOPS FUEL CROSSFEED CHECK");
    await page.selectOption("#sel-studio-doc-ata", "28 FUEL");
    // GENERAL (NON-FLEET) hides ETOPS scope chips; selecting 737-MAX 8 reveals them (both ON by default)
    await expect(
      page.locator("#studio-doc-etops-scope-group")
    ).toHaveCount(0);
    await page
      .locator(".studio-fleet-selector")
      .getByRole("button", { name: "737-MAX 8", exact: true })
      .click();
    await expect(
      page.locator("#studio-doc-etops-scope-group")
    ).toBeVisible();
    // Never render ETOPS SIGNIFICANT on DOCUMENTS
    await expect(
      page.locator("#studio-task-etops-significant-box")
    ).toHaveCount(0);
    // Uncheck NON-ETOPS -> ETOPS ONLY; attempting to also uncheck ETOPS is blocked with toast
    await page.click("#btn-studio-doc-scope-non-etops");
    await expect(
      page.locator("#btn-studio-doc-scope-non-etops")
    ).toHaveAttribute("aria-pressed", "false");
    await page.click("#btn-studio-doc-scope-etops");
    await expect(page.locator("#btn-studio-doc-scope-etops")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.fill(
      "#inp-studio-card-body",
      "VERIFY CROSSFEED VALVE INDICATION BEFORE ETOPS DISPATCH."
    );

    // Second card: NON-ETOPS ONLY
    await page.click("#btn-studio-new-card");
    await page.fill("#inp-studio-doc-title", "DOMESTIC FLUID CHECK");
    await page.selectOption("#sel-studio-doc-ata", "12 SERVICING");
    await page
      .locator(".studio-fleet-selector")
      .getByRole("button", { name: "737-MAX 8", exact: true })
      .click();
    await page.click("#btn-studio-doc-scope-etops");
    await page.fill(
      "#inp-studio-card-body",
      "STANDARD NON-ETOPS TURNAROUND SERVICING CHECK."
    );

    // 1D. Tab 4 — TASKS: shared ETOPS SIGNIFICANT task (ATA 79) + ETOPS ONLY task
    await page.click("#btn-studio-tab-tasks");
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "ENG #1 IDG OIL FILTER");
    await page.selectOption("#sel-studio-task-ata", "79 ENGINE OIL");
    await page
      .locator("#studio-task-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-MAX 8", exact: true })
      .click();

    // Full-text ETOPS SIGNIFICANT visible with live AUTO: YES (ATA 79)
    await expect(
      page.locator("#studio-task-etops-significant-box")
    ).toContainText("ETOPS SIGNIFICANT");
    await expect(page.locator("#studio-task-etops-sig-status")).toContainText(
      "AUTO: YES (ATA 79)"
    );
    // Unchecking [ ETOPS ] hides ETOPS SIGNIFICANT completely; re-checking restores it
    await page.click("#btn-studio-task-scope-etops");
    await expect(
      page.locator("#studio-task-etops-significant-box")
    ).toHaveCount(0);
    await page.click("#btn-studio-task-scope-etops");
    await expect(
      page.locator("#studio-task-etops-significant-box")
    ).toBeVisible();

    await page.selectOption("#sel-studio-task-loto-type", "cb");
    await page.fill("#inp-studio-task-loto-loc", "P6-2 A1");
    await page.fill("#inp-studio-task-loto-desc", "GEN 1 FIELD");
    await page.click("#btn-studio-add-loto-step");

    const eng1FanVal = await page
      .locator("#sel-studio-task-door-picker option", {
        hasText: "#1 ENG FAN COWLS"
      })
      .first()
      .getAttribute("value");
    expect(eng1FanVal).toBeTruthy();
    await page.selectOption("#sel-studio-task-door-picker", eng1FanVal!);
    await page.click("#btn-studio-add-cowl-step");

    // Second task: ETOPS ONLY
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "ETOPS APU AUTO-START");
    await page.selectOption("#sel-studio-task-ata", "49 APU");
    await page
      .locator("#studio-task-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-MAX 8", exact: true })
      .click();
    await page.click("#btn-studio-task-scope-non-etops");
    await page.selectOption("#sel-studio-task-loto-type", "cb");
    await page.fill("#inp-studio-task-loto-loc", "P6-1 B4");
    await page.fill("#inp-studio-task-loto-desc", "APU CTRL");
    await page.click("#btn-studio-add-loto-step");

    // 1E. Tab 7 — PACKAGE: compile .zip, verify fleet-roster.json outside manifest.json & 0 auth keys & 0 trace
    await page.click("#btn-studio-tab-package");
    await page.fill("#inp-studio-pack-version", "2026.12.11");
    const zipDownloadPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const zipDownload = await zipDownloadPromise;
    const zipPath = await zipDownload.path();
    expect(zipPath).toBeTruthy();
    const zipBuffer = await readFile(zipPath!);
    const unzipped = unzipSync(new Uint8Array(zipBuffer));

    expect(unzipped["manifest.json"]).toBeDefined();
    expect(unzipped["fleet-roster.json"]).toBeDefined();
    const manifestJsonStr = strFromU8(unzipped["manifest.json"]!);
    const rosterJsonStr = strFromU8(unzipped["fleet-roster.json"]!);
    const manifestObj = JSON.parse(manifestJsonStr) as Record<string, unknown>;
    expect(manifestObj.fleetRoster).toBeUndefined();
    expect(manifestObj.fleetRosterFile).toBe("fleet-roster.json");
    expect(manifestObj.fleetRosterCount).toBe(3);
    expect(manifestObj.etopsTailCount).toBe(2);

    const rawZipStr = zipBuffer.toString("utf8");
    for (const forbidden of [
      "DLCREW1:",
      "DLSPACE1:",
      "dl_eyJ",
      "crewToken",
      "crewGroupId",
      "crewSharePayload"
    ]) {
      expect(rawZipStr).not.toContain(forbidden);
      expect(manifestJsonStr).not.toContain(forbidden);
      expect(rosterJsonStr).not.toContain(forbidden);
    }

    const studioTrace = await page.evaluate(async () => {
      const dbs =
        typeof indexedDB.databases === "function"
          ? await indexedDB.databases()
          : [];
      return {
        ls: Object.keys(localStorage),
        ss: Object.keys(sessionStorage),
        idb: dbs.map((d) => d.name).filter(Boolean)
      };
    });
    expect(studioTrace).toEqual({ ls: [], ss: [], idb: [] });
    expect(studioPostLoadRequests).toEqual([]);

    // Also compile a v2 ETOPS DISABLED pack in Studio before leaving /#studio
    await page.click("#btn-studio-tab-company-profile");
    await page.click("#btn-studio-profile-etops-disabled");
    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#studio-fleet-subtabs")).toHaveCount(0);
    await page.click("#btn-studio-tab-package");
    await page.fill("#inp-studio-pack-version", "2026.12.12");
    const noEtopsDownloadPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const noEtopsDownload = await noEtopsDownloadPromise;
    const noEtopsZipBuffer = await readFile((await noEtopsDownload.path())!);

    // =========================================================================
    // PHASE 2: BLANK FIRST-RUN PROFILE PRE-LOCK ONBOARDING & MECHANIC FLOWS
    // =========================================================================
    recordStudioRequests = false;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    // Pre-lock PROFILE: identity inputs visible & blank, pre-lock Company Pack card visible
    await expect(page.locator("#prof-last-name")).toBeVisible();
    await expect(page.locator("#prof-first-initial")).toBeVisible();
    await expect(page.locator("#prof-station")).toBeVisible();
    await expect(page.locator("#profile-company-pack-card")).toBeVisible();
    await expect(
      page.locator("#btn-profile-scan-company-pack-qr")
    ).toBeVisible();

    const packChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-profile-import-company-pack");
    const packChooser = await packChooserPromise;
    await packChooser.setFiles({
      name: "downlock-pack-apex-line-etops-v2026.12.11.zip",
      mimeType: "application/zip",
      buffer: zipBuffer
    });

    const previewModal = page.locator(
      '[data-modal-id="company-pack-preview-modal"]'
    );
    await expect(previewModal).toBeVisible();
    await expect(
      page.locator("#company-pack-preview-profile")
    ).toContainText("OPERATED FLEETS: 737-800, 737-MAX 8");
    await expect(
      page.locator("#company-pack-preview-profile")
    ).toContainText("AMERICAN AIRLINES (AA)");
    await expect(
      page.locator("#company-pack-preview-profile")
    ).toContainText("FLEET ROSTER: 3 TAILS");
    await expect(
      page.locator("#company-pack-preview-profile")
    ).toContainText("ETOPS BY TAIL NUMBER (2 FLAGGED)");

    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await page.click("#btn-company-pack-done");

    // MY FLEETS & CARRIER FILTER pre-filled; LAST NAME / INITIAL / STATION remain blank & visible!
    await expect(page.locator("#prof-last-name")).toBeVisible();
    await expect(page.locator("#prof-last-name")).toHaveValue("");
    await expect(page.locator("#prof-first-initial")).toHaveValue("");
    await expect(page.locator("#prof-station")).toHaveValue("");
    await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);
    await expect(page.locator("#page-profile")).toContainText("AA");

    // Unlock PROFILE with personal identity
    await page.fill("#prof-last-name", "morgan");
    await page.fill("#prof-first-initial", "k");
    await page.fill("#prof-station", "dfw");
    await expect(page.locator("#profile-company-pack-card")).toBeHidden();

    // 2A. Priority-1 HOME search: non-matching nose "963" & foreign "C-FGDT" / "3501"
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "963");
    await expect(
      page.locator(".tail-match-btn").first()
    ).toContainText("N8712M");
    await expect(
      page.locator(".tail-match-btn").first()
    ).toContainText("NOSE 963");

    await page.fill("#home-tail-input", "3501");
    await expect(
      page.locator(".tail-match-btn").first()
    ).toContainText("C-FGDT");
    await page.fill("#home-tail-input", "C-FGDT");
    const cfgdtMatch = page.locator(".tail-match-btn").first();
    await expect(cfgdtMatch).toContainText("C-FGDT");
    await expect(cfgdtMatch).toContainText("737-MAX 8");
    await expect(cfgdtMatch).toContainText("ETOPS");
    await cfgdtMatch.click();

    // Auto-initialized FLEET TYPE (737-MAX 8) + ETOPS on AIRCRAFT OVERVIEW (still 1-tap overridable)
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "C-FGDT"
    );
    await expect(page.locator("#btn-ac-identity-fleet")).toHaveText(
      "737-MAX 8"
    );
    const etopsChip = page.locator("#page-overview .etops-flag");
    await expect(etopsChip).toHaveText("ETOPS");
    await etopsChip.click();
    await expect(etopsChip).toHaveText("NON-ETOPS");
    await etopsChip.click();
    await expect(etopsChip).toHaveText("ETOPS");

    // 2B. Automatic QUICK REF & Aircraft TASKS filtering + main LIBRARY SORT: ETOPS
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" })
      .click();
    await page.click("#btn-ac-quickref-sort"); // SORT: A-Z flat view
    await expect(page.locator("#page-quickref")).toContainText(
      "ETOPS FUEL CROSSFEED CHECK"
    );
    await expect(page.locator("#page-quickref")).not.toContainText(
      "DOMESTIC FLUID CHECK"
    );
    await page.click("#page-quickref .btn-back-ov");

    // Toggle to NON-ETOPS -> QUICK REF automatically swaps to NON-ETOPS ONLY + ALL
    await etopsChip.click();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" })
      .click();
    await expect(page.locator("#page-quickref")).toContainText(
      "DOMESTIC FLUID CHECK"
    );
    await expect(page.locator("#page-quickref")).not.toContainText(
      "ETOPS FUEL CROSSFEED CHECK"
    );
    await page.click("#page-quickref .btn-back-ov");
    await etopsChip.click();
    await expect(etopsChip).toHaveText("ETOPS");

    // Main LIBRARY shows all items with G-2 metadata + SORT: ETOPS
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-doc-sort"); // VIEW: ATA
    await page.click("#btn-lib-doc-sort"); // VIEW: A-Z
    await page.click("#btn-lib-doc-sort"); // SORT: ETOPS
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("SORT: ETOPS");
    await expect(page.locator("#page-library")).toContainText("ETOPS ONLY");
    await expect(page.locator("#page-library")).toContainText("NON-ETOPS ONLY");

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-task-sort"); // SORT: A-Z
    await page.click("#btn-lib-task-sort"); // SORT: ETOPS
    await expect(page.locator("#btn-lib-task-sort")).toHaveText("SORT: ETOPS");

    // 2C. Live ETOPS SIGNIFICANT task load: deferred 5s UNDO abort, then Flush-on-Proceed commit
    await page.locator("#rail-ac-list .rail-ac-btn", { hasText: "C-FGDT" }).click();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "TASKS" })
      .click();
    await page.click("#btn-ac-tasks-sort"); // SORT: A-Z flat view
    await expect(page.locator("#page-routines")).toContainText(
      "ENG #1 IDG OIL FILTER"
    );
    await expect(page.locator("#page-routines")).toContainText(
      "ETOPS APU AUTO-START"
    );

    // Tap task -> returns to OVERVIEW with 5s UNDO toast; ETOPS SIGNIFICANT not committed yet!
    await page
      .locator("#page-routines .routine-task-card", {
        hasText: "ENG #1 IDG OIL FILTER"
      })
      .click();
    await expect(page.locator("#ac-overview-etops-significant")).toBeHidden();
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#ac-overview-etops-significant")).toBeHidden();

    // Load again and commit via Flush-on-Proceed by tapping LOTO button
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "TASKS" })
      .click();
    await page
      .locator("#page-routines .routine-task-card", {
        hasText: "ENG #1 IDG OIL FILTER"
      })
      .click();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();

    await expect(page.locator("#loto-etops-significant")).toBeVisible();
    await expect(page.locator("#loto-etops-significant")).toContainText(
      "ETOPS SIGNIFICANT"
    );
    await expect(page.locator("#page-loto")).not.toContainText("_ETOPS_SIG");

    await page.click("#page-loto .btn-back-ov");
    await expect(page.locator("#ac-overview-etops-significant")).toBeVisible();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" })
      .click();
    await expect(page.locator("#cowls-etops-significant")).toBeVisible();
    await page.click("#page-cowls .btn-back-ov");

    // Verify non-truncating ETOPS SIGNIFICANT across 5 viewports x 3 themes (DARK / LIGHT / STEALTH)
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await page
        .locator("#rail-ac-list .rail-ac-btn", { hasText: "C-FGDT" })
        .click();
      for (const vp of [
        { width: 360, height: 800 },
        { width: 390, height: 844 },
        { width: 600, height: 1194 },
        { width: 844, height: 390 },
        { width: 834, height: 1194 }
      ]) {
        await page.setViewportSize(vp);
        const banner = page.locator("#ac-overview-etops-significant");
        await expect(banner).toBeVisible();
        await expect(banner).toContainText("ETOPS SIGNIFICANT");
        const clipped = await page.evaluate(() => {
          const el = document.querySelector(
            "#ac-overview-etops-significant .etops-significant-banner-text"
          ) as HTMLElement | null;
          if (!el) return true;
          return (
            el.scrollWidth > el.clientWidth + 1 ||
            document.documentElement.scrollWidth > window.innerWidth + 1
          );
        });
        expect(clipped).toBe(false);
      }
    }

    // Auto-clear back to calm ETOPS once stamped LOTO & Cowl/Door items are verified/closed
    await page.setViewportSize({ width: 834, height: 1194 });
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();
    await page.click("#page-loto .btn-success.btn-full");
    await page.getByRole("button", { name: "VERIFY ALL", exact: true }).click();
    // Cowl is still open -> ETOPS SIGNIFICANT stays active until cowl is also latched
    await expect(page.locator("#ac-overview-etops-significant")).toBeVisible();

    await page
      .locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" })
      .click();
    await page.click("#page-cowls .btn-success.btn-full");
    await page.getByRole("button", { name: "VERIFY ALL", exact: true }).click();
    await expect(page.locator("#ac-overview-etops-significant")).toBeHidden();
    await expect(etopsChip).toHaveText("ETOPS");

    // Shared task on NON-ETOPS tail stays 100% quiet/unlit
    await etopsChip.click();
    await expect(etopsChip).toHaveText("NON-ETOPS");
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "TASKS" })
      .click();
    await page
      .locator("#page-routines .routine-task-card", {
        hasText: "ENG #1 IDG OIL FILTER"
      })
      .click();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();
    await expect(page.locator("#loto-etops-significant")).toBeHidden();
    await page.click("#page-loto .btn-back-ov");
    await expect(page.locator("#ac-overview-etops-significant")).toBeHidden();

    // 2D. Install NO ETOPS v2 pack over ETOPS v1 pack: preserves mechanic identity & releases ETOPS lock while keeping SHOW active (freely toggleable)
    await page.click("#rail-btn-profile");
    await expect(page.locator("#btn-etops-control-hide")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await expect(page.locator("#profile-etops-pack-lock-note")).toBeVisible();
    const v2ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-workspace-restore-backup");
    const v2Chooser = await v2ChooserPromise;
    await v2Chooser.setFiles({
      name: "downlock-pack-apex-line-etops-v2026.12.12.zip",
      mimeType: "application/zip",
      buffer: noEtopsZipBuffer
    });
    await page.click("#btn-company-pack-install");
    await page.click("#btn-company-pack-done");

    await expect(page.locator("#prof-last-name")).toHaveValue("MORGAN");
    await expect(page.locator("#prof-first-initial")).toHaveValue("K");
    await expect(page.locator("#prof-station")).toHaveValue("DFW");
    await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);
    await expect(page.locator("#btn-etops-control-hide")).not.toHaveAttribute(
      "aria-disabled"
    );
    await expect(page.locator("#profile-etops-pack-lock-note")).toBeHidden();

    // Active ETOPS tail keeps chip visible until mechanic manually toggles HIDE
    await page.locator("#rail-ac-list .rail-ac-btn", { hasText: "C-FGDT" }).click();
    await expect(etopsChip).toBeVisible();

    await page.click("#rail-btn-profile");
    await page.click("#btn-etops-control-hide");
    await expect(page.locator("#btn-etops-control-hide")).toHaveClass(/active/);
    await page.locator("#rail-ac-list .rail-ac-btn", { hasText: "C-FGDT" }).click();
    await expect(etopsChip).toBeHidden();

    // Manually override ETOPS CONTROL back to SHOW
    await page.click("#rail-btn-profile");
    await page.click("#btn-etops-control-show");
    await page.locator("#rail-ac-list .rail-ac-btn", { hasText: "C-FGDT" }).click();
    await expect(etopsChip).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
