import {
  getAllDirtyDurableOutboxPatches,
  getAllPendingDurableCloseouts
} from "@entities/aircraft/outbox-merge";
import { getOpenAircraftTabs } from "@entities/aircraft/store";
import { getAllDocuments } from "@entities/docs/store";
import {
  getCompanyEtopsPrefs,
  getCompanyFleetRoster
} from "@entities/profile/company-pack-prefs";
import { isLikelyPrivateModeQuota } from "@entities/profile/storage-health";
import { getProfile } from "@entities/profile/store";
import { getAllTaskTemplates } from "@entities/tasks/store";
import { APP_NAME } from "@shared/config/constants";
import {
  APP_BUILD_ID,
  getCommsDiagnosticsProvider,
  getDiagnosticBreadcrumbs,
  getDiagnosticEvents,
  getDiagnosticsActiveModal,
  getDiagnosticsActivePage,
  getLastApiCorrelation,
  getStorageDiagnosticsProvider,
  recordDiagnosticError,
  resolveAppEnv,
  type ApiCorrelationSnapshot,
  type DiagnosticBreadcrumb,
  type DiagnosticEvent
} from "@shared/lib/diagnostics";
import { detectBrowserFamily, detectDevicePlatform } from "@shared/lib/format";
import { isOpfsBacked } from "@shared/storage/opfs";

export interface TechnicalDiagnosticsSnapshot {
  readonly build: string;
  readonly env: "prod" | "staging";
  readonly swState: "active" | "waiting" | "none";
  readonly swCacheVersion: string;
  readonly platform: string;
  readonly displayMode: "STANDALONE" | "BROWSER_TAB";
  readonly viewport: string;
  readonly uiScale: number;
  readonly theme: "dark" | "light" | "stealth";
  readonly online: boolean;
  readonly storageBackend: "opfs" | "idb_fallback";
  readonly storagePersisted: boolean | null;
  readonly quotaPct: number | null;
  readonly usedMb: string;
  readonly privateMode: boolean;
  readonly lastBackupDaysAgo: number | null;
  readonly activePage: string;
  readonly activeModal: string | null;
  readonly openTailsCount: number;
  readonly libraryDocsCount: number;
  readonly tasksCount: number;
  readonly pendingOutboxCount: number;
  readonly commsState: "locked" | "offline" | "live";
  readonly voiceMode: "idle" | "ptt" | "hotmic" | "pocket-lock";
  readonly companyPackInstalled: boolean;
  readonly companyPackSchemaVersion: number | null;
  readonly etopsEnabled: boolean;
  readonly breadcrumbs: readonly DiagnosticBreadcrumb[];
  readonly errors: readonly DiagnosticEvent[];
  readonly apiCorrelation: ApiCorrelationSnapshot | null;
}

export function resolveCoarsePlatformClass(): {
  readonly label: string;
  readonly isStandalone: boolean;
} {
  const plat = detectDevicePlatform();
  const browser = detectBrowserFamily();
  if (plat.isIpad) {
    return {
      label: plat.isStandalone ? "iPadOS Standalone PWA" : "iPadOS Safari",
      isStandalone: plat.isStandalone
    };
  }
  if (plat.isIos) {
    return {
      label: plat.isStandalone ? "iOS Standalone PWA" : "iOS Safari",
      isStandalone: plat.isStandalone
    };
  }
  if (plat.isAndroid) {
    const label =
      browser === "samsung"
        ? "Samsung Internet"
        : browser === "firefox"
          ? "Android Firefox"
          : "Android Chrome";
    return {
      label: plat.isStandalone ? `${label} (PWA)` : label,
      isStandalone: plat.isStandalone
    };
  }
  const desktopLabel =
    browser === "safari"
      ? "Desktop Safari"
      : browser === "firefox"
        ? "Desktop Firefox"
        : browser === "chrome" || browser === "edge" || browser === "brave"
          ? "Desktop Chrome/Edge"
          : "Desktop Browser";
  return {
    label: plat.isStandalone ? `${desktopLabel} (PWA)` : desktopLabel,
    isStandalone: plat.isStandalone
  };
}

export function resolveViewportSummary(): string {
  if (typeof window === "undefined") return "0x0 landscape @1x";
  const w = Math.max(0, Math.round(window.innerWidth || 0));
  const h = Math.max(0, Math.round(window.innerHeight || 0));
  const orient = h >= w ? "portrait" : "landscape";
  const rawDpr = Number(window.devicePixelRatio) || 1;
  const dpr = Number.isInteger(rawDpr) ? String(rawDpr) : rawDpr.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return `${w}x${h} ${orient} @${dpr}x`;
}

async function querySwDiagnostics(): Promise<{
  readonly swState: "active" | "waiting" | "none";
  readonly swCacheVersion: string;
}> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { swState: "none", swCacheVersion: "none" };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return { swState: "none", swCacheVersion: "none" };
    const swState: "active" | "waiting" | "none" = reg.waiting
      ? "waiting"
      : reg.active || navigator.serviceWorker.controller
        ? "active"
        : "none";
    const target = reg.active ?? navigator.serviceWorker.controller;
    if (!target || typeof MessageChannel === "undefined") {
      return { swState, swCacheVersion: "unknown" };
    }
    const swCacheVersion = await new Promise<string>((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve("timeout"), 500);
      ch.port1.onmessage = (ev: MessageEvent) => {
        clearTimeout(timer);
        const raw = (ev.data as { buildHash?: unknown } | null)?.buildHash;
        resolve(
          typeof raw === "string" && /^[a-z0-9_-]{3,24}$/i.test(raw)
            ? raw.toLowerCase()
            : "unknown"
        );
      };
      try {
        target.postMessage({ type: "GET_SW_META" }, [ch.port2]);
      } catch {
        clearTimeout(timer);
        resolve("err");
      }
    });
    return { swState, swCacheVersion };
  } catch {
    return { swState: "none", swCacheVersion: "none" };
  }
}

async function queryDirectStorageFallback(): Promise<{
  readonly quotaPct: number | null;
  readonly usedMb: string;
  readonly privateMode: boolean;
  readonly persisted: boolean | null;
}> {
  let quotaPct: number | null = null;
  let usedMb = "UNAVAILABLE";
  let privateMode = false;
  let persisted: boolean | null = null;
  if (typeof navigator !== "undefined" && navigator.storage) {
    if (typeof navigator.storage.estimate === "function") {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.usage === "number" && est.usage >= 0) {
          usedMb = (est.usage / (1024 * 1024)).toFixed(1);
        }
        if (typeof est.quota === "number" && est.quota > 0) {
          privateMode = isLikelyPrivateModeQuota(est.quota);
          if (typeof est.usage === "number" && est.usage >= 0) {
            quotaPct = Number(
              Math.min(100, Math.max(0, (est.usage / est.quota) * 100)).toFixed(1)
            );
          }
        }
      } catch {
        usedMb = "ERR";
      }
    }
    if (typeof navigator.storage.persisted === "function") {
      try {
        persisted = await navigator.storage.persisted();
      } catch {
        persisted = null;
      }
    }
  }
  return { quotaPct, usedMb, privateMode, persisted };
}

export async function assembleTechnicalDiagnostics(): Promise<TechnicalDiagnosticsSnapshot> {
  const coarsePlat = resolveCoarsePlatformClass();
  const [swInfo, directStorage, opfsBacked] = await Promise.all([
    querySwDiagnostics(),
    queryDirectStorageFallback(),
    isOpfsBacked().catch(() => false)
  ]);

  const storageProvider = getStorageDiagnosticsProvider();
  let storageSnap = null;
  if (storageProvider) {
    try {
      storageSnap = await storageProvider();
    } catch {
      storageSnap = null;
    }
  }

  const parsedDays =
    storageSnap?.lastBackupDaysNum !== undefined
      ? storageSnap.lastBackupDaysNum
      : storageSnap && /^\d+$/.test(storageSnap.lastBackupDaysAgo)
        ? Number(storageSnap.lastBackupDaysAgo)
        : null;

  const prof = getProfile();
  const themeAttr =
    typeof document !== "undefined"
      ? document.documentElement.dataset.theme
      : undefined;
  const theme: "dark" | "light" | "stealth" =
    themeAttr === "light" || themeAttr === "stealth" || themeAttr === "dark"
      ? themeAttr
      : prof.theme;

  const commsSnap = getCommsDiagnosticsProvider()?.() ?? {
    commsState: "locked" as const,
    voiceMode: "idle" as const
  };

  const companyPrefs = getCompanyEtopsPrefs();
  const companyPackInstalled = Boolean(
    companyPrefs.activePackId || getCompanyFleetRoster().length > 0
  );

  return {
    build: APP_BUILD_ID,
    env: resolveAppEnv(),
    swState: swInfo.swState,
    swCacheVersion: swInfo.swCacheVersion,
    platform: coarsePlat.label,
    displayMode:
      storageSnap?.displayMode ??
      (coarsePlat.isStandalone ? "STANDALONE" : "BROWSER_TAB"),
    viewport: resolveViewportSummary(),
    uiScale: prof.uiScale,
    theme,
    online: typeof navigator !== "undefined" ? Boolean(navigator.onLine) : true,
    storageBackend: opfsBacked ? "opfs" : "idb_fallback",
    storagePersisted: storageSnap
      ? storageSnap.storagePersisted
      : directStorage.persisted,
    quotaPct:
      storageSnap?.quotaPct !== undefined
        ? storageSnap.quotaPct
        : directStorage.quotaPct,
    usedMb: storageSnap?.usedMb ?? directStorage.usedMb,
    privateMode: storageSnap?.privateMode ?? directStorage.privateMode,
    lastBackupDaysAgo: parsedDays,
    activePage: getDiagnosticsActivePage(),
    activeModal: getDiagnosticsActiveModal(),
    openTailsCount: getOpenAircraftTabs().length,
    libraryDocsCount: getAllDocuments().length,
    tasksCount: getAllTaskTemplates().length,
    pendingOutboxCount:
      getAllDirtyDurableOutboxPatches().length +
      getAllPendingDurableCloseouts().length,
    commsState: commsSnap.commsState,
    voiceMode: commsSnap.voiceMode,
    companyPackInstalled,
    companyPackSchemaVersion: companyPackInstalled ? 1 : null,
    etopsEnabled:
      companyPrefs.etopsMode === "by_tail" ||
      companyPrefs.etopsControl === "show",
    breadcrumbs: getDiagnosticBreadcrumbs(),
    errors: getDiagnosticEvents(),
    apiCorrelation: getLastApiCorrelation()
  };
}

export function formatDiagnosticsReportText(
  snap: TechnicalDiagnosticsSnapshot
): string {
  const persistedStr =
    snap.storagePersisted === null
      ? "UNKNOWN"
      : snap.storagePersisted
        ? "YES"
        : "NO";
  const quotaStr = snap.quotaPct !== null ? `${snap.quotaPct}%` : "UNKNOWN";
  const backupStr =
    snap.lastBackupDaysAgo !== null ? String(snap.lastBackupDaysAgo) : "NEVER";
  const corrStr = snap.apiCorrelation
    ? `${snap.apiCorrelation.path} (${snap.apiCorrelation.status}) CF_RAY=${snap.apiCorrelation.cfRay ?? "none"} REQ_ID=${snap.apiCorrelation.requestId ?? "none"} @${snap.apiCorrelation.atUtc}`
    : "NONE";
  const crumbsStr =
    snap.breadcrumbs.length === 0
      ? "NONE"
      : snap.breadcrumbs.map((b) => `${b.atUtc} ${b.event}`).join(" ; ");
  const errsStr =
    snap.errors.length === 0
      ? "NONE"
      : snap.errors
          .map((e) => {
            const st = e.status ? `(${e.status})` : "";
            const dt = e.detail ? ` [${e.detail}]` : "";
            return `${e.atUtc} ${e.scope}:${e.code}${st}${dt}`;
          })
          .join(" ; ");

  return [
    `${APP_NAME.toUpperCase()} DIAGNOSTICS`,
    `BUILD: ${snap.build} | ENV: ${snap.env.toUpperCase()}`,
    `PLATFORM: ${snap.platform} | DISPLAY_MODE: ${snap.displayMode}`,
    `VIEWPORT: ${snap.viewport} | UI_SCALE: ${snap.uiScale}% | THEME: ${snap.theme.toUpperCase()} | ONLINE: ${snap.online ? "YES" : "NO"}`,
    `SW_STATE: ${snap.swState} | SW_CACHE: ${snap.swCacheVersion}`,
    `STORAGE_BACKEND: ${snap.storageBackend} | STORAGE_PERSISTED: ${persistedStr} | QUOTA_PCT: ${quotaStr} | USED_MB: ${snap.usedMb} | PRIVATE_MODE: ${snap.privateMode ? "YES" : "NO"} | LAST_BACKUP_DAYS_AGO: ${backupStr}`,
    `COUNTS: PAGE=${snap.activePage} | MODAL=${snap.activeModal ?? "none"} | TAILS=${snap.openTailsCount} | DOCS=${snap.libraryDocsCount} | TASKS=${snap.tasksCount} | OUTBOX=${snap.pendingOutboxCount} | COMMS=${snap.commsState} | VOICE=${snap.voiceMode} | PACK=${snap.companyPackInstalled ? `v${snap.companyPackSchemaVersion ?? 1}` : "none"} | ETOPS=${snap.etopsEnabled ? "YES" : "NO"}`,
    `API_CORRELATION: ${corrStr}`,
    `BREADCRUMBS (${snap.breadcrumbs.length}): ${crumbsStr}`,
    `RECENT_ERRORS (${snap.errors.length}): ${errsStr}`
  ].join("\n");
}

export async function buildDiagnosticsReport(): Promise<string> {
  const snap = await assembleTechnicalDiagnostics();
  return formatDiagnosticsReportText(snap);
}

export async function copyDiagnosticsToClipboard(
  precomputed?: TechnicalDiagnosticsSnapshot
): Promise<{
  readonly ok: boolean;
  readonly report: string;
  readonly snapshot: TechnicalDiagnosticsSnapshot;
}> {
  const snapshot = precomputed ?? (await assembleTechnicalDiagnostics());
  const report = formatDiagnosticsReportText(snapshot);
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(report);
      return { ok: true, report, snapshot };
    } catch {
      recordDiagnosticError("CLIPBOARD", "WRITE_DENIED");
    }
  }
  return { ok: false, report, snapshot };
}
