import { deflateSync } from "fflate";
import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_PHONE_NAME_LEN,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  sanitizeOptionalEntryCategory,
  sanitizeOptionalEntryStations,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  sanitizeProseDescription,
  sanitizeUpperTitleField,
  type PhoneContactDraft,
  type QuickLinkDraft
} from "@entities/docs/phone-links-validators";
import { LIMITS } from "@shared/config/constants";

const PHONE_QR_PREFIX = "DLPHONE1:" as const;
const LINKS_QR_PREFIX = "DLLINKS1:" as const;

function bytesToBase64UrlLocal(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function packCompressedDirectoryQr(prefix: string, payload: unknown): string {
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const deflated = deflateSync(rawBytes, { level: 9 });
  const useDeflate = deflated.byteLength < rawBytes.byteLength;
  const flag = useDeflate ? "Z:" : "J:";
  return `${prefix}${flag}${bytesToBase64UrlLocal(useDeflate ? deflated : rawBytes)}`;
}

function packDirectoryQr(
  prefix: string,
  categoryRaw: string,
  stationsRaw: readonly string[],
  packIdRaw: string | undefined,
  tuples: readonly string[][]
): string {
  const category = sanitizeOptionalEntryCategory(categoryRaw);
  if (!category || category === PERSONAL_PHONE_LINK_CATEGORY) {
    throw new Error("QR REQUIRES A COMPANY CATEGORY");
  }
  if (tuples.length === 0) throw new Error("AT LEAST ONE ENTRY IS REQUIRED");
  const stations = sanitizeOptionalEntryStations(stationsRaw) ?? ["ALL"];
  const packId = sanitizeOptionalPackId(packIdRaw);
  const encoded = packCompressedDirectoryQr(prefix, {
    v: 1,
    c: category,
    s: [...stations],
    ...(packId ? { p: packId } : {}),
    e: tuples
  });
  if (new TextEncoder().encode(encoded).byteLength > LIMITS.QR_CARD_MAX_BYTES) {
    throw new Error("QR EXCEEDS 850-BYTE OPTICAL LIMIT");
  }
  return encoded;
}

export function encodePhoneQrPayload(input: {
  readonly category: string;
  readonly stations: readonly string[];
  readonly packId?: string;
  readonly entries: readonly PhoneContactDraft[];
}): string {
  const tuples = input.entries.map((entry) => {
    const name = sanitizeUpperTitleField(entry.name, MAX_PHONE_NAME_LEN);
    const num = formatPhoneDisplay(entry.number);
    if (!name || !num || !buildSafeTelHref(num)) {
      throw new Error(`INVALID PHONE NUMBER FOR "${entry.name}"`);
    }
    const desc = sanitizeProseDescription(entry.description);
    const itemId = sanitizeOptionalPackItemId(entry.packItemId);
    return itemId
      ? [name, num, desc, itemId]
      : desc
        ? [name, num, desc]
        : [name, num];
  });
  return packDirectoryQr(
    PHONE_QR_PREFIX,
    input.category,
    input.stations,
    input.packId,
    tuples
  );
}

export function encodeLinksQrPayload(input: {
  readonly category: string;
  readonly stations: readonly string[];
  readonly packId?: string;
  readonly entries: readonly QuickLinkDraft[];
}): string {
  const tuples = input.entries.map((entry) => {
    const title = sanitizeUpperTitleField(entry.title, MAX_LINK_TITLE_LEN);
    const checked = normalizeAndValidateQuickLinkUrl(entry.url);
    if (!title || !checked.ok) {
      throw new Error(checked.ok ? "LINK TITLE IS REQUIRED" : checked.error);
    }
    const desc = sanitizeProseDescription(entry.description);
    const itemId = sanitizeOptionalPackItemId(entry.packItemId);
    return itemId
      ? [title, checked.url, desc, itemId]
      : desc
        ? [title, checked.url, desc]
        : [title, checked.url];
  });
  return packDirectoryQr(
    LINKS_QR_PREFIX,
    input.category,
    input.stations,
    input.packId,
    tuples
  );
}
