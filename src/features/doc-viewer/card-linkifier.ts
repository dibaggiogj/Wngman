import { createUiIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export type LinkedCardToken =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "phone";
      readonly display: string;
      readonly telHref: string;
    }
  | {
      readonly kind: "url";
      readonly label: string;
      readonly href: string;
      readonly host: string;
    };

export type SafeExternalHttpsUrlResult =
  | { readonly ok: true; readonly href: string; readonly host: string }
  | { readonly ok: false; readonly reason: string };

const BIDI_AND_ZERO_WIDTH_RE = /[\p{Cc}\p{Cf}]/gu;

const MD_OR_RAW_URI_RE =
  /\[([^\]\r\n]{1,160})\]\(([^)\r\n]{1,2000})\)|\b(?:https?|javascript|data|file|vbscript|mailto|ftp|blob|about):[^\s<>"\r\n]*/gi;

const PHONE_CANDIDATE_RE =
  /(?:\+1[-.\s]?|1[-.\s])(?:\([2-9]\d{2}\)[-.\s]?|[2-9]\d{2}[-.\s])[2-9]\d{2}[-.\s]\d{4}|\([2-9]\d{2}\)\s*[2-9]\d{2}[-.\s]\d{4}|[2-9]\d{2}([-.\s])[2-9]\d{2}\1\d{4}|[2-9]\d{2}-\d{4}/g;

const AVIATION_PART_PREFIX_RE =
  /\b(?:P\/N|PN|PART(?:\s*(?:NO\.?|NUM(?:BER)?|#))?|S\/N|SN|SERIAL|ATA|CH(?:APTER)?|SEC(?:TION)?|AMM|FIM|IPC|CMM|SRM|TSM|WDM|SSM|SWPM|AIPC|SB|SL|AD|EO|TASK|SUBTASK|FIG(?:URE)?|ITEM|SPEC|MIL|BMS|BAC|NAS|AN|MS|DOC(?:UMENT)?|REV(?:ISION)?|DWG|DRAWING)\s*(?:[:#=-]\s*)?$/i;

export function sanitizeLinkDisplayLabel(raw: string): string {
  return raw.replace(BIDI_AND_ZERO_WIDTH_RE, "").trim();
}

function isDisallowedExternalHost(hostnameLower: string): boolean {
  const raw = hostnameLower.trim();
  if (!raw) return true;

  // Block all IPv6 literals ([::1], [fe80::*], [fd00::*], [::ffff:*], etc.)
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

  // Block dotless intranet hosts and malformed dot sequences
  if (
    !raw.includes(".") ||
    raw.startsWith(".") ||
    raw.endsWith(".") ||
    raw.includes("..")
  ) {
    return true;
  }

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

  const labels = raw.split(".");
  const tld = labels[labels.length - 1] ?? "";
  if (/^\d+$/.test(tld) && !ipv4Match) {
    return true;
  }

  return false;
}

export function validateSafeExternalHttpsUrl(
  rawCandidate: string
): SafeExternalHttpsUrlResult {
  const cleaned = sanitizeLinkDisplayLabel(rawCandidate);
  if (!cleaned || !/^https:\/\//i.test(cleaned)) {
    return { ok: false, reason: "NON_HTTPS_SCHEME" };
  }

  const authorityMatch = /^https:\/\/([^/?#]+)/i.exec(cleaned);
  const rawAuthority = authorityMatch?.[1] ?? "";
  const explicitPortMatch = /:(\d+)$/.exec(rawAuthority);
  if (explicitPortMatch && explicitPortMatch[1] !== "443") {
    return { ok: false, reason: "NON_443_PORT" };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }

  if (parsed.protocol !== "https:" || !parsed.hostname) {
    return { ok: false, reason: "NON_HTTPS_SCHEME" };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { ok: false, reason: "NON_443_PORT" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URL_CREDENTIALS_FORBIDDEN" };
  }
  if (isDisallowedExternalHost(parsed.hostname.toLowerCase())) {
    return { ok: false, reason: "DISALLOWED_HOST" };
  }

  return {
    ok: true,
    href: parsed.toString(),
    host: parsed.host.toLowerCase()
  };
}

function splitTrailingUrlPunctuation(rawUrl: string): {
  readonly core: string;
  readonly trailing: string;
} {
  let core = rawUrl;
  let trailing = "";

  while (core.length > 8) {
    const last = core[core.length - 1]!;
    if (/[.,;:!?]/.test(last)) {
      trailing = last + trailing;
      core = core.slice(0, -1);
      continue;
    }
    if (last === ")") {
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < core.length; i++) {
        if (core[i] === "(") opens += 1;
        else if (core[i] === ")") closes += 1;
      }
      if (closes > opens) {
        trailing = ")" + trailing;
        core = core.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { core, trailing };
}

function normalizePhoneToTelHref(matchedPhone: string): string {
  const digits = matchedPhone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return `tel:+${digits}`;
  }
  if (digits.length === 10) {
    return `tel:+1${digits}`;
  }
  return `tel:${digits}`;
}

function isValidAviationSafePhoneMatch(
  line: string,
  start: number,
  end: number
): boolean {
  if (start > 0) {
    const prev = line[start - 1]!;
    if (/[A-Za-z0-9_/#+-]/.test(prev)) return false;
    if (prev === "." && start > 1 && /[A-Za-z0-9]/.test(line[start - 2]!)) {
      return false;
    }
  }

  if (end < line.length) {
    const next = line[end]!;
    if (/[A-Za-z0-9_/#-]/.test(next)) return false;
    if (next === "." && end + 1 < line.length && /\d/.test(line[end + 1]!)) {
      return false;
    }
  }

  const prefixWindow = line.slice(Math.max(0, start - 28), start);
  if (AVIATION_PART_PREFIX_RE.test(prefixWindow) || /\+\d+\s*$/.test(prefixWindow)) {
    return false;
  }

  return true;
}

function tokenizeLinePhones(
  plainSegment: string,
  out: LinkedCardToken[]
): void {
  const lines = plainSegment.split("\n");
  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) {
      out.push({ kind: "text", text: "\n" });
    }
    if (!line) return;

    let cursor = 0;
    PHONE_CANDIDATE_RE.lastIndex = 0;
    let m = PHONE_CANDIDATE_RE.exec(line);
    while (m) {
      const start = m.index;
      const end = start + m[0].length;
      if (isValidAviationSafePhoneMatch(line, start, end)) {
        if (start > cursor) {
          out.push({ kind: "text", text: line.slice(cursor, start) });
        }
        out.push({
          kind: "phone",
          display: m[0],
          telHref: normalizePhoneToTelHref(m[0])
        });
        cursor = end;
      }
      m = PHONE_CANDIDATE_RE.exec(line);
    }

    if (cursor < line.length) {
      out.push({ kind: "text", text: line.slice(cursor) });
    }
  });
}

function pushMergedText(out: LinkedCardToken[], text: string): void {
  if (!text) return;
  const prev = out[out.length - 1];
  if (prev && prev.kind === "text") {
    out[out.length - 1] = { kind: "text", text: prev.text + text };
  } else {
    out.push({ kind: "text", text });
  }
}

export function tokenizeQuickRefCardBody(rawBody: string): LinkedCardToken[] {
  const normalized = rawBody.replace(/\r\n/g, "\n");
  if (!normalized) return [];

  const rawTokens: LinkedCardToken[] = [];
  let cursor = 0;
  MD_OR_RAW_URI_RE.lastIndex = 0;
  let match = MD_OR_RAW_URI_RE.exec(normalized);

  while (match) {
    if (match.index > cursor) {
      tokenizeLinePhones(normalized.slice(cursor, match.index), rawTokens);
    }

    if (match[1] !== undefined && match[2] !== undefined) {
      const cleanLabel = sanitizeLinkDisplayLabel(match[1]);
      const checked = validateSafeExternalHttpsUrl(match[2].trim());
      if (checked.ok && cleanLabel) {
        rawTokens.push({
          kind: "url",
          label: cleanLabel,
          href: checked.href,
          host: checked.host
        });
      } else {
        rawTokens.push({ kind: "text", text: match[0] });
      }
    } else {
      const { core, trailing } = splitTrailingUrlPunctuation(match[0]);
      const checked = validateSafeExternalHttpsUrl(core);
      if (checked.ok) {
        rawTokens.push({
          kind: "url",
          label: sanitizeLinkDisplayLabel(core) || checked.href,
          href: checked.href,
          host: checked.host
        });
        if (trailing) {
          rawTokens.push({ kind: "text", text: trailing });
        }
      } else {
        rawTokens.push({ kind: "text", text: match[0] });
      }
    }

    cursor = match.index + match[0].length;
    match = MD_OR_RAW_URI_RE.exec(normalized);
  }

  if (cursor < normalized.length) {
    tokenizeLinePhones(normalized.slice(cursor), rawTokens);
  }

  const merged: LinkedCardToken[] = [];
  for (const tok of rawTokens) {
    if (tok.kind === "text") {
      pushMergedText(merged, tok.text);
    } else {
      merged.push(tok);
    }
  }
  return merged;
}

export function openPhoneNumberActionModal(
  displayPhone: string,
  telHref: string
): void {
  openCustomModal({
    id: "modal_card_phone_action",
    title: "PHONE NUMBER",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const box = document.createElement("div");
      box.className = "qr-zip-meta-box";

      const lbl = document.createElement("div");
      lbl.className = "qr-zip-meta-label";
      lbl.textContent = "NUMBER";

      const val = document.createElement("div");
      val.className = "qr-zip-meta-value slashed-nums";
      val.id = "card-phone-confirm-number";
      val.textContent = displayPhone;

      box.append(lbl, val);

      const hint = document.createElement("div");
      hint.className = "qr-zip-instructions";
      setNonDanglingText(
        hint,
        "COPY FOR WI-FI TABLETS OR TAP CALL ON CELLULAR DEVICES"
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions card-link-modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-card-phone-cancel";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-secondary";
      copyBtn.id = "btn-card-phone-copy";
      copyBtn.textContent = "COPY NUMBER";
      copyBtn.addEventListener("click", () => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(displayPhone);
            handle.close();
            showToast("PHONE NUMBER COPIED", "success");
          } catch {
            showToast("CLIPBOARD UNAVAILABLE", "error");
          }
        })();
      });

      const callLink = document.createElement("a");
      callLink.className = "btn-primary card-phone-call-link";
      callLink.id = "btn-card-phone-call";
      callLink.href = telHref;
      callLink.textContent = "CALL";
      callLink.addEventListener("click", () => {
        handle.close();
      });

      actions.append(cancelBtn, copyBtn, callLink);
      bodyEl.append(box, hint, actions);
    }
  });
}

export function handleExternalHttpsLinkTap(urlToken: {
  readonly label: string;
  readonly href: string;
  readonly host: string;
}): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    showToast("CONNECT TO INTERNET TO OPEN EXTERNAL LINK", "info");
    return;
  }

  openCustomModal({
    id: "modal_card_external_url",
    title: "OPEN EXTERNAL LINK",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const details = document.createElement("div");
      details.className = "qr-zip-confirm-details";

      const hostBox = document.createElement("div");
      hostBox.className = "qr-zip-meta-box";
      const hostLbl = document.createElement("div");
      hostLbl.className = "qr-zip-meta-label";
      hostLbl.textContent = "DESTINATION HOST";
      const hostVal = document.createElement("div");
      hostVal.className = "qr-zip-meta-value";
      hostVal.id = "card-url-confirm-host";
      hostVal.textContent = urlToken.host;
      hostBox.append(hostLbl, hostVal);

      const targetBox = document.createElement("div");
      targetBox.className = "qr-zip-meta-box";
      const targetLbl = document.createElement("div");
      targetLbl.className = "qr-zip-meta-label";
      targetLbl.textContent = "TARGET URL";
      const targetVal = document.createElement("div");
      targetVal.className = "qr-zip-meta-value card-url-target-preview";
      targetVal.id = "card-url-confirm-target";
      targetVal.textContent = sanitizeLinkDisplayLabel(urlToken.href);
      targetBox.append(targetLbl, targetVal);

      details.append(hostBox, targetBox);

      const note = document.createElement("div");
      note.className = "qr-zip-instructions";
      setNonDanglingText(note, "OPENS IN A NEW EXTERNAL BROWSER TAB");

      const actions = document.createElement("div");
      actions.className = "modal-actions qr-modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-card-url-cancel";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-primary";
      openBtn.id = "btn-card-url-open";
      openBtn.textContent = "OPEN LINK";
      openBtn.addEventListener("click", () => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          handle.close();
          showToast("CONNECT TO INTERNET TO OPEN EXTERNAL LINK", "info");
          return;
        }
        handle.close();
        window.open(urlToken.href, "_blank", "noopener,noreferrer");
      });

      actions.append(cancelBtn, openBtn);
      bodyEl.append(details, note, actions);
    }
  });
}

/**
 * Pure-DOM Quick Ref text-card renderer (zero `innerHTML` injection).
 */
export function renderLinkedQuickRefCardBody(
  containerEl: HTMLElement,
  rawBody: string
): void {
  containerEl.textContent = "";
  const tokens = tokenizeQuickRefCardBody(rawBody);

  for (const token of tokens) {
    if (token.kind === "text") {
      containerEl.appendChild(document.createTextNode(token.text));
      continue;
    }

    if (token.kind === "phone") {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "card-link-chip card-phone-chip slashed-nums";
      chip.dataset.telHref = token.telHref;
      chip.setAttribute("aria-label", `PHONE ${token.display}`);
      chip.appendChild(createUiIcon("phone"));
      const txt = document.createElement("span");
      txt.textContent = token.display;
      chip.appendChild(txt);
      chip.addEventListener("click", () => {
        openPhoneNumberActionModal(token.display, token.telHref);
      });
      containerEl.appendChild(chip);
      continue;
    }

    const urlChip = document.createElement("button");
    urlChip.type = "button";
    urlChip.className = "card-link-chip card-url-chip";
    urlChip.dataset.urlHost = token.host;
    urlChip.dataset.urlHref = token.href;
    urlChip.setAttribute("aria-label", `OPEN EXTERNAL LINK ${token.label}`);
    urlChip.appendChild(createUiIcon("externalLink"));
    const txt = document.createElement("span");
    txt.textContent = token.label;
    urlChip.appendChild(txt);
    urlChip.addEventListener("click", () => {
      handleExternalHttpsLinkTap(token);
    });
    containerEl.appendChild(urlChip);
  }
}
