import { z } from "zod";
import {
  buildSafeTelHref,
  findCollidingCompanyPhoneContacts,
  findCollidingCompanyQuickLinks,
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
import { FORBIDDEN_META_AUTH_RE } from "@entities/docs/phone-links-validators";
import {
  buildBlindReachAsyncActions,
  mkQrNode,
  openQrCompanyCollisionModal
} from "@features/qr-sync/qr-pack-collision";
import { getUtf8ByteLength, unpackCompressedJson } from "@features/qr-sync/qr-payloads";
import {
  encodeLinksQrPayload,
  encodePhoneQrPayload
} from "@features/qr-sync/qr-phone-links-encode";
import { LIMITS } from "@shared/config/constants";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText, setTwoDisplayHeading } from "@shared/ui/two-display-text";

export const PHONE_QR_PREFIX = "DLPHONE1:" as const;
export const LINKS_QR_PREFIX = "DLLINKS1:" as const;
export { encodeLinksQrPayload, encodePhoneQrPayload };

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

const sOpt = (n: number) => z.string().max(n).optional();
const staArr = z.array(z.string().min(2).max(8)).min(1).max(64).optional();

const QrItemSchema = z.union([
  z.array(z.string().max(MAX_LINK_URL_LEN)).min(2).max(4),
  z
    .object({
      name: sOpt(MAX_PHONE_NAME_LEN),
      number: sOpt(MAX_PHONE_NUMBER_LEN),
      title: sOpt(MAX_LINK_TITLE_LEN),
      url: sOpt(MAX_LINK_URL_LEN),
      description: sOpt(MAX_QUICK_ITEM_DESC_LEN),
      packItemId: sOpt(96)
    })
    .strict()
]);

const entArr = z.array(QrItemSchema).min(1).max(25).optional();

const QrDirectoryEnvelopeSchema = z
  .object({
    v: z.literal(1).optional().default(1),
    c: z.string().min(1).max(32).optional(),
    category: z.string().min(1).max(32).optional(),
    s: staArr,
    stations: staArr,
    p: sOpt(64),
    packId: sOpt(64),
    e: entArr,
    entries: entArr
  })
  .strict();

export function isPhoneOrLinksQrText(raw: string): boolean {
  const t = raw.trim();
  return t.startsWith(PHONE_QR_PREFIX) || t.startsWith(LINKS_QR_PREFIX);
}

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
    if (FORBIDDEN_META_AUTH_RE.test(JSON.stringify(rawObj))) {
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
  if (!stations || stations.length === 0)
    return { ok: false, error: "QR REQUIRES VALID STATION(S)" };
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

  const baseEnvelope = { category, stations, ...(packId ? { packId } : {}) };
  const phoneEntries: PhoneContactDraft[] = [];
  const linkEntries: QuickLinkDraft[] = [];

  for (const item of rawItems) {
    const a = Array.isArray(item);
    const first = a ? item[0] : isPhone ? item.name : item.title;
    const second = a ? item[1] : isPhone ? item.number : item.url;
    const meta = {
      description: sanitizeProseDescription(a ? item[2] : item.description),
      ...optMeta(a ? item[3] : item.packItemId)
    };
    if (isPhone) {
      const name = sanitizeUpperTitleField(first, MAX_PHONE_NAME_LEN);
      const number = formatPhoneDisplay(second ?? "");
      if (!name || !number || !buildSafeTelHref(number)) {
        return { ok: false, error: "INVALID PHONE NUMBER IN QR" };
      }
      phoneEntries.push({ name, number, ...meta });
    } else {
      const title = sanitizeUpperTitleField(first, MAX_LINK_TITLE_LEN);
      const checked = normalizeAndValidateQuickLinkUrl(second);
      if (!title || !checked.ok) {
        return { ok: false, error: checked.ok ? "INVALID LINK TITLE IN QR" : checked.error };
      }
      linkEntries.push({ title, url: checked.url, ...meta });
    }
  }
  return {
    ok: true,
    payload: isPhone
      ? { kind: "phone_qr", ...baseEnvelope, entries: phoneEntries }
      : { kind: "links_qr", ...baseEnvelope, entries: linkEntries }
  };
}

export function openPhoneOrLinksQrPreviewModal(
  payload: DecodedPhoneOrLinksQr,
  onImported?: (count: number) => void
): void {
  const isPhone = payload.kind === "phone_qr";
  const count = payload.entries.length;
  const noun = (n: number): string =>
    isPhone ? (n === 1 ? "CONTACT" : "CONTACTS") : n === 1 ? "LINK" : "LINKS";

  const collisions = isPhone
    ? findCollidingCompanyPhoneContacts(payload.entries)
    : findCollidingCompanyQuickLinks(payload.entries);
  if (collisions.length > 0) {
    openQrCompanyCollisionModal({
      kindLabel: isPhone ? "COMPANY PHONE CONTACT" : "COMPANY QUICK LINK",
      itemSummary: collisions
        .map((c) => ("name" in c ? c.name : c.title))
        .slice(0, 3)
        .join(", "),
      onSavePersonalCopy: async () => {
        const applied = isPhone
          ? await mergeQrPhoneContacts(payload.entries, true)
          : await mergeQrQuickLinks(payload.entries, true);
        onImported?.(applied);
        showToast(`SAVED ${applied} PERSONAL ${noun(applied)}`, "success");
      }
    });
    return;
  }

  openCustomModal({
    id: isPhone ? "modal_import_phone_qr" : "modal_import_links_qr",
    title: isPhone ? "IMPORT PHONE CONTACTS" : "IMPORT QUICK LINKS",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const metaBanner = mkQrNode(
        "div",
        "backup-preview-summary slashed-nums",
        undefined,
        "qr-phone-links-preview-meta"
      );
      setTwoDisplayHeading(
        metaBanner,
        `${count} ${noun(count)}`,
        `${payload.category} • ${payload.stations.join(", ")}`,
        " — "
      );

      const listBox = mkQrNode("div", "lib-quick-table", undefined, "qr-phone-links-preview-list");
      for (const item of payload.entries.slice(0, 8)) {
        const row = mkQrNode("div", "lib-quick-row slashed-nums");
        const label = mkQrNode("span", "lib-phone-name");
        setNonDanglingText(
          label,
          isPhone
            ? `${(item as PhoneContactDraft).name} • ${(item as PhoneContactDraft).number}`
            : (item as QuickLinkDraft).title
        );
        row.appendChild(label);
        listBox.appendChild(row);
      }

      bodyEl.append(
        metaBanner,
        listBox,
        buildBlindReachAsyncActions(
          "btn-qr-phone-links-cancel",
          "btn-qr-phone-links-import",
          "IMPORT",
          handle.close,
          async () => {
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
          },
          "QR IMPORT FAILED"
        )
      );
    }
  });
}
