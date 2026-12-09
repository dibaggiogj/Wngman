import { APP_BUILD_DATE, APP_NAME, APP_VERSION, LIMITS } from "@shared/config/constants";
import { detectDevicePlatform } from "@shared/lib/format";

export interface DiagnosticEvent {
  readonly scope: string;
  readonly code: string;
  readonly status?: number;
  readonly atUtc: string;
}

export interface StorageDiagnosticsSnapshot {
  readonly storagePersisted: boolean | null;
  readonly displayMode: "STANDALONE" | "BROWSER_TAB";
  readonly usedMb: string;
  readonly lastBackupDaysAgo: string;
}

interface SwDiagnosticMeta {
  readonly state: string;
  readonly buildHash: string;
  readonly precacheCount: number;
}

const ringBuffer: DiagnosticEvent[] = [];
let activePageSlug = "page-home";
let storageDiagProvider:
  | (() => Promise<StorageDiagnosticsSnapshot> | StorageDiagnosticsSnapshot)
  | null = null;

export function registerStorageDiagnosticsProvider(
  provider:
    | (() => Promise<StorageDiagnosticsSnapshot> | StorageDiagnosticsSnapshot)
    | null
): void {
  storageDiagProvider = provider;
}

function sanitizeToken(raw: string, maxLen = 40): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_:-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, maxLen) || "UNKNOWN";
}

export function setDiagnosticsActivePage(pageId: string): void {
  activePageSlug = sanitizeToken(pageId, 32).toLowerCase();
}

export function getDiagnosticsActivePage(): string {
  return activePageSlug;
}

export function recordDiagnosticError(
  scope: string,
  code: string,
  status?: number
): void {
  const entry: DiagnosticEvent = {
    scope: sanitizeToken(scope, 28),
    code: sanitizeToken(code, 44),
    ...(typeof status === "number" && Number.isFinite(status) ? { status } : {}),
    atUtc: new Date().toISOString().slice(11, 19) + "Z"
  };

  ringBuffer.push(entry);
  if (ringBuffer.length > LIMITS.DIAGNOSTICS_RING_MAX) {
    ringBuffer.splice(0, ringBuffer.length - LIMITS.DIAGNOSTICS_RING_MAX);
  }
}

export function clearDiagnosticEvents(): void {
  ringBuffer.length = 0;
}

export function getDiagnosticEvents(): readonly DiagnosticEvent[] {
  return [...ringBuffer];
}

async function queryServiceWorkerMeta(): Promise<SwDiagnosticMeta> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { state: "UNSUPPORTED", buildHash: "NONE", precacheCount: 0 };
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) {
      return { state: "UNREGISTERED", buildHash: "NONE", precacheCount: 0 };
    }

    const state = reg.waiting
      ? "UPDATE_READY"
      : reg.active
        ? navigator.serviceWorker.controller
          ? "ACTIVE_CONTROLLING"
          : "ACTIVE_UNCONTROLLED"
        : reg.installing
          ? "INSTALLING"
          : "REGISTERED";

    const workerTarget = reg.active ?? navigator.serviceWorker.controller;
    if (!workerTarget || typeof MessageChannel === "undefined") {
      return { state, buildHash: "UNKNOWN", precacheCount: 0 };
    }

    return await new Promise<SwDiagnosticMeta>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        resolve({ state, buildHash: "TIMEOUT", precacheCount: 0 });
      }, 600);

      channel.port1.onmessage = (ev: MessageEvent) => {
        clearTimeout(timer);
        const data = ev.data as { buildHash?: unknown; precacheCount?: unknown } | null;
        const hash =
          typeof data?.buildHash === "string"
            ? sanitizeToken(data.buildHash, 16).toLowerCase()
            : "UNKNOWN";
        const count =
          typeof data?.precacheCount === "number" ? data.precacheCount : 0;
        resolve({ state, buildHash: hash, precacheCount: count });
      };

      try {
        workerTarget.postMessage({ type: "GET_SW_META" }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        resolve({ state, buildHash: "ERR", precacheCount: 0 });
      }
    });
  } catch {
    return { state: "QUERY_ERR", buildHash: "NONE", precacheCount: 0 };
  }
}

async function queryStorageEstimateSummary(): Promise<{
  readonly quotaPct: string;
  readonly usedMb: string;
}> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== "function"
  ) {
    return { quotaPct: "UNAVAILABLE", usedMb: "UNAVAILABLE" };
  }

  try {
    const est = await navigator.storage.estimate();
    const usedMb =
      typeof est.usage === "number" && est.usage >= 0
        ? (est.usage / (1024 * 1024)).toFixed(1)
        : "UNKNOWN";
    if (typeof est.usage === "number" && typeof est.quota === "number" && est.quota > 0) {
      const pct = Math.min(100, Math.max(0, (est.usage / est.quota) * 100));
      return { quotaPct: `${pct.toFixed(1)}%`, usedMb };
    }
    return { quotaPct: "UNKNOWN", usedMb };
  } catch {
    return { quotaPct: "ERR", usedMb: "ERR" };
  }
}

async function resolveStorageDiagnostics(
  isStandalone: boolean,
  fallbackUsedMb: string
): Promise<StorageDiagnosticsSnapshot> {
  const defaultDisplay: "STANDALONE" | "BROWSER_TAB" = isStandalone
    ? "STANDALONE"
    : "BROWSER_TAB";
  if (storageDiagProvider) {
    try {
      return await storageDiagProvider();
    } catch {
      // Fall back to direct browser storage query below
    }
  }
  let persisted: boolean | null = null;
  if (
    typeof navigator !== "undefined" &&
    navigator.storage &&
    typeof navigator.storage.persisted === "function"
  ) {
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      persisted = null;
    }
  }
  return {
    storagePersisted: persisted,
    displayMode: defaultDisplay,
    usedMb: fallbackUsedMb,
    lastBackupDaysAgo: "NEVER"
  };
}

export async function buildDiagnosticsReport(): Promise<string> {
  const platform = detectDevicePlatform();
  const [swMeta, estSummary] = await Promise.all([
    queryServiceWorkerMeta(),
    queryStorageEstimateSummary()
  ]);
  const storageDiag = await resolveStorageDiagnostics(
    platform.isStandalone,
    estSummary.usedMb
  );

  const opfsSupported =
    typeof navigator !== "undefined" &&
    Boolean(navigator.storage && "getDirectory" in navigator.storage);
  const onlineFlag =
    typeof navigator !== "undefined" ? (navigator.onLine ? "ONLINE" : "OFFLINE") : "UNKNOWN";
  const persistedLabel =
    storageDiag.storagePersisted === null
      ? "UNKNOWN"
      : storageDiag.storagePersisted
        ? "YES"
        : "NO";

  const recentCodes =
    ringBuffer.length === 0
      ? ["NONE"]
      : ringBuffer.map((e) =>
          e.status ? `${e.atUtc} ${e.scope}:${e.code}(${e.status})` : `${e.atUtc} ${e.scope}:${e.code}`
        );

  return [
    `${APP_NAME.toUpperCase()} DIAGNOSTICS`,
    `VERSION: ${APP_VERSION} (${APP_BUILD_DATE})`,
    `ACTIVE_PAGE: ${activePageSlug.toUpperCase()}`,
    `PLATFORM: ${platform.os.toUpperCase()} | STANDALONE: ${platform.isStandalone ? "YES" : "NO"}`,
    `DISPLAY_MODE: ${storageDiag.displayMode} | STORAGE_PERSISTED: ${persistedLabel}`,
    `NETWORK_FLAG: ${onlineFlag}`,
    `SW_STATE: ${swMeta.state} | SW_HASH: ${swMeta.buildHash} | PRECACHE: ${swMeta.precacheCount}`,
    `STORAGE_QUOTA_USED: ${estSummary.quotaPct} | USED_MB: ${storageDiag.usedMb} | LAST_BACKUP_DAYS_AGO: ${storageDiag.lastBackupDaysAgo} | OPFS_API: ${opfsSupported ? "YES" : "FALLBACK_IDB"}`,
    `RECENT_CODES (${ringBuffer.length}): ${recentCodes.join(" ; ")}`
  ].join("\n");
}

export async function copyDiagnosticsToClipboard(): Promise<{
  readonly ok: boolean;
  readonly report: string;
}> {
  const report = await buildDiagnosticsReport();
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(report);
      return { ok: true, report };
    } catch {
      recordDiagnosticError("CLIPBOARD", "WRITE_DENIED");
    }
  }
  return { ok: false, report };
}
