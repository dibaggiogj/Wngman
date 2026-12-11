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

const WNGMAN_QR_PREFIX_RE =
  /^(?:DLCALC1|DLPHONE1|DLLINKS1|WNG(?:CALC1|TASK2|MAN1|DOC2|DOC1|LOTO2|CREW2)):/;
const URI_SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const BIDI_AND_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function isDisallowedHostOrIp(hostnameLower: string): boolean {
  const raw = hostnameLower.trim();
  if (!raw) return true;

  // Block all IPv6 literals ([::1], [::], [::ffff:*], [fe80::*], [fd00::*], etc.)
  if (raw.startsWith("[") || raw.endsWith("]") || raw.includes(":")) {
    return true;
  }

  if (
    raw === "localhost" ||
    raw.endsWith(".localhost") ||
    raw.endsWith(".local") ||
    raw.endsWith(".internal") ||
    raw.endsWith(".intranet") ||
    raw.endsWith(".corp") ||
    raw.endsWith(".home") ||
    raw.endsWith(".lan")
  ) {
    return true;
  }

  // Block single-label intranet hostnames without a dot or malformed dots
  if (!raw.includes(".") || raw.startsWith(".") || raw.endsWith(".") || raw.includes("..")) {
    return true;
  }

  // Block IPv4 literals (private, loopback, link-local, CGNAT 100.64.0.0/10, multicast, or public raw IPv4)
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (ipv4Match) {
    const octets = [
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4])
    ];
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = [octets[0]!, octets[1]!];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  }

  // Reject all-numeric final TLD segments (e.g., octal/decimal IPv4 aliases like 0x7f.1 or 127.1)
  const labels = raw.split(".");
  const tld = labels[labels.length - 1] ?? "";
  if (/^\d+$/.test(tld) && !ipv4Match) {
    return true;
  }

  return false;
}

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

  // Block explicit non-443 ports (including explicit :8443, :8080, etc.; allow default or :443)
  const authorityMatch = /^https:\/\/([^/?#]+)/i.exec(trimmed);
  const rawAuthority = authorityMatch?.[1] ?? "";
  const explicitPortMatch = /:(\d+)$/.exec(rawAuthority);
  if (explicitPortMatch && explicitPortMatch[1] !== "443") {
    return {
      kind: "rejected_url",
      error: "NON-STANDARD HTTPS PORT BLOCKED — PORT 443 ONLY"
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

  if (parsed.port !== "" && parsed.port !== "443") {
    return {
      kind: "rejected_url",
      error: "NON-STANDARD HTTPS PORT BLOCKED — PORT 443 ONLY"
    };
  }

  if (parsed.username || parsed.password) {
    return {
      kind: "rejected_url",
      error: "CREDENTIALS IN QR URL ARE NOT ALLOWED"
    };
  }

  const hostnameLower = parsed.hostname.toLowerCase();
  if (isDisallowedHostOrIp(hostnameLower)) {
    return {
      kind: "rejected_url",
      error: "LOCAL OR PRIVATE NETWORK URLS ARE NOT ALLOWED"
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
    stripUnsafeFilenameChars(decodedSegment)
      .split(/[\\/]/)
      .pop()
      ?.trim() ?? "";

  if (
    cleanFileName.length <= 4 ||
    cleanFileName.length > 160 ||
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
    hostname: parsed.host.toLowerCase(),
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
