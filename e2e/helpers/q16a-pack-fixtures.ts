import { createHash } from "node:crypto";
import { type Locator, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { encodeQrMatrix } from "../../src/features/qr-sync/qr-encoder";
import { expect } from "./q24-api-mocks";

export function toQrJsonPayload(
  prefix: "DLPHONE1:" | "DLLINKS1:",
  obj: Record<string, unknown>
): string {
  const b64Url = Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${prefix}J:${b64Url}`;
}

export const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "ipad-split-600x1194", width: 600, height: 1194 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

export const THEMES = ["dark", "light", "stealth"] as const;

export function sha256Node(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function buildMasterPackZipBuffer(version: "2026.12.01" | "2026.12.10"): Buffer {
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

export async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

export async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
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
        if (m.modules[r]![col]) {
          ctx.fillRect((col + qz) * sc, (r + qz) * sc, sc, sc);
        }
      }
    }
    return c.toDataURL("image/png");
  }, matrix);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}
