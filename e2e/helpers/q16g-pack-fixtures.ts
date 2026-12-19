import { createHash } from "node:crypto";
import { type Locator, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { encodeQrMatrix } from "../../src/features/qr-sync/qr-encoder";
import { expect } from "./q24-api-mocks";

export const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

export const THEMES = ["dark", "light", "stealth"] as const;

const sha256HexNode = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export function toQrJsonPayload(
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

export function buildQ16gCompanyPackZipBuffer(options?: {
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
        {
          id: "ls1",
          type: "ltype_co_sleeve",
          location: "FLT DECK",
          description: "HYD SLEEVE",
          custom: {}
        }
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
        {
          id: "door_co_fwd_ee",
          label: "COMPANY FWD E&E ACCESS",
          allFleets: false,
          fleets: ["737-800"]
        }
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

export async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

export async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

export async function tapLocatorCenter(page: Page, locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

export async function holdButtonMs(page: Page, locator: Locator, holdMs: number): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  await page.mouse.up();
}

export async function buildQrPngBuffer(page: Page, qrText: string): Promise<Buffer> {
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

export async function importPackViaProfile(
  page: Page,
  zipBuffer: Buffer,
  fileName: string
): Promise<void> {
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
