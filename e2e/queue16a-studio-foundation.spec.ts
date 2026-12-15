import { createHash } from "node:crypto";
import { type Locator, type Page } from "@playwright/test";
import { zipSync, strToU8 } from "fflate";
import { encodeQrMatrix } from "../src/features/qr-sync/qr-encoder";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

function toQrJsonPayload(prefix: "DLPHONE1:" | "DLLINKS1:", obj: Record<string, unknown>): string {
  const b64Url = Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${prefix}J:${b64Url}`;
}

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "ipad-split-600x1194", width: 600, height: 1194 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

function sha256Node(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildMasterPackZipBuffer(version: "2026.12.01" | "2026.12.10"): Buffer {
  const isV1 = version === "2026.12.01";
  const pdf1 = strToU8(`%PDF-1.4\n% LINE OPS ${version}\n1 0 obj <<>> endobj\n%%EOF\n`);
  const pdf2 = strToU8(`%PDF-1.4\n% SEASONAL ${version}\n1 0 obj <<>> endobj\n%%EOF\n`);
  const cardBody = "HYDRAULIC SERVICE CHECKS\nVERIFY RESERVOIR PRESSURE ZERO PSI";
  const cardSha = sha256Node(strToU8(cardBody));

  const documents = [
    {
      packItemId: "doc_line_guide",
      zipEntryPath: "files/doc_line_guide.pdf",
      sha256: sha256Node(pdf1),
      meta: {
        id: "doc_line_guide",
        kind: "pdf",
        title: "LINE OPS QUICK GUIDE",
        ataChapter: "GENERAL",
        isGeneral: true,
        effectivity: [],
        folderId: "fld_line",
        pinned: true,
        notes: "",
        cardBody: "",
        fileName: "line-guide.pdf",
        mimeType: "application/pdf",
        fileSize: pdf1.byteLength
      }
    },
    {
      packItemId: "doc_hyd_card",
      zipEntryPath: "",
      sha256: cardSha,
      meta: {
        id: "doc_hyd_card",
        kind: "card",
        title: "HYD ZERO PSI CARD",
        ataChapter: "29 HYD",
        isGeneral: false,
        effectivity: ["737-800"],
        folderId: "fld_line",
        pinned: false,
        notes: "",
        cardBody,
        fileName: "",
        mimeType: "text/plain",
        fileSize: cardBody.length
      }
    },
    ...(isV1
      ? [
          {
            packItemId: "doc_retire_me",
            zipEntryPath: "files/doc_retire_me.pdf",
            sha256: sha256Node(pdf2),
            meta: {
              id: "doc_retire_me",
              kind: "pdf",
              title: "TEMP BULLETIN V1",
              ataChapter: "30 ICE / RAIN",
              isGeneral: true,
              effectivity: [],
              folderId: null,
              pinned: false,
              notes: "",
              cardBody: "",
              fileName: "temp-v1.pdf",
              mimeType: "application/pdf",
              fileSize: pdf2.byteLength
            }
          }
        ]
      : [])
  ];

  const tasks = [
    {
      packItemId: "tsk_hyd_iso",
      title: "B737 HYD ISOLATION",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      lotoSteps: [
        { id: "s1", type: "cb", location: "P6-2 C4", description: "HYD PUMP A", custom: {} }
      ],
      cowlSteps: [],
      noteSteps: [{ id: "n1", text: "VERIFY ZERO PSI" }]
    },
    ...(isV1
      ? [
          {
            packItemId: "tsk_retire_v1",
            title: "TEMP WINTER WALKAROUND",
            ata: "30 ICE / RAIN",
            fleets: [],
            allFleets: true,
            lotoSteps: [],
            cowlSteps: [],
            noteSteps: [{ id: "n2", text: "DRAIN WATER LINES" }]
          }
        ]
      : [])
  ];

  const phoneBook = [
    {
      packItemId: "phn_dfw_line",
      name: "DFW LINE CONTROL",
      number: "(972) 555-0110",
      description: "DFW ramp desk",
      category: "STATION",
      stations: ["KDFW"]
    },
    {
      packItemId: "phn_ord_line",
      name: "ORD LINE CONTROL",
      number: "(773) 555-0144",
      description: "ORD ramp desk",
      category: "STATION",
      stations: ["KORD"]
    },
    {
      packItemId: "phn_central_moc",
      name: "CENTRAL DISPATCH MOC",
      number: "(800) 555-0199",
      description: "24/7 fleet control",
      category: "COMPANY",
      stations: ["ALL"]
    },
    {
      packItemId: "phn_brake_vendor",
      name: "WHEEL & BRAKE VENDOR",
      number: "(972) 555-0155",
      description: "DFW vendor shop",
      category: "VENDOR",
      stations: ["KDFW"]
    },
    ...(isV1
      ? [
          {
            packItemId: "phn_fuel_spill",
            name: "RAMP HAZMAT HOTLINE",
            number: "(800) 555-0911",
            description: "Spill response",
            category: "EMERGENCY",
            stations: ["ALL"]
          }
        ]
      : [])
  ];

  const links = [
    {
      packItemId: "lnk_dfw_gates",
      title: "DFW GATE MAP PORTAL",
      url: "https://ops.example.com/kdfw-gates",
      description: "KDFW gate assignments",
      category: "STATION",
      stations: ["KDFW"]
    },
    {
      packItemId: "lnk_ord_gates",
      title: "ORD GATE MAP PORTAL",
      url: "https://ops.example.com/kord-gates",
      description: "KORD gate assignments",
      category: "STATION",
      stations: ["KORD"]
    },
    {
      packItemId: "lnk_faa_drs",
      title: "FAA DRS REGULATORY",
      url: "https://drs.faa.gov/",
      description: "ADs and MMEL",
      category: "COMPANY",
      stations: ["ALL"]
    },
    ...(isV1
      ? [
          {
            packItemId: "lnk_sds_retire",
            title: "TEMP SDS DIRECTORY",
            url: "https://safety.example.com/sds",
            description: "Retired in v2",
            category: "EMERGENCY",
            stations: ["ALL"]
          }
        ]
      : [])
  ];

  const folders = [
    { id: "fld_line", packItemId: "fld_line", name: "LINE STANDARDS", parentId: null }
  ];

  const manifest = {
    schema: "downlock_pack_zip_v1",
    packId: "fleet-std-pack",
    packName: "FLEET STANDARD PACK",
    version,
    compiledAt: "2026-12-11T00:00:00.000Z",
    categories: ["STATION", "COMPANY", "VENDOR", "EMERGENCY"],
    stations: ["KDFW", "KORD"],
    activeFolderIds: folders.map((f) => f.packItemId),
    activeDocIds: documents.map((d) => d.packItemId),
    activeTaskIds: tasks.map((t) => t.packItemId),
    activePhoneIds: phoneBook.map((p) => p.packItemId),
    activeLinkIds: links.map((l) => l.packItemId),
    folders,
    documents,
    lotoConfig: {
      cbFormatMode: "oem",
      customTypes: [{ id: "ltype_ collar_lock", label: "VALVE LOCK", category: "device" }],
      customFields: [],
      customDoors: []
    },
    tasks,
    phoneBook,
    links
  };

  const zipInputs: Record<string, [Uint8Array, { level: 0 | 6 }]> = {
    "files/doc_line_guide.pdf": [pdf1, { level: 0 }],
    ...(isV1 ? { "files/doc_retire_me.pdf": [pdf2, { level: 0 }] } : {}),
    "manifest.json": [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }]
  };
  return Buffer.from(zipSync(zipInputs));
}

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function buildQrPngBuffer(page: Page, qrText: string): Promise<Buffer> {
  const matrix = encodeQrMatrix(qrText);
  const dataUrl = await page.evaluate((m) => {
    const qz = 4;
    const sc = 6;
    const dim = (m.size + qz * 2) * sc;
    const c = document.createElement("canvas");
    c.width = dim;
    c.height = dim;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < m.size; r += 1) {
      for (let col = 0; col < m.size; col += 1) {
        if (m.modules[r]![col]) {
          ctx.fillRect((col + qz) * sc, (r + qz) * sc, sc, sc);
        }
      }
    }
    return c.toDataURL("image/png");
  }, matrix);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

test.describe("DownLock HUD Build Queue #16A — Zero-Trace #studio Foundation & Master Pack / Station-Aware PHONE & LINKS", () => {
  test("Q16A.1: /#studio opens without 4-item PROFILE lock, makes 0 network calls after load, writes 0 IDB/WebStorage keys, enforces DARK | LIGHT only, shows <= 700px notice, and supports START NEW PACK + OPEN PACK (.ZIP) + 5-tab bar + dirty SWITCH SOURCE guard", async ({
    page
  }) => {
    const postLoadRequests: string[] = [];

    // 1. Open /#studio directly at Compact <= 700px viewport (390x844) with 0 PROFILE setup
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await expect(page.locator(".app-shell")).toBeHidden();

    // Start recording network calls strictly AFTER initial /#studio boot assets settle
    await page.waitForTimeout(150);
    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        postLoadRequests.push(url);
      }
    });

    // 2. Compact (<= 700px) Desktop-Recommended Notice: BACK TO APP & CONTINUE ANYWAY
    const compactNotice = page.locator("#studio-compact-notice");
    await expect(compactNotice).toBeVisible();
    await expectTouch44(page.locator("#btn-studio-back-to-app"), "BACK TO APP");
    await expectTouch44(page.locator("#btn-studio-continue-anyway"), "CONTINUE ANYWAY");
    await page.click("#btn-studio-continue-anyway");
    await expect(compactNotice).toHaveCount(0);

    // Switch to Desktop/Wide viewport (1280x840) for authoring shell checks
    await page.setViewportSize({ width: 1280, height: 840 });
    await expect(page.locator("#studio-landing-screen")).toBeVisible();

    // 3. DARK | LIGHT | STEALTH volatile themes (zero RED option anywhere in #studio)
    await expect(page.locator("#btn-studio-theme-dark")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-light")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-stealth")).toBeVisible();
    await expect(page.locator("#studio-root").getByRole("button", { name: "RED" })).toHaveCount(0);

    await page.click("#btn-studio-theme-stealth");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
    await page.click("#btn-studio-theme-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.click("#btn-studio-theme-dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // 4. START NEW PACK -> COMPANY PROFILE + 3-role bar + 7-sub-tab navigation + dirty SWITCH SOURCE Class 1 guard
    await expect(page.locator("#studio-roles-bar .studio-role-btn")).toHaveText([
      "CREATE",
      "AUDIT",
      "PUBLISH"
    ]);
    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("UNTITLED PACK");
    await expect(page.locator("#studio-source-mode")).toHaveText("ZIP IN MEMORY");

    const tabButtons = page.locator("#studio-tabs-bar .studio-tab-btn");
    await expect(tabButtons).toHaveText([
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "PACKAGE"
    ]);

    // Dirty PACK NAME edit in COMPANY PROFILE updates top header live -> SWITCH SOURCE triggers Class 1 confirmation
    await page.fill("#inp-studio-profile-pack-name", "line ops draft");
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("LINE OPS DRAFT");
    await expect(page.locator("#studio-source-mode")).toContainText("UNSAVED EDITS");
    await page.click("#btn-studio-switch-source");
    const confirmModal = page.locator(".modal-overlay").last();
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText("SWITCH SOURCE");
    // Backdrop click must NOT dismiss Class 1 modal
    await confirmModal.click({ position: { x: 8, y: 8 } });
    await expect(confirmModal).toBeVisible();
    await confirmModal.getByRole("button", { name: "CANCEL", exact: true }).click();
    await expect(confirmModal).toHaveCount(0);
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // Confirm SWITCH SOURCE returns to Landing Screen
    await page.click("#btn-studio-switch-source");
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "SWITCH SOURCE", exact: true })
      .click();
    await expect(page.locator("#studio-landing-screen")).toBeVisible();

    // 5. OPEN PACK (.ZIP) into volatile RAM + navigate all 5 summary tabs
    const v1Buf = buildMasterPackZipBuffer("2026.12.01");
    const fcPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-open-zip");
    const fc = await fcPromise;
    await fc.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: v1Buf
    });

    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("FLEET STANDARD PACK");
    await expect(page.locator("#studio-tab-panel")).toContainText("1 FOLDERS • 2 PDF / IMAGES • 1 QUICK REF CARDS");

    await page.click("#btn-studio-tab-tasks");
    await expect(page.locator("#studio-tab-panel")).toContainText("2 TASKS");

    await page.click("#btn-studio-tab-loto");
    await expect(page.locator("#studio-tab-panel")).toContainText("C/B FORMAT: OEM");

    await page.click("#btn-studio-tab-phone-links");
    await expect(page.locator("#studio-tab-panel")).toContainText(
      "STATION • COMPANY • VENDOR • EMERGENCY"
    );

    await page.click("#btn-studio-tab-package");
    await expect(page.locator("#btn-studio-download-zip")).toBeVisible();

    // 6. Zero-Trace & Zero-Network assertions BEFORE leaving #studio
    const storageTrace = await page.evaluate(async () => {
      const lsKeys = Object.keys(localStorage);
      const ssKeys = Object.keys(sessionStorage);
      const dbs =
        typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
      return {
        lsKeys,
        ssKeys,
        idbNames: dbs.map((d) => d.name).filter(Boolean)
      };
    });
    expect(storageTrace.lsKeys).toEqual([]);
    expect(storageTrace.ssKeys).toEqual([]);
    expect(storageTrace.idbNames).toEqual([]);
    expect(postLoadRequests).toEqual([]);

    // 7. Reload /#studio at Compact <= 700px -> BACK TO APP transitions cleanly to Mechanic Workspace & tears down #studio
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator("#studio-compact-notice")).toBeVisible();
    await page.click("#btn-studio-back-to-app");
    await expect(page.locator(".app-shell")).toBeVisible();
    await expect(page.locator("#studio-root")).toBeHidden();
  });

  test("Q16A.2: imports downlock_pack_zip_v1 with COMPANY PACK PREVIEW, auto-filters PHONE/LINKS by PROFILE STATION with Option 2 G-1 tabs across 5 viewports x 3 themes, retires v2 items preserving personal items, offers ACTIVATE CREW ACCESS, and imports DLPHONE1:/DLLINKS1: QRs", async ({
    page
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    // Unlock 4-item PROFILE at station DFW (KDFW), unactivated Crew Access
    await page.fill("#prof-last-name", "carter");
    await page.fill("#prof-first-initial", "r");
    await page.fill("#prof-station", "dfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // 1. Solo mechanic baseline: add personal PHONE & LINK -> category tab strip MUST stay hidden
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-phone-name", "my personal toolbox");
    await page.fill("#inp-phone-number", "2145550177");
    await page.click("#btn-phone-editor-save");
    await expect(page.locator("#lib-phone-table")).toContainText("MY PERSONAL TOOLBOX");
    await expect(page.locator("#lib-phone-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-open-links");
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-link-title", "my personal wx bookmark");
    await page.fill("#inp-link-url", "https://aviationweather.gov");
    await page.click("#btn-link-editor-save");
    await expect(page.locator("#lib-links-list")).toContainText("MY PERSONAL WX BOOKMARK");
    await expect(page.locator("#lib-links-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-back");

    // 2. Import Company Pack v1 -> COMPANY PACK PREVIEW -> INSTALL PACK -> DONE + ACTIVATE CREW ACCESS
    await page.click("#btn-lib-zip-backup");
    const v1ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const v1Chooser = await v1ChooserPromise;
    await v1Chooser.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: buildMasterPackZipBuffer("2026.12.01")
    });

    const previewModal = page.locator('[data-modal-id="company-pack-preview-modal"]');
    await expect(previewModal).toBeVisible();
    await expect(page.locator("#company-pack-preview-header")).toContainText(
      "FLEET STANDARD PACK"
    );
    await expect(page.locator("#company-pack-preview-diff")).toContainText(
      "+15 NEW • ~0 UPDATED • -0 RETIRED COMPANY ITEMS • 2 PERSONAL ITEMS UNTOUCHED"
    );
    await expectTouch44(page.locator("#btn-company-pack-cancel"), "CANCEL");
    await expectTouch44(page.locator("#btn-company-pack-install"), "INSTALL PACK");

    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await expectTouch44(page.locator("#btn-company-pack-done"), "DONE");
    await expectTouch44(
      page.locator("#btn-company-pack-activate-crew"),
      "ACTIVATE CREW ACCESS"
    );
    await page.click("#btn-company-pack-done");
    await expect(previewModal).toHaveCount(0);

    // 3. Verify Station-Aware PHONE & Option 2 G-1 Category Tabs (NO ALL tab, opens on STATION, PERSONAL last)
    await page.click("#btn-lib-open-phone");
    const phoneTabBtns = page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab");
    await expect(phoneTabBtns).toHaveText([
      "STATION",
      "COMPANY",
      "VENDOR",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await expect(
      page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab.active")
    ).toHaveText("STATION");
    // Station DFW shows DFW LINE CONTROL and hides ORD LINE CONTROL; 0 station-switcher controls
    await expect(page.locator("#lib-phone-table")).toContainText("DFW LINE CONTROL");
    await expect(page.locator("#lib-phone-table")).not.toContainText("ORD LINE CONTROL");

    // Multi-viewport (360x800, 390x844, 600x1194, 844x390, 834x1194) x 3 themes (DARK, LIGHT, RED) overflow & 44px sweep
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of THEMES) {
        await page.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
          document.body.setAttribute("data-theme", t);
        }, theme);
        await expectNoHorizontalOverflow(page, `PHONE_CAT_TABS@${vp.name}_${theme}`);
        const firstTab = phoneTabBtns.first();
        const box = await firstTab.boundingBox();
        expect(box!.height, `tab height >= 44px @ ${vp.name}`).toBeGreaterThanOrEqual(43.5);
      }
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
      document.body.setAttribute("data-theme", "dark");
    });
    await page.setViewportSize({ width: 834, height: 1194 });

    // Switch PROFILE STATION from DFW to ORD -> verify automatic station re-filtering
    await page.click("#btn-lib-subview-back");
    await page.click("#rail-btn-profile");
    await expect(page.locator("#prof-station")).toBeVisible();
    await page.fill("#prof-station", "ord");
    await page.locator("#prof-station").blur();

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-table")).toContainText("ORD LINE CONTROL");
    await expect(page.locator("#lib-phone-table")).not.toContainText("DFW LINE CONTROL");
    // VENDOR only had KDFW contact, so at KORD VENDOR tab is unpopulated and omitted automatically!
    await expect(page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await page.click("#btn-lib-subview-back");

    // 4. Re-import Company Pack v2 -> retires v1-only doc/task/phone/link while preserving personal items
    await page.click("#btn-lib-zip-backup");
    const v2ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const v2Chooser = await v2ChooserPromise;
    await v2Chooser.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.10.zip",
      mimeType: "application/zip",
      buffer: buildMasterPackZipBuffer("2026.12.10")
    });

    await expect(page.locator("#company-pack-preview-diff")).toContainText(
      "-4 RETIRED COMPANY ITEMS • 2 PERSONAL ITEMS UNTOUCHED"
    );
    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();

    // Tapping ACTIVATE CREW ACCESS launches Crew Lobbies / Crew Access handoff cleanly
    await page.click("#btn-company-pack-activate-crew");
    await expect(page.locator("#page-lobbies")).toBeVisible();
    // Dismiss any opened Crew Access modal if mounted
    const openModalClose = page.locator(".modal-overlay .modal-close-x").first();
    if (await openModalClose.isVisible()) {
      await openModalClose.click();
    }

    // Verify retired EMERGENCY items are gone while PERSONAL items remain untouched
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "PERSONAL"
    ]);
    await page.locator('#lib-phone-cat-tabs .lib-quick-cat-tab[data-category="PERSONAL"]').click();
    await expect(page.locator("#lib-phone-table")).toContainText("MY PERSONAL TOOLBOX");
    await page.click("#btn-lib-subview-back");

    // 5. DLPHONE1: & DLLINKS1: optical QR scan import from LIBRARY -> SCAN QR
    const phoneQrPng = await buildQrPngBuffer(
      page,
      toQrJsonPayload("DLPHONE1:", {
        v: 1,
        c: "EMERGENCY",
        s: ["KORD"],
        e: [["ORD ARFF DESK", "(773) 555-0911"]]
      })
    );
    await page.click("#btn-lib-scan-qr");
    const qrFc1Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const qrFc1 = await qrFc1Promise;
    await qrFc1.setFiles({
      name: "dlphone1.png",
      mimeType: "image/png",
      buffer: phoneQrPng
    });

    const phoneQrModal = page.locator('[data-modal-id="modal_import_phone_qr"]');
    await expect(phoneQrModal).toBeVisible();
    await expect(page.locator("#qr-phone-links-preview-meta")).toContainText(
      "EMERGENCY • KORD"
    );
    await page.click("#btn-qr-phone-links-import");
    await expect(phoneQrModal).toHaveCount(0);

    const linksQrPng = await buildQrPngBuffer(
      page,
      toQrJsonPayload("DLLINKS1:", {
        v: 1,
        c: "EMERGENCY",
        s: ["ALL"],
        e: [["EMERGENCY ERP MANUAL", "https://erp.example.com/manual"]]
      })
    );
    await page.click("#btn-lib-scan-qr");
    const qrFc2Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const qrFc2 = await qrFc2Promise;
    await qrFc2.setFiles({
      name: "dllinks1.png",
      mimeType: "image/png",
      buffer: linksQrPng
    });

    const linksQrModal = page.locator('[data-modal-id="modal_import_links_qr"]');
    await expect(linksQrModal).toBeVisible();
    await expect(page.locator("#qr-phone-links-preview-meta")).toContainText(
      "EMERGENCY • ALL"
    );
    await page.click("#btn-qr-phone-links-import");
    await expect(linksQrModal).toHaveCount(0);

    await page.click("#btn-lib-open-links");
    await expect(page.locator("#lib-links-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await page.locator('#lib-links-cat-tabs .lib-quick-cat-tab[data-category="EMERGENCY"]').click();
    await expect(page.locator("#lib-links-list")).toContainText("EMERGENCY ERP MANUAL");
  });
});
