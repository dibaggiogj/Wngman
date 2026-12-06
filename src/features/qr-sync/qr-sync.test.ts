import { beforeEach, describe, expect, it } from "vitest";
import { getAllDocuments, initDocsStore } from "@entities/docs/store";
import {
  addCustomDoorDefinition,
  addCustomLotoType,
  addLotoCustomField,
  getAllHomeBoardFormats,
  getLotoConfig,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  saveCustomLotoFormat,
  saveHomeBoardFormat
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
  getQrAlphanumericMaxChars
} from "@features/qr-sync/qr-encoder";
import {
  decodeAssignmentQrText,
  doesMechanicCellMatchProfile,
  encodeAssignmentBoardQrs,
  encodeTailCardQr,
  normalizeChecklistNoteKey,
  parseBoardSpreadsheet,
  parseHangarCardsInput,
  type AssignmentRow
} from "@features/qr-sync/assignment-qr";
import {
  decodeBase45,
  encodeBase45,
  isQrAlphanumeric
} from "@features/qr-sync/base45";
import { decodeQrTextFromImageData } from "@features/qr-sync/qr-modals";
import {
  decodeAndApplyQrPayload,
  encodeCrewInviteQrPayload,
  encodeDocCardQrPayload,
  encodeHomeFormatQrPayload,
  encodeLotoConfigQrPayload,
  encodeLotoFormatQrPayload,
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
          location: "P6-2",
          description: "GEN 1 CONTROL",
          custom: { GRID: "B4" }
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
    expect(saved[0]?.lotoSteps[0]?.custom).toEqual({ GRID: "B4" });
    expect(saved[0]?.cowlSteps[0]?.cardId).toBe("eng_1_core");
    expect(saved[0]?.noteSteps[0]?.text).toBe(
      "CHECK SCAVENGE FILTER\nRECORD DIFFERENTIAL INDICATOR"
    );
  });

  it("optically round-trips Quick Ref Cards, LOTO/Door Config, and Crew Invite QRs", async () => {
    // 1. Quick Ref Card QR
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

    // 2. Custom LOTO & Fleet Door Config QR
    await addCustomLotoType("HYD ISOLATION VALVE", "device");
    await addLotoCustomField({ label: "LOCK #" });
    await addCustomDoorDefinition({
      label: "AFT CARGO SERVICE DOOR",
      allFleets: false,
      fleets: ["737-800"]
    });
    const lotoQr = encodeLotoConfigQrPayload(getLotoConfig());
    await resetAllLotoConfigToDefault();

    const scannedLoto = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(lotoQr)
    );
    expect((await decodeAndApplyQrPayload(scannedLoto!)).ok).toBe(true);
    expect(
      getLotoConfig().doorDefinitions.some(
        (d) => d.label === "AFT CARGO SERVICE DOOR"
      )
    ).toBe(true);

    // 3. Peer-to-Peer / Ready-Room Wall Crew Invite QR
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
    // 1. V1-V9 Alphanumeric Mode (9-bit character count indicator)
    const shortAlpha = "WNGTAIL1:HELLO AVIATION MX 12345/67890 $%*+-.:";
    expect(isQrAlphanumeric(shortAlpha)).toBe(true);
    const shortMatrix = encodeQrMatrix(shortAlpha);
    expect(shortMatrix.mode).toBe("alphanumeric");
    expect(shortMatrix.version).toBeLessThanOrEqual(9);
    expect(
      await decodeQrTextFromImageData(rasterizeQrMatrixToImageData(shortAlpha))
    ).toBe(shortAlpha);

    // 2. V26 Maximum-Density Alphanumeric Mode (11-bit character count indicator, size 121x121)
    const rawBytes = new Uint8Array(1290);
    for (let i = 0; i < rawBytes.length; i++) {
      rawBytes[i] = (i * 73 + 19) & 0xff;
    }
    const b45 = encodeBase45(rawBytes);
    expect(decodeBase45(b45)).toEqual(rawBytes);

    const v26Text = `WNGASSN1:1/1:TEST26:${b45.slice(0, getQrAlphanumericMaxChars(26) - 40)}`;
    expect(isQrAlphanumeric(v26Text)).toBe(true);
    const v26Matrix = encodeQrMatrix(v26Text, { maxVersion: 26 });
    expect(v26Matrix.mode).toBe("alphanumeric");
    expect(v26Matrix.version).toBe(26);

    const scannedV26 = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(v26Text)
    );
    expect(scannedV26).toBe(v26Text);
  });

  it("optically round-trips 38-aircraft WNGASSN1 boards, auto-chunks huge boards (1/2 + 2/2), and round-trips WNGTAIL1 cards", async () => {
    // 1. 38-aircraft Line RON spreadsheet -> single high-density Alphanumeric QR
    const tsvLines = [
      "A/C\tCHECK\tGATE\tTIME IN\tMECHANICS\tLOG/MEL/CDL/SPECIAL ITEMS\tREQ"
    ];
    for (let i = 1; i <= 38; i++) {
      const nose = String(8700 + i);
      const gate = `C${(i % 24) + 1}`;
      const eta = i % 5 === 0 ? "HERE" : `23${String(i % 60).padStart(2, "0")}`;
      tsvLines.push(
        `${nose}\tSC\t${gate}\t${eta}\tROGERS K.BROWN\tMEL 21-31 PACK VALVE; INSPECT TIRES\tRII`
      );
    }
    const parsedBoard = parseBoardSpreadsheet(tsvLines.join("\n"));
    expect(parsedBoard.rows).toHaveLength(38);

    const singleQrs = encodeAssignmentBoardQrs(parsedBoard.rows, "LINE01");
    expect(singleQrs).toHaveLength(1);
    expect(isQrAlphanumeric(singleQrs[0]!)).toBe(true);

    const matrix38 = encodeQrMatrix(singleQrs[0]!);
    expect(matrix38.mode).toBe("alphanumeric");
    expect(matrix38.version).toBeLessThanOrEqual(25);

    const scanned38 = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(singleQrs[0]!)
    );
    const decoded38 = decodeAssignmentQrText(scanned38!);
    expect(decoded38.ok).toBe(true);
    if (decoded38.ok && decoded38.kind === "board_part") {
      expect(decoded38.totalParts).toBe(1);
      expect(decoded38.rows).toHaveLength(38);
      expect(decoded38.rows[0]?.acRaw).toBe("8701");
      expect(decoded38.rows[0]?.items).toContain("REQ: RII");
    }

    // 2. Massive 85-aircraft board with unique descriptions -> automatic 2-part chunking & merge
    const largeRows: AssignmentRow[] = Array.from({ length: 85 }, (_, idx) => ({
      acRaw: `N${1000 + idx}A`,
      check: idx % 2 === 0 ? "PS" : "DAILY",
      gate: `B${idx + 1}`,
      ron: `SPOT-${idx + 1}`,
      eta: `0${idx % 9}:${String((idx * 7) % 60).padStart(2, "0")}`,
      mechanics: `TECH${idx} CREW${idx * 3}`,
      items: [
        `UNIQUE WORK ORDER #${90000 + idx * 137} REPLACE ACTUATOR SN-${idx * 911}`,
        `PERFORM BORESCOPE STEP ${idx + 101} ON STAGE ${(idx % 9) + 1}`
      ]
    }));

    const multiQrs = encodeAssignmentBoardQrs(largeRows, "BIGBRD");
    expect(multiQrs.length).toBeGreaterThanOrEqual(2);
    const mergedRows: AssignmentRow[] = [];

    for (let i = 0; i < multiQrs.length; i++) {
      const partQr = multiQrs[i]!;
      expect(isQrAlphanumeric(partQr)).toBe(true);
      const m = encodeQrMatrix(partQr);
      expect(m.mode).toBe("alphanumeric");
      expect(m.version).toBeLessThanOrEqual(25);

      const scannedPart = await decodeQrTextFromImageData(
        rasterizeQrMatrixToImageData(partQr)
      );
      const decPart = decodeAssignmentQrText(scannedPart!);
      expect(decPart.ok).toBe(true);
      if (decPart.ok && decPart.kind === "board_part") {
        expect(decPart.partIndex).toBe(i + 1);
        expect(decPart.totalParts).toBe(multiQrs.length);
        expect(decPart.batchId).toBe("BIGBRD");
        mergedRows.push(...decPart.rows);
      }
    }
    expect(mergedRows).toHaveLength(85);
    expect(mergedRows[84]?.acRaw).toBe("N1084A");

    // 3. WNGTAIL1 Hangar RON Card round-trip & non-assignment redirect guard
    const hangarCards = parseHangarCardsInput(
      "N8712L | BAY 3 | GREENE-PUPS\n- LUBRICATE FLAP TRACKS\n- CHECK APU OIL\n---\nN963WN | HGR 2 | FULLER1\n- R&R #2 MAIN TIRE"
    );
    expect(hangarCards).toHaveLength(2);
    const tailQr = encodeTailCardQr(hangarCards[0]!);
    expect(isQrAlphanumeric(tailQr)).toBe(true);
    expect(encodeQrMatrix(tailQr).mode).toBe("alphanumeric");

    const scannedTail = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(tailQr)
    );
    const decTail = decodeAssignmentQrText(scannedTail!);
    expect(decTail).toEqual({
      ok: true,
      kind: "tail_card",
      row: {
        acRaw: "N8712L",
        check: "",
        gate: "",
        ron: "BAY 3",
        eta: "",
        mechanics: "GREENE-PUPS",
        items: ["LUBRICATE FLAP TRACKS", "CHECK APU OIL"]
      }
    });

    const wrongScannerRes = decodeAssignmentQrText("WNGTASK2:Z:ABC");
    expect(wrongScannerRes.ok).toBe(false);
    if (!wrongScannerRes.ok) {
      expect(wrongScannerRes.redirectToast).toBe("TASK QR DETECTED — SCAN IN LIBRARY");
    }
  });

  it("matches shift-board mechanic names accurately and normalizes deduplicated notes", () => {
    expect(doesMechanicCellMatchProfile("FULLER1", "FULLER", "J")).toBe(true);
    expect(doesMechanicCellMatchProfile("MORENO2", "MORENO", "A")).toBe(true);
    expect(doesMechanicCellMatchProfile("K.BROWN", "BROWN", "K")).toBe(true);
    expect(doesMechanicCellMatchProfile("K.BROWN", "BROWN", "M")).toBe(false);
    expect(doesMechanicCellMatchProfile("ROGERS K.BROWN", "BROWN", "K")).toBe(true);
    expect(doesMechanicCellMatchProfile("ROGERS K.BROWN", "BROWN", "M")).toBe(false);
    expect(doesMechanicCellMatchProfile("ROGERS K.BROWN", "ROGERS", "T")).toBe(true);
    expect(doesMechanicCellMatchProfile("SHEPHERD BAKER", "BAKER", "D")).toBe(true);
    expect(doesMechanicCellMatchProfile("McGREW", "MCGREW", "S")).toBe(true);
    expect(doesMechanicCellMatchProfile("GREENE-PUPS", "GREENE", "R")).toBe(true);

    expect(normalizeChecklistNoteKey("  mel 21-31   pack valve ")).toBe(
      "MEL 21-31 PACK VALVE"
    );
  });

  it("optically round-trips WNGFMT1 custom C/B format QRs and redirects HOME scans cleanly", async () => {
    const customFmt = await saveCustomLotoFormat(
      {
        name: "RAMP BOEING + AIRBUS",
        layoutMode: "inline_table",
        manufacturers: ["BOEING", "AIRBUS"],
        columns: [
          { role: "panel", header: "PNL" },
          { role: "grid", header: "GRID" },
          { role: "id", header: "FIN/ID" },
          { role: "name", header: "NAME" }
        ]
      },
      { setActiveForLinkedMfrs: true }
    );
    expect(customFmt).not.toBeNull();

    const fmtQr = encodeLotoFormatQrPayload(customFmt!);
    expect(fmtQr.startsWith("WNGFMT1:")).toBe(true);

    // Scanning WNGFMT1 on HOME must trigger a clear redirect toast
    const homeScanAttempt = decodeAssignmentQrText(fmtQr);
    expect(homeScanAttempt.ok).toBe(false);
    if (!homeScanAttempt.ok) {
      expect(homeScanAttempt.redirectToast).toBe(
        "LOTO FORMAT QR DETECTED — SCAN IN LIBRARY OR LOTO CONFIG"
      );
    }

    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().customFormats).toHaveLength(0);

    const opticallyScanned = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(fmtQr)
    );
    expect(opticallyScanned).toBe(fmtQr);

    const decoded = await decodeAndApplyQrPayload(opticallyScanned!);
    expect(decoded).toEqual({
      ok: true,
      kind: "loto_format",
      title: "RAMP BOEING + AIRBUS"
    });
    expect(getLotoConfig().customFormats).toHaveLength(1);
    expect(getLotoConfig().customFormats[0]?.manufacturers).toEqual([
      "BOEING",
      "AIRBUS"
    ]);

    // Also verify WNGFMT1: optical round-trip for HOME board format (scope: "home")
    const savedHome = await saveHomeBoardFormat({
      name: "HANGAR RON BOARD",
      scope: "home",
      columns: [
        { role: "ac", header: "NOSE", xStart: 0.03, xEnd: 0.15 },
        { role: "gate", header: "BAY", xStart: 0.2, xEnd: 0.32 },
        { role: "mechanics", header: "MECHANICS", xStart: 0.45, xEnd: 0.75 },
        { role: "items", header: "MEL", xStart: 0.78, xEnd: 0.98 }
      ],
      headerKeywords: ["NOSE", "BAY", "MECHANICS", "MEL"]
    });
    expect(savedHome).not.toBeNull();
    const homeFmtQr = encodeHomeFormatQrPayload(savedHome!);
    expect(homeFmtQr.startsWith("WNGFMT1:")).toBe(true);

    await resetAllLotoConfigToDefault();
    expect(getAllHomeBoardFormats()).toHaveLength(0);

    const scannedHomeQr = await decodeQrTextFromImageData(
      rasterizeQrMatrixToImageData(homeFmtQr)
    );
    expect(scannedHomeQr).toBe(homeFmtQr);

    const decodedHome = await decodeAndApplyQrPayload(scannedHomeQr!);
    expect(decodedHome).toEqual({
      ok: true,
      kind: "home_format",
      title: "HANGAR RON BOARD"
    });
    expect(getAllHomeBoardFormats()).toHaveLength(1);
  });
});
