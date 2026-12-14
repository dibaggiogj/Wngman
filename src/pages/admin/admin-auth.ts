import { emitAppEvent } from "@shared/lib/events";
import {
  ApiError,
  apiFetchJson,
  registerAuthTokenProviders
} from "@shared/lib/http";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { showToast } from "@shared/ui/toast-modal";

const ADMIN_TOKEN_KEY = "downlock_admin_token_v1";
const ADMIN_EMAIL_KEY = "downlock_admin_email_v1";

function readSessionValue(key: string): string {
  if (typeof sessionStorage === "undefined") return "";
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeSessionValue(key: string, val: string): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (val) sessionStorage.setItem(key, val);
    else sessionStorage.removeItem(key);
  } catch {
    // Ignore storage restriction errors
  }
}

registerAuthTokenProviders({
  getAdminToken: () => {
    const tok = readSessionValue(ADMIN_TOKEN_KEY);
    return tok ? tok : null;
  }
});

export function isAdminSessionUnlocked(): boolean {
  return readSessionValue(ADMIN_TOKEN_KEY).length > 0;
}

export function getAdminSessionEmail(): string {
  return readSessionValue(ADMIN_EMAIL_KEY);
}

export function clearAdminSession(): void {
  writeSessionValue(ADMIN_TOKEN_KEY, "");
  writeSessionValue(ADMIN_EMAIL_KEY, "");
  emitAppEvent("admin_session_changed", { unlocked: false });
}

export async function logoutAdminSession(): Promise<void> {
  const tok = readSessionValue(ADMIN_TOKEN_KEY);
  if (tok) {
    await apiFetchJson("/api/admin/logout", {
      method: "POST",
      auth: "admin",
      diagnosticScope: "ADMIN_LOGOUT"
    }).catch(() => {});
  }
  clearAdminSession();
}

export function handleAdminAuthFailure(err: unknown): boolean {
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
    clearAdminSession();
    showToast("ADMIN SESSION EXPIRED — UNLOCK AGAIN", "error");
    return true;
  }
  return false;
}

export function storeUnlockedAdminSession(
  adminToken: string,
  email: string
): void {
  writeSessionValue(ADMIN_TOKEN_KEY, adminToken);
  writeSessionValue(ADMIN_EMAIL_KEY, email);
  emitAppEvent("admin_session_changed", { unlocked: true });
}

export function openOwnerUnlockModal(onUnlocked?: () => void): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    showToast("CONNECT TO INTERNET TO UNLOCK OWNER ADMIN", "info");
    return;
  }
  void loadLazyChunk("ADMIN_UNLOCK_MODAL", () =>
    import("@pages/admin/desktop-admin-panels")
  )
    .then((mod) => {
      mod.openOwnerUnlockModalImpl(onUnlocked);
    })
    .catch(() => {
      showToast("CONNECT TO INTERNET TO UNLOCK OWNER ADMIN", "info");
    });
}
