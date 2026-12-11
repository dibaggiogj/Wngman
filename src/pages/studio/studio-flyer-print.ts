import { normalizeAndValidateQuickLinkUrl } from "@entities/docs/phone-links-validators";
import { validateSafePackDownloadZipUrl } from "@features/backup-io/pack-schemas";
import {
  copyQrCanvasImage,
  extractCrewQrUnlockInfo,
  renderQrToCanvas
} from "@features/qr-sync/qr-modals";
import { LIMITS } from "@shared/config/constants";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

const FLYER_PRINT_SHEET_ID = "studio-flyer-print-sheet";
const FLYER_PRINT_BODY_CLASS = "studio-printing-flyer";
const DLSPACE1_BODY_RE = /^[A-Za-z0-9:._=-]{8,}$/;

export type FlyerPackUrlValidation =
  | {
      readonly ok: true;
      readonly isBlank: true;
      readonly href: "";
      readonly hostname: "";
      readonly fileName: "";
    }
  | {
      readonly ok: true;
      readonly isBlank: false;
      readonly href: string;
      readonly hostname: string;
      readonly fileName: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type VolatileCrewQrValidation =
  | { readonly ok: true; readonly isBlank: true; readonly qrPayload: "" }
  | {
      readonly ok: true;
      readonly isBlank: false;
      readonly qrPayload: string;
      readonly prefix: "WNGCREW2" | "DLSPACE1";
    }
  | { readonly ok: false; readonly error: string };

export interface BreakroomFlyerRenderModel {
  readonly packName: string;
  readonly packId: string;
  readonly version: string;
  readonly stationHeader: string;
  readonly packUrl: FlyerPackUrlValidation;
  readonly crewQr: VolatileCrewQrValidation;
}

function utf8Len(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function validateFlyerPackDownloadUrl(
  rawUrl: string
): FlyerPackUrlValidation {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, isBlank: true, href: "", hostname: "", fileName: "" };
  }
  const linkCheck = normalizeAndValidateQuickLinkUrl(trimmed);
  if (!linkCheck.ok) {
    return { ok: false, error: linkCheck.error };
  }
  const schemaUrl = validateSafePackDownloadZipUrl(linkCheck.url);
  if (!schemaUrl) {
    return {
      ok: false,
      error: "PACK DOWNLOAD URL MUST END IN A VALID .ZIP FILENAME"
    };
  }
  if (utf8Len(schemaUrl) > LIMITS.QR_CARD_MAX_BYTES) {
    return {
      ok: false,
      error: `PACK URL EXCEEDS ${LIMITS.QR_CARD_MAX_BYTES} B QR OPTICAL LIMIT`
    };
  }
  const parsed = new URL(schemaUrl);
  const rawSeg = parsed.pathname.split("/").pop() ?? "pack.zip";
  let fileName = rawSeg;
  try {
    fileName = decodeURIComponent(rawSeg);
  } catch {
    fileName = rawSeg;
  }
  return {
    ok: true,
    isBlank: false,
    href: schemaUrl,
    hostname: parsed.host.toLowerCase(),
    fileName
  };
}

export function validateVolatileFlyerCrewQr(
  rawQr: string
): VolatileCrewQrValidation {
  const trimmed = rawQr.trim();
  if (!trimmed) {
    return { ok: true, isBlank: true, qrPayload: "" };
  }
  if (utf8Len(trimmed) > LIMITS.QR_CARD_MAX_BYTES) {
    return {
      ok: false,
      error: `CREW QR EXCEEDS ${LIMITS.QR_CARD_MAX_BYTES} B OPTICAL LIMIT`
    };
  }
  if (trimmed.startsWith("WNGCREW2:")) {
    const info = extractCrewQrUnlockInfo(trimmed);
    if (!info) {
      return {
        ok: false,
        error: "INVALID WNGCREW2: STATION CREW ACCESS PAYLOAD"
      };
    }
    return {
      ok: true,
      isBlank: false,
      qrPayload: info.rawPayload,
      prefix: "WNGCREW2"
    };
  }
  if (trimmed.startsWith("DLSPACE1:")) {
    const body = trimmed.slice("DLSPACE1:".length).trim();
    if (!DLSPACE1_BODY_RE.test(body)) {
      return {
        ok: false,
        error: "INVALID DLSPACE1: STATION CREW ACCESS PAYLOAD"
      };
    }
    return {
      ok: true,
      isBlank: false,
      qrPayload: trimmed,
      prefix: "DLSPACE1"
    };
  }
  return {
    ok: false,
    error: "STEP 2 ACCEPTS ONLY WNGCREW2: OR DLSPACE1: CREW ACCESS PAYLOADS"
  };
}

function buildFlyerStepDom(params: {
  readonly id: string;
  readonly stepTitle: string;
  readonly qrText: string;
  readonly qrPixels: number;
  readonly lines: readonly string[];
}): HTMLElement {
  const col = document.createElement("div");
  col.id = params.id;
  col.className = "studio-flyer-step-col";

  const title = document.createElement("div");
  title.className = "studio-flyer-step-title";
  title.textContent = params.stepTitle;

  const canvas = document.createElement("canvas");
  try {
    renderQrToCanvas(params.qrText, canvas, params.qrPixels);
  } catch {
    // Graceful non-throwing fallback when Canvas 2D context is unavailable (e.g., jsdom / restricted MDM)
  }

  col.append(title, canvas);
  for (const line of params.lines) {
    const sub = document.createElement("div");
    sub.className = "studio-flyer-step-sub";
    sub.textContent = line;
    col.appendChild(sub);
  }
  return col;
}

export function renderBreakroomFlyerPreviewDom(
  hostEl: HTMLElement,
  model: BreakroomFlyerRenderModel,
  qrPixels = 210
): void {
  hostEl.textContent = "";

  const head = document.createElement("div");
  head.className = "studio-flyer-head";
  const brand = document.createElement("h3");
  brand.className = "studio-flyer-brand";
  brand.textContent = "DOWNLOCK HUD — BREAKROOM ONBOARDING";
  const station = document.createElement("div");
  station.className = "studio-flyer-station";
  const stationTitle = model.stationHeader || model.packName;
  station.textContent = `${stationTitle} • VERSION ${model.version}`;
  head.append(brand, station);
  hostEl.appendChild(head);

  if (!model.packUrl.ok || model.packUrl.isBlank) {
    const emptySub = document.createElement("div");
    emptySub.className = "studio-flyer-step-sub";
    emptySub.textContent = !model.packUrl.ok
      ? model.packUrl.error
      : "ENTER AN HTTPS .ZIP URL IN STEP 1 TO PREVIEW ONBOARDING QR";
    hostEl.appendChild(emptySub);
    return;
  }

  const stepsGrid = document.createElement("div");
  stepsGrid.className = "studio-flyer-steps";

  stepsGrid.appendChild(
    buildFlyerStepDom({
      id: "studio-flyer-step-1",
      stepTitle: "STEP 1 — INSTALL COMPANY PACK",
      qrText: model.packUrl.href,
      qrPixels,
      lines: [
        "1. OPEN DOWNLOCKHUD.APP → LIBRARY → SCAN QR",
        "2. DOWNLOAD .ZIP, THEN TAP .ZIP BACKUP → IMPORT",
        `${model.packUrl.hostname.toUpperCase()} / ${model.packUrl.fileName}`
      ]
    })
  );

  // Strict 1-step isolation: omit Step 2 completely when blank or invalid
  if (model.crewQr.ok && !model.crewQr.isBlank) {
    stepsGrid.appendChild(
      buildFlyerStepDom({
        id: "studio-flyer-step-2",
        stepTitle: "STEP 2 — ACTIVATE CREW ACCESS",
        qrText: model.crewQr.qrPayload,
        qrPixels,
        lines: [
          "1. OPEN DOWNLOCKHUD.APP → CREW LOBBIES",
          "2. TAP SCAN CREW QR TO UNLOCK STATION COMMS"
        ]
      })
    );
  }

  hostEl.appendChild(stepsGrid);
}

function assertFlyerReadyForExport(
  model: BreakroomFlyerRenderModel
): model is BreakroomFlyerRenderModel & {
  readonly packUrl: Extract<FlyerPackUrlValidation, { ok: true; isBlank: false }>;
  readonly crewQr: Extract<VolatileCrewQrValidation, { ok: true }>;
} {
  if (!model.packUrl.ok) {
    showToast(model.packUrl.error, "error", TOAST_NOTICE_MS);
    return false;
  }
  if (model.packUrl.isBlank) {
    showToast(
      "ENTER STEP 1 HTTPS .ZIP URL BEFORE EXPORTING FLYER",
      "error",
      TOAST_NOTICE_MS
    );
    return false;
  }
  if (!model.crewQr.ok) {
    showToast(model.crewQr.error, "error", TOAST_NOTICE_MS);
    return false;
  }
  return true;
}

export function cleanupStudioFlyerPrintSheet(): void {
  if (typeof document === "undefined") return;
  document.getElementById(FLYER_PRINT_SHEET_ID)?.remove();
  document.body?.classList.remove(FLYER_PRINT_BODY_CLASS);
}

export function printBreakroomOnboardingFlyer(
  model: BreakroomFlyerRenderModel
): boolean {
  if (!assertFlyerReadyForExport(model)) return false;
  cleanupStudioFlyerPrintSheet();
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }

  const sheet = document.createElement("div");
  sheet.id = FLYER_PRINT_SHEET_ID;
  sheet.className = "studio-flyer-print-sheet";
  renderBreakroomFlyerPreviewDom(sheet, model, 320);

  document.body.appendChild(sheet);
  document.body.classList.add(FLYER_PRINT_BODY_CLASS);

  const onAfterPrint = (): void => {
    cleanupStudioFlyerPrintSheet();
  };
  window.addEventListener("afterprint", onAfterPrint, { once: true });
  if (typeof window.print === "function") {
    window.print();
  }
  return true;
}

export function renderBreakroomFlyerToCanvas(
  model: BreakroomFlyerRenderModel
): HTMLCanvasElement | null {
  if (!assertFlyerReadyForExport(model)) return null;
  const hasStep2 = !model.crewQr.isBlank;
  const width = hasStep2 ? 1040 : 620;
  const height = 640;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const rootStyle =
    typeof document !== "undefined"
      ? getComputedStyle(document.documentElement)
      : null;
  const paperWhite =
    rootStyle?.getPropertyValue("--paper-white").trim() || "white";
  const printBlack =
    rootStyle?.getPropertyValue("--print-black").trim() || "black";

  ctx.fillStyle = paperWhite;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = printBlack;
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, width - 36, height - 36);

  ctx.fillStyle = printBlack;
  ctx.textAlign = "center";
  ctx.font = "900 24px system-ui, sans-serif";
  ctx.fillText("DOWNLOCK HUD — BREAKROOM ONBOARDING", width / 2, 66);

  ctx.font = "800 16px system-ui, sans-serif";
  const stationTitle = model.stationHeader || model.packName;
  ctx.fillText(`${stationTitle} • VERSION ${model.version}`, width / 2, 96);

  ctx.beginPath();
  ctx.moveTo(42, 116);
  ctx.lineTo(width - 42, 116);
  ctx.lineWidth = 2;
  ctx.stroke();

  const drawStepColumn = (
    centerX: number,
    stepTitle: string,
    qrText: string,
    lines: readonly string[]
  ): void => {
    ctx.fillStyle = printBlack;
    ctx.font = "900 17px system-ui, sans-serif";
    ctx.fillText(stepTitle, centerX, 156);

    const qrCanvas = document.createElement("canvas");
    renderQrToCanvas(qrText, qrCanvas, 320);
    ctx.drawImage(qrCanvas, centerX - 160, 174, 320, 320);

    ctx.font = "800 13px system-ui, sans-serif";
    lines.forEach((line, idx) => {
      ctx.fillText(line.slice(0, 56), centerX, 526 + idx * 22);
    });
  };

  const step1Center = hasStep2 ? 280 : width / 2;
  drawStepColumn(step1Center, "STEP 1 — INSTALL COMPANY PACK", model.packUrl.href, [
    "1. OPEN DOWNLOCKHUD.APP → LIBRARY → SCAN QR",
    "2. DOWNLOAD .ZIP & TAP .ZIP BACKUP → IMPORT",
    `${model.packUrl.hostname.toUpperCase()} / ${model.packUrl.fileName}`
  ]);

  if (hasStep2) {
    drawStepColumn(
      760,
      "STEP 2 — ACTIVATE CREW ACCESS",
      model.crewQr.qrPayload,
      [
        "1. OPEN DOWNLOCKHUD.APP → CREW LOBBIES",
        "2. TAP SCAN CREW QR TO UNLOCK STATION COMMS"
      ]
    );
  }

  return canvas;
}

export function saveBreakroomFlyerPng(model: BreakroomFlyerRenderModel): boolean {
  const canvas = renderBreakroomFlyerToCanvas(model);
  if (!canvas) return false;
  const safeId = model.packId.replace(/[^A-Za-z0-9._-]/g, "-");
  canvas.toBlob((blob) => {
    if (!blob) return;
    downloadBlobWithTtl(blob, `downlock-onboarding-flyer-${safeId}.png`);
    showToast("SAVED BREAKROOM FLYER PNG", "success");
  }, "image/png");
  return true;
}

export async function copyBreakroomFlyerImage(
  model: BreakroomFlyerRenderModel
): Promise<boolean> {
  const canvas = renderBreakroomFlyerToCanvas(model);
  if (!canvas) return false;
  return copyQrCanvasImage(canvas);
}
