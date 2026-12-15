import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  addHomeNote,
  initHomeWorkspaceStore
} from "@entities/home-workspace/store";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import {
  assembleTechnicalDiagnostics,
  formatDiagnosticsReportText
} from "@features/feedback/diagnostics-report";
import {
  MAX_PENDING_BUG_REPORTS,
  PENDING_BUG_REPORTS_PREFS_KEY,
  enqueuePendingBugReport,
  flushPendingBugReports,
  loadPendingBugReports
} from "@features/feedback/pending-reports";
import {
  formatFeedbackItemForBugTriageMarkdown,
  type AdminFeedbackItem
} from "@pages/admin/desktop-admin-panels";
import {
  buildStudioDiagnosticsReport,
  clearStudioDiagnosticErrors,
  recordStudioDiagnosticError
} from "@pages/studio/studio-diagnostics";
import {
  createBlankStudioPack,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioActiveTab
} from "@pages/studio/studio-state";
import { IDB_STORES } from "@shared/config/constants";
import {
  APP_BUILD_ID,
  MAX_DIAG_BREADCRUMBS,
  MAX_DIAG_ERRORS,
  clearDiagnosticEvents,
  getDiagnosticBreadcrumbs,
  getDiagnosticEvents,
  getLastApiCorrelation,
  normalizeDiagnosticPath,
  recordBreadcrumb,
  recordDiagnosticError,
  scrubDiagnosticText
} from "@shared/lib/diagnostics";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { idbGet } from "@shared/storage/idb";

describe("Build Queue #35 — Q35.2 / Q35.3 Zero-PII Diagnostics, Option B Offline Queue, Studio Diagnostics, Triage Markdown & Chakra Petch Asset", () => {
  beforeEach(async () => {
    window.location.hash = "";
    clearDiagnosticEvents();
    clearStudioDiagnosticErrors();
    resetStudioVolatileState();
    await purgeAllLocalDeviceStorage();
    await initProfileStore();
    await initHomeWorkspaceStore();
    await initAircraftStore();
  });

  afterEach(() => {
    window.location.hash = "";
    vi.restoreAllMocks();
  });

  it("caps ring buffers (25 breadcrumbs / 15 errors), normalizes paths, scrubs PII/tokens/tails, and captures cf-ray & X-Request-Id on failed API responses", async () => {
    expect(APP_BUILD_ID).toMatch(/^2\.0\.0\+([0-9a-f]{7}|dev)$/);

    for (let i = 1; i <= 32; i++) {
      recordBreadcrumb(`NAV:page_${i - 1}->page_${i}`);
    }
    const crumbs = getDiagnosticBreadcrumbs();
    expect(crumbs).toHaveLength(MAX_DIAG_BREADCRUMBS);
    expect(crumbs[0]?.event).toBe("NAV:page_7->page_8");
    expect(crumbs[24]?.event).toBe("NAV:page_31->page_32");

    for (let i = 1; i <= 21; i++) {
      recordDiagnosticError("SCOPE", `CODE_${i}`, 500);
    }
    const errs = getDiagnosticEvents();
    expect(errs).toHaveLength(MAX_DIAG_ERRORS);
    expect(errs[0]?.code).toBe("CODE_7");
    expect(errs[14]?.code).toBe("CODE_21");

    expect(
      normalizeDiagnosticPath(
        "https://downlockhud.app/api/aircraft/N8918Q/update?token=secret&foo=bar#hash"
      )
    ).toBe("/api/aircraft/:tail/update");
    expect(
      normalizeDiagnosticPath(
        "/api/groups/9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d/rotate?force=1"
      )
    ).toBe("/api/groups/:id/rotate");
    expect(normalizeDiagnosticPath("/api/faa-shard/87?v=1")).toBe(
      "/api/faa-shard/:shard"
    );

    const scrubbed = scrubDiagnosticText(
      "Auth Bearer eyJhbGciOi dl_session_998877 DLCREW1:Z:abc DLSPACE1:K:xyz DL-4829-KILO pilot@carrier.com tail N8918Q C-FGDT 9V-SMA"
    );
    expect(scrubbed).not.toMatch(
      /eyJhbGciOi|dl_session|DLCREW1|DLSPACE1|DL-4829-KILO|pilot@carrier\.com|N8918Q|C-FGDT|9V-SMA/
    );
    expect(scrubbed).toContain("[REDACTED]");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: "UPSTREAM WEATHER ERROR", code: "WX_502" }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "cf-ray": "8faabbcc1122-DFW",
            "x-request-id": "req_wx_9001"
          }
        }
      )
    );
    await expect(
      apiFetchJson("/api/weather?station=KDAL")
    ).rejects.toBeInstanceOf(ApiError);

    expect(getLastApiCorrelation()).toMatchObject({
      path: "/api/weather",
      status: 502,
      cfRay: "8faabbcc1122-DFW",
      requestId: "req_wx_9001"
    });
  });

  it("assembles strictly Zero-PII technical diagnostics (counts only — zero mechanic name, station, tail #, notes, or raw User-Agent)", async () => {
    await updateProfile({
      lastName: "KOWALSKI",
      firstInitial: "M",
      station: "KDAL",
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-800"]
      }
    });
    await openOrFocusAircraftTab("N8918Q", { autoFetchFlight: false });
    await addHomeNote("CHECK #2 ENGINE IDG SERVICING", "KOWALSKI M");

    const snap = await assembleTechnicalDiagnostics();
    expect(snap.openTailsCount).toBe(1);
    const text = formatDiagnosticsReportText(snap);
    const fullBlob = JSON.stringify(snap) + "\n" + text;

    for (const forbidden of [
      "KOWALSKI",
      "KDAL",
      "N8918Q",
      "IDG SERVICING",
      "Mozilla/5.0"
    ]) {
      expect(fullBlob).not.toContain(forbidden);
    }
    expect(text).toContain("DOWNLOCK HUD DIAGNOSTICS");
    expect(text).toContain("TAILS=1");
  });

  it("enforces Option B pending_bug_reports_v1 <= 5 cap, deduplicated online flush, /#studio Zero-Trace no-op, and CLEAR LOCAL STORAGE wipe", async () => {
    const snap = await assembleTechnicalDiagnostics();

    for (let i = 1; i <= 6; i++) {
      const res = await enqueuePendingBugReport({
        type: i % 2 === 0 ? "suggestion" : "bug",
        area: "TOOL BOX",
        flags: { offline: true },
        description: `Offline queued report #${i} on N8918Q`,
        includeDiagnostics: true,
        diagnostics: snap
      });
      if (i <= 5) {
        expect(res.droppedOldest).toBe(false);
        expect(res.pendingCount).toBe(i);
      } else {
        expect(res.droppedOldest).toBe(true);
        expect(res.pendingCount).toBe(MAX_PENDING_BUG_REPORTS);
      }
    }

    const rawStored = await idbGet<{
      readonly items: readonly { readonly description: string }[];
    }>(IDB_STORES.PROFILE_PREFS, PENDING_BUG_REPORTS_PREFS_KEY);
    expect(rawStored?.items).toHaveLength(5);
    expect(rawStored?.items[0]?.description).toContain("#2");
    expect(rawStored?.items[0]?.description).not.toContain("N8918Q");
    expect(rawStored?.items[4]?.description).toContain("#6");

    // Guardrail #1: strictly no-op while /#studio is active (0 network calls, 0 IDB reads)
    window.location.hash = "#/studio";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const studioFlush = await flushPendingBugReports();
    expect(studioFlush.sentCount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await loadPendingBugReports()).toEqual([]);

    // Switch back to mechanic workspace and flush online
    window.location.hash = "";
    fetchSpy.mockImplementation(async () =>
      new Response(
        JSON.stringify({ ok: true, id: "fb_1", reportCode: "DL-K7P9" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" }
        }
      )
    );
    const [flushA, flushB] = await Promise.all([
      flushPendingBugReports(),
      flushPendingBugReports()
    ]);
    expect(flushA.sentCount).toBe(5);
    expect(flushB.sentCount).toBe(5);
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(await loadPendingBugReports()).toHaveLength(0);

    // Enqueue 1 more and verify CLEAR LOCAL STORAGE wipes pending_bug_reports_v1
    await enqueuePendingBugReport({
      type: "bug",
      description: "Wipe test report",
      includeDiagnostics: false
    });
    expect(await loadPendingBugReports()).toHaveLength(1);
    await purgeAllLocalDeviceStorage();
    expect(await loadPendingBugReports()).toHaveLength(0);
    expect(
      await idbGet(IDB_STORES.PROFILE_PREFS, PENDING_BUG_REPORTS_PREFS_KEY)
    ).toBeUndefined();
  });

  it("formats zero-trace /#studio diagnostics, bug-triage Markdown (including legacy items), and verifies Chakra Petch wOF2 font asset", () => {
    const pack = createBlankStudioPack("CONFIDENTIAL AIRLINE MASTER PACK");
    pack.companyProfile.companyFleets = ["737-800", "737-MAX8"];
    openStudioPackInMemory(pack, "package");
    setStudioActiveTab("package");
    recordStudioDiagnosticError(
      "ZIP_OPEN",
      "Corrupt entry inside C:\\Packs\\secret-airline-pack.zip for N8918Q dl_tok999"
    );

    const studioReport = buildStudioDiagnosticsReport();
    expect(studioReport).toContain("ACTIVE_VIEW: PACKAGE");
    expect(studioReport).toContain("FLEETS=2");
    expect(studioReport).toContain("[FILE_REDACTED]");
    expect(studioReport).not.toContain("CONFIDENTIAL AIRLINE MASTER PACK");
    expect(studioReport).not.toContain("secret-airline-pack.zip");
    expect(studioReport).not.toContain("N8918Q");
    expect(studioReport).not.toContain("dl_tok999");

    const structuredItem: AdminFeedbackItem = {
      id: "fb_100",
      reportCode: "DL-R4M8",
      type: "bug",
      area: "CREW COMMS",
      flags: { offline: true, always: true },
      description: "PTT button stuck after reconnect",
      createdAt: Date.UTC(2026, 11, 15, 4, 30, 0),
      diagnostics: {
        build: "2.0.0+3b3fa49",
        env: "staging",
        swState: "active",
        swCacheVersion: "84f2526c30a4",
        platform: "iPadOS Standalone PWA",
        displayMode: "STANDALONE",
        viewport: "834x1194 portrait @2x",
        uiScale: 100,
        theme: "dark",
        online: true,
        storageBackend: "opfs",
        storagePersisted: true,
        quotaPct: 2.1,
        usedMb: "4.2",
        privateMode: false,
        lastBackupDaysAgo: 1,
        activePage: "comms",
        activeModal: null,
        openTailsCount: 1,
        libraryDocsCount: 5,
        tasksCount: 2,
        pendingOutboxCount: 0,
        commsState: "live",
        voiceMode: "ptt",
        companyPackInstalled: false,
        companyPackSchemaVersion: null,
        etopsEnabled: true,
        breadcrumbs: [{ event: "WS:close:1006", atUtc: "04:29:50Z" }],
        errors: [
          { scope: "WS", code: "ABRUPT_DROP", status: 1006, atUtc: "04:29:50Z" }
        ],
        apiCorrelation: {
          path: "/api/room/ws-ticket",
          status: 503,
          cfRay: "8f778899-DFW",
          requestId: "req_ticket_3",
          atUtc: "04:29:52Z"
        }
      }
    };
    const md = formatFeedbackItemForBugTriageMarkdown(structuredItem);
    expect(md).toContain("## DownLock HUD Bug Triage — DL-R4M8");
    expect(md).toContain("BUG • CREW COMMS");
    expect(md).toContain("OFFLINE, ALWAYS");
    expect(md).toContain("2.0.0+3b3fa49 (staging)");
    expect(md).toContain("8f778899-DFW");
    expect(md).toContain("req_ticket_3");

    // Legacy stored feedback item without reportCode / area / diagnostics
    const legacyMd = formatFeedbackItemForBugTriageMarkdown({
      id: "fb_legacy_1",
      category: "FEATURE",
      title: "DARK COCKPIT",
      message: "Keep timers quiet",
      createdAt: Date.UTC(2026, 10, 1, 12, 0, 0)
    });
    expect(legacyMd).toContain("fb_legacy_1");
    expect(legacyMd).toContain("SUGGESTION");
    expect(legacyMd).toContain("DARK COCKPIT — Keep timers quiet");

    // Verify self-hosted SIL OFL Chakra Petch Bold woff2 binary & retired downlock-wordmark.svg deletion
    const fontPath = resolve(process.cwd(), "public/fonts/chakra-petch-700.woff2");
    const oldSvgPath = resolve(process.cwd(), "public/downlock-wordmark.svg");
    expect(existsSync(fontPath)).toBe(true);
    expect(existsSync(oldSvgPath)).toBe(false);
    const fontBytes = readFileSync(fontPath);
    expect(fontBytes.byteLength).toBeGreaterThan(500);
    expect(fontBytes.byteLength).toBeLessThan(8_000);
    expect(Array.from(fontBytes.subarray(0, 4))).toEqual([
      0x77, 0x4f, 0x46, 0x32
    ]);
  });
});
