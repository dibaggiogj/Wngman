import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addAircraftLotoItem,
  addAircraftNote,
  closeOutAircraftTab,
  handleRemoteAircraftCloseout,
  initAircraftStore,
  openOrFocusAircraftTab,
  setAircraftFleet,
  tapAircraftCowlDoorCard,
  toggleAircraftArea,
  toggleAircraftLotoItem,
  toggleAircraftNote,
  updateAircraftFields
} from "@entities/aircraft/store";
import {
  createDocFolder,
  getAllDocFolders,
  getQuickRefDocsForFleet,
  initDocsStore,
  planImportedFoldersMerge,
  saveTextCardDocument
} from "@entities/docs/store";
import {
  createDefaultQuickPings,
  getQuickPings,
  initQuickPingsStore,
  MAX_QUICK_PINGS,
  QUICK_PING_MAX_CHARS,
  resetQuickPingsToDefaults,
  sanitizeQuickPingLabel,
  sanitizeQuickPingList,
  saveQuickPings
} from "@entities/profile/quick-pings";
import {
  buildShiftRecapFromAircraft,
  clearWorkHistoryShiftRecaps,
  getShiftRecapByHistoryId,
  initShiftRecapsStore,
  pruneShiftRecaps30Days,
  recordAircraftShiftRecap
} from "@entities/profile/shift-recaps";
import {
  formatLocalHistoryWindowDisplay,
  formatLocalShiftRecapPlainText
} from "@pages/profile/profile-device-history";
import {
  getWorkHistoryGroupedByDate,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import {
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  buildWorkspaceBackupPayload,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { sendCommsQuickPing } from "@features/crew-comms/comms-client";
import {
  renderLinkedQuickRefCardBody,
  tokenizeQuickRefCardBody,
  validateSafeExternalHttpsUrl
} from "@features/doc-viewer/card-linkifier";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";

describe("Build Queue #17 — Quick-Pings (Q17.1), Shift Recaps (Q17.2) & Library Folders / Auto-Links (Q17.3)", () => {
  beforeEach(async () => {
    document.body.innerHTML = "";
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await updateProfile({
      lastName: "JONES",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    await Promise.all([
      initQuickPingsStore(),
      initShiftRecapsStore(),
      initDocsStore(),
      initAircraftStore()
    ]);
  });

  it("Q17.1: seeds 7 starter Quick-Pings (omitting NEED HANDS), enforces 18-char & 10-chip caps, round-trips in .json & downlock-backup.zip, and blocks offline queueing", async () => {
    const defaults = getQuickPings();
    expect(defaults).toHaveLength(7);
    expect(defaults.map((c) => `${c.color}:${c.label}`)).toEqual([
      "green:CLEAR",
      "green:COPY",
      "green:READY",
      "amber:STAND BY",
      "amber:HOLD",
      "amber:ON MY WAY",
      "red:STOP / ABORT"
    ]);
    expect(createDefaultQuickPings().some((c) => c.label.includes("NEED HANDS"))).toBe(false);

    // 18-char uppercase sanitizer + bidi/control stripping + 10-chip max
    expect(sanitizeQuickPingLabel("  \u202Ehyd   pressurized now!! ")).toBe(
      "HYD PRESSURIZED NO"
    );
    expect(sanitizeQuickPingLabel("12345678901234567890").length).toBe(
      QUICK_PING_MAX_CHARS
    );

    const twelveInputs = Array.from({ length: 12 }, (_, idx) => ({
      id: `qp_custom_${idx}`,
      label: `  ping ${idx + 1} `,
      color: (idx % 2 === 0 ? "green" : "neutral") as "green" | "neutral"
    }));
    const saved = await saveQuickPings(twelveInputs);
    expect(saved).toHaveLength(MAX_QUICK_PINGS);
    expect(saved[0]?.label).toBe("PING 1");

    // Empty / corrupted list falls back safely to 7 defaults (never 0 chips)
    expect(sanitizeQuickPingList([], true)).toHaveLength(7);

    // Workspace .json backup round-trip + backward compatibility when quickPings omitted
    const jsonPayload = buildWorkspaceBackupPayload();
    expect(jsonPayload.quickPings).toHaveLength(MAX_QUICK_PINGS);
    const jsonFile = new File([JSON.stringify(jsonPayload)], "workspace.json", {
      type: "application/json"
    });

    await resetQuickPingsToDefaults();
    expect(getQuickPings()).toHaveLength(7);

    const inspectedJson = await inspectBackupFile(jsonFile);
    await applyInspectedBackup(inspectedJson);
    expect(getQuickPings()).toHaveLength(MAX_QUICK_PINGS);
    expect(getQuickPings()[9]?.label).toBe("PING 10");

    // Unified downlock-backup.zip round-trip
    await saveQuickPings([
      { id: "qp_a", label: "BRAKES SET", color: "green" },
      { id: "qp_b", label: "CHOCKS IN", color: "amber" },
      { id: "qp_c", label: "STOP / ABORT", color: "red" }
    ]);
    const zipBytes = await buildUnifiedFullBackupZipBytes();
    const zipFile = new File([zipBytes as BlobPart], "downlock-backup.zip", {
      type: "application/zip"
    });

    await resetQuickPingsToDefaults();
    expect(getQuickPings()).toHaveLength(7);

    const inspectedZip = await inspectBackupFile(zipFile);
    await applyInspectedBackup(inspectedZip);
    expect(getQuickPings().map((c) => `${c.color}:${c.label}`)).toEqual([
      "green:BRAKES SET",
      "amber:CHOCKS IN",
      "red:STOP / ABORT"
    ]);

    // Legacy backup omitting quickPings remains 100% valid without clobbering
    const { quickPings: _omitted, ...legacyJson } = buildWorkspaceBackupPayload();
    const legacyFile = new File([JSON.stringify(legacyJson)], "legacy.json", {
      type: "application/json"
    });
    const inspectedLegacy = await inspectBackupFile(legacyFile);
    await applyInspectedBackup(inspectedLegacy);
    expect(getQuickPings()).toHaveLength(3);

    // Strictly ONLINE-ONLY: disconnected room rejects sendCommsQuickPing with toast and zero queueing
    const sentOffline = sendCommsQuickPing("CLEAR", "green");
    expect(sentOffline).toBe(false);
    expect(document.getElementById("downlock-toast")?.textContent).toBe(
      "OFFLINE — REQUIRES SIGNAL"
    );
  });

  it("Q17.2: captures strict text-only shift recaps on both local & remote peer closeout, omits photos/flight/LOTO/cowls, purges at 30d, and excludes recaps from .json & .zip backups", async () => {
    // 1. Direct builder allowlist check against an object with sensitive/excluded fields
    const built = buildShiftRecapFromAircraft(
      "hist_1",
      {
        tail: "n8712l",
        fleet: "737-800",
        area: "HGR",
        createdAt: Date.UTC(2026, 11, 9, 1, 15, 0),
        notes: [
          { text: "hyd b qty checked", done: true },
          { text: "walkaround complete", done: false }
        ],
        ...({
          flight: "WN1423",
          gate: "C19",
          photos: [{ id: "ph_secret", opfsPath: "downlock/ac-photos/secret.webp" }],
          loto: [{ id: "l1", location: "P18-2 B5", description: "SECRET LOTO" }],
          cowlDoorStates: { eng1_core: "latched" },
          openedHistory: ["#1 ENG FAN / CORE COWLS"]
        } as Record<string, unknown>)
      },
      Date.UTC(2026, 11, 9, 4, 42, 0)
    );

    expect(Object.keys(built).sort()).toEqual([
      "area",
      "checklist",
      "closedAt",
      "fleet",
      "historyId",
      "openedAt",
      "tail"
    ]);
    const formatted = formatLocalShiftRecapPlainText(
      { tail: "N8712L", closedAt: built.closedAt, station: "DAL" },
      built
    );
    expect(formatted).toContain("TAIL: N8712L");
    expect(formatted).toContain("FLEET: 737-800");
    expect(formatted).toContain("LINE / HGR: HGR");
    // 2026-12-09 01:15Z -> 04:42Z in DAL (CST, UTC-6) = 2026-12-08 19:15 -> 22:42 (03H 27M), zero trailing Z
    expect(formatted).toContain("2026-12-08 19:15 -> 22:42 (03H 27M)");
    expect(formatted).not.toMatch(/\d{2}:\d{2}Z\b/);
    expect(formatted).toContain("[x] HYD B QTY CHECKED");
    expect(formatted).toContain("[ ] WALKAROUND COMPLETE");
    expect(formatted).not.toContain("WN1423");
    expect(formatted).not.toContain("C19");
    expect(formatted).not.toContain("SECRET LOTO");
    expect(formatted).not.toContain("COWL");

    // Midnight 00:xx h23 check across local date rollover (23:50 -> 00:15 next day)
    expect(
      formatLocalHistoryWindowDisplay(
        Date.UTC(2026, 11, 9, 5, 50, 0),
        Date.UTC(2026, 11, 9, 6, 15, 0),
        "DAL"
      )
    ).toBe("2026-12-08 23:50 → 2026-12-09 00:15 (00H 25M)");

    // Legacy entry lacking recap formats cleanly in local 24h without crash or trailing Z
    const legacyText = formatLocalShiftRecapPlainText({
      tail: "N702WN",
      closedAt: Date.UTC(2026, 11, 8, 22, 5, 0),
      station: "DAL"
    });
    expect(legacyText).toContain("TAIL: N702WN");
    expect(legacyText).toContain("FLEET: ---");
    expect(legacyText).toContain("2026-12-08 16:05");

    // 2. Local closeout capture
    const opened1 = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    const ac1 = opened1.aircraft!;
    await setAircraftFleet(ac1.id, "737-800");
    await toggleAircraftArea(ac1.id); // LINE -> HGR
    await updateAircraftFields(ac1.id, { flight: "WN999", gate: "A4" });
    const note1 = await addAircraftNote(ac1.id, "BORESCOPE PLUG TORQUED");
    await toggleAircraftNote(ac1.id, note1!.id);
    await addAircraftNote(ac1.id, "LOGBOOK SIGN-OFF");
    const loto1 = await addAircraftLotoItem(ac1.id, {
      type: "cb",
      location: "P6-1 A1",
      description: "IGNITION L"
    });
    await toggleAircraftLotoItem(ac1.id, loto1!.id);
    await tapAircraftCowlDoorCard(ac1.id, "eng1_fan");
    await tapAircraftCowlDoorCard(ac1.id, "eng1_fan");

    const closeRes = await closeOutAircraftTab(ac1.id);
    expect(closeRes.ok).toBe(true);

    // 3. Peer remote closeout capture
    const opened2 = await openOrFocusAircraftTab("N963WN", { autoFetchFlight: false });
    const ac2 = opened2.aircraft!;
    await setAircraftFleet(ac2.id, "737-800");
    await addAircraftNote(ac2.id, "REMOTE PEER TURN NOTE");
    const remoteClosedAt = Date.now();
    const didRemoteClose = await handleRemoteAircraftCloseout("N963WN", "KDAL", {
      closedTurnId: ac2.turnId,
      closedAt: remoteClosedAt,
      isLiveEvent: true,
      wasSyncedToRoom: true
    });
    expect(didRemoteClose).toBe(true);

    const allEntries = getWorkHistoryGroupedByDate().flatMap((g) => g.entries);
    const localHist = allEntries.find((e) => e.tail === "N8712L")!;
    const remoteHist = allEntries.find((e) => e.tail === "N963WN")!;
    expect(localHist).toBeDefined();
    expect(remoteHist).toBeDefined();

    const localRecap = getShiftRecapByHistoryId(localHist.id)!;
    expect(localRecap.area).toBe("HGR");
    expect(localRecap.fleet).toBe("737-800");
    expect(localRecap.checklist).toEqual([
      { text: "LOGBOOK SIGN-OFF", done: false },
      { text: "BORESCOPE PLUG TORQUED", done: true }
    ]);

    const remoteRecap = getShiftRecapByHistoryId(remoteHist.id)!;
    expect(remoteRecap.tail).toBe("N963WN");
    expect(remoteRecap.checklist).toEqual([
      { text: "REMOTE PEER TURN NOTE", done: false }
    ]);

    // 4. Verify recaps are strictly EXCLUDED from Workspace .json and unified downlock-backup.zip
    const wsJsonString = JSON.stringify(buildWorkspaceBackupPayload());
    expect(wsJsonString).not.toContain("BORESCOPE PLUG TORQUED");
    expect(wsJsonString).not.toContain("REMOTE PEER TURN NOTE");
    expect(wsJsonString).not.toContain("work_history_recaps");

    const fullZipBytes = await buildUnifiedFullBackupZipBytes();
    const extracted = unzipSync(fullZipBytes);
    const zipWorkspaceStr = strFromU8(extracted["workspace.json"]!);
    const zipManifestStr = strFromU8(extracted["manifest.json"]!);
    expect(zipWorkspaceStr).not.toContain("BORESCOPE PLUG TORQUED");
    expect(zipWorkspaceStr).not.toContain("REMOTE PEER TURN NOTE");
    expect(zipManifestStr).not.toContain("BORESCOPE PLUG TORQUED");

    // 5. 30-day auto-purge + clear helper
    const oldTs = Date.now() - LIMITS.WORK_HISTORY_RETENTION_MS - 60_000;
    await recordAircraftShiftRecap("hist_expired", { tail: "N111EX" }, oldTs);
    expect(getShiftRecapByHistoryId("hist_expired")).toBeUndefined();
    await pruneShiftRecaps30Days(Date.now() + LIMITS.WORK_HISTORY_RETENTION_MS + 60_000);
    expect(getShiftRecapByHistoryId(localHist.id)).toBeUndefined();
    await clearWorkHistoryShiftRecaps();
  });

  it("Q17.3 + Q17B.1: starts with 0 pre-seeded root folders while preserving user folders, deduplicates .zip folder merges, isolates GENERAL from QUICK REF, and auto-links valid tel: & https:// in Quick Ref cards", async () => {
    // 1. Fresh boot no longer pre-seeds BOOKMARKS / PHONE BOOK root folders (superseded by Q17B.1 PHONE & LINKS views)
    expect(getAllDocFolders()).toEqual([]);

    // Re-initializing docs store keeps existing user-created folders intact (zero auto-deletion)
    const customStationFolder = await createDocFolder({ name: "STATION DIRECTORY" });
    await initDocsStore();
    expect(getAllDocFolders().map((f) => `${f.name}:${f.parentId ?? "ROOT"}`)).toEqual([
      "STATION DIRECTORY:ROOT"
    ]);

    // Case-insensitive .zip folder merge creates zero duplicate folders
    const mergedPlan = planImportedFoldersMerge(getAllDocFolders(), [
      { id: "imp_sd", name: "  station directory ", parentId: null },
      { id: "imp_sub", name: "VENDOR DESKS", parentId: "imp_sd" }
    ]);
    expect(mergedPlan.nextFolders.filter((f) => f.parentId === null).map((f) => f.name)).toEqual([
      "STATION DIRECTORY"
    ]);
    expect(mergedPlan.newlyCreated.map((f) => f.name)).toEqual(["VENDOR DESKS"]);

    // GENERAL station card stays strictly out of fleet QUICK REF and preserves mixed-case prose, notes & URL query casing
    const savedCard = await saveTextCardDocument({
      title: "DAL STATION CONTACTS",
      ataChapter: "GENERAL",
      isGeneral: true,
      effectivity: [],
      folderId: customStationFolder.id,
      notes: "Call MCC lead before towing.",
      cardBody:
        "MCC Desk: (214) 555-0199\nPortal: [FAA DRS](https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9)"
    });
    expect(getQuickRefDocsForFleet("737-800")).toHaveLength(0);
    expect(savedCard.notes).toBe("Call MCC lead before towing.");
    expect(savedCard.cardBody).toContain("MCC Desk: (214) 555-0199");
    expect(savedCard.cardBody).toContain(
      "Portal: [FAA DRS](https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9)"
    );

    // 2. Positive & Negative Aviation Phone Number Tokenization
    const sampleText = [
      "LOCAL: 555-1234 | DESK: (214) 555-0199 | CELL: 214-555-0199",
      "TOLL: 1-800-555-0199 | INTL: +1 800-555-0199 | DOT: 214.555.0199",
      "PARTS: BACB30-1234, NAS1149-0463P, MS21042-4, P/N 123-4567, P/N: 555-1234",
      "TAILS: N8712Q, 9V-SMA | CB: CBP-2 5E5, P18-2 | ATA: 27-51-00, ATA 32-11-01"
    ].join("\n");

    const tokens = tokenizeQuickRefCardBody(sampleText);
    const phoneMatches = tokens.filter((t) => t.kind === "phone");
    expect(phoneMatches.map((p) => (p.kind === "phone" ? p.display : ""))).toEqual([
      "555-1234",
      "(214) 555-0199",
      "214-555-0199",
      "1-800-555-0199",
      "+1 800-555-0199",
      "214.555.0199"
    ]);
    expect(phoneMatches.map((p) => (p.kind === "phone" ? p.telHref : ""))).toEqual([
      "tel:5551234",
      "tel:+12145550199",
      "tel:+12145550199",
      "tel:+18005550199",
      "tel:+18005550199",
      "tel:+12145550199"
    ]);

    // 3. Strict HTTPS InfoSec Allowlist & Pure-DOM Rendering (0 innerHTML)
    const jsPayload = `${"java"}${"script:"}alert(1)`;
    expect(validateSafeExternalHttpsUrl("https://drs.faa.gov/browse").ok).toBe(true);
    expect(validateSafeExternalHttpsUrl("HTTPS://BOEING.COM/PORTAL").ok).toBe(true);
    for (const blocked of [
      "http://drs.faa.gov/browse",
      jsPayload,
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
      "mailto:test@example.com",
      "https://user:pass@drs.faa.gov/",
      "https://drs.faa.gov:8443/portal",
      "https://intranet/manuals",
      "https://localhost/api",
      "https://127.0.0.1/admin",
      "https://10.0.0.5/portal",
      "https://192.168.1.1/router",
      "https://100.64.10.5/cgnat",
      "https://[::1]/loopback",
      "https://[fe80::1]/linklocal",
      "https://[fd00::1]/ula"
    ]) {
      expect(validateSafeExternalHttpsUrl(blocked).ok, `Expected blocked: ${blocked}`).toBe(
        false
      );
    }

    const host = document.createElement("pre");
    renderLinkedQuickRefCardBody(
      host,
      [
        "SAFE RAW: https://drs.faa.gov/browse.",
        "SAFE MD: [\u202EFAA\u200B PORTAL](https://drs.faa.gov/manuals?id=AbC)",
        `UNSAFE: http://evil.example.com [XSS](${jsPayload}) <img src=x onerror=alert(1)>`
      ].join("\n")
    );

    expect(host.querySelectorAll("img, script, iframe")).toHaveLength(0);
    const urlChips = host.querySelectorAll<HTMLButtonElement>(".card-url-chip");
    expect(urlChips).toHaveLength(2);
    expect(urlChips[0]?.dataset.urlHost).toBe("drs.faa.gov");
    expect(urlChips[0]?.dataset.urlHref).toBe("https://drs.faa.gov/browse");
    // Bidi & zero-width chars stripped from markdown label
    expect(urlChips[1]?.textContent).toBe("FAA PORTAL");
    expect(urlChips[1]?.dataset.urlHref).toBe("https://drs.faa.gov/manuals?id=AbC");
  });

  it("Q34.2: scopes #btn-comms-ptt contextmenu suppression strictly to PTT button and removes listeners on unmountCommsPage()", async () => {
    const { mountCommsPage, unmountCommsPage } = await import("@pages/comms/comms-page");
    const container = document.createElement("section");
    document.body.appendChild(container);

    mountCommsPage(container);
    const pttBtn = container.querySelector<HTMLButtonElement>("#btn-comms-ptt")!;
    const chatInput = container.querySelector<HTMLInputElement>(".comms-input-row input")!;
    expect(pttBtn).not.toBeNull();
    expect(chatInput).not.toBeNull();

    const pttCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    pttBtn.dispatchEvent(pttCtx);
    expect(pttCtx.defaultPrevented).toBe(true);

    const chatCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    chatInput.dispatchEvent(chatCtx);
    expect(chatCtx.defaultPrevented).toBe(false);

    unmountCommsPage();
    const afterUnmountCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    pttBtn.dispatchEvent(afterUnmountCtx);
    expect(afterUnmountCtx.defaultPrevented).toBe(false);
    container.remove();
  });
});
