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

const WNGMAN_QR_PREFIX_RE = /^WNG(?:TASK2|MAN1|DOC2|DOC1|LOTO2|CREW2):/;
const URI_SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function isDisallowedLocalOrPrivateHost(hostnameLower: string): boolean {
  const host = hostnameLower.replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0.0.0.0"
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) return false;
  const a = Number(ipv4Match[1]);
  const b = Number(ipv4Match[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function stripAsciiControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Validates whether a scanned QR string is an IT-safe external `https://` URL
 * whose pathname ends with `.zip` (case-insensitive, query parameters allowed).
 * Non-`https:` schemes (`http:`, `javascript:`, `data:`, `file:`, `blob:`, etc.),
 * credential-bearing URLs, local-network hosts, and non-`.zip` URLs are rejected.
 */
export function parseSafeLibraryZipUrl(rawText: string): LibraryZipUrlParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { kind: "not_url" };
  }
  if (WNGMAN_QR_PREFIX_RE.test(trimmed)) {
    return { kind: "not_url" };
  }

  const schemeMatch = URI_SCHEME_PREFIX_RE.exec(trimmed);
  if (!schemeMatch) {
    return { kind: "not_url" };
  }

  const schemeLower = (schemeMatch[1] ?? "").toLowerCase();
  if (schemeLower !== "https") {
    return {
      kind: "rejected_url",
      error: "HTTPS .ZIP LINKS ONLY — NON-HTTPS URL BLOCKED"
    };
  }

  if (!trimmed.slice(0, 8).toLowerCase().startsWith("https://")) {
    return {
      kind: "rejected_url",
      error: "INVALID HTTPS .ZIP URL"
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      kind: "rejected_url",
      error: "INVALID HTTPS .ZIP URL"
    };
  }

  if (parsed.protocol !== "https:" || !parsed.hostname) {
    return {
      kind: "rejected_url",
      error: "HTTPS .ZIP LINKS ONLY — NON-HTTPS URL BLOCKED"
    };
  }

  if (parsed.username || parsed.password) {
    return {
      kind: "rejected_url",
      error: "CREDENTIALS IN QR URL ARE NOT ALLOWED"
    };
  }

  const hostnameLower = parsed.hostname.toLowerCase();
  if (isDisallowedLocalOrPrivateHost(hostnameLower)) {
    return {
      kind: "rejected_url",
      error: "LOCAL NETWORK URLS ARE NOT ALLOWED"
    };
  }

  const pathname = parsed.pathname || "";
  if (!pathname.toLowerCase().endsWith(".zip")) {
    return {
      kind: "rejected_url",
      error: "UNSUPPORTED QR LINK — ONLY HTTPS .ZIP PACKS ALLOWED"
    };
  }

  const rawSegment = pathname.split("/").pop() ?? "";
  if (rawSegment.length <= 4 || !rawSegment.toLowerCase().endsWith(".zip")) {
    return {
      kind: "rejected_url",
      error: "INVALID .ZIP FILENAME IN QR URL"
    };
  }

  let decodedSegment = rawSegment;
  try {
    decodedSegment = decodeURIComponent(rawSegment);
  } catch {
    decodedSegment = rawSegment;
  }

  const cleanFileName =
    stripAsciiControlChars(decodedSegment)
      .split(/[\\/]/)
      .pop()
      ?.trim() ?? rawSegment;

  if (
    cleanFileName.length <= 4 ||
    !cleanFileName.toLowerCase().endsWith(".zip")
  ) {
    return {
      kind: "rejected_url",
      error: "INVALID .ZIP FILENAME IN QR URL"
    };
  }

  return {
    kind: "valid_zip_url",
    href: parsed.toString(),
    hostname: hostnameLower,
    fileName: cleanFileName
  };
}

export function openExternalZipUrlConfirmModal(
  zipUrl: ValidLibraryZipUrl
): void {
  openCustomModal({
    title: "EXTERNAL LIBRARY .ZIP",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const detailsWrap = document.createElement("div");
      detailsWrap.className = "qr-zip-confirm-details";

      const hostGroup = document.createElement("div");
      hostGroup.className = "qr-zip-meta-box";
      const hostLbl = document.createElement("div");
      hostLbl.className = "qr-zip-meta-label";
      hostLbl.textContent = "SOURCE HOST";
      const hostVal = document.createElement("div");
      hostVal.className = "qr-zip-meta-value";
      hostVal.id = "qr-zip-confirm-host";
      hostVal.textContent = zipUrl.hostname;
      hostGroup.append(hostLbl, hostVal);

      const fileGroup = document.createElement("div");
      fileGroup.className = "qr-zip-meta-box";
      const fileLbl = document.createElement("div");
      fileLbl.className = "qr-zip-meta-label";
      fileLbl.textContent = ".ZIP FILE";
      const fileVal = document.createElement("div");
      fileVal.className = "qr-zip-meta-value";
      fileVal.id = "qr-zip-confirm-filename";
      fileVal.textContent = zipUrl.fileName;
      fileGroup.append(fileLbl, fileVal);

      detailsWrap.append(hostGroup, fileGroup);

      const instructionBanner = document.createElement("div");
      instructionBanner.className = "qr-zip-instructions";
      instructionBanner.id = "qr-zip-confirm-instructions";
      setNonDanglingText(
        instructionBanner,
        "DOWNLOAD IN YOUR BROWSER, THEN TAP IMPORT LIBRARY"
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions qr-modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-qr-zip-cancel";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-primary";
      openBtn.id = "btn-qr-zip-open";
      openBtn.textContent = "OPEN LINK";
      openBtn.addEventListener("click", () => {
        handle.close();
        window.open(zipUrl.href, "_blank", "noopener,noreferrer");
      });

      actions.append(cancelBtn, openBtn);
      bodyEl.append(detailsWrap, instructionBanner, actions);
    }
  });
}
