import { beforeEach, describe, expect, it } from "vitest";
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
  isCrewUnlocked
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
import { decodeQrTextFromImageData } from "@features/qr-sync/qr-modals";
import {
  decodeAndApplyQrPayload,
  encodeCrewInviteQrPayload,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  getUtf8ByteLength
} from "@features/qr-sync/qr-payloads";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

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

describe("Offline ISO 18004 QR Encoder + jsQR Optical Round-Trip Gate", () => {
  beforeEach(async () => {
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

  it("optically round-trips Quick Ref Cards, LOTO/Door Config (with cbDisplayFormat), and Crew Invite QRs", async () => {
    // 1. Quick Ref Card QR (WNGDOC2:)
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

    // 2. Custom LOTO, Display Format & Fleet Door Config QR (WNGLOTO2:)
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

    // 3. Peer-to-Peer / Ready-Room Wall Crew Invite QR (WNGCREW2:)
    const sampleToken = "wng_eyJjcmV3Ijp0cnVlLCJ2IjoxfQ.signed_hmac_digest_token";
    const crewQr = encodeCrewInviteQrPayload(sampleToken, "KDAL");
    const scannedCrew = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(crewQr)
    );
    const crewRes = await decodeAndApplyQrPayload(scannedCrew!);
    expect(crewRes).toEqual({
      ok: true,
      kind: "crew_unlock",
      title: "CREW COMMS UNLOCKED"
    });
    expect(isCrewUnlocked()).toBe(true);
    expect(getProfile().crewToken).toBe(sampleToken);
  });

  it("rejects unrecognized or corrupted QR strings cleanly", async () => {
    expect(await decodeAndApplyQrPayload("HTTPS://EXAMPLE.COM")).toEqual({
      ok: false,
      error: "UNRECOGNIZED WNGMAN QR CODE"
    });
    expect(await decodeAndApplyQrPayload("WNGTASK2:Z:!!!NOT_BASE64!!!")).toEqual({
      ok: false,
      error: "CORRUPTED OR INVALID QR CODE"
    });
  });

  it("optically encodes and decodes QR Alphanumeric Mode across both V1-V9 and V10-V26 via jsQR", async () => {
    const shortAlpha = "MX WNGMAN OFFLINE QR CHECK 12345/67890 $%*+-.:";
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
