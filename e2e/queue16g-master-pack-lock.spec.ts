import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Locator, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { encodeQrMatrix } from "../src/features/qr-sync/qr-encoder";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

const sha256HexNode = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

function toQrJsonPayload(
  prefix: "DLTASK1:" | "DLDOC1:" | "DLLOTO1:" | "DLPHONE1:" | "DLLINKS1:",
  obj: Record<string, unknown>
): string {
  const b64Url = Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${prefix}J:${b64Url}`;
}

function buildQ16gCompanyPackZipBuffer(options?: {
  readonly version?: string;
  readonly etopsMode?: "by_tail" | "none";
}): Buffer {
  const version = options?.version ?? "1.4";
  const etopsMode = options?.etopsMode ?? "by_tail";
  const pdfBytes = strToU8(`%PDF-1.4\n% APEX MEL ${version}\n1 0 obj <<>> endobj\n%%EOF\n`);
  const cardBody = "VERIFY RESERVOIR PRESSURE ZERO PSI";
  const rosterBytes = strToU8(
    JSON.stringify({
      schema: "downlock_fleet_roster_v1",
      entries: [
        { tail: "N8918Q", nose: "891", fleet: "737-800", etops: etopsMode === "by_tail" },
        { tail: "C-FGDT", nose: "3501", fleet: "737-MAX 8", etops: etopsMode === "by_tail" }
      ]
    })
  );
  const folders = [
    { id: "fld_company_ops", packItemId: "fld_company_ops", name: "COMPANY OPS", parentId: null }
  ];
  const documents = [
    {
      packItemId: "doc_company_pdf",
      zipEntryPath: "files/doc_company_pdf.pdf",
      sha256: sha256HexNode(pdfBytes),
      meta: {
        id: "doc_company_pdf",
        kind: "pdf",
        title: "COMPANY MEL PDF",
        ataChapter: "29 HYD",
        isGeneral: false,
        effectivity: ["737-800"],
        folderId: "fld_company_ops",
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "company-mel.pdf",
        mimeType: "application/pdf",
        fileSize: pdfBytes.byteLength
      }
    },
    {
      packItemId: "doc_company_card",
      zipEntryPath: "",
      sha256: sha256HexNode(strToU8(cardBody)),
      meta: {
        id: "doc_company_card",
        kind: "card",
        title: "COMPANY HYD ISOLATION CARD",
        ataChapter: "29 HYD",
        isGeneral: false,
        effectivity: ["737-800"],
        folderId: "fld_company_ops",
        pinned: false,
        notes: "AMM 29-11",
        cardBody,
        fileName: "",
        mimeType: "text/plain",
        fileSize: cardBody.length
      }
    }
  ];
  const tasks = [
    {
      packItemId: "tsk_company_hyd",
      title: "COMPANY B737 HYD LOTO",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      lotoSteps: [
        { id: "ls1", type: "ltype_co_sleeve", location: "FLT DECK", description: "HYD SLEEVE", custom: {} }
      ],
      cowlSteps: [{ id: "cs1", cardId: "door_co_fwd_ee", label: "COMPANY FWD E&E ACCESS" }],
      noteSteps: [{ id: "ns1", text: "INSTALL WARNING TAG" }]
    }
  ];
  const phoneBook = [
    {
      packItemId: "phn_co_mcc",
      name: "APEX MCC DESK",
      number: "800-555-0190",
      description: "24/7 MCC",
      category: "COMPANY",
      stations: ["ALL"]
    }
  ];
  const links = [
    {
      packItemId: "lnk_co_portal",
      title: "APEX TECH PORTAL",
      url: "https://tech.example.com/manuals",
      description: "Manuals",
      category: "COMPANY",
      stations: ["ALL"]
    }
  ];
  const manifest = {
    schema: "downlock_pack_zip_v1",
    packId: "apex-maint-std",
    packName: "APEX MAINT STANDARD",
    version,
    compiledAt: "2026-12-15T00:00:00.000Z",
    companyProfile: { companyFleets: ["737-800", "737-MAX 8"], carrierFilter: "AA" },
    etopsConfig: {
      mode: etopsMode,
      etopsAtaChapters: etopsMode === "by_tail" ? ["24", "29", "49"] : []
    },
    fleetRosterFile: "fleet-roster.json",
    fleetRosterSha256: sha256HexNode(rosterBytes),
    fleetRosterCount: 2,
    etopsTailCount: etopsMode === "by_tail" ? 2 : 0,
    categories: ["STATION", "COMPANY"],
    stations: ["KDFW", "ALL"],
    activeFolderIds: ["fld_company_ops"],
    activeDocIds: ["doc_company_pdf", "doc_company_card"],
    activeTaskIds: ["tsk_company_hyd"],
    activePhoneIds: ["phn_co_mcc"],
    activeLinkIds: ["lnk_co_portal"],
    folders,
    documents,
    lotoConfig: {
      cbFormatMode: "oem",
      customTypes: [{ id: "ltype_co_sleeve", label: "COMPANY SLEEVE", category: "device" }],
      customFields: [
        { id: "lfield_co_seal", label: "SEAL #", placeholder: "SEAL #", appliesToTypes: [] }
      ],
      customDoors: [
        { id: "door_co_fwd_ee", label: "COMPANY FWD E&E ACCESS", allFleets: false, fleets: ["737-800"] }
      ]
    },
    tasks,
    phoneBook,
    links
  };
  return Buffer.from(
    zipSync({
      "files/doc_company_pdf.pdf": [pdfBytes, { level: 0 }],
      "fleet-roster.json": [rosterBytes, { level: 6 }],
      "manifest.json": [strToU8(JSON.stringify(manifest)), { level: 6 }]
    })
  );
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function tapLocatorCenter(page: Page, locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function holdButtonMs(page: Page, locator: Locator, holdMs: number): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  await page.mouse.up();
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
        if (m.modules[r]![col]) ctx.fillRect((col + qz) * sc, (r + qz) * sc, sc, sc);
      }
    }
    return c.toDataURL("image/png");
  }, matrix);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

async function importPackViaProfile(page: Page, zipBuffer: Buffer, fileName: string): Promise<void> {
  await page.click("#rail-btn-profile");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.click("#btn-workspace-restore-backup")
  ]);
  await chooser.setFiles({ name: fileName, mimeType: "application/zip", buffer: zipBuffer });
  await expect(page.locator('[data-modal-id="company-pack-preview-modal"]')).toBeVisible();
  await page.click("#btn-company-pack-install");
  await page.click("#btn-company-pack-done");
}

test.describe("DownLock HUD Build Queue #16G — Mechanic Master Pack Read-Only Enforcement, Locked ETOPS Control & Remove Master Pack", () => {
  test("enforces read-only company Master Pack UI, folder containment, DUPLICATE TO PERSONAL, QR collision protection, locked ETOPS CONTROL across DARK/LIGHT/STEALTH x 360/844/834, downlock-backup.zip round-trip, and 700ms REMOVE MASTER PACK preserving all personal/profile/aircraft data", async ({
    page,
    context
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
    });

    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjF9.sig",
          groupId: "KR9X2P4M",
          isGrace: false,
          graceExpiresAt: null
        })
      });
    });

    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");

    // 1. Unlock PROFILE (MY FLEETS: 737-800, CARRIER FILTER: WN), then go 100% OFFLINE
    await page.fill("#prof-last-name", "morgan");
    await page.fill("#prof-first-initial", "k");
    await page.fill("#prof-station", "kdfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#btn-carrier-filter-dropdown");
    await page.locator(".oem-acc-body button", { hasText: "(WN)" }).click();
    await page.click("#btn-carrier-filter-dropdown");
    await expect(page.locator("#profile-remove-pack-block")).toBeHidden();

    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    // 2. Seed personal items and TOOL BOX preset before installing Company Pack
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-new-folder");
    await page.fill("#inp-lib-folder-name", "MY PERSONAL FOLDER");
    await page.click("#btn-save-folder");

    await page.click("#btn-lib-add-doc");
    await page.locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" }).click();
    await page.fill("#inp-doc-title", "MY PERSONAL TORQUE CARD");
    await page.fill(".modal-box textarea", "TORQUE ADAPTER REF 120 IN-LBS");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    await page.locator(".modal-box input[placeholder*='IDG OIL FILTER']").fill("MY PERSONAL WALKAROUND");
    await page.fill("#inp-task-loto-loc", "P6-1 A1");
    await page.fill("#inp-task-loto-desc", "EXT PWR");
    await page.locator(".modal-box button", { hasText: "+ ADD LOTO STEP" }).click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();

    await page.click("#btn-lib-tab-toolbox");
    await page.click('.toolbox-tool-card[data-tool-id="interpolator"]');
    const interpModal = page.locator('[data-modal-id="modal_tool_interpolator"]');
    await interpModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-interp-name", "My Strut Map");
    await page.fill("#inp-preset-interp-xlabel", "in");
    await page.fill("#inp-preset-interp-ylabel", "psi");
    await page.click("#btn-preset-interp-axes");
    await page.click("#btn-tool-preset-save");
    await interpModal.locator(".modal-close-x").click();

    await page.click("#btn-lib-open-phone");
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-phone-name", "MY PERSONAL LEAD");
    await page.fill("#inp-phone-number", "2145550144");
    await page.click("#btn-phone-editor-save");
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-open-links");
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-link-title", "MY PERSONAL FAA DRS");
    await page.fill("#inp-link-url", "https://drs.faa.gov");
    await page.click("#btn-link-editor-save");
    await page.click("#btn-lib-subview-back");

    // 3. Install ETOPS-enabled Company Master Pack v1.4 offline
    await importPackViaProfile(
      page,
      buildQ16gCompanyPackZipBuffer({ version: "1.4", etopsMode: "by_tail" }),
      "apex-pack-v1.4.zip"
    );

    // 4. Verify Locked ETOPS CONTROL + REMOVE MASTER PACK block across DARK | LIGHT | STEALTH x 360/844/834
    const hideBtn = page.locator("#btn-etops-control-hide");
    for (const theme of THEMES) {
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);
      await expect(hideBtn).toHaveAttribute("aria-disabled", "true");
      await expect(hideBtn).toHaveClass(/is-locked/);
      await expect(page.locator("#profile-etops-pack-lock-note")).toHaveText("MANAGED BY COMPANY PACK");

      const styleMetrics = await hideBtn.evaluate((el) => {
        const parseRgb = (raw: string): [number, number, number] => {
          const m = raw.match(/\d+(\.\d+)?/g) ?? ["0", "0", "0"];
          return [Number(m[0]), Number(m[1]), Number(m[2])];
        };
        const lum = ([r, g, b]: [number, number, number]): number => {
          const f = (v: number): number => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const cs = getComputedStyle(el);
        const l1 = lum(parseRgb(cs.color));
        const l2 = lum(parseRgb(cs.backgroundColor));
        return { opacity: cs.opacity, ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) };
      });
      expect(styleMetrics.opacity).toBe("1");
      expect(styleMetrics.ratio).toBeGreaterThanOrEqual(3.0);

      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectTouch44(hideBtn, `ETOPS_HIDE_${theme}@${vp.name}`);
        await expectTouch44(page.locator("#btn-remove-master-pack"), `REMOVE_PACK_${theme}@${vp.name}`);
        await expectNoHorizontalOverflow(page, `PROFILE_${theme}@${vp.name}`);
      }
    }
    await page.click("#btn-theme-dark");
    await page.setViewportSize({ width: 834, height: 1194 });

    // Tapping recessed aria-disabled="true" HIDE keeps SHOW active and displays neutral toast
    await tapLocatorCenter(page, hideBtn);
    await expect(page.locator("#downlock-toast")).toContainText("ETOPS REQUIRED BY COMPANY PACK");
    await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);

    // 5. Read-only LIBRARY -> DOCUMENTS, Company Folders, Folder Containment, Local PIN ★ & DUPLICATE TO PERSONAL
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-docs");

    await page.click("#btn-lib-zip-backup");
    await expect(page.locator('[data-modal-id="modal_lib_zip_backup"]')).toBeVisible();
    await expect(page.locator("#btn-lib-export-zip")).toBeVisible();
    await expect(page.locator("#btn-lib-import-zip")).toBeVisible();
    await expect(page.locator("#btn-lib-view-pack-release-notes")).toBeVisible();
    await expect(page.locator('[data-modal-id="modal_lib_zip_backup"]', { hasText: "REMOVE" })).toHaveCount(0);
    await page.locator('[data-modal-id="modal_lib_zip_backup"] button', { hasText: "CLOSE" }).click();

    const personalDocRow = page.locator("#page-library .doc-item-row", { hasText: "MY PERSONAL TORQUE CARD" });
    await personalDocRow.locator(".doc-row-more-btn").click();
    await page.locator(".modal-box button", { hasText: "MOVE TO FOLDER" }).click();
    await expect(page.locator(".modal-box")).toContainText("MY PERSONAL FOLDER");
    await expect(page.locator(".modal-box")).not.toContainText("COMPANY OPS");
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    await page.click("#btn-lib-add-doc");
    const folderOptions = await page.locator("#sel-doc-folder option").allTextContents();
    expect(folderOptions).toContain("MY PERSONAL FOLDER");
    expect(folderOptions).not.toContain("COMPANY OPS");
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    const companyFolderTile = page.locator(".lib-folder-tile", { hasText: "COMPANY OPS" });
    await expect(companyFolderTile.locator(".company-pack-tag")).toHaveText("COMPANY");
    await expect(companyFolderTile.locator(".lib-folder-more-btn")).toHaveCount(0);

    await companyFolderTile.locator(".lib-folder-tile-main").click();
    await expect(page.locator("#btn-lib-add-doc")).toBeHidden();
    await expect(page.locator("#btn-lib-new-folder")).toHaveCount(0);

    const companyPdfRow = page.locator("#page-library .doc-item-row", { hasText: "COMPANY MEL PDF" });
    await expect(companyPdfRow.locator(".company-pack-tag")).toHaveText("COMPANY");
    await companyPdfRow.locator(".doc-row-more-btn").click();
    await expect(page.locator(".modal-box button", { hasText: /^(SHARE|MOVE TO FOLDER|EDIT|DELETE)$/ })).toHaveCount(0);
    await expect(page.locator("#btn-doc-sheet-duplicate-personal")).toHaveCount(0);
    await page.locator(".modal-box button", { hasText: "PIN" }).click();
    await expect(companyPdfRow.locator(".doc-pin-star")).toBeVisible();

    const companyCardRow = page.locator("#page-library .doc-item-row", { hasText: "COMPANY HYD ISOLATION CARD" });
    await companyCardRow.locator(".doc-row-more-btn").click();
    await expect(page.locator(".modal-box button", { hasText: /^(SHARE|MOVE TO FOLDER|EDIT|DELETE)$/ })).toHaveCount(0);
    await page.click("#btn-doc-sheet-duplicate-personal");

    await companyCardRow.locator(".doc-item-main").click();
    await expect(page.locator(".doc-viewer-toolbar")).toContainText("COMPANY • STORED ON THIS DEVICE");
    await expect(page.locator('.doc-viewer-toolbar button[aria-label*="SHARE"]')).toHaveCount(0);
    await page.locator(".modal-box .modal-close-x").click();

    await page.click("#btn-lib-bc-root");
    const detachedCardRow = page.locator("#page-library .doc-item-row", {
      hasText: "COMPANY HYD ISOLATION CARD (PERSONAL)"
    });
    await expect(detachedCardRow).toBeVisible();
    await expect(detachedCardRow.locator(".company-pack-tag")).toHaveCount(0);
    await detachedCardRow.locator(".doc-row-more-btn").click();
    await expect(page.locator(".modal-box button", { hasText: "EDIT" })).toBeVisible();
    await expect(page.locator(".modal-box button", { hasText: "DELETE" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    // 6. Read-only LIBRARY -> TASKS, DUPLICATE TO PERSONAL & LOTO CONFIG
    await page.click("#btn-lib-tab-tasks");
    await page.locator("#page-library .doc-folder-toggle", { hasText: "29 HYD" }).click();
    const companyTaskRow = page.locator("#page-library .doc-item-row", { hasText: "COMPANY B737 HYD LOTO" });
    await expect(companyTaskRow.locator(".company-pack-tag")).toHaveText("COMPANY");
    await expect(companyTaskRow.locator("button", { hasText: /^(QR \/ SHARE|EDIT|DELETE)$/ })).toHaveCount(0);
    await companyTaskRow.locator(".task-row-more-btn").click();
    await page.click("#btn-task-sheet-duplicate-personal");
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "COMPANY B737 HYD LOTO (PERSONAL)" })
    ).toBeVisible();

    await page.locator("#page-library button", { hasText: "LOTO CONFIG" }).click();
    for (const label of ["COMPANY SLEEVE", "SEAL #"]) {
      const row = page.locator(".modal-box .doc-item-row", { hasText: label });
      await expect(row.locator(".company-pack-tag")).toHaveText("COMPANY");
      await expect(row.locator("button", { hasText: "DELETE" })).toHaveCount(0);
    }
    await page.fill("#inp-loto-cfg-new-type", "PERSONAL COLLAR");
    await page.locator(".modal-box button", { hasText: "+ ADD TYPE" }).click();
    await expect(
      page.locator(".modal-box .doc-item-row", { hasText: "PERSONAL COLLAR" }).locator("button", { hasText: "DELETE" })
    ).toBeVisible();
    await page.click("#tab-loto-cfg-doors");
    const coDoorRow = page.locator(".modal-box .doc-item-row", { hasText: "COMPANY FWD E&E ACCESS" });
    await expect(coDoorRow.locator(".company-pack-tag")).toHaveText("COMPANY");
    await expect(coDoorRow.locator("button", { hasText: "DELETE" })).toHaveCount(0);
    await page.locator(".modal-box button", { hasText: "DONE" }).click();

    // 7. Read-only PHONE & LINKS on company category tabs
    await page.click("#btn-lib-open-phone");
    await page.locator('#lib-phone-cat-tabs .lib-quick-cat-tab[data-category="COMPANY"]').click();
    await page.locator("#lib-phone-table .lib-phone-row", { hasText: "APEX MCC DESK" }).locator(".lib-quick-more-btn").click();
    await expect(page.locator('[data-modal-id="modal_lib_phone_actions"] .company-pack-tag')).toHaveText("COMPANY");
    await expect(page.locator("#btn-phone-sheet-copy")).toBeVisible();
    await expect(page.locator("#btn-phone-sheet-call")).toBeVisible();
    await expect(page.locator("#btn-phone-sheet-edit")).toHaveCount(0);
    await expect(page.locator("#btn-phone-sheet-delete")).toHaveCount(0);
    await page.click("#btn-phone-sheet-cancel");
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-open-links");
    await page.locator('#lib-links-cat-tabs .lib-quick-cat-tab[data-category="COMPANY"]').click();
    await page.locator("#lib-links-list .lib-link-row", { hasText: "APEX TECH PORTAL" }).locator(".lib-quick-more-btn").click();
    await expect(page.locator('[data-modal-id="modal_lib_link_actions"] .company-pack-tag')).toHaveText("COMPANY");
    await expect(page.locator("#btn-link-sheet-copy")).toBeVisible();
    await expect(page.locator("#btn-link-sheet-edit")).toHaveCount(0);
    await expect(page.locator("#btn-link-sheet-delete")).toHaveCount(0);
    await page.click("#btn-link-sheet-cancel");
    await page.click("#btn-lib-subview-back");

    // 8. DL* QR Collision Modal: blocks REPLACE EXISTING, Blind-Reach [ CANCEL ] left | [ SAVE AS PERSONAL COPY ] right
    const collidingTaskQrPng = await buildQrPngBuffer(
      page,
      toQrJsonPayload("DLTASK1:", {
        t: "COMPANY B737 HYD LOTO",
        a: "29 HYD",
        e: ["737-800"],
        l: [["cb", "P6-2 A1", "QR OVERWRITE ATTEMPT"]]
      })
    );
    await page.click("#btn-lib-scan-qr");
    const [qrChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click()
    ]);
    await qrChooser.setFiles({ name: "colliding-task.png", mimeType: "image/png", buffer: collidingTaskQrPng });
    const collisionModal = page.locator('[data-modal-id="modal_qr_company_collision"]');
    await expect(collisionModal).toBeVisible();
    await expect(collisionModal.locator("button", { hasText: /REPLACE|OVERWRITE/ })).toHaveCount(0);
    const qrCancelBox = (await page.locator("#btn-qr-collision-cancel").boundingBox())!;
    const qrSaveBox = (await page.locator("#btn-qr-collision-save-personal").boundingBox())!;
    expect(qrCancelBox.x).toBeLessThan(qrSaveBox.x);
    await page.click("#btn-qr-collision-save-personal");
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "COMPANY B737 HYD LOTO (PERSONAL 2)" })
    ).toBeVisible();

    // 9. Open active aircraft N8918Q (roster 737-800 ETOPS): load company task + verify QUICK REF read-only parity
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8918Q");
    await page.keyboard.press("Enter");
    await expect(page.locator("#page-overview")).toBeVisible();
    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await page.locator("#page-routines .doc-folder-toggle", { hasText: "29 HYD" }).click();
    const acCoTaskCard = page.locator("#page-routines .routine-task-card").filter({ has: page.locator(".company-pack-tag") });
    await expect(acCoTaskCard).toContainText("COMPANY B737 HYD LOTO");
    await acCoTaskCard.click();
    await expect(page.locator("#page-overview")).toBeVisible();

    await page.locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" }).click();
    const qrCoPdfRow = page.locator("#page-quickref .doc-item-row", { hasText: "COMPANY MEL PDF" }).first();
    await expect(qrCoPdfRow.locator(".company-pack-tag")).toHaveText("COMPANY");
    await expect(qrCoPdfRow.locator("button", { hasText: /SHARE/ })).toHaveCount(0);
    await expect(qrCoPdfRow.locator("button", { hasText: "DUPLICATE TO PERSONAL" })).toHaveCount(0);
    const qrCoCardRow = page
      .locator("#page-quickref .doc-item-row")
      .filter({ hasText: "COMPANY HYD ISOLATION CARD" })
      .filter({ has: page.locator(".company-pack-tag") });
    await expect(qrCoCardRow.locator("button", { hasText: /SHARE/ })).toHaveCount(0);
    await expect(qrCoCardRow.locator("button", { hasText: "DUPLICATE TO PERSONAL" })).toBeVisible();
    await page.click("#page-quickref .btn-back-ov");

    // 10. downlock-backup.zip round-trip preserves packId locks, local PIN ★, locked ETOPS CONTROL & open aircraft
    await page.click("#rail-btn-profile");
    const backupDlPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const fullBackupBuffer = Buffer.from(readFileSync((await (await backupDlPromise).path())!));

    await holdButtonMs(page, page.locator("#btn-clear-storage"), 820);
    await page.click("#btn-clear-modal-erase");
    await expect(page.locator("body")).toHaveClass(/profile-locked/);

    const [restoreChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-blank-profile-restore")
    ]);
    await restoreChooser.setFiles({ name: "downlock-backup.zip", mimeType: "application/zip", buffer: fullBackupBuffer });
    await page.click("#btn-restore-my-workspace");
    await page.locator(".modal-box button", { hasText: /GO TO HOME/ }).click();

    await page.click("#rail-btn-profile");
    await expect(page.locator("#btn-etops-control-hide")).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#profile-etops-pack-lock-note")).toBeVisible();
    await expect(page.locator("#profile-installed-pack-summary")).toHaveText(
      "INSTALLED PACK: APEX MAINT STANDARD • v1.4"
    );

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-docs");
    await page.locator(".lib-folder-tile", { hasText: "COMPANY OPS" }).locator(".lib-folder-tile-main").click();
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "COMPANY MEL PDF" }).locator(".doc-pin-star")
    ).toBeVisible();
    await page.click("#btn-lib-bc-root");

    // Seed CREW ACCESS + LOCAL WORK HISTORY (N777PS) post-restore so REMOVE MASTER PACK proves both survive
    await context.setOffline(false);
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-1600-PACK");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();
    await page.unroute("**/api/crew/unlock");
    await context.setOffline(true);

    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N777PS");
    await page.keyboard.press("Enter");
    await page.click("#btn-ac-closeout");
    await page.getByRole("button", { name: "CLOSE OUT", exact: true }).click();
    await expect(page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N777PS" })).toHaveCount(0);

    // 11. v2 ETOPS DISABLED pack immediately unlocks ETOPS CONTROL while keeping it at SHOW, then v2.1 re-locks
    await importPackViaProfile(
      page,
      buildQ16gCompanyPackZipBuffer({ version: "2.0", etopsMode: "none" }),
      "apex-pack-v2.0-no-etops.zip"
    );
    await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);
    await expect(page.locator("#btn-etops-control-hide")).not.toHaveAttribute("aria-disabled");
    await expect(page.locator("#profile-etops-pack-lock-note")).toBeHidden();
    await importPackViaProfile(
      page,
      buildQ16gCompanyPackZipBuffer({ version: "2.1", etopsMode: "by_tail" }),
      "apex-pack-v2.1-etops.zip"
    );
    await expect(page.locator("#btn-etops-control-hide")).toHaveAttribute("aria-disabled", "true");

    // 12. PROFILE -> BACKUP & STORAGE -> REMOVE MASTER PACK (700ms hold -> Class 1 modal -> exact counts -> preserves personal/profile/aircraft)
    const removeBtn = page.locator("#btn-remove-master-pack");
    const clearBtn = page.locator("#btn-clear-storage");
    expect((await removeBtn.boundingBox())!.y).toBeLessThan((await clearBtn.boundingBox())!.y);

    await holdButtonMs(page, removeBtn, 120);
    await expect(page.locator('[data-modal-id="remove-master-pack-modal"]')).toHaveCount(0);
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO REMOVE");

    await holdButtonMs(page, removeBtn, 820);
    const removeModal = page.locator('[data-modal-id="remove-master-pack-modal"]');
    await expect(removeModal).toBeVisible();
    await expect(page.locator("#remove-pack-counts-summary")).toHaveText(
      "2 DOCS, 1 TASKS, 3 LOTO ITEMS, 2 CONTACTS/LINKS, 2 TAILS"
    );
    await expect(page.locator("#remove-pack-reassurance-copy")).toContainText(
      "PERSONAL ITEMS, WORK HISTORY & OPEN AIRCRAFT STAY UNTOUCHED"
    );
    await page.mouse.click(8, 8);
    await expect(removeModal).toBeVisible();

    const rmCancelBox = (await page.locator("#btn-remove-pack-cancel").boundingBox())!;
    const rmConfirmBox = (await page.locator("#btn-remove-pack-confirm").boundingBox())!;
    expect(rmCancelBox.x).toBeLessThan(rmConfirmBox.x);
    await page.click("#btn-remove-pack-confirm");
    await expect(removeModal).toHaveCount(0);

    await expect(page.locator("#profile-remove-pack-block")).toBeHidden();
    await expect(page.locator("#btn-etops-control-show")).toHaveClass(/active/);
    await expect(page.locator("#btn-etops-control-hide")).not.toHaveAttribute("aria-disabled");
    await expect(page.locator("#profile-etops-pack-lock-note")).toBeHidden();

    await expect(page.locator("#btn-carrier-filter-dropdown")).toContainText("WN");
    await page.locator("#page-profile button", { hasText: "1 A/C" }).click();
    await expect(page.locator("#page-profile")).toContainText("N777PS");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    const openRailN8918Q = page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N8918Q" });
    await expect(openRailN8918Q).toBeVisible();
    await openRailN8918Q.click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto")).toContainText("HYD SLEEVE");
    await page.click("#page-loto .btn-back-ov");
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS" }).click();
    await expect(page.locator("#page-cowls")).toContainText("COMPANY FWD E&E ACCESS");
    await page.click("#page-cowls .btn-back-ov");

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-docs");
    await expect(page.locator(".lib-folder-tile", { hasText: "COMPANY OPS" })).toHaveCount(0);
    await expect(page.locator(".lib-folder-tile", { hasText: "MY PERSONAL FOLDER" })).toBeVisible();
    await expect(page.locator("#page-library .doc-item-row", { hasText: "COMPANY MEL PDF" })).toHaveCount(0);
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "COMPANY HYD ISOLATION CARD (PERSONAL)" })
    ).toBeVisible();
    await expect(page.locator("#page-library .doc-item-row", { hasText: "MY PERSONAL TORQUE CARD" })).toBeVisible();

    await page.click("#btn-lib-tab-toolbox");
    await page.click('.toolbox-tool-card[data-tool-id="interpolator"]');
    await expect(
      page.locator('[data-modal-id="modal_tool_interpolator"]').getByRole("button", { name: "MY STRUT MAP", exact: true })
    ).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_interpolator"] .modal-close-x').click();

    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-cat-tabs")).toHaveCount(0);
    await expect(page.locator("#lib-phone-table")).toContainText("MY PERSONAL LEAD");
    await expect(page.locator("#lib-phone-table")).not.toContainText("APEX MCC DESK");
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-open-links");
    await expect(page.locator("#lib-links-cat-tabs")).toHaveCount(0);
    await expect(page.locator("#lib-links-list")).toContainText("MY PERSONAL FAA DRS");
    await expect(page.locator("#lib-links-list")).not.toContainText("APEX TECH PORTAL");
    await page.click("#btn-lib-subview-back");

    await context.setOffline(false);
    expect(pageErrors).toEqual([]);
  });
});
