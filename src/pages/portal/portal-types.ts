import type {
  PortalOrgSessionInfo,
  PortalPackReleasePolicy,
  PortalSigningKeySummary,
  PortalUserRole,
  PortalUserSessionInfo
} from "@shared/lib/portal-session";

export type {
  PortalOrgSessionInfo,
  PortalPackReleasePolicy,
  PortalSigningKeySummary,
  PortalUserRole,
  PortalUserSessionInfo
};

export type PortalThemeMode = "dark" | "light" | "stealth";
export type PortalTabId = "spaces" | "team" | "governance" | "sso" | "audit";

export interface PortalSsoPendingDomainDto {
  readonly domain: string;
  readonly txtHost: string;
  readonly txtValue: string;
  readonly createdAt: number;
}

export interface PortalSsoConfigDto {
  readonly orgId: string;
  readonly enabled: boolean;
  readonly enforceSso: boolean;
  readonly verifiedDomains: readonly string[];
  readonly pendingDomains: readonly PortalSsoPendingDomainDto[];
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly hasClientSecret: boolean;
  readonly secretExpiresAt: number;
  readonly roleGroupMap: Readonly<Record<string, PortalUserRole>>;
  readonly lastTestedAt: number;
  readonly updatedAt: number;
}

export interface PortalSendTemplateDto {
  readonly subject: string;
  readonly body: string;
  readonly updatedAt: number;
}

export interface PortalSpaceDto {
  readonly groupId: string;
  readonly label: string;
  readonly notes: string;
  readonly activeVersion: number;
  readonly graceVersion: number | null;
  readonly graceExpiresAt: number | null;
  readonly graceDays: number;
  readonly rotatedAt: number;
  readonly backupCode: string;
  readonly headcountLimit: number;
  readonly activeDevices30d: number;
  readonly status: "ACTIVE" | "SUSPENDED" | "ARCHIVED";
  readonly freezeNewScans: boolean;
  readonly rotationsLast24h: number;
  readonly crewToken?: string;
}

export interface PortalOrgBootstrapDto extends PortalOrgSessionInfo {
  readonly sendTemplate: PortalSendTemplateDto;
}

export interface PortalBootstrapResponse {
  readonly ok: boolean;
  readonly org: PortalOrgBootstrapDto;
  readonly user: PortalUserSessionInfo;
  readonly spaces: readonly PortalSpaceDto[];
  readonly team: readonly PortalUserSessionInfo[];
  readonly sso?: PortalSsoConfigDto;
}

export interface PortalAuditEventDto {
  readonly eventId: string;
  readonly orgId: string;
  readonly actorId: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetId: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

let portalTheme: PortalThemeMode = "dark";
let prePortalDomTheme: string | null = null;

function normalizePortalTheme(raw: string | null | undefined): PortalThemeMode {
  if (raw === "light") return "light";
  if (raw === "stealth") return "stealth";
  return "dark";
}

function applyVolatilePortalDomTheme(theme: PortalThemeMode): void {
  if (typeof document === "undefined") return;
  const scheme = theme === "light" ? "only light" : "only dark";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = scheme;
  document.body?.setAttribute("data-theme", theme);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
  const metaEl = document.querySelector('meta[name="theme-color"]');
  if (metaEl) {
    metaEl.setAttribute(
      "content",
      theme === "light" ? "#eef2f7" : theme === "stealth" ? "#000000" : "#0b111a"
    );
  }
}

export function enterPortalVolatileTheme(): PortalThemeMode {
  if (typeof document !== "undefined" && prePortalDomTheme === null) {
    prePortalDomTheme = document.documentElement.getAttribute("data-theme") || "dark";
  }
  portalTheme = normalizePortalTheme(prePortalDomTheme);
  applyVolatilePortalDomTheme(portalTheme);
  return portalTheme;
}

export function setPortalVolatileTheme(next: PortalThemeMode): PortalThemeMode {
  portalTheme = normalizePortalTheme(next);
  applyVolatilePortalDomTheme(portalTheme);
  return portalTheme;
}

export function getPortalVolatileTheme(): PortalThemeMode {
  return portalTheme;
}

export function reassertPortalVolatileTheme(): void {
  applyVolatilePortalDomTheme(portalTheme);
}

export function exitPortalVolatileTheme(): void {
  if (prePortalDomTheme !== null) {
    applyVolatilePortalDomTheme(normalizePortalTheme(prePortalDomTheme));
    prePortalDomTheme = null;
  }
}

export function portalEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (id) el.id = id;
  return el;
}

export function portalBtn(
  label: string,
  className: string,
  onClick: () => void,
  id?: string
): HTMLButtonElement {
  const b = portalEl("button", className, label, id);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function portalInput(
  id: string,
  maxLength: number,
  placeholder: string,
  type: "text" | "email" | "password" = "text"
): HTMLInputElement {
  const inp = portalEl("input", undefined, undefined, id);
  inp.type = type;
  inp.maxLength = maxLength;
  inp.placeholder = placeholder;
  inp.autocomplete = "off";
  inp.spellcheck = false;
  return inp;
}

export function portalField(label: string, control: HTMLElement): HTMLElement {
  const wrap = portalEl("div", "field-group");
  const lbl = portalEl("label", undefined, label);
  if (control.id) lbl.htmlFor = control.id;
  wrap.append(lbl, control);
  return wrap;
}

export function formatPortalUtcCompact(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "NEVER";
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + "Z";
}

export function extractPortalHashQueryParam(rawHash: string, key: string): string {
  const trimmed = rawHash.trim();
  const qIdx = trimmed.indexOf("?");
  if (qIdx < 0 || !/^#\/?portal(?:\?|$)/i.test(trimmed)) return "";
  try {
    return (new URLSearchParams(trimmed.slice(qIdx + 1)).get(key) ?? "").trim();
  } catch {
    return "";
  }
}

export function extractPortalInviteTokenFromHash(rawHash: string): string {
  return extractPortalHashQueryParam(rawHash, "invite");
}
