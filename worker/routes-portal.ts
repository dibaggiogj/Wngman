import { checkEdgeRateLimit, importHmacSigningKey, signDownLockTokenWithKey } from "./auth";
import { AdminSendTemplateSchema, invalidateGroupPolicyCache } from "./crew-groups";
import type { PortalOrgDto, PortalSpaceSummaryDto, PortalUserDto } from "./do-portal";
import {
  PortalAuditSignSchema,
  PortalGovernanceUpdateSchema,
  PortalInviteUserSchema,
  PortalSpaceFreezeSchema,
  PortalSpaceRotateSchema,
  PortalUpdateUserSchema
} from "./do-portal-keys";
import {
  buildEmergencyZeroDayKillEmail,
  buildPortalInviteEmail,
  buildSpaceFreezeToggleEmail,
  resolvePortalOriginBase,
  sendTransactionalEmail
} from "./email-sender";
import { handlePortalAuthSubroutes, verifyPortalRequest } from "./routes-portal-auth";
import { handlePortalAdminSsoRoutes, handlePortalPublicSsoRoutes } from "./routes-portal-sso";
import { errorJson, getAdminDoStub, jsonResponse, normalizeAppEnv, type WorkerEnv } from "./types";

function hasForbiddenOwnerCapOrBillingField(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    "headcountLimit" in obj ||
    "deviceCap" in obj ||
    "billingHold" in obj ||
    "billing_hold" in obj ||
    "headcount_limit" in obj
  );
}

async function attachSpaceCrewToken(
  space: PortalSpaceSummaryDto,
  jwtSecret: string,
  appEnv?: string
): Promise<PortalSpaceSummaryDto & { readonly crewToken: string }> {
  const key = await importHmacSigningKey(jwtSecret);
  const crewToken = await signDownLockTokenWithKey(
    {
      role: "crew",
      typ: "crew_invite",
      env: normalizeAppEnv(appEnv),
      g: space.groupId,
      v: space.activeVersion,
      iat: Date.now()
    },
    key
  );
  return { ...space, crewToken };
}

async function forwardDoError(
  doRes: Response,
  fallbackError: string,
  fallbackCode: string,
  request: Request,
  appEnv?: string
): Promise<Response> {
  const body = (await doRes.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };
  return errorJson(
    body.error ?? fallbackError,
    body.code ?? fallbackCode,
    doRes.status,
    request,
    appEnv
  );
}

export async function handlePortalRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");

  const publicSsoRes = await handlePortalPublicSsoRoutes(path, request, url, env);
  if (publicSsoRes) return publicSsoRes;

  const authSubRes = await handlePortalAuthSubroutes(path, request, url, env);
  if (authSubRes) return authSubRes;

  const portalCheck = await verifyPortalRequest(request, url, env);
  if (!portalCheck.ok) {
    return errorJson(portalCheck.error, portalCheck.code, portalCheck.status, request, env.APP_ENV);
  }
  const { user, org } = portalCheck;
  const actorKey = `${org.orgId}:${user.userId}`;
  if (!checkEdgeRateLimit(`portal-api:${actorKey}`, 180, 60_000)) {
    return errorJson("PORTAL RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const stub = getAdminDoStub(env);
  const adminSsoRes = await handlePortalAdminSsoRoutes({
    path,
    request,
    env,
    stub,
    user
  });
  if (adminSsoRes) return adminSsoRes;

  const jwtSecret = (env.JWT_SECRET ?? "").trim();

  if (path === "/api/portal/bootstrap" && request.method === "GET") {
    const doRes = await stub.fetch("https://internal/portal/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "PORTAL BOOTSTRAP FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    const data = (await doRes.json()) as {
      org: PortalOrgDto;
      user: PortalUserDto;
      spaces: readonly PortalSpaceSummaryDto[];
      team: readonly PortalUserDto[];
      sso?: unknown;
    };
    let spacesWithTokens: Array<PortalSpaceSummaryDto & { readonly crewToken?: string }> = [];
    if (user.role !== "PACK_AUDITOR" && data.spaces.length > 0) {
      if (jwtSecret.length < 16) {
        return errorJson(
          "CREW JWT_SECRET NOT CONFIGURED",
          "AUTH_UNCONFIGURED",
          503,
          request,
          env.APP_ENV
        );
      }
      const key = await importHmacSigningKey(jwtSecret);
      const safeEnv = normalizeAppEnv(env.APP_ENV);
      const now = Date.now();
      spacesWithTokens = await Promise.all(
        data.spaces.map(async (s) => ({
          ...s,
          crewToken: await signDownLockTokenWithKey(
            {
              role: "crew",
              typ: "crew_invite",
              env: safeEnv,
              g: s.groupId,
              v: s.activeVersion,
              iat: now
            },
            key
          )
        }))
      );
    }
    return jsonResponse(
      {
        ok: true,
        org: data.org,
        user: data.user,
        spaces: spacesWithTokens,
        team: data.team,
        ...(data.sso ? { sso: data.sso } : {})
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/portal/audit-log" && request.method === "GET") {
    const formatCsv = url.searchParams.get("format")?.toLowerCase() === "csv";
    const doRes = await stub.fetch("https://internal/portal/audit-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, formatCsv })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "UNABLE TO LOAD AUDIT LOG", "FORBIDDEN", request, env.APP_ENV);
    }
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  if (path === "/api/portal/audit-sign" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-sign:${actorKey}`, 30, 60_000)) {
      return errorJson("AUDIT SIGN RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const raw = await request.json().catch(() => null);
    const parsed = PortalAuditSignSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID AUDIT SIGN PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const doRes = await stub.fetch("https://internal/portal/audit-sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "PACK AUDIT SIGNING FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  const spaceMatch =
    /^\/api\/portal\/spaces\/([A-Za-z0-9_-]{2,24})(?:\/(rotate|end-grace|freeze))?$/.exec(path);
  if (spaceMatch) {
    const spaceId = spaceMatch[1]!.toUpperCase();
    const action = spaceMatch[2];
    const raw =
      request.method === "POST" || request.method === "PUT"
        ? await request.json().catch(() => ({}))
        : null;

    if (hasForbiddenOwnerCapOrBillingField(raw)) {
      return errorJson(
        "NON-OWNER PORTAL ROLES CANNOT RAISE DEVICE CAPS OR CLEAR BILLING HOLDS",
        "OWNER_ONLY_CAP_OR_BILLING",
        403,
        request,
        env.APP_ENV
      );
    }
    if (!action) {
      return errorJson(
        "PORTAL SPACE DEVICE CAPS ARE OWNER-MANAGED",
        "OWNER_ONLY_CAP_OR_BILLING",
        403,
        request,
        env.APP_ENV
      );
    }
    if (jwtSecret.length < 16) {
      return errorJson(
        "CREW JWT_SECRET NOT CONFIGURED",
        "AUTH_UNCONFIGURED",
        503,
        request,
        env.APP_ENV
      );
    }

    if (action === "rotate" && request.method === "POST") {
      const parsed = PortalSpaceRotateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID ROTATION PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const doRes = await stub.fetch(`https://internal/portal/spaces/${spaceId}/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.userId, graceDays: parsed.data.graceDays })
      });
      if (!doRes.ok) {
        return forwardDoError(doRes, "SPACE ROTATION FAILED", "FORBIDDEN", request, env.APP_ENV);
      }
      const data = (await doRes.json()) as {
        space: PortalSpaceSummaryDto;
        orgName: string;
        orgAdminEmails: readonly string[];
      };
      await invalidateGroupPolicyCache(env.APP_ENV);
      let emailDelivered = false;
      if (parsed.data.graceDays === 0 && data.orgAdminEmails.length > 0) {
        const mail = await sendTransactionalEmail(
          env,
          buildEmergencyZeroDayKillEmail({
            to: data.orgAdminEmails,
            orgName: data.orgName,
            spaceLabel: data.space.label,
            spaceId,
            nextVersion: data.space.activeVersion,
            actorEmail: user.email,
            actorRole: user.role,
            timestampUtc: new Date().toISOString()
          })
        );
        emailDelivered = mail.sent;
      }
      return jsonResponse(
        {
          ok: true,
          space: await attachSpaceCrewToken(data.space, jwtSecret, env.APP_ENV),
          emailDelivered
        },
        200,
        request,
        env.APP_ENV
      );
    }

    if (action === "end-grace" && request.method === "POST") {
      const doRes = await stub.fetch(`https://internal/portal/spaces/${spaceId}/end-grace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.userId })
      });
      if (!doRes.ok) {
        return forwardDoError(doRes, "END GRACE FAILED", "FORBIDDEN", request, env.APP_ENV);
      }
      const data = (await doRes.json()) as {
        space: PortalSpaceSummaryDto;
        orgName: string;
        orgAdminEmails: readonly string[];
      };
      await invalidateGroupPolicyCache(env.APP_ENV);
      let emailDelivered = false;
      if (data.orgAdminEmails.length > 0) {
        const mail = await sendTransactionalEmail(
          env,
          buildEmergencyZeroDayKillEmail({
            to: data.orgAdminEmails,
            orgName: data.orgName,
            spaceLabel: data.space.label,
            spaceId,
            nextVersion: data.space.activeVersion,
            actorEmail: user.email,
            actorRole: user.role,
            timestampUtc: new Date().toISOString()
          })
        );
        emailDelivered = mail.sent;
      }
      return jsonResponse(
        {
          ok: true,
          space: await attachSpaceCrewToken(data.space, jwtSecret, env.APP_ENV),
          emailDelivered
        },
        200,
        request,
        env.APP_ENV
      );
    }

    if (action === "freeze" && request.method === "PUT") {
      const parsed = PortalSpaceFreezeSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID FREEZE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const doRes = await stub.fetch(`https://internal/portal/spaces/${spaceId}/freeze`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.userId, frozen: parsed.data.frozen })
      });
      if (!doRes.ok) {
        return forwardDoError(doRes, "FREEZE UPDATE FAILED", "FORBIDDEN", request, env.APP_ENV);
      }
      const data = (await doRes.json()) as {
        space: PortalSpaceSummaryDto;
        orgName: string;
        orgAdminEmails: readonly string[];
      };
      await invalidateGroupPolicyCache(env.APP_ENV);
      let emailDelivered = false;
      if (data.orgAdminEmails.length > 0) {
        const mail = await sendTransactionalEmail(
          env,
          buildSpaceFreezeToggleEmail({
            to: data.orgAdminEmails,
            orgName: data.orgName,
            spaceLabel: data.space.label,
            spaceId,
            frozen: parsed.data.frozen,
            actorEmail: user.email,
            actorRole: user.role,
            timestampUtc: new Date().toISOString()
          })
        );
        emailDelivered = mail.sent;
      }
      return jsonResponse(
        {
          ok: true,
          space: await attachSpaceCrewToken(data.space, jwtSecret, env.APP_ENV),
          emailDelivered
        },
        200,
        request,
        env.APP_ENV
      );
    }
  }

  if (path === "/api/portal/send-template" && request.method === "PUT") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminSendTemplateSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID SEND TEMPLATE", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const doRes = await stub.fetch("https://internal/portal/send-template", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "SAVE SEND TEMPLATE FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  if (path === "/api/portal/users/invite" && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = PortalInviteUserSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID TEAM INVITE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const doRes = await stub.fetch("https://internal/portal/users/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "TEAM INVITE FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    const data = (await doRes.json()) as {
      user: PortalUserDto;
      inviteToken: string;
      orgName: string;
    };
    const mail = await sendTransactionalEmail(
      env,
      buildPortalInviteEmail({
        to: data.user.email,
        orgName: data.orgName,
        role: data.user.role,
        inviteToken: data.inviteToken,
        appEnv: env.APP_ENV
      })
    );
    const inviteUrl = `${resolvePortalOriginBase(env.APP_ENV)}/#portal?invite=${encodeURIComponent(data.inviteToken)}`;
    return jsonResponse(
      {
        ok: true,
        user: data.user,
        inviteToken: data.inviteToken,
        inviteUrl,
        emailDelivered: mail.sent
      },
      200,
      request,
      env.APP_ENV
    );
  }

  const userMatch = /^\/api\/portal\/users\/(USR_[A-Za-z0-9]{6,16})$/.exec(path);
  if (userMatch && request.method === "PUT") {
    const targetUserId = userMatch[1]!.toUpperCase();
    const raw = await request.json().catch(() => null);
    const parsed = PortalUpdateUserSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID USER UPDATE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const doRes = await stub.fetch(`https://internal/portal/users/${targetUserId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "USER UPDATE FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  if (path === "/api/portal/governance" && request.method === "PUT") {
    const raw = await request.json().catch(() => null);
    if (hasForbiddenOwnerCapOrBillingField(raw)) {
      return errorJson(
        "NON-OWNER PORTAL ROLES CANNOT RAISE DEVICE CAPS OR CLEAR BILLING HOLDS",
        "OWNER_ONLY_CAP_OR_BILLING",
        403,
        request,
        env.APP_ENV
      );
    }
    const parsed = PortalGovernanceUpdateSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson(
        "INVALID GOVERNANCE POLICY PAYLOAD",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const doRes = await stub.fetch("https://internal/portal/governance", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    if (!doRes.ok) {
      return forwardDoError(doRes, "GOVERNANCE UPDATE FAILED", "FORBIDDEN", request, env.APP_ENV);
    }
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  if (path === "/api/portal/keys/rotate" && request.method === "POST") {
    const doRes = await stub.fetch("https://internal/portal/keys/rotate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId })
    });
    if (!doRes.ok) {
      return forwardDoError(
        doRes,
        "SIGNING KEY ROTATION FAILED",
        "FORBIDDEN",
        request,
        env.APP_ENV
      );
    }
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(await doRes.json(), 200, request, env.APP_ENV);
  }

  return errorJson("PORTAL ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
