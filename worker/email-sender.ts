import type { PortalRole, WorkerEnv } from "./types";

export const POSTMARK_API_URL = "https://api.postmarkapp.com/email";
export const PORTAL_FROM_ADDRESS = "DownLock HUD <alerts@mail.downlockhud.app>";
const POSTMARK_TIMEOUT_MS = 5_000;

export interface TransactionalEmailMessage {
  readonly to: string | readonly string[];
  readonly subject: string;
  readonly textBody: string;
  readonly tag?: string;
}

export interface TransactionalEmailResult {
  readonly ok: boolean;
  readonly sent: boolean;
  readonly deliveredCount: number;
  readonly skippedReason?: "TOKEN_UNCONFIGURED" | "NO_RECIPIENTS";
  readonly errorCode?: string;
}

function normalizeRecipients(raw: string | readonly string[]): string[] {
  const list = typeof raw === "string" ? [raw] : raw;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const clean = item.trim().toLowerCase();
    if (clean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export async function sendTransactionalEmail(
  env: WorkerEnv,
  msg: TransactionalEmailMessage
): Promise<TransactionalEmailResult> {
  const recipients = normalizeRecipients(msg.to);
  if (recipients.length === 0) {
    return {
      ok: true,
      sent: false,
      deliveredCount: 0,
      skippedReason: "NO_RECIPIENTS"
    };
  }

  const serverToken = (env.POSTMARK_SERVER_TOKEN ?? "").trim();
  if (!serverToken) {
    return {
      ok: true,
      sent: false,
      deliveredCount: 0,
      skippedReason: "TOKEN_UNCONFIGURED"
    };
  }

  let deliveredCount = 0;
  let lastErrorCode: string | undefined;

  for (const recipient of recipients) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), POSTMARK_TIMEOUT_MS);
    try {
      const response = await fetch(POSTMARK_API_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Postmark-Server-Token": serverToken
        },
        body: JSON.stringify({
          From: PORTAL_FROM_ADDRESS,
          To: recipient,
          Subject: msg.subject.trim().slice(0, 200),
          TextBody: msg.textBody.slice(0, 12_000),
          MessageStream: "outbound",
          ...(msg.tag ? { Tag: msg.tag.slice(0, 64) } : {})
        }),
        signal: controller.signal
      });
      const ct = (response.headers.get("content-type") ?? "").toLowerCase();
      if (response.ok && ct.includes("application/json")) {
        deliveredCount += 1;
      } else {
        lastErrorCode = `POSTMARK_HTTP_${response.status}`;
      }
    } catch {
      lastErrorCode = "POSTMARK_NETWORK_ERROR";
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: deliveredCount === recipients.length,
    sent: deliveredCount > 0,
    deliveredCount,
    ...(lastErrorCode ? { errorCode: lastErrorCode } : {})
  };
}

export function resolvePortalOriginBase(appEnv?: string): string {
  const clean = (appEnv ?? "production").trim().toLowerCase();
  return clean === "staging"
    ? "https://staging.downlockhud.app"
    : "https://downlockhud.app";
}

export function buildPortalInviteEmail(params: {
  readonly to: string;
  readonly orgName: string;
  readonly role: PortalRole;
  readonly inviteToken: string;
  readonly appEnv?: string;
}): TransactionalEmailMessage {
  const origin = resolvePortalOriginBase(params.appEnv);
  const inviteUrl = `${origin}/#portal?invite=${encodeURIComponent(params.inviteToken)}`;
  return {
    to: params.to,
    tag: "portal-invite",
    subject: `DOWNLOCK HUD PORTAL INVITE — ${params.orgName.toUpperCase()} (${params.role})`,
    textBody: [
      `YOU HAVE BEEN INVITED TO THE DOWNLOCK HUD AIRLINE ADMIN PORTAL.`,
      "",
      `ORGANIZATION: ${params.orgName.toUpperCase()}`,
      `ASSIGNED ROLE: ${params.role}`,
      "",
      `1. OPEN THIS SINGLE-USE ENROLLMENT LINK (EXPIRES IN 72 HOURS):`,
      `   ${inviteUrl}`,
      `2. CREATE YOUR PORTAL PASSWORD (MINIMUM 12 CHARACTERS).`,
      `3. ENROLL YOUR 6-DIGIT TOTP AUTHENTICATOR APP TO ACTIVATE ACCESS.`,
      "",
      `IF YOU DID NOT EXPECT THIS INVITATION, IGNORE THIS MESSAGE.`
    ].join("\n")
  };
}

export function buildEmergencyZeroDayKillEmail(params: {
  readonly to: readonly string[];
  readonly orgName: string;
  readonly spaceLabel: string;
  readonly spaceId: string;
  readonly nextVersion: number;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly timestampUtc: string;
}): TransactionalEmailMessage {
  return {
    to: params.to,
    tag: "portal-0day-kill",
    subject: `DOWNLOCK HUD SECURITY ALERT — EMERGENCY 0-DAY QR KILL (${params.spaceLabel.toUpperCase()})`,
    textBody: [
      `AN EMERGENCY 0-DAY CREW QR KILL WAS EXECUTED IN YOUR ORGANIZATION.`,
      "",
      `ORGANIZATION: ${params.orgName.toUpperCase()}`,
      `CREW SPACE: ${params.spaceLabel.toUpperCase()} (${params.spaceId})`,
      `NEW ACTIVE REVISION: REV #${params.nextVersion} (0-DAY GRACE — PRIOR DEVICES EJECTED)`,
      `EXECUTED BY: ${params.actorEmail} (${params.actorRole})`,
      `TIMESTAMP (UTC): ${params.timestampUtc}`,
      "",
      `PRINT OR DISTRIBUTE THE UPDATED REV #${params.nextVersion} QR FROM /#PORTAL.`
    ].join("\n")
  };
}

export function buildSpaceFreezeToggleEmail(params: {
  readonly to: readonly string[];
  readonly orgName: string;
  readonly spaceLabel: string;
  readonly spaceId: string;
  readonly frozen: boolean;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly timestampUtc: string;
}): TransactionalEmailMessage {
  const stateWord = params.frozen ? "ENABLED (NEW SCANS BLOCKED)" : "CLEARED (NEW SCANS ALLOWED)";
  return {
    to: params.to,
    tag: "portal-freeze-toggle",
    subject: `DOWNLOCK HUD SECURITY ALERT — BLOCK NEW SCANS ${params.frozen ? "ENABLED" : "CLEARED"} (${params.spaceLabel.toUpperCase()})`,
    textBody: [
      `CREW SPACE NEW-SCAN FREEZE POLICY WAS UPDATED IN YOUR ORGANIZATION.`,
      "",
      `ORGANIZATION: ${params.orgName.toUpperCase()}`,
      `CREW SPACE: ${params.spaceLabel.toUpperCase()} (${params.spaceId})`,
      `BLOCK NEW SCANS: ${stateWord}`,
      `EXECUTED BY: ${params.actorEmail} (${params.actorRole})`,
      `TIMESTAMP (UTC): ${params.timestampUtc}`
    ].join("\n")
  };
}
