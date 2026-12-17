import { z } from "zod";
import { invalidateGroupPolicyCache } from "./crew-groups";
import type { PortalOrgDto, PortalUserDto } from "./do-portal";
import {
  AdminCreateOrgSchema,
  AdminResetPortalUserSchema,
  AdminUpdateOrgSchema,
  PortalInviteUserSchema
} from "./do-portal-keys";
import {
  buildPortalInviteEmail,
  resolvePortalOriginBase,
  sendTransactionalEmail
} from "./email-sender";
import {
  errorJson,
  jsonResponse,
  type WorkerEnv
} from "./types";

async function relayDoFailure(
  doRes: Response,
  fallbackError: string,
  request: Request,
  appEnv?: string
): Promise<Response> {
  const err = (await doRes.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };
  return errorJson(
    err.error ?? fallbackError,
    err.code ?? "BAD_REQUEST",
    doRes.status,
    request,
    appEnv
  );
}

export async function handleAdminOrgSubroutes(params: {
  readonly path: string;
  readonly request: Request;
  readonly env: WorkerEnv;
  readonly stub: DurableObjectStub;
  readonly ownerEmail: string;
}): Promise<Response | null> {
  const { path, request, env, stub, ownerEmail } = params;
  if (path !== "/api/admin/orgs" && !path.startsWith("/api/admin/orgs/")) {
    return null;
  }

  if (path === "/api/admin/orgs" && request.method === "GET") {
    const r = await stub.fetch("https://internal/admin-orgs");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/orgs" && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminCreateOrgSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID ORGANIZATION PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch("https://internal/admin-orgs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...parsed.data, ownerEmail })
    });
    if (!r.ok) {
      return relayDoFailure(r, "CREATE ORGANIZATION FAILED", request, env.APP_ENV);
    }
    const data = (await r.json()) as {
      org: PortalOrgDto;
      users: readonly PortalUserDto[];
      initialInvite?: { user: PortalUserDto; inviteToken: string };
    };
    await invalidateGroupPolicyCache(env.APP_ENV);
    let inviteUrl: string | undefined;
    let emailDelivered = false;
    if (data.initialInvite) {
      const mail = await sendTransactionalEmail(
        env,
        buildPortalInviteEmail({
          to: data.initialInvite.user.email,
          orgName: data.org.name,
          role: data.initialInvite.user.role,
          inviteToken: data.initialInvite.inviteToken,
          appEnv: env.APP_ENV
        })
      );
      emailDelivered = mail.sent;
      inviteUrl = `${resolvePortalOriginBase(env.APP_ENV)}/#portal?invite=${encodeURIComponent(data.initialInvite.inviteToken)}`;
    }
    return jsonResponse(
      {
        ok: true,
        org: data.org,
        users: data.users,
        ...(data.initialInvite
          ? {
              invitedUser: data.initialInvite.user,
              inviteToken: data.initialInvite.inviteToken,
              inviteUrl,
              emailDelivered
            }
          : {})
      },
      200,
      request,
      env.APP_ENV
    );
  }

  const orgMatch =
    /^\/api\/admin\/orgs\/(ORG_[A-Za-z0-9]{6,16})(?:\/(invite|sso-break-glass)|\/users\/(USR_[A-Za-z0-9]{6,16})\/reset)?$/.exec(
      path
    );
  if (!orgMatch) {
    return errorJson("ADMIN ORG ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
  }

  const orgId = orgMatch[1]!.toUpperCase();
  const subInvite = orgMatch[2]?.toLowerCase();
  const resetUserId = orgMatch[3]?.toUpperCase();

  if (subInvite === "sso-break-glass" && request.method === "POST") {
    const raw = await request.json().catch(() => ({}));
    const parsed = z.object({}).strict().safeParse(raw ?? {});
    if (!parsed.success) {
      return errorJson("INVALID SSO BREAK-GLASS PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch(`https://internal/admin-orgs/${orgId}/sso-break-glass`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerEmail })
    });
    if (!r.ok) {
      return relayDoFailure(r, "SSO BREAK-GLASS OVERRIDE FAILED", request, env.APP_ENV);
    }
    return jsonResponse(await r.json(), 200, request, env.APP_ENV);
  }

  if (!subInvite && !resetUserId && request.method === "PUT") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminUpdateOrgSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID ORGANIZATION SETTINGS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch(`https://internal/admin-orgs/${orgId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...parsed.data, ownerEmail })
    });
    if (!r.ok) {
      return relayDoFailure(r, "UPDATE ORGANIZATION FAILED", request, env.APP_ENV);
    }
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(await r.json(), 200, request, env.APP_ENV);
  }

  if (!subInvite && !resetUserId && request.method === "DELETE") {
    const r = await stub.fetch(`https://internal/admin-orgs/${orgId}`, {
      method: "DELETE"
    });
    if (!r.ok) {
      return relayDoFailure(r, "PURGE ORGANIZATION FAILED", request, env.APP_ENV);
    }
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(await r.json(), 200, request, env.APP_ENV);
  }

  if (subInvite === "invite" && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = PortalInviteUserSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID INVITE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch(`https://internal/admin-orgs/${orgId}/invite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...parsed.data, ownerEmail })
    });
    if (!r.ok) {
      return relayDoFailure(r, "INVITE FAILED", request, env.APP_ENV);
    }
    const data = (await r.json()) as {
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

  if (resetUserId && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminResetPortalUserSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID BREAK-GLASS ACTION", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch(
      `https://internal/admin-orgs/${orgId}/users/${resetUserId}/reset`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: parsed.data.action, ownerEmail })
      }
    );
    if (!r.ok) {
      return relayDoFailure(r, "BREAK-GLASS USER ACTION FAILED", request, env.APP_ENV);
    }
    const data = (await r.json()) as {
      user: PortalUserDto;
      orgName: string;
      inviteToken?: string;
    };
    let inviteUrl: string | undefined;
    let emailDelivered = false;
    if (data.inviteToken) {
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
      emailDelivered = mail.sent;
      inviteUrl = `${resolvePortalOriginBase(env.APP_ENV)}/#portal?invite=${encodeURIComponent(data.inviteToken)}`;
    }
    return jsonResponse(
      {
        ok: true,
        user: data.user,
        ...(data.inviteToken ? { inviteToken: data.inviteToken, inviteUrl, emailDelivered } : {})
      },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
}
