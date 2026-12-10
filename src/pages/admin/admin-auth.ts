import { emitAppEvent } from "@shared/lib/events";
import {
  ApiError,
  apiFetchJson,
  registerAuthTokenProviders
} from "@shared/lib/http";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

interface AdminLoginResponse {
  readonly ok: boolean;
  readonly adminToken: string;
  readonly email: string;
}

const ADMIN_TOKEN_KEY = "wngman_admin_token_v2";
const ADMIN_EMAIL_KEY = "wngman_admin_email_v2";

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

export function openOwnerUnlockModal(onUnlocked?: () => void): void {
  openCustomModal({
    title: "OWNER ADMIN UNLOCK (3FA)",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const form = document.createElement("form");
      form.style.display = "flex";
      form.style.flexDirection = "column";
      form.style.gap = "10px";

      const emailGroup = document.createElement("div");
      emailGroup.className = "field-group";
      const emailLbl = document.createElement("label");
      emailLbl.textContent = "OWNER EMAIL";
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.required = true;
      emailInput.autocomplete = "username";
      emailInput.placeholder = "OWNER EMAIL...";
      emailGroup.append(emailLbl, emailInput);

      const passGroup = document.createElement("div");
      passGroup.className = "field-group";
      const passLbl = document.createElement("label");
      passLbl.textContent = "ADMIN PASSWORD (LASTPASS)";
      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.required = true;
      passInput.autocomplete = "current-password";
      passInput.placeholder = "PASSWORD...";
      passGroup.append(passLbl, passInput);

      const totpGroup = document.createElement("div");
      totpGroup.className = "field-group";
      const totpLbl = document.createElement("label");
      totpLbl.textContent = "GOOGLE AUTHENTICATOR (6-DIGIT CODE)";
      const totpInput = document.createElement("input");
      totpInput.type = "text";
      totpInput.inputMode = "numeric";
      totpInput.pattern = "[0-9]*";
      totpInput.maxLength = 6;
      totpInput.required = true;
      totpInput.autocomplete = "one-time-code";
      totpInput.placeholder = "000000";
      totpGroup.append(totpLbl, totpInput);

      const errBox = document.createElement("div");
      errBox.className = "admin-error hidden";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "btn-primary";
      submitBtn.textContent = "VERIFY & UNLOCK";

      actions.append(cancelBtn, submitBtn);
      form.append(emailGroup, passGroup, totpGroup, errBox, actions);
      bodyEl.appendChild(form);

      form.addEventListener("submit", (ev: SubmitEvent) => {
        ev.preventDefault();
        const email = emailInput.value.trim().toLowerCase();
        const password = passInput.value;
        const totpCode = totpInput.value.trim().replace(/\s+/g, "");

        if (!email || !password || !/^\d{6}$/.test(totpCode)) {
          errBox.textContent = "ENTER EMAIL, PASSWORD, AND 6-DIGIT TOTP CODE";
          errBox.classList.remove("hidden");
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "VERIFYING...";
        errBox.classList.add("hidden");

        void (async () => {
          try {
            const res = await apiFetchJson<AdminLoginResponse>(
              "/api/admin/login",
              {
                method: "POST",
                auth: "public",
                body: { email, password, totpCode },
                diagnosticScope: "ADMIN_AUTH"
              }
            );
            if (!res.ok || !res.adminToken) {
              throw new Error("ADMIN VERIFICATION REJECTED");
            }
            writeSessionValue(ADMIN_TOKEN_KEY, res.adminToken);
            writeSessionValue(ADMIN_EMAIL_KEY, res.email || email);
            emitAppEvent("admin_session_changed", { unlocked: true });
            handle.close();
            showToast("OWNER ADMIN UNLOCKED", "success");
            onUnlocked?.();
          } catch (err: unknown) {
            submitBtn.disabled = false;
            submitBtn.textContent = "VERIFY & UNLOCK";
            errBox.textContent =
              err instanceof Error ? err.message : "INVALID CREDENTIALS OR TOTP";
            errBox.classList.remove("hidden");
          }
        })();
      });
    }
  });
}
