import {
  getHomeStationIcao,
  hasCrewAccess,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export const MANUAL_SYNC_COOLDOWN_MS = 3_000;
const MIN_SPIN_FEEDBACK_MS = 500;
const MAX_1006_BEFORE_HTTP_PROBE = 2;

export const REVOKED_CREW_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  "CREW_TOKEN_INVALID",
  "CREW_TOKEN_REVOKED",
  "CREW_ACCESS_DENIED",
  "CREW_GROUP_SUSPENDED",
  "CREW_INVITE_NOT_SESSION"
]);

export interface ManualSyncCallbacks {
  readonly flushPatches: () => Promise<void>;
  readonly syncOpenAircraft: () => Promise<void>;
  readonly pollRoomStatuses: () => Promise<void>;
  readonly reconnectSockets: () => void;
  readonly onRevokedTeardown: () => void;
  readonly hasPendingIndicator: () => boolean;
}

export interface ManualSyncResult {
  readonly executed: boolean;
  readonly offline?: boolean;
  readonly reason?: "locked" | "cooldown" | "preview_host";
}

let hostnameOverrideForTests: string | null = null;
let consecutive1006Count = 0;
let haltedByProbe = false;
let captiveToastShown = false;
let probePromise: Promise<{
  readonly shouldScheduleRetry: boolean;
  readonly retryDelayMs: number;
}> | null = null;

let lastSyncTapMs = 0;
let syncSpinning = false;
let spinReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let callbacks: ManualSyncCallbacks | null = null;
const syncStateListeners = new Set<() => void>();

export function notifySyncUiStateChanged(): void {
  for (const fn of Array.from(syncStateListeners)) {
    try {
      fn();
    } catch {
      // Isolate listener errors
    }
  }
}

export function onSyncUiStateChange(listener: () => void): () => void {
  syncStateListeners.add(listener);
  return (): void => {
    syncStateListeners.delete(listener);
  };
}

export function registerManualSyncCallbacks(next: ManualSyncCallbacks): void {
  callbacks = next;
  notifySyncUiStateChanged();
}

export function setHostnameOverrideForTests(hostname: string | null): void {
  hostnameOverrideForTests = hostname;
  notifySyncUiStateChanged();
}

export function isPagesPreviewHostname(explicitHostname?: string): boolean {
  const raw =
    explicitHostname ??
    hostnameOverrideForTests ??
    (typeof window !== "undefined" ? window.location.hostname : "");
  const clean = raw.trim().toLowerCase();
  if (!clean) return false;
  const previewSuffix = "." + "pages" + "." + "dev";
  return clean === "pages.dev" || clean.endsWith(previewSuffix);
}

export function isReconnectHaltedByProbe(): boolean {
  return haltedByProbe;
}

export function getConsecutive1006Count(): number {
  return consecutive1006Count;
}

export function isSyncSpinning(): boolean {
  return syncSpinning;
}

export function isSyncCoolingDown(nowMs = Date.now()): boolean {
  return lastSyncTapMs > 0 && nowMs - lastSyncTapMs < MANUAL_SYNC_COOLDOWN_MS;
}

export function shouldShowRailSyncIndicatorDot(): boolean {
  if (!isProfileUnlocked() || !hasCrewAccess()) return false;
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (haltedByProbe || isPagesPreviewHostname()) return true;
  return Boolean(callbacks?.hasPendingIndicator());
}

export function recordWebSocketOpened(): void {
  if (consecutive1006Count !== 0 || haltedByProbe) {
    consecutive1006Count = 0;
    haltedByProbe = false;
    captiveToastShown = false;
    notifySyncUiStateChanged();
  }
}

export function resetReconnectGuardState(): void {
  consecutive1006Count = 0;
  haltedByProbe = false;
  captiveToastShown = false;
  notifySyncUiStateChanged();
}

export function resetManualSyncStateForTests(): void {
  if (spinReleaseTimer) {
    clearTimeout(spinReleaseTimer);
    spinReleaseTimer = null;
  }
  hostnameOverrideForTests = null;
  consecutive1006Count = 0;
  haltedByProbe = false;
  captiveToastShown = false;
  probePromise = null;
  lastSyncTapMs = 0;
  syncSpinning = false;
  notifySyncUiStateChanged();
}

async function runSingleHttpConnectivityProbe(): Promise<{
  readonly shouldScheduleRetry: boolean;
  readonly retryDelayMs: number;
}> {
  if (probePromise) return probePromise;

  probePromise = (async () => {
    const station = getHomeStationIcao() || "KDAL";
    try {
      await apiFetchJson(`/api/room/status?station=${encodeURIComponent(station)}`, {
        auth: "crew",
        timeoutMs: 6_000,
        diagnosticScope: "WS_1006_PROBE"
      });
      consecutive1006Count = 0;
      haltedByProbe = false;
      notifySyncUiStateChanged();
      return { shouldScheduleRetry: true, retryDelayMs: 8_000 };
    } catch (err: unknown) {
      if (
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403) &&
        REVOKED_CREW_ERROR_CODES.has(err.code)
      ) {
        haltedByProbe = true;
        callbacks?.onRevokedTeardown();
        await updateProfile({
          crewToken: "",
          crewGroupId: "",
          crewSharePayload: "",
          crewGraceExpiresAt: null
        });
        showToast(
          err.code === "CREW_GROUP_SUSPENDED"
            ? "CREW ACCESS SUSPENDED — SCAN ACTIVE CREW QR"
            : "CREW ACCESS ROTATED — SCAN UPDATED CREW QR",
          "error"
        );
        notifySyncUiStateChanged();
        return { shouldScheduleRetry: false, retryDelayMs: 0 };
      }

      haltedByProbe = true;
      if (
        err instanceof ApiError &&
        err.code === "CAPTIVE_PORTAL_HTML" &&
        !captiveToastShown
      ) {
        captiveToastShown = true;
        showToast("NETWORK SIGN-IN DETECTED — LOCAL DATA SAFE", "info");
      }
      notifySyncUiStateChanged();
      return { shouldScheduleRetry: false, retryDelayMs: 0 };
    } finally {
      probePromise = null;
    }
  })();

  return probePromise;
}

export async function evaluateWebSocketCloseRetry(
  closeCode: number,
  openedBeforeClose: boolean
): Promise<{ readonly shouldScheduleRetry: boolean; readonly retryDelayMs: number }> {
  if (!hasCrewAccess() || isPagesPreviewHostname()) {
    return { shouldScheduleRetry: false, retryDelayMs: 0 };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    notifySyncUiStateChanged();
    return { shouldScheduleRetry: false, retryDelayMs: 0 };
  }
  if (haltedByProbe || closeCode === 4429) {
    return { shouldScheduleRetry: false, retryDelayMs: 0 };
  }

  if (closeCode === 1006 && !openedBeforeClose) {
    consecutive1006Count += 1;
    if (consecutive1006Count >= MAX_1006_BEFORE_HTTP_PROBE) {
      return runSingleHttpConnectivityProbe();
    }
  }

  const delayMs = 3_500 + Math.min(consecutive1006Count, 3) * 1_500;
  return { shouldScheduleRetry: true, retryDelayMs: delayMs };
}

export async function triggerManualCrewSync(options: {
  readonly nowMs?: number;
  readonly instantSpinStop?: boolean;
} = {}): Promise<ManualSyncResult> {
  if (!isProfileUnlocked() || !hasCrewAccess()) {
    return { executed: false, reason: "locked" };
  }

  const now = options.nowMs ?? Date.now();
  if (isSyncCoolingDown(now)) {
    return { executed: false, reason: "cooldown" };
  }
  lastSyncTapMs = now;

  if (isPagesPreviewHostname()) {
    showToast("OPEN STAGING.DOWNLOCKHUD.APP OR DOWNLOCKHUD.APP FOR LIVE SYNC", "info");
    notifySyncUiStateChanged();
    return { executed: false, reason: "preview_host" };
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    showToast("OFFLINE — LOCAL DATA SAFE", "info");
    notifySyncUiStateChanged();
    return { executed: true, offline: true };
  }

  resetReconnectGuardState();
  syncSpinning = true;
  if (spinReleaseTimer) {
    clearTimeout(spinReleaseTimer);
    spinReleaseTimer = null;
  }
  notifySyncUiStateChanged();

  const startedAt = Date.now();
  try {
    if (callbacks) {
      await callbacks.flushPatches();
      await Promise.allSettled([
        callbacks.syncOpenAircraft(),
        callbacks.pollRoomStatuses()
      ]);
      if (hasCrewAccess()) {
        callbacks.reconnectSockets();
      }
    }
  } finally {
    const elapsed = Date.now() - startedAt;
    const remaining = options.instantSpinStop
      ? 0
      : Math.max(0, MIN_SPIN_FEEDBACK_MS - elapsed);
    if (remaining <= 0) {
      syncSpinning = false;
      notifySyncUiStateChanged();
    } else {
      spinReleaseTimer = setTimeout(() => {
        spinReleaseTimer = null;
        syncSpinning = false;
        notifySyncUiStateChanged();
      }, remaining);
    }
  }

  return { executed: true, offline: false };
}
