import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAllDocuments, initDocsStore } from "@entities/docs/store";
import {
  addCustomDoorDefinition,
  addCustomLotoType,
  addLotoCustomField,
  getLotoConfig,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  setCbDisplayFormat
} from "@entities/loto-config/store";
import {
  getProfile,
  initProfileStore,
  isCrewUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  getAllTaskTemplates,
  initTasksStore,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  encodeQrMatrix,
  getQrAlphanumericMaxChars,
  isQrAlphanumeric
} from "@features/qr-sync/qr-encoder";
import {
  cleanupQrPrintSheet,
  decodeQrTextFromImageData,
  openCrewInviteQrModal,
  redeemScannedCrewQrOnline
} from "@features/qr-sync/qr-modals";
import {
  decodeAndApplyQrPayload,
  encodeCrewInviteQrPayload,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  extractCrewQrUnlockInfo,
  getUtf8ByteLength
} from "@features/qr-sync/qr-payloads";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

function rasterizeQrMatrixToImageData(payloadText: string): ImageData {
  const matrix = encodeQrMatrix(payloadText);
  const quietZone = 4;
  const scale = 4;
  const totalModules = matrix.size + quietZone * 2;
  const dim = totalModules * scale;
  const rgba = new Uint8ClampedArray(dim * dim * 4);
  rgba.fill(255);

  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r]!;
    for (let c = 0; c < matrix.size; c++) {
      if (!row[c]) continue;
      const startY = (r + quietZone) * scale;
      const startX = (c + quietZone) * scale;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const idx = ((startY + dy) * dim + (startX + dx)) * 4;
          rgba[idx] = 0;
          rgba[idx + 1] = 0;
          rgba[idx + 2] = 0;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  return {
    data: rgba,
    width: dim,
    height: dim,
    colorSpace: "srgb"
  } as ImageData;
}

describe("Offline ISO 18004 QR Encoder + jsQR Optical Round-Trip & PC Print Gate", () => {
  beforeEach(async () => {
    closeAllModals();
    cleanupQrPrintSheet();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initLotoConfigStore();
    await initTasksStore();
    await initDocsStore();
  });

  it("optically encodes and decodes a 3-part Task (LOTO + Cowls/Doors + multi-line Note) via jsQR", async () => {
    const sampleTask: TaskTemplateRecord = {
      id: "task_idg_1",
      title: "B737 IDG FILTER & COWL ACCESS",
      ataChapter: "24 ELEC",
      allFleets: false,
      effectivity: ["737-800", "737-MAX 8"],
      lotoSteps: [
        {
          id: "l1",
          type: "cb",
          location: "P6-2 • B4",
          description: "GEN 1 CONTROL",
          custom: { LOCK: "12" }
        }
      ],
      cowlSteps: [
        {
          id: "c1",
          cardId: "eng_1_core",
          label: "#1 ENG FAN/CORE COWLS"
        }
      ],
      noteSteps: [
        {
          id: "n1",
          text: "CHECK SCAVENGE FILTER\nRECORD DIFFERENTIAL INDICATOR"
        }
      ],
      updatedAt: 1_700_000_000_000
    };

    const qrString = encodeTaskQrPayload(sampleTask);
    expect(getUtf8ByteLength(qrString)).toBeLessThanOrEqual(
      LIMITS.QR_CARD_MAX_BYTES
    );

    const imgData = rasterizeQrMatrixToImageData(qrString);
    const scannedText = await decodeQrTextFromImageData(imgData);
    expect(scannedText).toBe(qrString);

    const applied = await decodeAndApplyQrPayload(scannedText!);
    expect(applied).toEqual({
      ok: true,
      kind: "task",
      title: "B737 IDG FILTER & COWL ACCESS"
    });

    const saved = getAllTaskTemplates();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.lotoSteps[0]?.panel).toBe("P6-2");
    expect(saved[0]?.lotoSteps[0]?.gridRow).toBe("B");
    expect(saved[0]?.lotoSteps[0]?.gridCol).toBe("4");
    expect(saved[0]?.lotoSteps[0]?.custom).toEqual({ LOCK: "12" });
    expect(saved[0]?.cowlSteps[0]?.cardId).toBe("eng_1_core");
    expect(saved[0]?.noteSteps[0]?.text).toBe(
      "CHECK SCAVENGE FILTER\nRECORD DIFFERENTIAL INDICATOR"
    );
  });

  it("optically round-trips Quick Ref Cards, LOTO/Door Config, and multi-group WNGCREW2 QRs", async () => {
    const docQr = encodeDocCardQrPayload({
      id: "doc_1",
      kind: "card",
      title: "737 NG OXYGEN DISPATCH TABLE",
      ataChapter: "35 OXYGEN",
      isGeneral: false,
      effectivity: ["737-700", "737-800"],
      notes: "CREW BOTTLE MIN 1150 PSI",
      cardBody: "2 FLIGHT CREW: MIN 750 PSI @ 70F",
      fileName: "",
      mimeType: "text/plain",
      fileSize: 32,
      sha256: "abc",
      opfsPath: "",
      createdAt: 1,
      updatedAt: 1
    });

    const scannedDoc = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(docQr)
    );
    expect(scannedDoc).toBe(docQr);
    expect((await decodeAndApplyQrPayload(scannedDoc!)).ok).toBe(true);
    expect(getAllDocuments()[0]?.title).toBe("737 NG OXYGEN DISPATCH TABLE");

    await setCbDisplayFormat("generic");
    await addCustomLotoType("HYD ISOLATION", "device");
    await addLotoCustomField({ label: "LOCK #" });
    await addCustomDoorDefinition({
      label: "AFT CARGO SERVICE DOOR",
      allFleets: false,
      fleets: ["737-800"]
    });
    const lotoQr = encodeLotoConfigQrPayload(getLotoConfig());
    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().cbDisplayFormat).toBe("oem");

    const scannedLoto = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(lotoQr)
    );
    expect((await decodeAndApplyQrPayload(scannedLoto!)).ok).toBe(true);
    expect(getLotoConfig().cbDisplayFormat).toBe("generic");
    expect(
      getLotoConfig().doorDefinitions.some(
        (d) => d.label === "AFT CARGO SERVICE DOOR"
      )
    ).toBe(true);

    // Multi-group WNGCREW2 QR carries opaque 8-char groupId (zero private labels)
    const sampleToken =
      "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.signed_hmac_digest";
    const crewQr = encodeCrewInviteQrPayload(sampleToken, "KDAL", "KR9X2P4M");
    const scannedCrew = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(crewQr)
    );
    expect(extractCrewQrUnlockInfo(scannedCrew!)).toEqual({
      rawPayload: crewQr,
      inviteToken: sampleToken,
      groupId: "KR9X2P4M"
    });

    const crewRes = await decodeAndApplyQrPayload(scannedCrew!);
    expect(crewRes).toEqual({
      ok: true,
      kind: "crew_unlock",
      title: "CREW COMMS UNLOCKED"
    });
    expect(isCrewUnlocked()).toBe(true);
    expect(getProfile().crewToken).toBe(sampleToken);
    expect(getProfile().crewGroupId).toBe("KR9X2P4M");
  });

  it("renders PRINT QR flyer with unchecked-by-default Admin backup code toggle, invokes window.print(), and preserves state offline", async () => {
    const sampleToken =
      "wng_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjN9.signed_hmac_digest";

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      fillStyle: "",
      fillRect: vi.fn()
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const printSpy = vi.fn();
    window.print = printSpy;

    openCrewInviteQrModal(sampleToken, "KDAL", {
      revNumber: 3,
      backupCode: "WNG-4829-KILO",
      groupId: "KR9X2P4M"
    });

    const chk = document.getElementById(
      "chk-qr-print-backup-code"
    ) as HTMLInputElement | null;
    expect(chk).not.toBeNull();
    expect(chk!.checked).toBe(false);

    const printBtn = Array.from(document.querySelectorAll(".modal-box button")).find(
      (b) => b.textContent === "PRINT QR"
    ) as HTMLButtonElement | undefined;
    expect(printBtn).toBeDefined();

    // 1. Default print (unchecked) omits Backup Text Code on wall flyer
    printBtn!.click();
    expect(printSpy).toHaveBeenCalledTimes(1);
    const sheetOff = document.getElementById("wngman-qr-print-sheet");
    expect(sheetOff).not.toBeNull();
    expect(sheetOff!.textContent).toContain("DOWNLOCK HUD — CREW ACCESS QR");
    expect(sheetOff!.textContent).toContain("REV #3");
    expect(sheetOff!.textContent).not.toContain("WNG-4829-KILO");

    // 2. Checked toggle prints Backup Text Code, then afterprint cleans up DOM
    chk!.checked = true;
    printBtn!.click();
    expect(printSpy).toHaveBeenCalledTimes(2);
    expect(document.getElementById("wngman-qr-print-sheet")!.textContent).toContain(
      "BACKUP TEXT CODE: WNG-4829-KILO"
    );

    window.dispatchEvent(new Event("afterprint"));
    expect(document.getElementById("wngman-qr-print-sheet")).toBeNull();
    expect(document.body.classList.contains("wngman-printing-qr")).toBe(false);

    // 3. Offline scan preserves existing crewToken and returns calm message
    await updateProfile({ crewToken: sampleToken, crewGroupId: "KR9X2P4M" });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const offlineAttempt = await redeemScannedCrewQrOnline(
      encodeCrewInviteQrPayload(sampleToken, "KDAL", "KR9X2P4M")
    );
    expect(offlineAttempt).toEqual({
      ok: false,
      error: "CONNECT TO INTERNET TO UNLOCK CREW COMMS"
    });
    expect(getProfile().crewToken).toBe(sampleToken);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  it("rejects unrecognized or corrupted QR strings cleanly", async () => {
    expect(await decodeAndApplyQrPayload("HTTPS://EXAMPLE.COM")).toEqual({
      ok: false,
      error: "UNRECOGNIZED DOWNLOCK HUD QR CODE"
    });
    expect(await decodeAndApplyQrPayload("WNGTASK2:Z:!!!NOT_BASE64!!!")).toEqual({
      ok: false,
      error: "CORRUPTED OR INVALID QR CODE"
    });
  });

  it("optically encodes and decodes QR Alphanumeric Mode across both V1-V9 and V10-V26 via jsQR", async () => {
    const shortAlpha = "DOWNLOCK HUD OFFLINE QR CHECK 12345/67890 $%*+-.:";
    expect(isQrAlphanumeric(shortAlpha)).toBe(true);
    const shortMatrix = encodeQrMatrix(shortAlpha);
    expect(shortMatrix.mode).toBe("alphanumeric");
    expect(shortMatrix.version).toBeLessThanOrEqual(9);
    expect(
      await decodeQrTextFromImageData(rasterizeQrMatrixToImageData(shortAlpha))
    ).toBe(shortAlpha);

    const maxChars26 = getQrAlphanumericMaxChars(26);
    const repeated = "BOEING 737 NG A320 LOTO CHECK 1234567890 ".repeat(50);
    const v26Text = repeated.slice(0, maxChars26 - 24);
    expect(isQrAlphanumeric(v26Text)).toBe(true);
    const v26Matrix = encodeQrMatrix(v26Text, { maxVersion: 26 });
    expect(v26Matrix.mode).toBe("alphanumeric");
    expect(v26Matrix.version).toBe(26);

    const scannedV26 = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(v26Text)
    );
    expect(scannedV26).toBe(v26Text);
  });
});
