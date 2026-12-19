import { ApiError, registerAuthTokenProviders } from "@shared/lib/http";

export type PortalUserRole = "ORG_ADMIN" | "STATION_ADMIN" | "PACK_AUDITOR";
export type PortalPackReleasePolicy = "STRICT_QA_AUDIT" | "STREAMLINED";

export interface PortalSigningKeySummary {
  readonly keyId: string;
  readonly publicKeySpkiB64: string;
  readonly createdAt: number;
  readonly retiredAt?: number | null;
}

export interface PortalOrgSessionInfo {
  readonly orgId: string;
  readonly name: string;
  readonly status: "ACTIVE" | "SUSPENDED";
  readonly packReleasePolicy: PortalPackReleasePolicy;
  readonly billingHold: boolean;
  readonly spaceIds: readonly string[];
  readonly trust: {
    readonly orgId: string;
    readonly orgName: string;
    readonly packReleasePolicy: PortalPackReleasePolicy;
    readonly activeKey: PortalSigningKeySummary | null;
    readonly retiredKeys: readonly PortalSigningKeySummary[];
  };
}

export interface PortalUserSessionInfo {
  readonly userId: string;
  readonly orgId: string;
  readonly email: string;
  readonly role: PortalUserRole;
  readonly status: "INVITED" | "ACTIVE" | "DISABLED";
  readonly displayName: string;
  readonly employeeNumber: string;
  readonly authProvider: "password_totp" | "oidc_sso";
  readonly assignedSpaceIds: readonly string[];
  readonly sessionVersion: number;
}

export interface VolatilePortalSessionSnapshot {
  readonly portalToken: string;
  readonly expiresAt: number;
  readonly user: PortalUserSessionInfo;
  readonly org: PortalOrgSessionInfo;
}

let volatilePortalSession: VolatilePortalSessionSnapshot | null = null;
const sessionListeners = new Set<() => void>();

function notifyPortalSessionListeners(): void {
  for (const fn of [...sessionListeners]) {
    try {
      fn();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function onVolatilePortalSessionChange(fn: () => void): () => void {
  sessionListeners.add(fn);
  return (): void => {
    sessionListeners.delete(fn);
  };
}

export function getVolatilePortalSession(): VolatilePortalSessionSnapshot | null {
  if (!volatilePortalSession) return null;
  if (Date.now() >= volatilePortalSession.expiresAt) {
    volatilePortalSession = null;
    return null;
  }
  return volatilePortalSession;
}

export function getVolatilePortalToken(): string | null {
  return getVolatilePortalSession()?.portalToken ?? null;
}

export function setVolatilePortalSession(next: VolatilePortalSessionSnapshot): void {
  volatilePortalSession = next;
  notifyPortalSessionListeners();
}

export function clearVolatilePortalSession(): void {
  if (!volatilePortalSession) return;
  volatilePortalSession = null;
  notifyPortalSessionListeners();
}

export function formatVolatilePortalAuditorLabel(
  user: Pick<PortalUserSessionInfo, "displayName" | "employeeNumber" | "email">
): string {
  const disp = user.displayName.trim().toUpperCase();
  const emp = user.employeeNumber.trim().toUpperCase();
  if (disp && emp) {
    return `${disp} • EMP #${emp.replace(/^#+/, "")}`;
  }
  if (disp) return disp;
  if (emp)
    return `${user.email.split("@")[0]?.toUpperCase() ?? "AUDITOR"} • EMP #${emp.replace(/^#+/, "")}`;
  return user.email.toUpperCase();
}

export function handlePortalAuthFailure(err: unknown): boolean {
  if (
    err instanceof ApiError &&
    (err.status === 401 ||
      err.code === "PORTAL_TOKEN_REVOKED" ||
      err.code === "PORTAL_TOKEN_INVALID")
  ) {
    clearVolatilePortalSession();
    return true;
  }
  return false;
}

registerAuthTokenProviders({
  getPortalToken: getVolatilePortalToken
});
