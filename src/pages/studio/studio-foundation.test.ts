import { unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isStudioHashRoute } from "@shared/lib/format";
import {
  compileMasterPackZipBytes,
  formatMasterPackReleaseFilename,
  loadStudioPackFromZipBytes,
  parseStudioFolderVirtualFiles,
  serializeStudioPackToFolderTextFiles
} from "@pages/studio/studio-fs";
import { mountStudioPage } from "@pages/studio/desktop-studio-page";
import {
  parseMasterPackManifestStrict,
  parseStudioDocumentsRelativePath,
  parseStudioJsonFile,
  parseStudioLinksFile,
  parseStudioPhoneBookFile,
  serializeStudioJsonConfig
} from "@pages/studio/studio-schemas";
import {
  createBlankStudioPack,
  getStudioState,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioVolatileTheme,
  updateStudioPackName
} from "@pages/studio/studio-state";

describe("Queue #16A.1 — Library Studio (#studio) Foundation & Zero-Trace Engine", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.documentElement.setAttribute("data-theme", "dark");
    document.body.setAttribute("data-theme", "dark");
    resetStudioVolatileState();
  });

  afterEach(() => {
    resetStudioVolatileState();
  });

  it("recognizes #studio hash routes cleanly", () => {
    expect(isStudioHashRoute("#studio")).toBe(true);
    expect(isStudioHashRoute("#/studio")).toBe(true);
    expect(isStudioHashRoute("  #STUDIO ")).toBe(true);
    expect(isStudioHashRoute("")).toBe(false);
    expect(isStudioHashRoute("#home")).toBe(false);
  });

  it("rejects forbidden Crew/Admin credential keys and DLCREW1:/dl_ token strings while stripping unknown keys", () => {
    for (const forbiddenKey of [
      "crewToken",
      "crew_invite",
      "crew_session",
      "crewGroupId",
      "crewSharePayload",
      "crewGraceExpiresAt",
      "adminToken",
      "backupCode",
      "deviceId"
    ]) {
      expect(() =>
        parseStudioJsonFile({
          schema: "downlock_studio_v1",
          packId: "mx-line",
          packName: "LINE OPS",
          version: "2026.12.10",
          [forbiddenKey]: "secret-value"
        })
      ).toThrow(/FORBIDDEN CREDENTIAL FIELD/i);
    }

    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "mx-line",
        packName: "DLCREW1:Z:abc123",
        version: "2026.12.10"
      })
    ).toThrow(/LIVE CREW ACCESS TOKEN VALUE IS FORBIDDEN/i);

    expect(() =>
      parseMasterPackManifestStrict({
        schema: "downlock_pack_zip_v1",
        packId: "mx-line",
        packName: "LINE OPS",
        version: "2026.12.10",
        compiledAt: "2026-12-10T00:00:00.000Z",
        crewToken: "dl_eyJ0eXAiOiJjcmV3X3Nlc3Npb24ifQ.sig"
      })
    ).toThrow(/FORBIDDEN CREDENTIAL FIELD/i);

    const parsedClean = parseStudioJsonFile({
      schema: "downlock_studio_v1",
      packId: "mx-line",
      packName: "line ops pack",
      version: "2026.12.10",
      categories: ["station", "PERSONAL", "vendor"],
      stations: ["dfw", "kdal"],
      packDownloadUrl: "https://packs.example.com/releases/mx-line.zip",
      benignEditorNote: "ignored"
    });

    expect(parsedClean.packName).toBe("LINE OPS PACK");
    expect(parsedClean.categories).toEqual(["STATION", "VENDOR"]);
    expect(parsedClean.stations).toEqual(["KDFW", "KDAL"]);
    expect("benignEditorNote" in parsedClean).toBe(false);

    const serialized = serializeStudioJsonConfig(parsedClean);
    expect(Object.keys(serialized).sort()).toEqual([
      "categories",
      "packDownloadUrl",
      "packId",
      "packName",
      "schema",
      "stations",
      "version"
    ]);
  });

  it("enforces strict 2-level DOCUMENTS folder depth and strict https: port-443 URLs on links and packDownloadUrl", () => {
    expect(parseStudioDocumentsRelativePath(["MEL.pdf"])).toEqual({
      folderSegments: [],
      fileName: "MEL.pdf"
    });
    expect(
      parseStudioDocumentsRelativePath(["737NG", "ELEC", "wiring.pdf"])
    ).toEqual({
      folderSegments: ["737NG", "ELEC"],
      fileName: "wiring.pdf"
    });
    expect(() =>
      parseStudioDocumentsRelativePath(["L1", "L2", "L3", "too-deep.pdf"])
    ).toThrow(/EXCEEDS 2-LEVEL MAXIMUM/i);

    expect(() =>
      parseStudioJsonFile({
        schema: "downlock_studio_v1",
        packId: "mx-line",
        packName: "LINE OPS",
        version: "1.0",
        packDownloadUrl: "http://packs.example.com/mx-line.zip"
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      parseStudioLinksFile({
        entries: [
          {
            packItemId: "lnk_bad",
            title: "INSECURE PORTAL",
            url: "https://portal.example.com:8443/docs",
            category: "COMPANY",
            stations: ["ALL"]
          }
        ]
      })
    ).toThrow(/PORT 443/i);

    const validPhone = parseStudioPhoneBookFile({
      entries: [
        {
          packItemId: "phn_mcc",
          name: "dfw mcc desk",
          number: "9725550144",
          description: "24/7 maintenance control",
          category: "station",
          stations: ["dfw"]
        }
      ]
    });
    expect(validPhone[0]).toMatchObject({
      packItemId: "phn_mcc",
      name: "DFW MCC DESK",
      number: "(972) 555-0144",
      category: "STATION",
      stations: ["KDFW"]
    });
  });

  it("round-trips shared company folder files -> compiled downlock_pack_zip_v1 .zip -> in-memory loader and rejects tampered SHA-256", async () => {
    const pdfBytes = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3
    ]);

    const folderPack = await parseStudioFolderVirtualFiles(
      [
        {
          relativePathSegments: ["studio.json"],
          file: new Blob([
            JSON.stringify({
              schema: "downlock_studio_v1",
              packId: "alpha-mx",
              packName: "ALPHA TECH OPS",
              version: "2026.12.10",
              categories: ["STATION", "COMPANY", "VENDOR", "EMERGENCY"],
              stations: ["KDFW", "KDAL"]
            })
          ])
        },
        {
          relativePathSegments: ["DOCUMENTS", "737NG", "SCHEMATICS", "hyd.pdf"],
          file: new Blob([pdfBytes], { type: "application/pdf" })
        },
        {
          relativePathSegments: [
            "DOCUMENTS",
            "737NG",
            "SCHEMATICS",
            "hyd.pdf.meta.json"
          ],
          file: new Blob([
            JSON.stringify({
              packItemId: "doc_hyd_737",
              title: "737NG HYD SCHEMATIC",
              ata: "29 HYD",
              fleets: ["737-800"],
              allFleets: false,
              pinned: true
            })
          ])
        },
        {
          relativePathSegments: ["DOCUMENTS", "737NG", "towing.card.json"],
          file: new Blob([
            JSON.stringify({
              packItemId: "card_tow_737",
              title: "737 TOWING LIMITS",
              ata: "09 TOWING / TAXI",
              fleets: ["737-800"],
              allFleets: false,
              cardBody: "INSTALL NOSE GEAR STEERING BYPASS PIN BEFORE PUSH."
            })
          ])
        },
        {
          relativePathSegments: ["TASKS", "apu-loto.task.json"],
          file: new Blob([
            JSON.stringify({
              packItemId: "tsk_apu_loto",
              title: "APU BATT LOTO",
              ata: "49 APU",
              fleets: ["737-800"],
              allFleets: false,
              lotoSteps: [
                {
                  type: "cb",
                  location: "P6-3 A1",
                  description: "APU CONT"
                }
              ],
              cowlSteps: [],
              noteSteps: [{ text: "VERIFY APU MASTER SWITCH OFF" }]
            })
          ])
        },
        {
          relativePathSegments: ["loto-config.json"],
          file: new Blob([
            JSON.stringify({
              cbFormatMode: "oem",
              customTypes: [
                { id: "lt_collar", label: "SLEEVE", category: "device" }
              ],
              customFields: [],
              customDoors: [
                {
                  id: "door_ee_bay",
                  label: "FWD E/E ACCESS",
                  allFleets: false,
                  fleets: ["737-800"]
                }
              ]
            })
          ])
        },
        {
          relativePathSegments: ["phone-book.json"],
          file: new Blob([
            JSON.stringify({
              entries: [
                {
                  packItemId: "phn_dfw_ops",
                  name: "DFW LINE DESK",
                  number: "(972) 555-0199",
                  description: "Gate assignments",
                  category: "STATION",
                  stations: ["KDFW"]
                }
              ]
            })
          ])
        },
        {
          relativePathSegments: ["links.json"],
          file: new Blob([
            JSON.stringify({
              entries: [
                {
                  packItemId: "lnk_faa_drs",
                  title: "FAA DRS",
                  url: "https://drs.faa.gov",
                  description: "AD lookup",
                  category: "COMPANY",
                  stations: ["ALL"]
                }
              ]
            })
          ])
        }
      ],
      "folder_rw"
    );

    expect(folderPack.folders).toHaveLength(2);
    expect(folderPack.documents).toHaveLength(2);
    expect(folderPack.tasks).toHaveLength(1);
    expect(folderPack.phoneBook).toHaveLength(1);
    expect(folderPack.links).toHaveLength(1);
    expect(formatMasterPackReleaseFilename(folderPack)).toBe(
      "downlock-pack-alpha-mx-v2026.12.10.zip"
    );

    const serializedText = serializeStudioPackToFolderTextFiles(folderPack);
    expect(Object.keys(serializedText)).toContain("studio.json");
    expect(Object.keys(serializedText)).toContain(
      "TASKS/tsk_apu_loto.task.json"
    );

    const zipBytes = await compileMasterPackZipBytes(folderPack);
    const reloaded = await loadStudioPackFromZipBytes(zipBytes);
    expect(reloaded.sourceMode).toBe("zip_memory");
    expect(reloaded.packId).toBe("alpha-mx");
    expect(reloaded.packName).toBe("ALPHA TECH OPS");
    expect(reloaded.folders).toHaveLength(2);
    expect(reloaded.documents).toHaveLength(2);
    expect(reloaded.tasks[0]?.packItemId).toBe("tsk_apu_loto");
    expect(reloaded.phoneBook[0]?.packItemId).toBe("phn_dfw_ops");
    expect(reloaded.links[0]?.packItemId).toBe("lnk_faa_drs");

    // Tamper binary payload inside .zip -> SHA-256 check must reject
    const unzipped = unzipSync(zipBytes);
    const pdfKey = Object.keys(unzipped).find((k) => k.endsWith(".pdf"))!;
    const corruptedPdf = new Uint8Array(unzipped[pdfKey]!);
    corruptedPdf[corruptedPdf.length - 1] = 0x00;
    const tamperedZip = zipSync({
      ...unzipped,
      [pdfKey]: [corruptedPdf, { level: 0 }]
    });
    await expect(loadStudioPackFromZipBytes(tamperedZip)).rejects.toThrow(
      /CHECKSUM MISMATCH/i
    );
  });

  it("supports DARK | LIGHT | STEALTH volatile theme parity, writes 0 web-storage keys, and restores pre-studio theme on unmount", () => {
    document.documentElement.setAttribute("data-theme", "stealth");
    let metaEl = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!metaEl) {
      metaEl = document.createElement("meta");
      metaEl.name = "theme-color";
      document.head.appendChild(metaEl);
    }
    metaEl.content = "#000000";
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const onExit = vi.fn();

    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const ctrl = mountStudioPage({
      hostEl,
      onExitToMechanicApp: onExit
    });

    // STEALTH is preserved natively inside #studio with all 3 theme buttons rendered
    expect(document.documentElement.getAttribute("data-theme")).toBe("stealth");
    expect(hostEl.querySelector("#btn-studio-theme-dark")).not.toBeNull();
    expect(hostEl.querySelector("#btn-studio-theme-light")).not.toBeNull();
    expect(hostEl.querySelector("#btn-studio-theme-stealth")).not.toBeNull();
    expect(hostEl.querySelector("#btn-studio-theme-red")).toBeNull();

    setStudioVolatileTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    setStudioVolatileTheme("stealth");
    expect(document.documentElement.getAttribute("data-theme")).toBe("stealth");
    expect(metaEl.content).toBe("#000000");
    setStudioVolatileTheme("light");

    // Simulate window blur -> external mutation -> visibilitychange/focus re-sync with 0 storage writes
    document.documentElement.setAttribute("data-theme", "dark");
    window.dispatchEvent(new Event("focus"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    // + START NEW PACK opens directly on Tab 1 (COMPANY PROFILE) with UNTITLED PACK header fallback
    (hostEl.querySelector("#btn-studio-start-new") as HTMLButtonElement).click();
    expect(getStudioState().activeTab).toBe("company_profile");
    expect(hostEl.querySelector("#studio-pack-name-readout")?.textContent).toBe(
      "UNTITLED PACK"
    );
    expect(hostEl.querySelector("#btn-studio-publish-cta")).toBeNull();

    openStudioPackInMemory(createBlankStudioPack("DELTA HANGAR PACK"));
    updateStudioPackName("UPDATED HANGAR PACK");
    expect(getStudioState().isDirty).toBe(true);
    expect(getStudioState().pack?.packName).toBe("UPDATED HANGAR PACK");
    expect(hostEl.querySelector("#studio-pack-name-readout")?.textContent).toBe(
      "UPDATED HANGAR PACK"
    );

    // Zero trace in localStorage and sessionStorage
    expect(Object.keys(localStorage)).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);

    const beforeUnloadAdded = addSpy.mock.calls.find(
      (c) => String(c[0]) === "beforeunload"
    )?.[1];
    expect(beforeUnloadAdded).toBeTypeOf("function");

    ctrl.unmount();

    const beforeUnloadRemoved = removeSpy.mock.calls.find(
      (c) => String(c[0]) === "beforeunload" && c[1] === beforeUnloadAdded
    );
    expect(beforeUnloadRemoved).toBeDefined();
    expect(getStudioState().pack).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("stealth");
    expect(metaEl.content).toBe("#000000");

    addSpy.mockRestore();
    removeSpy.mockRestore();
    hostEl.remove();
  });
});
