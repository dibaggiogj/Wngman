import {
  getStudioState,
  type StudioTabId,
  type StudioVolatileStateSnapshot
} from "@pages/studio/studio-state";
import {
  APP_BUILD_ID,
  MAX_DIAG_ERRORS,
  registerStudioErrorForwarder,
  resolveAppEnv,
  scrubDiagnosticText
} from "@shared/lib/diagnostics";
import { detectBrowserFamily, detectDevicePlatform } from "@shared/lib/format";

export interface StudioDiagnosticErrorEntry {
  readonly scope: string;
  readonly message: string;
  readonly atUtc: string;
}

const STUDIO_TAB_LABELS: Readonly<Record<StudioTabId, string>> = {
  company_profile: "COMPANY PROFILE",
  fleet: "FLEET",
  documents: "DOCUMENTS",
  tasks: "PAIN-POINT TASKS",
  loto: "LOTO CONFIG",
  phone_links: "PHONE & LINKS",
  weather_alerts: "WEATHER ALERTS",
  package: "PACKAGE"
};

const FILE_PATH_OR_NAME_RE =
  /(?:[A-Za-z]:\\|\/)?[^\s"'`<>|:*?]+\.(?:zip|pdf|png|jpe?g|webp|json|csv|txt)\b/gi;

const studioErrorRing: StudioDiagnosticErrorEntry[] = [];

export function scrubStudioErrorText(raw: string, maxLen = 140): string {
  const withoutFiles = raw.replace(FILE_PATH_OR_NAME_RE, "[FILE_REDACTED]");
  return scrubDiagnosticText(withoutFiles, maxLen) || "STUDIO_ERROR";
}

export function recordStudioDiagnosticError(
  scope: string,
  errOrMsg: unknown
): void {
  const rawMsg =
    errOrMsg instanceof Error
      ? errOrMsg.message
      : typeof errOrMsg === "string"
        ? errOrMsg
        : "STUDIO_ERR";
  const cleanScope =
    scope
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "_")
      .slice(0, 24) || "STUDIO";
  studioErrorRing.push({
    scope: cleanScope,
    message: scrubStudioErrorText(rawMsg, 140),
    atUtc: new Date().toISOString().slice(11, 19) + "Z"
  });
  if (studioErrorRing.length > MAX_DIAG_ERRORS) {
    studioErrorRing.splice(0, studioErrorRing.length - MAX_DIAG_ERRORS);
  }
}

export function getStudioDiagnosticErrors(): readonly StudioDiagnosticErrorEntry[] {
  return [...studioErrorRing];
}

export function clearStudioDiagnosticErrors(): void {
  studioErrorRing.length = 0;
}

export function bindStudioErrorForwarder(): () => void {
  registerStudioErrorForwarder((scope, message) => {
    recordStudioDiagnosticError(scope, message);
  });
  return (): void => {
    registerStudioErrorForwarder(null);
  };
}

function resolveCoarseStudioPlatform(): string {
  const plat = detectDevicePlatform();
  const browser = detectBrowserFamily();
  if (plat.isIpad) return "iPadOS Browser";
  if (plat.isIos) return "iOS Browser";
  if (plat.isAndroid) {
    return browser === "samsung" ? "Samsung Internet" : "Android Browser";
  }
  if (browser === "safari") return "Desktop Safari";
  if (browser === "firefox") return "Desktop Firefox";
  if (browser === "chrome" || browser === "edge" || browser === "brave") {
    return "Desktop Chrome/Edge";
  }
  return "Desktop Browser";
}

function resolveStudioViewport(): string {
  if (typeof window === "undefined") return "0x0 landscape @1x";
  const w = Math.max(0, Math.round(window.innerWidth || 0));
  const h = Math.max(0, Math.round(window.innerHeight || 0));
  const orient = h >= w ? "portrait" : "landscape";
  const dpr = Number(window.devicePixelRatio) || 1;
  return `${w}x${h} ${orient} @${Number.isInteger(dpr) ? dpr : dpr.toFixed(2)}x`;
}

export function buildStudioDiagnosticsReport(
  stateOverride?: StudioVolatileStateSnapshot
): string {
  const state = stateOverride ?? getStudioState();
  const activeTabLabel =
    state.activeRole === "audit"
      ? "AUDIT"
      : state.activeRole === "publish"
        ? "PUBLISH"
        : state.pack
          ? STUDIO_TAB_LABELS[state.activeTab]
          : "LANDING";

  const pack = state.pack;
  const auditSnap =
    state.audit.proposedSlot?.snapshot ?? state.audit.baseSlot?.snapshot ?? null;

  const fleets = pack
    ? pack.companyProfile.companyFleets.length
    : auditSnap
      ? auditSnap.companyFleets.length
      : 0;
  const tails = pack
    ? pack.fleetRoster.length
    : auditSnap
      ? auditSnap.rosterMap.size
      : 0;
  const docs = pack
    ? pack.documents.length
    : auditSnap
      ? auditSnap.docsMap.size
      : 0;
  const tasks = pack
    ? pack.tasks.length
    : auditSnap
      ? auditSnap.tasksMap.size
      : 0;
  const phone = pack
    ? pack.phoneBook.length
    : auditSnap
      ? auditSnap.phonesMap.size
      : 0;
  const links = pack
    ? pack.links.length
    : auditSnap
      ? auditSnap.linksMap.size
      : 0;
  const hasPackOrAudit = Boolean(pack || auditSnap);
  const schemaVersion = hasPackOrAudit ? "1" : "none";
  const etopsEnabled = pack
    ? pack.etopsConfig.mode === "by_tail"
    : auditSnap
      ? auditSnap.etopsMode === "by_tail"
      : false;

  const errors = getStudioDiagnosticErrors();
  const errsStr =
    errors.length === 0
      ? "NONE"
      : errors.map((e) => `${e.atUtc} ${e.scope}: ${e.message}`).join(" ; ");

  return [
    "DOWNLOCK STUDIO DIAGNOSTICS (VOLATILE RAM — ZERO STORAGE)",
    `BUILD: ${APP_BUILD_ID} | ENV: ${resolveAppEnv().toUpperCase()}`,
    `PLATFORM: ${resolveCoarseStudioPlatform()} | VIEWPORT: ${resolveStudioViewport()} | THEME: ${state.theme.toUpperCase()}`,
    `ACTIVE_VIEW: ${activeTabLabel} | DIRTY: ${state.isDirty ? "YES" : "NO"}`,
    `PACK_COUNTS: FLEETS=${fleets} | TAILS=${tails} | DOCS=${docs} | TASKS=${tasks} | PHONE=${phone} | LINKS=${links} | SCHEMA_VERSION=${schemaVersion} | ETOPS_ENABLED=${etopsEnabled ? "YES" : "NO"}`,
    `RECENT_STUDIO_ERRORS (${errors.length}): ${errsStr}`
  ].join("\n");
}

export async function copyStudioDiagnosticsToClipboard(): Promise<{
  readonly ok: boolean;
  readonly report: string;
}> {
  const report = buildStudioDiagnosticsReport();
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(report);
      return { ok: true, report };
    } catch {
      recordStudioDiagnosticError("CLIPBOARD", "WRITE_DENIED");
    }
  }
  return { ok: false, report };
}
