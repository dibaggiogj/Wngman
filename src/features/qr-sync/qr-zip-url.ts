import { normalizeAndValidateQuickLinkUrl } from "@entities/docs/phone-links";
import { openCustomModal } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface ValidLibraryZipUrl {
  readonly kind: "valid_zip_url";
  readonly href: string;
  readonly hostname: string;
  readonly fileName: string;
}

export type LibraryZipUrlParseResult =
  | ValidLibraryZipUrl
  | { readonly kind: "rejected_url"; readonly error: string }
  | { readonly kind: "not_url" };

const DOWNLOCK_QR_PREFIX_RE = /^DL(?:CREW|DOC|LOTO|TASK|CALC|PHONE|LINKS)1:/;
const URI_SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const BIDI_AND_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function stripUnsafeFilenameChars(input: string): string {
  const withoutBidi = input.replace(BIDI_AND_ZERO_WIDTH_RE, "");
  let out = "";
  for (let i = 0; i < withoutBidi.length; i++) {
    const code = withoutBidi.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)) {
      out += withoutBidi[i];
    }
  }
  return out;
}

export function parseSafeLibraryZipUrl(rawText: string): LibraryZipUrlParseResult {
  const trimmed = rawText.trim();
  if (!trimmed || DOWNLOCK_QR_PREFIX_RE.test(trimmed)) return { kind: "not_url" };

  const schemeMatch = URI_SCHEME_PREFIX_RE.exec(trimmed);
  if (!schemeMatch) return { kind: "not_url" };
  if ((schemeMatch[1] ?? "").toLowerCase() !== "https") {
    return { kind: "rejected_url", error: "HTTPS LINKS ONLY — NON-HTTPS URL BLOCKED" };
  }
  if (!trimmed.slice(0, 8).toLowerCase().startsWith("https://")) {
    return { kind: "rejected_url", error: "INVALID HTTPS URL" };
  }

  const checked = normalizeAndValidateQuickLinkUrl(trimmed);
  if (!checked.ok) {
    return { kind: "rejected_url", error: checked.error };
  }

  const parsed = new URL(checked.url);
  const rawSegment = (parsed.pathname || "").split("/").filter(Boolean).pop() ?? "";
  let decodedSegment = rawSegment;
  if (rawSegment) {
    try {
      decodedSegment = decodeURIComponent(rawSegment);
    } catch {
      decodedSegment = rawSegment;
    }
  }

  const cleanSegment = stripUnsafeFilenameChars(decodedSegment).split(/[\\/]/).pop()?.trim() ?? "";
  if (cleanSegment.toLowerCase() === ".zip" || cleanSegment.length > 160) {
    return { kind: "rejected_url", error: "INVALID TARGET PATH IN QR URL" };
  }

  return {
    kind: "valid_zip_url",
    href: checked.url,
    hostname: checked.host,
    fileName: cleanSegment || "MASTER PACK DOWNLOAD PAGE"
  };
}

export function openExternalZipUrlConfirmModal(zipUrl: ValidLibraryZipUrl): void {
  const isDirectZip = zipUrl.fileName.toLowerCase().endsWith(".zip");
  openCustomModal({
    title: "EXTERNAL LIBRARY .ZIP",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const mk = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        cls: string,
        txt?: string,
        id?: string
      ): HTMLElementTagNameMap[K] => {
        const el = document.createElement(tag);
        el.className = cls;
        if (id) el.id = id;
        if (txt !== undefined) el.textContent = txt;
        return el;
      };

      const detailsWrap = mk("div", "qr-zip-confirm-details");
      const mkMeta = (lbl: string, val: string, valId: string): HTMLDivElement => {
        const box = mk("div", "qr-zip-meta-box");
        box.append(mk("div", "qr-zip-meta-label", lbl), mk("div", "qr-zip-meta-value", val, valId));
        return box;
      };
      detailsWrap.append(
        mkMeta("SOURCE HOST", zipUrl.hostname, "qr-zip-confirm-host"),
        mkMeta(
          isDirectZip ? ".ZIP FILE" : "TARGET PATH / FILE",
          zipUrl.fileName,
          "qr-zip-confirm-filename"
        )
      );

      const instructionBanner = mk(
        "div",
        "qr-zip-instructions",
        undefined,
        "qr-zip-confirm-instructions"
      );
      setNonDanglingText(instructionBanner, "DOWNLOAD IN YOUR BROWSER, THEN TAP IMPORT LIBRARY");

      const actions = mk("div", "modal-actions qr-modal-actions");
      const cancelBtn = mk("button", "btn-secondary", "CANCEL", "btn-qr-zip-cancel");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", handle.close);

      const openBtn = mk("button", "btn-primary", "OPEN LINK", "btn-qr-zip-open");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        handle.close();
        window.open(zipUrl.href, "_blank", "noopener,noreferrer");
      });

      actions.append(cancelBtn, openBtn);
      bodyEl.append(detailsWrap, instructionBanner, actions);
    }
  });
}
