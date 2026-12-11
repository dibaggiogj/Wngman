import { z } from "zod";
import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  mergeQrPhoneContacts,
  mergeQrQuickLinks,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  sanitizeOptionalEntryCategory,
  sanitizeOptionalEntryStations,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  sanitizeProseDescription,
  sanitizeUpperTitleField,
  upsertPhoneLinksPackMeta,
  type PhoneContactDraft,
  type QuickLinkDraft
} from "@entities/docs/phone-links";
import {
  getUtf8ByteLength,
  packCompressedJson,
  unpackCompressedJson
} from "@features/qr-sync/qr-payloads";
import { LIMITS } from "@shared/config/constants";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText, setTwoDisplayHeading } from "@shared/ui/two-display-text";

export const PHONE_QR_PREFIX = "DLPHONE1:" as const;
export const LINKS_QR_PREFIX = "DLLINKS1:" as const;

export interface DecodedPhoneQrPayload {
  readonly kind: "phone_qr";
  readonly category: string;
  readonly stations: readonly string[];
  readonly packId?: string;
  readonly entries: readonly PhoneContactDraft[];
}

export interface DecodedLinksQrPayload {
  readonly kind: "links_qr";
  readonly category: string;
  readonly stations: readonly string[];
  readonly packId?: string;
  readonly entries: readonly QuickLinkDraft[];
}

export type DecodedPhoneOrLinksQr = DecodedPhoneQrPayload | DecodedLinksQrPayload;

export type DecodePhoneOrLinksQrResult =
  | { readonly ok: true; readonly payload: DecodedPhoneOrLinksQr }
  | { readonly ok: false; readonly error: string };

const QrItemSchema = z.union([
  z.array(z.string().max(MAX_LINK_URL_LEN)).min(2).max(4),
  z
    .object({
      name: z.string().max(MAX_PHONE_NAME_LEN).optional(),
      number: z.string().max(MAX_PHONE_NUMBER_LEN).optional(),
      title: z.string().max(MAX_LINK_TITLE_LEN).optional(),
      url: z.string().max(MAX_LINK_URL_LEN).optional(),
      description: z.string().max(MAX_QUICK_ITEM_DESC_LEN).optional(),
      packItemId: z.string().max(96).optional()
    })
    .strict()
]);

const QrDirectoryEnvelopeSchema = z
  .object({
    v: z.literal(1).optional().default(1),
    c: z.string().min(1).max(32).optional(),
    category: z.string().min(1).max(32).optional(),
    s: z.array(z.string().min(2).max(8)).min(1).max(64).optional(),
    stations: z.array(z.string().min(2).max(8)).min(1).max(64).optional(),
    p: z.string().max(64).optional(),
    packId: z.string().max(64).optional(),
    e: z.array(QrItemSchema).min(1).max(25).optional(),
    entries: z.array(QrItemSchema).min(1).max(25).optional()
  })
  .strict();

export function isPhoneOrLinksQrText(raw: string): boolean {
  const t = raw.trim();
  return t.startsWith(PHONE_QR_PREFIX) || t.startsWith(LINKS_QR_PREFIX);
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
  const encoded = packCompressedJson(prefix, {
    v: 1,
    c: category,
    s: [...stations],
    ...(packId ? { p: packId } : {}),
    e: tuples
  });
  if (getUtf8ByteLength(encoded) > LIMITS.QR_CARD_MAX_BYTES) {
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
    return itemId ? [name, num, desc, itemId] : desc ? [name, num, desc] : [name, num];
  });
  return packDirectoryQr(PHONE_QR_PREFIX, input.category, input.stations, input.packId, tuples);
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
  return packDirectoryQr(LINKS_QR_PREFIX, input.category, input.stations, input.packId, tuples);
}

const FORBIDDEN_QR_TOKEN_VALUE_RE =
  /(?:WNGCREW2:|wng_eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/;

export function decodePhoneOrLinksQrPayload(
  rawScannedText: string,
  expectedKind: "crew_unlock" | "any" = "any"
): DecodePhoneOrLinksQrResult {
  if (expectedKind === "crew_unlock") return { ok: false, error: "NOT A CREW ACCESS QR" };
  const trimmed = rawScannedText.trim();
  const isPhone = trimmed.startsWith(PHONE_QR_PREFIX);
  const isLinks = trimmed.startsWith(LINKS_QR_PREFIX);
  if (!isPhone && !isLinks) return { ok: false, error: "UNRECOGNIZED PHONE OR LINKS QR" };
  if (getUtf8ByteLength(trimmed) > LIMITS.QR_CARD_MAX_BYTES) {
    return { ok: false, error: "QR CODE EXCEEDS 850-BYTE OPTICAL LIMIT" };
  }
  const body = trimmed.slice(isPhone ? PHONE_QR_PREFIX.length : LINKS_QR_PREFIX.length);
  if (!body) return { ok: false, error: "EMPTY QR PAYLOAD" };

  let rawObj: unknown;
  try {
    rawObj =
      body.startsWith("Z:") || body.startsWith("J:")
        ? unpackCompressedJson(body, 8_192)
        : JSON.parse(body);
    if (FORBIDDEN_QR_TOKEN_VALUE_RE.test(JSON.stringify(rawObj))) {
      return { ok: false, error: "CREW CREDENTIALS FORBIDDEN IN LIBRARY QR" };
    }
  } catch {
    return { ok: false, error: isPhone ? "INVALID PHONE QR" : "INVALID LINKS QR" };
  }

  const parsed = QrDirectoryEnvelopeSchema.safeParse(rawObj);
  if (!parsed.success) return { ok: false, error: "INVALID QR STRUCTURE" };
  const category = sanitizeOptionalEntryCategory(parsed.data.c ?? parsed.data.category);
  if (!category || category === PERSONAL_PHONE_LINK_CATEGORY) {
    return { ok: false, error: "QR REQUIRES A COMPANY CATEGORY" };
  }
  const stations = sanitizeOptionalEntryStations(parsed.data.s ?? parsed.data.stations);
  if (!stations || stations.length === 0) return { ok: false, error: "QR REQUIRES VALID STATION(S)" };
  const packId = sanitizeOptionalPackId(parsed.data.p ?? parsed.data.packId);
  const rawItems = parsed.data.e ?? parsed.data.entries ?? [];
  if (rawItems.length === 0) return { ok: false, error: "QR CONTAINS NO ENTRIES" };

  const optMeta = (idRaw: unknown) => {
    const packItemId = sanitizeOptionalPackItemId(idRaw);
    return {
      category,
      stations,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {})
    };
  };

  if (isPhone) {
    const entries: PhoneContactDraft[] = [];
    for (const item of rawItems) {
      const a = Array.isArray(item);
      const name = sanitizeUpperTitleField(a ? item[0] : item.name, MAX_PHONE_NAME_LEN);
      const number = formatPhoneDisplay((a ? item[1] : item.number) ?? "");
      if (!name || !number || !buildSafeTelHref(number)) {
        return { ok: false, error: "INVALID PHONE NUMBER IN QR" };
      }
      entries.push({
        name,
        number,
        description: sanitizeProseDescription(a ? item[2] : item.description),
        ...optMeta(a ? item[3] : item.packItemId)
      });
    }
    return { ok: true, payload: { kind: "phone_qr", category, stations, ...(packId ? { packId } : {}), entries } };
  }

  const entries: QuickLinkDraft[] = [];
  for (const item of rawItems) {
    const a = Array.isArray(item);
    const title = sanitizeUpperTitleField(a ? item[0] : item.title, MAX_LINK_TITLE_LEN);
    const checked = normalizeAndValidateQuickLinkUrl(a ? item[1] : item.url);
    if (!title || !checked.ok) {
      return { ok: false, error: checked.ok ? "INVALID LINK TITLE IN QR" : checked.error };
    }
    entries.push({
      title,
      url: checked.url,
      description: sanitizeProseDescription(a ? item[2] : item.description),
      ...optMeta(a ? item[3] : item.packItemId)
    });
  }
  return { ok: true, payload: { kind: "links_qr", category, stations, ...(packId ? { packId } : {}), entries } };
}

export function openPhoneOrLinksQrPreviewModal(
  payload: DecodedPhoneOrLinksQr,
  onImported?: (count: number) => void
): void {
  const isPhone = payload.kind === "phone_qr";
  const count = payload.entries.length;
  const noun = (n: number): string => (isPhone ? (n === 1 ? "CONTACT" : "CONTACTS") : n === 1 ? "LINK" : "LINKS");

  openCustomModal({
    id: isPhone ? "modal_import_phone_qr" : "modal_import_links_qr",
    title: isPhone ? "IMPORT PHONE CONTACTS" : "IMPORT QUICK LINKS",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const metaBanner = document.createElement("div");
      metaBanner.id = "qr-phone-links-preview-meta";
      metaBanner.className = "backup-preview-summary slashed-nums";
      setTwoDisplayHeading(
        metaBanner,
        `${count} ${noun(count)}`,
        `${payload.category} • ${payload.stations.join(", ")}`,
        " — "
      );

      const listBox = document.createElement("div");
      listBox.id = "qr-phone-links-preview-list";
      listBox.className = "lib-quick-table";
      for (const item of payload.entries.slice(0, 8)) {
        const row = document.createElement("div");
        row.className = "lib-quick-row slashed-nums";
        const label = document.createElement("span");
        label.className = "lib-phone-name";
        setNonDanglingText(
          label,
          isPhone
            ? `${(item as PhoneContactDraft).name} • ${(item as PhoneContactDraft).number}`
            : (item as QuickLinkDraft).title
        );
        row.appendChild(label);
        listBox.appendChild(row);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions lib-blind-reach-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-qr-phone-links-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const importBtn = document.createElement("button");
      importBtn.type = "button";
      importBtn.id = "btn-qr-phone-links-import";
      importBtn.className = "btn-primary";
      importBtn.textContent = "IMPORT";
      importBtn.addEventListener("click", () => {
        importBtn.disabled = true;
        cancelBtn.disabled = true;
        void (async () => {
          try {
            if (payload.packId) {
              await upsertPhoneLinksPackMeta({
                packId: payload.packId,
                packName: payload.packId.toUpperCase(),
                categories: [payload.category]
              });
            }
            const applied = isPhone
              ? await mergeQrPhoneContacts(payload.entries)
              : await mergeQrQuickLinks(payload.entries);
            handle.close();
            onImported?.(applied);
            showToast(`IMPORTED ${applied} ${noun(applied)}`, "success");
          } catch (err: unknown) {
            importBtn.disabled = false;
            cancelBtn.disabled = false;
            showToast(err instanceof Error ? err.message : "QR IMPORT FAILED", "error");
          }
        })();
      });

      actions.append(cancelBtn, importBtn);
      bodyEl.append(metaBanner, listBox, actions);
    }
  });
}
