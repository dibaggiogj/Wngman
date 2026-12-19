import { AdminSendTemplateSchema, type CrewGroupsRepo } from "./crew-groups";
import { appendOrgAuditEvent } from "./do-portal-keys";
import {
  formatOrgSsoConfigDto,
  handleAdminDoPortalSsoSubroute,
  isOrgSsoEnforcedForEmail,
  isOrgSsoEnforcedForInviteToken
} from "./do-portal-sso";
import type { PortalOrgDto, PortalRepo, PortalUserDto } from "./do-portal";
import { resolveSsoEncryptionKey } from "./portal-crypto";
import {
  jsonResponse,
  type OrgStatus,
  type PackReleasePolicy,
  type PortalRole,
  type WorkerEnv
} from "./types";

function resolveAuthenticatedActor(
  portalRepo: PortalRepo,
  userIdRaw: unknown
):
  | { readonly ok: true; readonly user: PortalUserDto; readonly org: PortalOrgDto }
  | { readonly ok: false; readonly response: Response } {
  const userId = typeof userIdRaw === "string" ? userIdRaw.trim() : "";
  const row = userId ? portalRepo.getUserById(userId) : undefined;
  if (!row || row.status !== "ACTIVE") {
    return {
      ok: false,
      response: jsonResponse(
        { error: "PORTAL USER DISABLED OR NOT FOUND", code: "PORTAL_SESSION_REVOKED" },
        403
      )
    };
  }
  const orgRow = portalRepo.getOrgRow(row.org_id);
  if (!orgRow || orgRow.status !== "ACTIVE") {
    return {
      ok: false,
      response: jsonResponse({ error: "ORGANIZATION SUSPENDED", code: "ORG_SUSPENDED" }, 403)
    };
  }
  return {
    ok: true,
    user: portalRepo.formatUserDto(row),
    org: portalRepo.formatOrgDto(orgRow)
  };
}

function assertNoBillingHold(org: PortalOrgDto): Response | null {
  if (!org.billingHold) return null;
  return jsonResponse(
    {
      error: "ORGANIZATION ACCOUNT IS ON BILLING HOLD — CONTACT OWNER SUPPORT",
      code: "ORG_BILLING_HOLD"
    },
    403
  );
}

function canActorManageSpace(
  portalRepo: PortalRepo,
  user: PortalUserDto,
  spaceId: string
): boolean {
  const sp = portalRepo.getOrgSpaceRow(spaceId);
  if (!sp || sp.org_id !== user.orgId) return false;
  if (user.role === "ORG_ADMIN") return true;
  if (user.role === "STATION_ADMIN") {
    return user.assignedSpaceIds.includes(spaceId);
  }
  return false;
}

export async function handleAdminDoPortalSubroute(params: {
  readonly path: string;
  readonly request: Request;
  readonly env: WorkerEnv;
  readonly portalRepo: PortalRepo;
  readonly groupsRepo: CrewGroupsRepo;
}): Promise<Response | null> {
  const { path, request, env, portalRepo, groupsRepo } = params;
  if (!path.startsWith("/portal/") && !path.startsWith("/admin-orgs")) {
    return null;
  }

  if (path.startsWith("/portal/sso-public/") || path.endsWith("/sso-break-glass")) {
    const pubOrBreakSso = await handleAdminDoPortalSsoSubroute({
      path,
      request,
      env,
      portalRepo
    });
    if (pubOrBreakSso) return pubOrBreakSso;
  }

  // 1. Owner /admin-orgs* internal subroutes
  if (path === "/admin-orgs" && request.method === "GET") {
    return jsonResponse({
      orgs: portalRepo.listAllOrgs(),
      groups: groupsRepo.listAdminGroups()
    });
  }

  if (path === "/admin-orgs" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) {
      return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    }
    const body = (await request.json().catch(() => ({}))) as {
      name: string;
      packReleasePolicy?: PackReleasePolicy;
      spaceIds?: string[];
      initialAdminEmail?: string;
      initialAdminDisplayName?: string;
      initialAdminEmployeeNumber?: string;
      ownerEmail?: string;
    };
    const created = await portalRepo.createOrg({
      name: body.name,
      ...(body.packReleasePolicy ? { packReleasePolicy: body.packReleasePolicy } : {}),
      ...(body.spaceIds ? { spaceIds: body.spaceIds } : {}),
      aesKey: keyRes.key,
      groupsRepo,
      actorEmail: body.ownerEmail ?? "OWNER"
    });
    if (!created.ok) {
      return jsonResponse({ error: created.error, code: created.code }, created.status);
    }
    let initialInvite: { user: PortalUserDto; inviteToken: string } | null = null;
    if (body.initialAdminEmail?.trim()) {
      const inv = await portalRepo.createInvite({
        orgId: created.org.orgId,
        email: body.initialAdminEmail,
        role: "ORG_ADMIN",
        ...(body.initialAdminDisplayName ? { displayName: body.initialAdminDisplayName } : {}),
        ...(body.initialAdminEmployeeNumber
          ? { employeeNumber: body.initialAdminEmployeeNumber }
          : {}),
        aesKey: keyRes.key,
        actorId: "OWNER",
        actorEmail: body.ownerEmail ?? "OWNER",
        actorRole: "OWNER"
      });
      if (!inv.ok) {
        return jsonResponse({ error: inv.error, code: inv.code }, inv.status);
      }
      initialInvite = { user: inv.user, inviteToken: inv.inviteToken };
    }
    return jsonResponse({
      ok: true,
      org: created.org,
      users: portalRepo.listOrgUsers(created.org.orgId),
      ...(initialInvite ? { initialInvite } : {})
    });
  }

  const adminOrgMatch =
    /^\/admin-orgs\/(ORG_[A-Z0-9]{6,16})(?:\/(invite)|\/users\/(USR_[A-Z0-9]{6,16})\/reset)?$/.exec(
      path
    );
  if (adminOrgMatch) {
    const orgId = adminOrgMatch[1]!;
    const subInvite = adminOrgMatch[2];
    const resetUserId = adminOrgMatch[3];

    if (!subInvite && !resetUserId && request.method === "PUT") {
      const body = (await request.json().catch(() => ({}))) as {
        name?: string;
        status?: OrgStatus;
        billingHold?: boolean;
        packReleasePolicy?: PackReleasePolicy;
        spaceIds?: string[];
        ownerEmail?: string;
      };
      const updated = portalRepo.updateOrgByOwner({
        orgId,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.billingHold !== undefined ? { billingHold: body.billingHold } : {}),
        ...(body.packReleasePolicy !== undefined
          ? { packReleasePolicy: body.packReleasePolicy }
          : {}),
        ...(body.spaceIds !== undefined ? { spaceIds: body.spaceIds } : {}),
        groupsRepo,
        ownerEmail: body.ownerEmail ?? "OWNER"
      });
      if (!updated.ok) {
        return jsonResponse({ error: updated.error, code: updated.code }, updated.status);
      }
      return jsonResponse({ ok: true, org: updated.org, users: portalRepo.listOrgUsers(orgId) });
    }

    if (!subInvite && !resetUserId && request.method === "DELETE") {
      const ok = portalRepo.purgeOrgOffboard(orgId);
      if (!ok) {
        return jsonResponse({ error: "ORGANIZATION NOT FOUND", code: "ORG_NOT_FOUND" }, 404);
      }
      return jsonResponse({ ok: true, purgedOrgId: orgId });
    }

    if (subInvite === "invite" && request.method === "POST") {
      const keyRes = await resolveSsoEncryptionKey(env);
      if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
      const body = (await request.json().catch(() => ({}))) as {
        email: string;
        role?: PortalRole;
        displayName?: string;
        employeeNumber?: string;
        assignedSpaceIds?: string[];
        ownerEmail?: string;
      };
      const inv = await portalRepo.createInvite({
        orgId,
        email: body.email,
        role: body.role ?? "ORG_ADMIN",
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.employeeNumber ? { employeeNumber: body.employeeNumber } : {}),
        ...(body.assignedSpaceIds ? { assignedSpaceIds: body.assignedSpaceIds } : {}),
        aesKey: keyRes.key,
        actorId: "OWNER",
        actorEmail: body.ownerEmail ?? "OWNER",
        actorRole: "OWNER"
      });
      if (!inv.ok) return jsonResponse({ error: inv.error, code: inv.code }, inv.status);
      const orgRow = portalRepo.getOrgRow(orgId)!;
      return jsonResponse({
        ok: true,
        user: inv.user,
        inviteToken: inv.inviteToken,
        orgName: orgRow.name
      });
    }

    if (resetUserId && request.method === "POST") {
      const keyRes = await resolveSsoEncryptionKey(env);
      if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
      const body = (await request.json().catch(() => ({}))) as {
        action: "DISABLE" | "ENABLE" | "RESET_TOTP";
        ownerEmail?: string;
      };
      const reset = await portalRepo.breakGlassResetUserByOwner({
        orgId,
        userId: resetUserId,
        action: body.action,
        aesKey: keyRes.key,
        ownerEmail: body.ownerEmail ?? "OWNER"
      });
      if (!reset.ok) return jsonResponse({ error: reset.error, code: reset.code }, reset.status);
      const orgRow = portalRepo.getOrgRow(orgId)!;
      return jsonResponse({
        ok: true,
        user: reset.user,
        orgName: orgRow.name,
        ...(reset.inviteToken ? { inviteToken: reset.inviteToken } : {})
      });
    }
  }

  // 2. Public Portal Auth / Invite internal subroutes
  if (path === "/portal/login" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const body = (await request.json().catch(() => ({}))) as {
      email: string;
      password: string;
      totpCode: string;
    };
    if (isOrgSsoEnforcedForEmail(portalRepo.sql, String(body.email ?? ""))) {
      return jsonResponse(
        {
          ok: false,
          error: "ORGANIZATION ENFORCES COMPANY SSO — SIGN IN WITH COMPANY SSO",
          code: "SSO_ENFORCED"
        },
        403
      );
    }
    const auth = await portalRepo.authenticateUser({
      email: body.email,
      password: body.password,
      totpCode: body.totpCode,
      aesKey: keyRes.key
    });
    return jsonResponse(auth, auth.ok ? 200 : auth.status);
  }

  if (path === "/portal/invite/inspect" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const body = (await request.json().catch(() => ({}))) as { inviteToken: string };
    const res = await portalRepo.inspectInvite(body.inviteToken, keyRes.key);
    return jsonResponse(res, res.ok ? 200 : res.status);
  }

  if (path === "/portal/invite/accept" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const body = (await request.json().catch(() => ({}))) as {
      inviteToken: string;
      password: string;
      totpCode: string;
      displayName?: string;
      employeeNumber?: string;
    };
    if (await isOrgSsoEnforcedForInviteToken(portalRepo.sql, String(body.inviteToken ?? ""))) {
      return jsonResponse(
        {
          ok: false,
          error: "ORGANIZATION ENFORCES COMPANY SSO — SIGN IN DIRECTLY WITH COMPANY SSO",
          code: "SSO_ENFORCED"
        },
        403
      );
    }
    const res = await portalRepo.acceptInvite({
      inviteToken: body.inviteToken,
      password: body.password,
      totpCode: body.totpCode,
      ...(body.displayName ? { displayName: body.displayName } : {}),
      ...(body.employeeNumber ? { employeeNumber: body.employeeNumber } : {}),
      aesKey: keyRes.key
    });
    return jsonResponse(res, res.ok ? 200 : res.status);
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (path === "/portal/logout" && request.method === "POST") {
    portalRepo.bumpUserSessionVersion(String(body.userId ?? ""));
    return jsonResponse({ ok: true });
  }

  const actorCheck = resolveAuthenticatedActor(portalRepo, body.userId);
  if (!actorCheck.ok) return actorCheck.response;
  const { user, org } = actorCheck;

  if (path.startsWith("/portal/sso/")) {
    const ssoRes = await handleAdminDoPortalSsoSubroute({
      path,
      request: new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: JSON.stringify(body)
      }),
      env,
      portalRepo,
      actorUser: user,
      actorOrg: org
    });
    if (ssoRes) return ssoRes;
  }

  if (path === "/portal/session-check" && request.method === "POST") {
    return jsonResponse({ ok: true, user, org });
  }

  if (path === "/portal/bootstrap" && request.method === "POST") {
    const spaces = portalRepo.listScopedPortalSpaces(
      org.orgId,
      user.role,
      user.assignedSpaceIds,
      groupsRepo
    );
    return jsonResponse({
      ok: true,
      org,
      user,
      spaces,
      team: user.role === "ORG_ADMIN" ? portalRepo.listOrgUsers(org.orgId) : [],
      ...(user.role === "ORG_ADMIN"
        ? { sso: formatOrgSsoConfigDto(portalRepo.sql, org.orgId) }
        : {})
    });
  }

  if (path === "/portal/audit-log" && request.method === "POST") {
    return jsonResponse({
      ok: true,
      ...portalRepo.getAuditEventsOrCsv({
        orgId: org.orgId,
        role: user.role,
        assignedSpaceIds: user.assignedSpaceIds,
        formatCsv: Boolean(body.formatCsv)
      })
    });
  }

  // All remaining Portal routes are mutations -> enforce zero billing hold
  const holdErr = assertNoBillingHold(org);
  if (holdErr) return holdErr;

  const spaceActionMatch = /^\/portal\/spaces\/([A-Z0-9_-]{2,24})\/(rotate|end-grace|freeze)$/.exec(
    path
  );
  if (spaceActionMatch) {
    const spaceId = spaceActionMatch[1]!;
    const action = spaceActionMatch[2]!;
    if (!canActorManageSpace(portalRepo, user, spaceId)) {
      return jsonResponse(
        { error: "NOT AUTHORIZED FOR THIS STATION CREW SPACE", code: "STATION_SCOPE_FORBIDDEN" },
        403
      );
    }

    if (action === "rotate" && request.method === "POST") {
      const graceDays = Math.max(0, Math.min(30, Number(body.graceDays) || 0));
      const limitRes = portalRepo.checkAndRecordSpaceRotation(org.orgId, spaceId);
      if (!limitRes.ok) {
        return jsonResponse({ error: limitRes.error, code: limitRes.code }, limitRes.status);
      }
      const rotated = groupsRepo.rotateGroup(spaceId, graceDays, Date.now(), graceDays > 0);
      if (!rotated) {
        return jsonResponse({ error: "SPACE NOT FOUND", code: "GROUP_NOT_FOUND" }, 404);
      }
      appendOrgAuditEvent({
        sql: portalRepo.sql,
        orgId: org.orgId,
        actorId: user.userId,
        actorEmail: user.email,
        actorRole: user.role,
        action: graceDays === 0 ? "SPACE_KILLED_0DAY" : "SPACE_ROTATED_GRACE",
        targetId: spaceId,
        meta: { graceDays, activeVersion: rotated.activeVersion }
      });
      const space = portalRepo
        .listScopedPortalSpaces(org.orgId, user.role, user.assignedSpaceIds, groupsRepo)
        .find((s) => s.groupId === spaceId)!;
      return jsonResponse({
        ok: true,
        space,
        orgName: org.name,
        orgAdminEmails: portalRepo.listActiveOrgAdminEmails(org.orgId)
      });
    }

    if (action === "end-grace" && request.method === "POST") {
      const limitRes = portalRepo.checkAndRecordSpaceRotation(org.orgId, spaceId);
      if (!limitRes.ok) {
        return jsonResponse({ error: limitRes.error, code: limitRes.code }, limitRes.status);
      }
      const updated = groupsRepo.endGraceNow(spaceId);
      if (!updated) {
        return jsonResponse({ error: "SPACE NOT FOUND", code: "GROUP_NOT_FOUND" }, 404);
      }
      appendOrgAuditEvent({
        sql: portalRepo.sql,
        orgId: org.orgId,
        actorId: user.userId,
        actorEmail: user.email,
        actorRole: user.role,
        action: "SPACE_KILLED_0DAY",
        targetId: spaceId,
        meta: { graceDays: 0, activeVersion: updated.activeVersion, reason: "END_GRACE_NOW" }
      });
      const space = portalRepo
        .listScopedPortalSpaces(org.orgId, user.role, user.assignedSpaceIds, groupsRepo)
        .find((s) => s.groupId === spaceId)!;
      return jsonResponse({
        ok: true,
        space,
        orgName: org.name,
        orgAdminEmails: portalRepo.listActiveOrgAdminEmails(org.orgId)
      });
    }

    if (action === "freeze" && request.method === "PUT") {
      const frozen = Boolean(body.frozen);
      portalRepo.setSpaceFreezeNewScans(org.orgId, spaceId, frozen);
      appendOrgAuditEvent({
        sql: portalRepo.sql,
        orgId: org.orgId,
        actorId: user.userId,
        actorEmail: user.email,
        actorRole: user.role,
        action: "SPACE_FREEZE_TOGGLED",
        targetId: spaceId,
        meta: { frozen }
      });
      const space = portalRepo
        .listScopedPortalSpaces(org.orgId, user.role, user.assignedSpaceIds, groupsRepo)
        .find((s) => s.groupId === spaceId)!;
      return jsonResponse({
        ok: true,
        space,
        orgName: org.name,
        orgAdminEmails: portalRepo.listActiveOrgAdminEmails(org.orgId)
      });
    }
  }

  if (path === "/portal/audit-sign" && request.method === "POST") {
    if (user.role !== "ORG_ADMIN" && user.role !== "PACK_AUDITOR") {
      return jsonResponse(
        {
          error: "PACK AUDIT SIGNING REQUIRES PACK_AUDITOR OR ORG_ADMIN",
          code: "PORTAL_ROLE_FORBIDDEN"
        },
        403
      );
    }
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const signed = await portalRepo.signPackAuditHash({
      orgId: org.orgId,
      actorUser: user,
      packId: String(body.packId ?? ""),
      version: String(body.version ?? ""),
      canonicalSha256: String(body.canonicalSha256 ?? ""),
      verdict: body.verdict === "FAIL" ? "FAIL" : "PASS",
      ...(typeof body.findingsSummary === "string"
        ? { findingsSummary: body.findingsSummary }
        : {}),
      aesKey: keyRes.key
    });
    return jsonResponse(signed, signed.ok ? 200 : signed.status);
  }

  // Remaining Portal endpoints strictly require ORG_ADMIN
  if (user.role !== "ORG_ADMIN") {
    return jsonResponse({ error: "ORG_ADMIN ROLE REQUIRED", code: "PORTAL_ROLE_FORBIDDEN" }, 403);
  }

  if (path === "/portal/send-template" && request.method === "PUT") {
    const parsed = AdminSendTemplateSchema.safeParse({
      subject: body.subject,
      body: body.body
    });
    if (!parsed.success) {
      return jsonResponse({ error: "INVALID SEND TEMPLATE", code: "BAD_REQUEST" }, 400);
    }
    const saved = portalRepo.updateOrgSendTemplate(
      org.orgId,
      { ...parsed.data, updatedAt: Date.now() },
      user
    );
    return jsonResponse({ ok: true, sendTemplate: saved });
  }

  if (path === "/portal/users/invite" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const inv = await portalRepo.createInvite({
      orgId: org.orgId,
      email: String(body.email ?? ""),
      role: body.role as PortalRole,
      ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
      ...(typeof body.employeeNumber === "string" ? { employeeNumber: body.employeeNumber } : {}),
      ...(Array.isArray(body.assignedSpaceIds)
        ? { assignedSpaceIds: body.assignedSpaceIds.map(String) }
        : {}),
      aesKey: keyRes.key,
      actorId: user.userId,
      actorEmail: user.email,
      actorRole: user.role
    });
    if (!inv.ok) return jsonResponse({ error: inv.error, code: inv.code }, inv.status);
    return jsonResponse({
      ok: true,
      user: inv.user,
      inviteToken: inv.inviteToken,
      orgName: org.name
    });
  }

  const userEditMatch = /^\/portal\/users\/(USR_[A-Z0-9]{6,16})$/.exec(path);
  if (userEditMatch && request.method === "PUT") {
    const updated = portalRepo.updateUserByOrgAdmin({
      orgId: org.orgId,
      targetUserId: userEditMatch[1]!,
      actorId: user.userId,
      actorEmail: user.email,
      ...(body.role !== undefined ? { role: body.role as PortalRole } : {}),
      ...(body.status !== undefined ? { status: body.status as "ACTIVE" | "DISABLED" } : {}),
      ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
      ...(typeof body.employeeNumber === "string" ? { employeeNumber: body.employeeNumber } : {}),
      ...(Array.isArray(body.assignedSpaceIds)
        ? { assignedSpaceIds: body.assignedSpaceIds.map(String) }
        : {})
    });
    return jsonResponse(updated, updated.ok ? 200 : updated.status);
  }

  if (path === "/portal/governance" && request.method === "PUT") {
    const policy: PackReleasePolicy =
      body.packReleasePolicy === "STREAMLINED" ? "STREAMLINED" : "STRICT_QA_AUDIT";
    const updated = portalRepo.updateOrgPolicyByAdmin(org.orgId, policy, user);
    return jsonResponse({ ok: true, org: updated });
  }

  if (path === "/portal/keys/rotate" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const updated = await portalRepo.rotateSigningKeyByAdmin(org.orgId, keyRes.key, user);
    return jsonResponse({ ok: true, org: updated });
  }

  return jsonResponse({ error: "NOT_FOUND", code: "NOT_FOUND" }, 404);
}
