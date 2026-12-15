import type { LocalDocumentMeta } from "@entities/docs/store";
import type { LotoConfigRecord } from "@entities/loto-config/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import {
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  openQrShareCodeModal
} from "@features/qr-sync/qr-modals";
import {
  encodeLinksQrPayload,
  encodePhoneQrPayload
} from "@features/qr-sync/qr-phone-links-encode";
import type {
  ValidatedPackLinkEntry,
  ValidatedPackLotoConfig,
  ValidatedPackPhoneEntry,
  ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";
import type { StudioDocumentItem } from "@pages/studio/studio-state";
import { LIMITS } from "@shared/config/constants";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

export interface BuiltStudioQrPayload {
  readonly ok: true;
  readonly qrText: string;
  readonly byteLength: number;
}

export interface RejectedStudioQrPayload {
  readonly ok: false;
  readonly error: string;
  readonly byteLength: number;
}

export type StudioQrBuildResult = BuiltStudioQrPayload | RejectedStudioQrPayload;

function enforceOpticalLimit(qrText: string): StudioQrBuildResult {
  const byteLength = new TextEncoder().encode(qrText).byteLength;
  if (byteLength > LIMITS.QR_CARD_MAX_BYTES) {
    return {
      ok: false,
      error: `QR PAYLOAD (${byteLength} B) EXCEEDS ${LIMITS.QR_CARD_MAX_BYTES} B OPTICAL LIMIT — INCLUDE IN MASTER PACK (.ZIP)`,
      byteLength
    };
  }
  return { ok: true, qrText, byteLength };
}

export function buildStudioCardQrPayload(
  card: StudioDocumentItem
): StudioQrBuildResult {
  if (card.kind !== "card") {
    return {
      ok: false,
      error: "ONLY QUICK REF TEXT CARDS CAN BE EXPORTED VIA QR",
      byteLength: 0
    };
  }
  if (!card.cardBody.trim()) {
    return {
      ok: false,
      error: "ADD CARD BODY TEXT BEFORE EXPORTING QR",
      byteLength: 0
    };
  }
  const syntheticMeta: LocalDocumentMeta = {
    id: card.packItemId,
    kind: "card",
    title: card.title || "QUICK REF CARD",
    ataChapter: card.ata || "GENERAL",
    isGeneral: card.allFleets,
    effectivity: card.allFleets ? [] : [...card.fleets],
    folderId: card.folderId,
    pinned: card.pinned,
    notes: card.notes,
    cardBody: card.cardBody,
    fileName: "",
    mimeType: "text/plain",
    fileSize: card.fileSize,
    opfsPath: "",
    sha256: card.sha256,
    createdAt: 0,
    updatedAt: 0
  };
  return enforceOpticalLimit(encodeDocCardQrPayload(syntheticMeta));
}

export function buildStudioLotoConfigQrPayload(
  lotoConfig: ValidatedPackLotoConfig
): StudioQrBuildResult {
  const syntheticCfg: LotoConfigRecord = {
    id: "singleton",
    cbDisplayFormat: lotoConfig.cbFormatMode,
    lotoTypes: lotoConfig.customTypes.map((t) => ({
      id: t.id,
      label: t.label,
      category: t.category,
      isBuiltIn: false
    })),
    customFields: lotoConfig.customFields.map((f) => ({
      id: f.id,
      label: f.label,
      placeholder: f.placeholder,
      appliesToTypes: [...f.appliesToTypes]
    })),
    doorDefinitions: lotoConfig.customDoors.map((d) => ({
      id: d.id,
      label: d.label,
      allFleets: d.allFleets,
      fleets: [...d.fleets],
      isBuiltIn: false
    })),
    updatedAt: 0
  };
  return enforceOpticalLimit(encodeLotoConfigQrPayload(syntheticCfg));
}

export function buildStudioTaskQrPayload(
  task: ValidatedPackTaskEntry
): StudioQrBuildResult {
  const syntheticTask: TaskTemplateRecord = {
    id: task.packItemId,
    title: task.title || "TASK",
    ataChapter: task.ata || "GENERAL",
    allFleets: task.allFleets,
    effectivity: task.allFleets ? [] : [...task.fleets],
    lotoSteps: task.lotoSteps.map((s, idx) => ({
      id: s.id || `s_${idx}`,
      type: s.type,
      location: s.location,
      description: s.description,
      ...(s.panel ? { panel: s.panel } : {}),
      ...(s.gridRow ? { gridRow: s.gridRow } : {}),
      ...(s.gridCol ? { gridCol: s.gridCol } : {}),
      ...(s.gridLoc ? { gridLoc: s.gridLoc } : {}),
      custom: s.custom ?? {}
    })),
    cowlSteps: task.cowlSteps.map((c, idx) => ({
      id: c.id || `c_${idx}`,
      cardId: c.cardId,
      label: c.label
    })),
    noteSteps: task.noteSteps.map((n, idx) => ({
      id: n.id || `n_${idx}`,
      text: n.text
    })),
    updatedAt: 0
  };
  return enforceOpticalLimit(encodeTaskQrPayload(syntheticTask));
}

export function buildStudioStationPhoneQrPayload(input: {
  readonly packId: string;
  readonly category: string;
  readonly stations: readonly string[];
  readonly entries: readonly ValidatedPackPhoneEntry[];
}): StudioQrBuildResult {
  try {
    const qrText = encodePhoneQrPayload({
      packId: input.packId,
      category: input.category,
      stations: input.stations,
      entries: input.entries
    });
    return enforceOpticalLimit(qrText);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "UNABLE TO ENCODE PHONE QR",
      byteLength: 0
    };
  }
}

export function buildStudioStationLinksQrPayload(input: {
  readonly packId: string;
  readonly category: string;
  readonly stations: readonly string[];
  readonly entries: readonly ValidatedPackLinkEntry[];
}): StudioQrBuildResult {
  try {
    const qrText = encodeLinksQrPayload({
      packId: input.packId,
      category: input.category,
      stations: input.stations,
      entries: input.entries
    });
    return enforceOpticalLimit(qrText);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "UNABLE TO ENCODE LINKS QR",
      byteLength: 0
    };
  }
}

export function openStudioInContextQrModal(params: {
  readonly modalId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly result: StudioQrBuildResult;
}): boolean {
  if (!params.result.ok) {
    showToast(params.result.error, "error", TOAST_NOTICE_MS);
    return false;
  }
  return openQrShareCodeModal({
    id: params.modalId,
    title: params.title,
    qrText: params.result.qrText,
    subtitle: `${params.subtitle} (${params.result.byteLength}\u00A0/\u00A0${LIMITS.QR_CARD_MAX_BYTES}\u00A0B)`,
    allowSavePng: true,
    alwaysShowCopyImage: true
  });
}
