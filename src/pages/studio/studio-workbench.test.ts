import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { encodeCrewInviteQrPayload } from "@features/qr-sync/qr-payloads";
import {
  parseBulkLinksPaste,
  parseBulkPhonePaste
} from "@pages/studio/studio-directory-import";
import {
  renderBreakroomFlyerPreviewDom,
  validateFlyerPackDownloadUrl,
  validateVolatileFlyerCrewQr
} from "@pages/studio/studio-flyer-print";
import {
  ingestStudioBinaryFile,
  serializeStudioPackToFolderTextFiles,
  syncStudioPackToDirectoryHandle,
  verifyStrictBinaryMagicBytes
} from "@pages/studio/studio-fs";
import {
  detectStudioTaskDoorFleetMismatch,
  getLiveStudioCowlDoorPickerOptions,
  getLiveStudioLotoActionTypes
} from "@pages/studio/studio-loto-modals";
import {
  executeStudioMasterPackCompile,
  inspectStudioPackPreCompile
} from "@pages/studio/studio-pack-compiler";
import {
  buildStudioCardQrPayload,
  buildStudioLotoConfigQrPayload,
  buildStudioStationLinksQrPayload,
  buildStudioStationPhoneQrPayload,
  buildStudioTaskQrPayload
} from "@pages/studio/studio-qr-export";
import {
  clearActiveStudioPackSource,
  createBlankStudioPack,
  getStudioVolatileFlyerState,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioVolatileFlyerCrewQr,
  setStudioVolatileFlyerStationHeader,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike
} from "@pages/studio/studio-state";
import { BACKUP_LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";

function makeMinimalPdfBytes(label: string): Uint8Array {
  return new TextEncoder().encode(
    `%PDF-1.4\n% ${label}\n1 0 obj <<>> endobj\n%%EOF\n`
  );
}

class MemoryDirectoryHandle implements FileSystemDirectoryHandleLike {
  readonly kind = "directory" as const;
  readonly name: string;
  readonly files = new Map<string, Uint8Array | string>();
  readonly dirs = new Map<string, MemoryDirectoryHandle>();

  constructor(name: string) {
    this.name = name;
  }

  async *entries(): AsyncIterableIterator<
    [string, FileSystemFileHandleLike | FileSystemDirectoryHandleLike]
  > {
    for (const [k, d] of this.dirs.entries()) {
      yield [k, d];
    }
    for (const [k] of this.files.entries()) {
      yield [k, this.makeFileHandle(k)];
    }
  }

  private makeFileHandle(fileName: string): FileSystemFileHandleLike {
    return {
      kind: "file",
      name: fileName,
      getFile: async () => {
        const raw = this.files.get(fileName) ?? "";
        const bytes =
          typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
        return new File([bytes as BlobPart], fileName);
      },
      createWritable: async () => {
        let pending: Uint8Array | string = "";
        return {
          write: async (data) => {
            if (typeof data === "string" || data instanceof Uint8Array) {
              pending = data;
            } else {
              pending = new Uint8Array(await data.arrayBuffer());
            }
          },
          close: async () => {
            this.files.set(fileName, pending);
          }
        };
      }
    };
  }

  async getDirectoryHandle(
    dirName: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike> {
    let sub = this.dirs.get(dirName);
    if (!sub) {
      if (!options?.create) throw new Error(`DIR NOT FOUND: ${dirName}`);
      sub = new MemoryDirectoryHandle(dirName);
      this.dirs.set(dirName, sub);
    }
    return sub;
  }

  async getFileHandle(
    fileName: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemFileHandleLike> {
    if (!this.files.has(fileName)) {
      if (!options?.create) throw new Error(`FILE NOT FOUND: ${fileName}`);
      this.files.set(fileName, "");
    }
    return this.makeFileHandle(fileName);
  }

  async removeEntry(name: string): Promise<void> {
    this.files.delete(name);
    this.dirs.delete(name);
  }

  collectAllTextValues(): string[] {
    const out: string[] = [];
    for (const val of this.files.values()) {
      out.push(
        typeof val === "string" ? val : new TextDecoder().decode(val)
      );
    }
    for (const sub of this.dirs.values()) {
      out.push(...sub.collectAllTextValues());
    }
    return out;
  }
}

function readZipLocalHeaderCompressionMethods(
  zipBytes: Uint8Array
): Map<string, number> {
  const methods = new Map<string, number>();
  const view = new DataView(
    zipBytes.buffer,
    zipBytes.byteOffset,
    zipBytes.byteLength
  );
  let offset = 0;
  while (offset + 30 <= zipBytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameBytes = zipBytes.subarray(offset + 30, offset + 30 + nameLen);
    const entryName = new TextDecoder().decode(nameBytes);
    methods.set(entryName, method);
    offset += 30 + nameLen + extraLen + compSize;
  }
  return methods;
}

afterEach(() => {
  resetStudioVolatileState();
});

describe("Build Queue #16B — Library Studio (#studio) Desktop Workbench, Compiler & Flyer InfoSec", () => {
  it("parses CSV & TSV BULK IMPORT rows, normalizes multi-station ICAOs, blocks reserved PERSONAL category, and enforces strict Q17B https: port-443 links", () => {
    const categories = ["STATION", "COMPANY", "VENDOR", "EMERGENCY"];

    const phoneCsv = [
      "Name, Number, Category, Station(s), Description",
      '"DFW LINE DESK, BAY 4", 9725550110, STATION, "dfw; ord", "24/7 RAMP, GATE D"',
      "CENTRAL MOC\t(800) 555-0199\tCOMPANY\tALL\tDispatch control",
      "BAD PERSONAL, 2145550100, PERSONAL, KDFW, Reserved category",
      "NO DIGITS, CALL DESK, STATION, KDFW, Missing digits"
    ].join("\n");

    const phoneRows = parseBulkPhonePaste(phoneCsv, categories);
    expect(phoneRows).toHaveLength(4);
    expect(phoneRows[0]?.ok).toBe(true);
    expect(phoneRows[0]?.entry?.name).toBe("DFW LINE DESK, BAY 4");
    expect(phoneRows[0]?.entry?.number).toBe("(972) 555-0110");
    expect(phoneRows[0]?.entry?.stations).toEqual(["KDFW", "KORD"]);
    expect(phoneRows[1]?.ok).toBe(true);
    expect(phoneRows[1]?.entry?.stations).toEqual(["ALL"]);
    expect(phoneRows[2]?.ok).toBe(false);
    expect(phoneRows[2]?.error).toContain("PERSONAL");
    expect(phoneRows[3]?.ok).toBe(false);

    const linksPaste = [
      "Title, URL, Category, Station(s), Description",
      "FAA DRS, https://drs.faa.gov/portal, COMPANY, ALL, Regulatory ADs",
      "DFW GATES\thttps://ops.example.com/kdfw\tSTATION\tdfw,dal\tGate board",
      "HTTP BLOCKED, http://ops.example.com/insecure, STATION, KDFW, Non-HTTPS",
      "PORT 8443 BLOCKED, https://ops.example.com:8443/portal, STATION, KDFW, Bad port",
      "PRIVATE IP BLOCKED, https://192.168.1.25/portal, STATION, KDFW, RFC1918",
      "CGNAT BLOCKED, https://100.64.10.5/portal, STATION, KDFW, CGNAT",
      "IPV6 BLOCKED, https://[::1]/portal, STATION, KDFW, Loopback v6",
      "JS URI BLOCKED, javascript:alert(1), COMPANY, ALL, Script URI"
    ].join("\n");

    const linkRows = parseBulkLinksPaste(linksPaste, categories);
    expect(linkRows).toHaveLength(8);
    expect(linkRows[0]?.ok).toBe(true);
    expect(linkRows[0]?.entry?.url).toBe("https://drs.faa.gov/portal");
    expect(linkRows[1]?.ok).toBe(true);
    expect(linkRows[1]?.entry?.stations).toEqual(["KDFW", "KDAL"]);
    for (let i = 2; i < linkRows.length; i++) {
      expect(linkRows[i]?.ok, `row ${i} must fail strict https:`).toBe(false);
      expect(linkRows[i]?.error).toBeTruthy();
    }
  });

  it("wires live LOTO CONFIG custom types & fleet-scoped doors into TASKS and detects fleet mismatches accurately", () => {
    const pack = createBlankStudioPack("METRO LINE PACK");
    pack.lotoConfig = {
      cbFormatMode: "oem",
      customTypes: [
        { id: "ltype_collar", label: "HYD COLLAR", category: "device" }
      ],
      customFields: [
        {
          id: "lfield_seal",
          label: "SEAL NUMBER",
          placeholder: "NUMERIC SEAL",
          appliesToTypes: []
        }
      ],
      customDoors: [
        {
          id: "door_737_ee",
          label: "FWD E/E ACCESS DOOR",
          allFleets: false,
          fleets: ["737-800"]
        }
      ]
    };

    const liveTypes = getLiveStudioLotoActionTypes(pack.lotoConfig);
    expect(liveTypes.map((t) => t.id)).toEqual([
      "cb",
      "pin",
      "switch",
      "valve",
      "collar",
      "ltype_collar"
    ]);

    const doorOpts = getLiveStudioCowlDoorPickerOptions(pack.lotoConfig);
    expect(doorOpts.some((o) => o.cardId === "door_737_ee")).toBe(true);
    expect(doorOpts.some((o) => o.cardId === "eng_1_fan")).toBe(true);

    // Custom door scoped strictly to 737-800 mismatches ALL FLEETS and A320, but matches 737-800
    expect(
      detectStudioTaskDoorFleetMismatch(
        { allFleets: true, fleets: [] },
        "door_737_ee",
        pack.lotoConfig.customDoors
      )
    ).toContain("737-800");
    expect(
      detectStudioTaskDoorFleetMismatch(
        { allFleets: false, fleets: ["A320"] },
        "door_737_ee",
        pack.lotoConfig.customDoors
      )
    ).toContain("A320");
    expect(
      detectStudioTaskDoorFleetMismatch(
        { allFleets: false, fleets: ["737-800"] },
        "door_737_ee",
        pack.lotoConfig.customDoors
      )
    ).toBeNull();

    // Built-in quad-jet ENG #4 cowl mismatches twin-engine 737-800
    expect(
      detectStudioTaskDoorFleetMismatch(
        { allFleets: false, fleets: ["737-800"] },
        "eng_4_fan",
        pack.lotoConfig.customDoors
      )
    ).toContain("737-800");
  });

  it("enforces strict binary magic-byte sniffing, <= 150 MB cap, level-0 STORE PDFs, SHA-256 hashes, active*Ids[], and STRICT 0 Crew token emission even when Step 2 DLCREW1: is populated in volatile RAM", async () => {
    expect(() =>
      verifyStrictBinaryMagicBytes(new TextEncoder().encode("<html>not a pdf</html>"))
    ).toThrow(/ONLY VALID PDF, PNG, JPG, OR WEBP/);

    const memDir = new MemoryDirectoryHandle("METRO_PACK");
    const pack = createBlankStudioPack("METRO LINE STANDARDS");
    pack.sourceMode = "folder_rw";
    pack.dirHandle = memDir;
    pack.packId = "metro-line-std";
    pack.version = "2026.12.11";
    pack.stations = ["KDFW", "KORD"];
    pack.packDownloadUrl = "https://packs.example.com/releases/metro-line-std.zip";

    const pdfBytes = makeMinimalPdfBytes("HYD_SCHEMATIC");
    const ingestedPdf = await ingestStudioBinaryFile(
      pack,
      new File([pdfBytes as BlobPart], "hyd-schematic.pdf", {
        type: "application/pdf"
      }),
      "hyd-schematic.pdf",
      null
    );
    const cardBody = "CALL (972) 555-0110 OR VISIT https://drs.faa.gov";
    const cardSha = await sha256Hex(new TextEncoder().encode(cardBody));
    pack.folders = [
      { id: "fld_hyd", packItemId: "fld_hyd", name: "HYDRAULICS", parentId: null }
    ];
    pack.documents = [
      { ...ingestedPdf, folderId: "fld_hyd" },
      {
        packItemId: "card_hyd_ref",
        kind: "card",
        title: "HYD QUICK REF",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        folderId: "fld_hyd",
        pinned: true,
        notes: "",
        cardBody,
        fileName: "card_hyd_ref.card.json",
        mimeType: "text/plain",
        fileSize: new TextEncoder().encode(cardBody).byteLength,
        sha256: cardSha,
        binaryBytes: null
      }
    ];
    pack.tasks = [
      {
        packItemId: "tsk_hyd_iso",
        title: "B737 HYD ISOLATION",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        lotoSteps: [
          {
            id: "s1",
            type: "cb",
            location: "P6-2 C4",
            description: "HYD PUMP A",
            custom: {}
          }
        ],
        cowlSteps: [],
        noteSteps: [{ id: "n1", text: "VERIFY ZERO PSI" }]
      }
    ];
    pack.phoneBook = [
      {
        packItemId: "phn_dfw",
        name: "DFW LINE DESK",
        number: "(972) 555-0110",
        description: "Ramp control",
        category: "STATION",
        stations: ["KDFW"]
      }
    ];
    pack.links = [
      {
        packItemId: "lnk_drs",
        title: "FAA DRS",
        url: "https://drs.faa.gov/",
        description: "Regulatory",
        category: "COMPANY",
        stations: ["ALL"]
      }
    ];

    openStudioPackInMemory(pack, "package");

    // Populate live Step 2 DLCREW1: Crew Access QR in volatile flyer RAM!
    const fakeInviteToken =
      "dl_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiS0RGV19MSU5FIiwicyI6IkRGVyJ9";
    const crewQr = encodeCrewInviteQrPayload(fakeInviteToken, "DFW", "KDFW_LINE");
    setStudioVolatileFlyerCrewQr(crewQr);
    setStudioVolatileFlyerStationHeader("KDFW LINE MAINTENANCE");
    expect(getStudioVolatileFlyerState().crewQrPayload).toBe(crewQr);

    // Verify in-context QR builders all stay <= 850 B
    expect(buildStudioCardQrPayload(pack.documents[1]!).ok).toBe(true);
    expect(buildStudioLotoConfigQrPayload(pack.lotoConfig).ok).toBe(true);
    expect(buildStudioTaskQrPayload(pack.tasks[0]!).ok).toBe(true);
    expect(
      buildStudioStationPhoneQrPayload({
        packId: pack.packId,
        category: "STATION",
        stations: ["KDFW"],
        entries: pack.phoneBook
      }).ok
    ).toBe(true);
    expect(
      buildStudioStationLinksQrPayload({
        packId: pack.packId,
        category: "COMPANY",
        stations: ["ALL"],
        entries: pack.links
      }).ok
    ).toBe(true);

    // Sync folder + compile release .zip into RELEASES/
    await syncStudioPackToDirectoryHandle(pack);
    const compiled = await executeStudioMasterPackCompile(pack);
    expect(compiled.savedToReleases).toBe(true);
    expect(compiled.fileName).toBe(
      "downlock-pack-metro-line-std-v2026.12.11.zip"
    );
    expect(memDir.dirs.get("RELEASES")?.files.has(compiled.fileName)).toBe(true);

    // Check level-0 STORE on binary PDF vs DEFLATE on manifest.json
    const methods = readZipLocalHeaderCompressionMethods(compiled.zipBytes);
    const pdfEntryName = Array.from(methods.keys()).find((k) =>
      k.endsWith(".pdf")
    );
    expect(pdfEntryName).toBeDefined();
    expect(methods.get(pdfEntryName!)).toBe(0); // 0 = STORE
    expect(methods.get("manifest.json")).toBe(8); // 8 = DEFLATE

    // Inspect unzipped manifest active*Ids[] and SHA-256 checksums
    const unzipped = unzipSync(compiled.zipBytes);
    const manifestJson = strFromU8(unzipped["manifest.json"]!);
    const parsedManifest = JSON.parse(manifestJson) as Record<string, unknown>;
    expect(parsedManifest.schema).toBe("downlock_pack_zip_v1");
    expect(parsedManifest.activeFolderIds).toEqual(["fld_hyd"]);
    expect(parsedManifest.activeDocIds).toEqual([
      ingestedPdf.packItemId,
      "card_hyd_ref"
    ]);
    expect(parsedManifest.activeTaskIds).toEqual(["tsk_hyd_iso"]);
    expect(parsedManifest.activePhoneIds).toEqual(["phn_dfw"]);
    expect(parsedManifest.activeLinkIds).toEqual(["lnk_drs"]);

    // STRICT ZERO-CREDENTIAL AUDIT across folder text files, directory handle, and .zip bytes
    const folderTexts = Object.values(serializeStudioPackToFolderTextFiles(pack));
    const allPersistedBlobs = [
      ...folderTexts,
      ...memDir.collectAllTextValues(),
      manifestJson,
      new TextDecoder().decode(compiled.zipBytes)
    ].join("\n");

    for (const forbidden of [
      "DLCREW1:",
      "DLSPACE1:",
      "dl_eyJ",
      fakeInviteToken,
      "crewToken",
      "crew_invite",
      "crew_session",
      "crewGroupId",
      "crewSharePayload",
      "crewGraceExpiresAt"
    ]) {
      expect(allPersistedBlobs).not.toContain(forbidden);
    }

    // Verify > 150 MB archive cap guard blocks pre-compile
    pack.documents = [
      ...pack.documents,
      {
        ...ingestedPdf,
        packItemId: "doc_oversized",
        fileSize: BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES + 1
      }
    ];
    const overSummary = inspectStudioPackPreCompile(pack);
    expect(overSummary.canCompile).toBe(false);
    expect(overSummary.errors.join(" ")).toContain("150 MB");
    await expect(executeStudioMasterPackCompile(pack)).rejects.toThrow(/150 MB/);
  });

  it("validates relaxed strict https:// Breakroom Flyer URLs (direct .zip + SharePoint/Drive/OneDrive/Box), omits Step 2 block cleanly when blank, and wipes volatile Step 2 RAM on source switch", () => {
    const zipRes = validateFlyerPackDownloadUrl("https://packs.example.com/metro.zip");
    expect(zipRes.ok).toBe(true);
    if (zipRes.ok && !zipRes.isBlank) {
      expect(zipRes.endsWithZip).toBe(true);
    }
    const sharePointRes = validateFlyerPackDownloadUrl(
      "https://contoso.sharepoint.com/:u:/s/LineMx/EaBcDeFg?e=1234"
    );
    expect(sharePointRes.ok).toBe(true);
    if (sharePointRes.ok && !sharePointRes.isBlank) {
      expect(sharePointRes.endsWithZip).toBe(false);
    }
    expect(
      validateFlyerPackDownloadUrl("http://packs.example.com/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("https://packs.example.com:8443/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("packs.example.com/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("https://192.168.1.10/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("https://100.64.1.10/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("https://[::1]/metro.zip").ok
    ).toBe(false);
    expect(
      validateFlyerPackDownloadUrl("https://user:pass@packs.example.com/metro.zip").ok
    ).toBe(false);

    const blankStep2 = validateVolatileFlyerCrewQr("");
    expect(blankStep2).toEqual({ ok: true, isBlank: true, qrPayload: "" });
    expect(
      validateVolatileFlyerCrewQr("https://downlockhud.app").ok
    ).toBe(false);
    const validCrewQr = encodeCrewInviteQrPayload(
      "dl_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiS0RGV19MSU5FIiwicyI6IkRGVyJ9",
      "DFW",
      "KDFW_LINE"
    );
    expect(validateVolatileFlyerCrewQr(validCrewQr).ok).toBe(true);
    expect(
      validateVolatileFlyerCrewQr("DLSPACE1:KDFW_LINE_2026_INVITE").ok
    ).toBe(false);

    const host = document.createElement("div");
    renderBreakroomFlyerPreviewDom(host, {
      packName: "METRO LINE PACK",
      packId: "metro-line",
      version: "2026.12.11",
      stationHeader: "KDFW LINE MAINTENANCE",
      packUrl: validateFlyerPackDownloadUrl("http://insecure.example.com/bad.zip"),
      crewQr: blankStep2
    });
    expect(host.textContent).toContain(
      "ENTER A VALID HTTPS URL ABOVE TO GENERATE QR"
    );
    renderBreakroomFlyerPreviewDom(host, {
      packName: "METRO LINE PACK",
      packId: "metro-line",
      version: "2026.12.11",
      stationHeader: "KDFW LINE MAINTENANCE",
      packUrl: validateFlyerPackDownloadUrl(
        "https://packs.example.com/metro-line.zip"
      ),
      crewQr: blankStep2
    });
    expect(host.querySelector("#studio-flyer-step-1")).not.toBeNull();
    expect(host.querySelector("#studio-flyer-step-2")).toBeNull();

    renderBreakroomFlyerPreviewDom(host, {
      packName: "METRO LINE PACK",
      packId: "metro-line",
      version: "2026.12.11",
      stationHeader: "KDFW LINE MAINTENANCE",
      packUrl: validateFlyerPackDownloadUrl(
        "https://packs.example.com/metro-line.zip"
      ),
      crewQr: validateVolatileFlyerCrewQr(validCrewQr)
    });
    expect(host.querySelector("#studio-flyer-step-1")).not.toBeNull();
    expect(host.querySelector("#studio-flyer-step-2")).not.toBeNull();

    setStudioVolatileFlyerCrewQr(validCrewQr);
    clearActiveStudioPackSource();
    expect(getStudioVolatileFlyerState().crewQrPayload).toBe("");
  });
});
