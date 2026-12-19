import { APP_VERSION } from "@shared/config/constants";
import { isPortalHashRoute, isStudioHashRoute } from "@shared/lib/format";

declare const __APP_GIT_SHA__: string | undefined;
declare const __APP_BUILD_ENV__: "prod" | "staging" | undefined;

export const APP_GIT_SHA: string =
  typeof __APP_GIT_SHA__ === "string" && /^[0-9a-f]{7}$/i.test(__APP_GIT_SHA__)
    ? __APP_GIT_SHA__.toLowerCase()
    : "dev";

export const APP_BUILD_ID = `${APP_VERSION}+${APP_GIT_SHA}`;

export function resolveAppEnv(): "prod" | "staging" {
  const host = typeof window !== "undefined" ? (window.location?.hostname ?? "").toLowerCase() : "";
  if (host === "downlockhud.app" || host === "www.downlockhud.app") return "prod";
  if (host === "staging.downlockhud.app") return "staging";
  return typeof __APP_BUILD_ENV__ === "string" && __APP_BUILD_ENV__ === "prod" ? "prod" : "staging";
}

export const MAX_DIAG_BREADCRUMBS = 25;
export const MAX_DIAG_ERRORS = 15;

export interface DiagnosticBreadcrumb {
  readonly event: string;
  readonly atUtc: string;
}

export interface DiagnosticEvent {
  readonly scope: string;
  readonly code: string;
  readonly detail?: string;
  readonly status?: number;
  readonly atUtc: string;
}

export interface ApiCorrelationSnapshot {
  readonly path: string;
  readonly status: number;
  readonly cfRay: string | null;
  readonly requestId: string | null;
  readonly atUtc: string;
}

export interface StorageDiagnosticsSnapshot {
  readonly storagePersisted: boolean | null;
  readonly displayMode: "STANDALONE" | "BROWSER_TAB";
  readonly usedMb: string;
  readonly lastBackupDaysAgo: string;
  readonly lastBackupDaysNum?: number | null;
  readonly quotaPct?: number | null;
  readonly privateMode?: boolean;
}

export interface CommsDiagnosticsSnapshot {
  readonly commsState: "locked" | "offline" | "live";
  readonly voiceMode: "idle" | "ptt" | "hotmic" | "pocket-lock";
}

const SCRUB_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bdl_[A-Za-z0-9._~+/=-]{4,}/gi,
  /\bDL[A-Z]{3,6}1:[^\s"'`,;)\]]+/gi,
  /\bDL-[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /\bN[1-9](?:\d{2,4}[A-Z]{0,2}|\d{0,3}[A-Z]{1,2})\b/g,
  /\b(?:C-[FG][A-Z]{3}|[0-9A-Z]{1,2}-[A-Z]{3,4}|[GDFB]-[0-9A-Z]{4}|JA\d{3}[0-9A-Z]|HL\d{4})\b/g
];

export function scrubDiagnosticText(raw: string, maxLen = 160): string {
  let out = raw.replace(/[\r\n\t]+/g, " ");
  for (const re of SCRUB_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function normalizeDiagnosticPath(rawPath: string): string {
  const parts = (
    rawPath
      .trim()
      .replace(/^https?:\/\/[^/]+/i, "")
      .split(/[?#]/)[0] || "/"
  )
    .split("/")
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!;
    const prev = (parts[i - 1] ?? "").toLowerCase();
    if (prev === "aircraft") out.push(":tail");
    else if (prev === "faa-shard") out.push(":shard");
    else if (
      prev === "groups" ||
      prev === "crew-groups" ||
      prev === "lobbies" ||
      prev === "rooms" ||
      prev === "orgs" ||
      prev === "users" ||
      prev === "spaces"
    )
      out.push(":id");
    else if (/^[0-9a-f-]{10,}$/i.test(seg) || seg.length > 28) out.push(":id");
    else if (scrubDiagnosticText(seg, 64) === "[REDACTED]") out.push(":tail");
    else out.push(seg.replace(/[^A-Za-z0-9._:-]/g, "_"));
  }
  return ("/" + out.join("/")).slice(0, 96);
}

const nowUtc = (): string => new Date().toISOString().slice(11, 19) + "Z";
const isStudioNow = (): boolean =>
  typeof location !== "undefined" &&
  (isStudioHashRoute(location.hash) || isPortalHashRoute(location.hash));

function sanitizeToken(raw: string, maxLen = 40): string {
  return (
    scrubDiagnosticText(raw, maxLen * 2)
      .toUpperCase()
      .replace(/[^A-Z0-9_:\-[\]]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, maxLen) || "UNKNOWN"
  );
}

const breadcrumbRing: DiagnosticBreadcrumb[] = [];
const errorRing: DiagnosticEvent[] = [];
let lastApiCorrelation: ApiCorrelationSnapshot | null = null;
let activePageSlug = "home";
let activeModalId: string | null = null;
let globalHooksBound = false;
let storageDiagProvider:
  (() => Promise<StorageDiagnosticsSnapshot> | StorageDiagnosticsSnapshot) | null = null;
let commsDiagProvider: (() => CommsDiagnosticsSnapshot) | null = null;
let studioErrorForwarder: ((scope: string, message: string) => void) | null = null;

export const registerStorageDiagnosticsProvider = (p: typeof storageDiagProvider): void => {
  storageDiagProvider = p;
};
export const getStorageDiagnosticsProvider = (): typeof storageDiagProvider => storageDiagProvider;
export const registerCommsDiagnosticsProvider = (p: typeof commsDiagProvider): void => {
  commsDiagProvider = p;
};
export const getCommsDiagnosticsProvider = (): typeof commsDiagProvider => commsDiagProvider;
export const registerStudioErrorForwarder = (fn: typeof studioErrorForwarder): void => {
  studioErrorForwarder = fn;
};
export const setDiagnosticsActivePage = (id: string): void => {
  activePageSlug = sanitizeToken(id, 32)
    .toLowerCase()
    .replace(/^page[-_]/, "");
};
export const getDiagnosticsActivePage = (): string => activePageSlug;
export const setDiagnosticsActiveModal = (id: string | null): void => {
  activeModalId = id ? sanitizeToken(id, 40).toLowerCase() : null;
};
export const getDiagnosticsActiveModal = (): string | null => activeModalId;
export const getDiagnosticBreadcrumbs = (): readonly DiagnosticBreadcrumb[] => [...breadcrumbRing];
export const getDiagnosticEvents = (): readonly DiagnosticEvent[] => [...errorRing];
export const getLastApiCorrelation = (): ApiCorrelationSnapshot | null => lastApiCorrelation;

export function recordBreadcrumb(event: string): void {
  if (isStudioNow()) return;
  const cleaned = scrubDiagnosticText(event, 110);
  if (!cleaned) return;
  breadcrumbRing.push({ event: cleaned, atUtc: nowUtc() });
  if (breadcrumbRing.length > MAX_DIAG_BREADCRUMBS) breadcrumbRing.shift();
}

export function recordDiagnosticError(
  scope: string,
  code: string,
  status?: number,
  detail?: string
): void {
  if (isStudioNow()) {
    studioErrorForwarder?.(scope, detail ? `${code}: ${detail}` : code);
    return;
  }
  const cleanDetail = detail ? scrubDiagnosticText(detail, 120) : undefined;
  errorRing.push({
    scope: sanitizeToken(scope, 28),
    code: sanitizeToken(code, 48),
    ...(cleanDetail ? { detail: cleanDetail } : {}),
    ...(typeof status === "number" && Number.isFinite(status) ? { status } : {}),
    atUtc: nowUtc()
  });
  if (errorRing.length > MAX_DIAG_ERRORS) errorRing.shift();
}
export const recordDiagError = recordDiagnosticError;

export function recordApiCorrelation(input: {
  readonly path: string;
  readonly status: number;
  readonly cfRay?: string | null;
  readonly requestId?: string | null;
}): void {
  if (isStudioNow()) return;
  const cleanHdr = (v?: string | null): string | null =>
    v
      ? v
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 48) || null
      : null;
  lastApiCorrelation = {
    path: normalizeDiagnosticPath(input.path),
    status: input.status,
    cfRay: cleanHdr(input.cfRay),
    requestId: cleanHdr(input.requestId),
    atUtc: nowUtc()
  };
}

export function clearDiagnosticEvents(): void {
  errorRing.length = 0;
  breadcrumbRing.length = 0;
  lastApiCorrelation = null;
}

export function bindGlobalDiagnosticsHooks(): void {
  if (globalHooksBound || typeof window === "undefined") return;
  globalHooksBound = true;
  window.addEventListener("error", (ev: ErrorEvent) => {
    const msg =
      ev.error instanceof Error
        ? `${ev.error.name}: ${ev.error.message}`
        : ev.message || "WINDOW_ERROR";
    recordDiagnosticError("WINDOW", "RUNTIME_ERROR", undefined, msg);
  });
  window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
    const r = ev.reason;
    recordDiagnosticError(
      "PROMISE",
      r instanceof Error ? r.name : "UNHANDLED_REJECTION",
      undefined,
      r instanceof Error ? r.message : typeof r === "string" ? r : undefined
    );
  });
}
