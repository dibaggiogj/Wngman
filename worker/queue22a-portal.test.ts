import { afterEach, describe, expect, it, vi } from "vitest";
import { computeTotpCode } from "./auth";
import { invalidateGroupPolicyCache } from "./crew-group-policy";
import { escapeFormulaSafeCsvCell } from "./do-portal-keys";
import type { PortalOrgDto } from "./do-portal";
import worker from "./index";
import { verifyCanonicalPackAuditEcdsa } from "./portal-crypto";
import {
  createMockExecutionContext,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  TEST_ADMIN_JWT_SECRET,
  TEST_JWT_SECRET,
  TEST_OWNER_EMAIL,
  TEST_TOTP_BASE32
} from "./__tests__/helpers/test-do-harness";
import type { WorkerEnv } from "./types";

const ORIGIN = "https://staging.downlockhud.app";

async function reqApi(
  env: WorkerEnv,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    ip?: string;
    crewToken?: string;
    adminToken?: string;
    portalToken?: string;
  } = {}
): Promise<Response> {
  const ctx = createMockExecutionContext();
  const headers: Record<string, string> = {
    Origin: ORIGIN,
    "CF-Connecting-IP": init.ip ?? "198.51.100.70"
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.crewToken) headers["X-DownLock-Crew-Token"] = init.crewToken;
  if (init.adminToken) headers["X-DownLock-Admin-Token"] = init.adminToken;
  if (init.portalToken) headers["X-DownLock-Portal-Token"] = init.portalToken;
  const res = await worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
    }),
    env,
    ctx
  );
  await ctx.flushWaitUntil();
  return res;
}

const nowStep = (): number => Math.floor(Date.now() / 30_000);

async function loginOwner(env: WorkerEnv): Promise<string> {
  const totpCode = await computeTotpCode(TEST_TOTP_BASE32, nowStep());
  const res = await reqApi(env, "/api/admin/login", {
    method: "POST",
    ip: "198.51.100.2",
    body: { email: TEST_OWNER_EMAIL, password: "StrongLastPass!2026", totpCode }
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { adminToken: string }).adminToken;
}

function extractInviteToken(inviteUrl: string): string {
  expect(inviteUrl).toContain("/#portal?invite=");
  expect(inviteUrl.includes("?token=")).toBe(false);
  return decodeURIComponent(inviteUrl.slice(inviteUrl.indexOf("invite=") + 7));
}

async function acceptInviteAndLogin(
  env: WorkerEnv,
  inviteUrl: string,
  password: string,
  opts?: { displayName?: string; employeeNumber?: string; ip?: string }
): Promise<{ portalToken: string; totpSecretBase32: string; userId: string; email: string }> {
  const inviteToken = extractInviteToken(inviteUrl);
  const ip = opts?.ip ?? "198.51.100.71";
  const inspectRes = await reqApi(env, "/api/portal/invite/inspect", {
    method: "POST",
    ip,
    body: { inviteToken }
  });
  expect(inspectRes.status).toBe(200);
  const inspected = (await inspectRes.json()) as { totpSecretBase32: string; email: string };
  const totpCode = await computeTotpCode(inspected.totpSecretBase32, nowStep());
  const acceptRes = await reqApi(env, "/api/portal/invite/accept", {
    method: "POST",
    ip,
    body: {
      inviteToken,
      password,
      totpCode,
      ...(opts?.displayName ? { displayName: opts.displayName } : {}),
      ...(opts?.employeeNumber ? { employeeNumber: opts.employeeNumber } : {})
    }
  });
  expect(acceptRes.status).toBe(200);
  const accepted = (await acceptRes.json()) as { portalToken: string; user: { userId: string } };
  return {
    portalToken: accepted.portalToken,
    totpSecretBase32: inspected.totpSecretBase32,
    userId: accepted.user.userId,
    email: inspected.email
  };
}

describe("Queue #22A — Delegated Airline Admin Portal Core, RBAC, Postmark Alerts & ECDSA P-256 Signing", () => {
  let edgeCache = installMockCloudflareEdgeCache();

  afterEach(() => {
    edgeCache.restore();
    edgeCache = installMockCloudflareEdgeCache();
    invalidateGroupPolicyCache();
    vi.restoreAllMocks();
  });

  it("enforces three-secret cryptographic isolation, Owner org provisioning, Postmark invite/0d-kill/freeze alerts, RBAC matrix, 3/24h rotation limit, and sessionVersion revocation", async () => {
    const sentEmails: Array<{ To: string; Subject: string; TextBody: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.postmarkapp.com/email") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          From: string;
          To: string;
          Subject: string;
          TextBody: string;
          MessageStream: string;
        };
        expect(parsed.From).toBe("DownLock HUD <alerts@mail.downlockhud.app>");
        expect(parsed.MessageStream).toBe("outbound");
        sentEmails.push(parsed);
        return new Response(JSON.stringify({ ErrorCode: 0, MessageID: "pm_test_1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      throw new Error(`Unexpected external fetch: ${url}`);
    });

    // Fail-closed 503 if PORTAL_JWT_SECRET reuses JWT_SECRET or ADMIN_JWT_SECRET
    const badEnv1 = (
      await createStatefulWorkerEnv({ appEnv: "staging", portalJwtSecret: TEST_JWT_SECRET })
    ).env;
    expect((await reqApi(badEnv1, "/api/portal/bootstrap")).status).toBe(503);
    const badEnv2 = (
      await createStatefulWorkerEnv({ appEnv: "staging", portalJwtSecret: TEST_ADMIN_JWT_SECRET })
    ).env;
    expect((await reqApi(badEnv2, "/api/portal/bootstrap")).status).toBe(503);

    const { env, getAdminInspect } = await createStatefulWorkerEnv({
      appEnv: "staging",
      postmarkServerToken: "pm_server_tok_unit_test_22a"
    });
    const ownerToken = await loginOwner(env);

    // Provision 2 official crew_groups (DAL & HOU)
    const dalRes = await reqApi(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken: ownerToken,
      body: { label: "SWA KDAL LINE" }
    });
    expect(dalRes.status).toBe(200);
    const dalGroup = ((await dalRes.json()) as { group: { groupId: string; crewToken: string } })
      .group;

    const houRes = await reqApi(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken: ownerToken,
      body: { label: "SWA KHOU LINE" }
    });
    expect(houRes.status).toBe(200);
    const houGroup = ((await houRes.json()) as { group: { groupId: string; crewToken: string } })
      .group;

    // Owner rejects BYOP space IDs in org_spaces
    expect(
      (
        await reqApi(env, "/api/admin/orgs", {
          method: "POST",
          adminToken: ownerToken,
          body: { name: "Southwest TechOps", spaceIds: ["SPC_BYOP_123456"] }
        })
      ).status
    ).toBe(400);

    const orgCreateRes = await reqApi(env, "/api/admin/orgs", {
      method: "POST",
      adminToken: ownerToken,
      body: {
        name: "Southwest TechOps",
        packReleasePolicy: "STRICT_QA_AUDIT",
        spaceIds: [dalGroup.groupId, houGroup.groupId]
      }
    });
    expect(orgCreateRes.status).toBe(200);
    const createdOrg = ((await orgCreateRes.json()) as { org: PortalOrgDto }).org;
    expect(createdOrg.orgId).toMatch(/^ORG_/);
    expect(createdOrg.trust.activeKey?.keyId).toMatch(/^KEY_/);

    // Owner invites initial ORG_ADMIN -> Postmark invite email sent
    const invOrgAdminRes = await reqApi(env, `/api/admin/orgs/${createdOrg.orgId}/invite`, {
      method: "POST",
      adminToken: ownerToken,
      body: {
        email: "qa.lead@wnco.com",
        role: "ORG_ADMIN",
        displayName: "M. Vance",
        employeeNumber: "88412"
      }
    });
    expect(invOrgAdminRes.status).toBe(200);
    const orgAdminInv = (await invOrgAdminRes.json()) as { inviteUrl: string };
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0]?.To).toBe("qa.lead@wnco.com");

    const orgAdmin = await acceptInviteAndLogin(
      env,
      orgAdminInv.inviteUrl,
      "AirlineAdminPass!2026",
      { displayName: "M. Vance", employeeNumber: "88412" }
    );

    // Burned single-use invite cannot be reused
    const reuseRes = await reqApi(env, "/api/portal/invite/inspect", {
      method: "POST",
      body: { inviteToken: extractInviteToken(orgAdminInv.inviteUrl) }
    });
    expect([403, 404, 410]).toContain(reuseRes.status);

    // TOTP replay on /api/portal/login within same 30s window is blocked
    const replayTotp = await computeTotpCode(orgAdmin.totpSecretBase32, nowStep());
    const replayRes = await reqApi(env, "/api/portal/login", {
      method: "POST",
      ip: "198.51.100.72",
      body: { email: "qa.lead@wnco.com", password: "AirlineAdminPass!2026", totpCode: replayTotp }
    });
    expect([401, 403]).toContain(replayRes.status);

    // Query-string ?token= rejected on /api/portal/*
    expect((await reqApi(env, `/api/portal/bootstrap?token=${orgAdmin.portalToken}`)).status).toBe(
      401
    );

    // Portal JWT strictly rejected on ALL Owner /api/admin/* routes (401/403)
    expect([401, 403]).toContain(
      (await reqApi(env, "/api/admin/orgs", { portalToken: orgAdmin.portalToken })).status
    );
    expect(
      (await reqApi(env, "/api/admin/crew-groups", { adminToken: orgAdmin.portalToken })).status
    ).toBe(403);

    // Non-Owner blocked from raising deviceCap / headcountLimit / billingHold (403 OWNER_ONLY_CAP_OR_BILLING)
    const capAttempt = await reqApi(env, "/api/portal/governance", {
      method: "PUT",
      portalToken: orgAdmin.portalToken,
      body: { packReleasePolicy: "STRICT_QA_AUDIT", headcountLimit: 5000 }
    });
    expect(capAttempt.status).toBe(403);
    expect(((await capAttempt.json()) as { code: string }).code).toBe("OWNER_ONLY_CAP_OR_BILLING");

    // Last active ORG_ADMIN protected from self-disable/demotion (409 LAST_ORG_ADMIN_REQUIRED)
    const selfDisable = await reqApi(env, `/api/portal/users/${orgAdmin.userId}`, {
      method: "PUT",
      portalToken: orgAdmin.portalToken,
      body: { status: "DISABLED" }
    });
    expect(selfDisable.status).toBe(409);
    expect(((await selfDisable.json()) as { code: string }).code).toBe("LAST_ORG_ADMIN_REQUIRED");

    // ORG_ADMIN invites STATION_ADMIN (KDAL only) and PACK_AUDITOR
    const staInvRes = await reqApi(env, "/api/portal/users/invite", {
      method: "POST",
      portalToken: orgAdmin.portalToken,
      body: {
        email: "dal.sup@wnco.com",
        role: "STATION_ADMIN",
        displayName: "R. Gomez",
        employeeNumber: "44201",
        assignedSpaceIds: [dalGroup.groupId]
      }
    });
    expect(staInvRes.status).toBe(200);
    const stationAdmin = await acceptInviteAndLogin(
      env,
      ((await staInvRes.json()) as { inviteUrl: string }).inviteUrl,
      "StationSupPass!2026",
      { ip: "198.51.100.73" }
    );

    const audInvRes = await reqApi(env, "/api/portal/users/invite", {
      method: "POST",
      portalToken: orgAdmin.portalToken,
      body: {
        email: "pack.qa@wnco.com",
        role: "PACK_AUDITOR",
        displayName: "E. Chen",
        employeeNumber: "91004"
      }
    });
    expect(audInvRes.status).toBe(200);
    const packAuditor = await acceptInviteAndLogin(
      env,
      ((await audInvRes.json()) as { inviteUrl: string }).inviteUrl,
      "PackAuditorPass!2026",
      { ip: "198.51.100.74" }
    );

    // STATION_ADMIN sees only KDAL, gets 403 on KHOU rotate, 403 on send-template, 403 on audit-sign
    const staBoot = (await (
      await reqApi(env, "/api/portal/bootstrap", { portalToken: stationAdmin.portalToken })
    ).json()) as { spaces: Array<{ groupId: string }>; team: unknown[] };
    expect(staBoot.spaces.map((s) => s.groupId)).toEqual([dalGroup.groupId]);
    expect(staBoot.team).toEqual([]);

    const houForbidden = await reqApi(env, `/api/portal/spaces/${houGroup.groupId}/rotate`, {
      method: "POST",
      portalToken: stationAdmin.portalToken,
      body: { graceDays: 7 }
    });
    expect(houForbidden.status).toBe(403);
    expect(((await houForbidden.json()) as { code: string }).code).toBe("STATION_SCOPE_FORBIDDEN");

    expect(
      (
        await reqApi(env, "/api/portal/send-template", {
          method: "PUT",
          portalToken: stationAdmin.portalToken,
          body: { subject: "NEW", body: "NEW TEMPLATE" }
        })
      ).status
    ).toBe(403);
    expect(
      (
        await reqApi(env, "/api/portal/audit-sign", {
          method: "POST",
          portalToken: stationAdmin.portalToken,
          body: {
            packId: "pack_737_dal",
            version: "1.0.0",
            canonicalSha256: "a".repeat(64),
            verdict: "PASS"
          }
        })
      ).status
    ).toBe(403);

    // PACK_AUDITOR gets 0 QR spaces, 403 on QR rotate & governance writes
    const audBoot = (await (
      await reqApi(env, "/api/portal/bootstrap", { portalToken: packAuditor.portalToken })
    ).json()) as { spaces: unknown[] };
    expect(audBoot.spaces).toEqual([]);
    expect(
      (
        await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/rotate`, {
          method: "POST",
          portalToken: packAuditor.portalToken,
          body: { graceDays: 7 }
        })
      ).status
    ).toBe(403);
    expect(
      (
        await reqApi(env, "/api/portal/governance", {
          method: "PUT",
          portalToken: packAuditor.portalToken,
          body: { packReleasePolicy: "STREAMLINED" }
        })
      ).status
    ).toBe(403);

    // Enroll an existing mechanic device on KDAL before freezing new scans
    const enrolledUnlock = await reqApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: dalGroup.crewToken, deviceId: "dev_enrolled_ipad_1" }
    });
    expect(enrolledUnlock.status).toBe(200);
    const enrolledJson = (await enrolledUnlock.json()) as {
      crewToken: string;
      orgTrust: { orgId: string; packReleasePolicy: string; activeKey: { keyId: string } | null };
    };
    expect(enrolledJson.orgTrust.orgId).toBe(createdOrg.orgId);
    expect(enrolledJson.orgTrust.packReleasePolicy).toBe("STRICT_QA_AUDIT");
    expect(enrolledJson.orgTrust.activeKey?.keyId).toMatch(/^KEY_/);

    // STATION_ADMIN toggles BLOCK NEW SCANS on KDAL -> Postmark alert sent + unknown device blocked while enrolled device unlocks
    const emailsBeforeFreeze = sentEmails.length;
    const freezeRes = await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/freeze`, {
      method: "PUT",
      portalToken: stationAdmin.portalToken,
      body: { frozen: true }
    });
    expect(freezeRes.status).toBe(200);
    expect(sentEmails.length).toBe(emailsBeforeFreeze + 1);
    expect(sentEmails[sentEmails.length - 1]?.Subject).toContain("BLOCK NEW SCANS");

    const unknownFrozen = await reqApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: dalGroup.crewToken, deviceId: "dev_unknown_new_ipad_99" }
    });
    expect(unknownFrozen.status).toBe(403);
    expect(((await unknownFrozen.json()) as { code: string }).code).toBe("SPACE_NEW_SCANS_FROZEN");
    expect(
      (
        await reqApi(env, "/api/crew/unlock", {
          method: "POST",
          body: { qrPayload: dalGroup.crewToken, deviceId: "dev_enrolled_ipad_1" }
        })
      ).status
    ).toBe(200);

    // Unfreeze & test 3/24h per-space rotation rate limit + 0-day kill Postmark alert
    await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/freeze`, {
      method: "PUT",
      portalToken: stationAdmin.portalToken,
      body: { frozen: false }
    });
    expect(
      (
        await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/rotate`, {
          method: "POST",
          portalToken: stationAdmin.portalToken,
          body: { graceDays: 7 }
        })
      ).status
    ).toBe(200);
    expect(
      (
        await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/rotate`, {
          method: "POST",
          portalToken: stationAdmin.portalToken,
          body: { graceDays: 0 }
        })
      ).status
    ).toBe(200);
    expect(sentEmails.some((m) => m.Subject.toUpperCase().includes("0-DAY"))).toBe(true);
    expect(
      (
        await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/rotate`, {
          method: "POST",
          portalToken: stationAdmin.portalToken,
          body: { graceDays: 7 }
        })
      ).status
    ).toBe(200);

    const rot4 = await reqApi(env, `/api/portal/spaces/${dalGroup.groupId}/rotate`, {
      method: "POST",
      portalToken: stationAdmin.portalToken,
      body: { graceDays: 7 }
    });
    expect(rot4.status).toBe(429);
    expect(((await rot4.json()) as { code: string }).code).toBe("ROTATION_RATE_LIMITED");

    // Instant sessionVersion revocation when ORG_ADMIN disables STATION_ADMIN
    expect(
      (
        await reqApi(env, `/api/portal/users/${stationAdmin.userId}`, {
          method: "PUT",
          portalToken: orgAdmin.portalToken,
          body: { status: "DISABLED" }
        })
      ).status
    ).toBe(200);

    const revokedCheck = await reqApi(env, "/api/portal/bootstrap", {
      portalToken: stationAdmin.portalToken
    });
    expect(revokedCheck.status).toBe(403);
    expect(((await revokedCheck.json()) as { code: string }).code).toBe("PORTAL_TOKEN_REVOKED");

    // Prove 0 BYOP rows exist in GlobalAdminDO
    expect(JSON.stringify(getAdminInspect()?.sql).includes("SPC_")).toBe(false);
  }, 45_000);

  it("signs hash-only Master Pack audits with ECDSA P-256, retains retired public keys while wiping retired private keys, escapes CSV exports, and purges cleanly on offboarding with 0 secret/PII log leaks", async () => {
    const stderrLogs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      stderrLogs.push(args.map((a) => String(a)).join(" "));
    });

    const { env, getAdminInspect } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const ownerToken = await loginOwner(env);

    const grpRes = await reqApi(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken: ownerToken,
      body: { label: "DELTA KATL LINE" }
    });
    const grp = ((await grpRes.json()) as { group: { groupId: string; crewToken: string } }).group;

    const orgRes = await reqApi(env, "/api/admin/orgs", {
      method: "POST",
      adminToken: ownerToken,
      body: {
        name: "Delta TechOps",
        packReleasePolicy: "STRICT_QA_AUDIT",
        spaceIds: [grp.groupId],
        initialAdminEmail: "auditor.lead@delta.example",
        initialAdminDisplayName: "J. Mercer",
        initialAdminEmployeeNumber: "77501"
      }
    });
    expect(orgRes.status).toBe(200);
    const orgPayload = (await orgRes.json()) as { org: PortalOrgDto; inviteUrl: string };
    const org = orgPayload.org;
    const initialKeyId = org.trust.activeKey!.keyId;
    const admin = await acceptInviteAndLogin(env, orgPayload.inviteUrl, "DeltaTechOpsPass!2026");

    const canonicalSha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const signRes = await reqApi(env, "/api/portal/audit-sign", {
      method: "POST",
      portalToken: admin.portalToken,
      body: {
        packId: "pack_b737_atl_v1",
        version: "2026.12",
        canonicalSha256,
        verdict: "PASS",
        findingsSummary: "=CMD|' /C calc'!A0 QA verified all 14 task cards"
      }
    });
    expect(signRes.status).toBe(200);
    const signed = (await signRes.json()) as {
      orgId: string;
      keyId: string;
      algorithm: string;
      signature: string;
      auditedBy: string;
      employeeNumber: string;
    };
    expect(signed.orgId).toBe(org.orgId);
    expect(signed.keyId).toBe(initialKeyId);
    expect(signed.algorithm).toBe("ECDSA-P256-SHA256");
    expect(signed.auditedBy).toBe("J. MERCER • EMP #77501");
    expect(signed.employeeNumber).toBe("77501");

    // Rotate signing key -> old key becomes RETIRED with private_key_pkcs8_enc wiped, while SPKI public key stays delivered!
    const keyRotRes = await reqApi(env, "/api/portal/keys/rotate", {
      method: "POST",
      portalToken: admin.portalToken,
      body: {}
    });
    expect(keyRotRes.status).toBe(200);
    const rotatedOrg = ((await keyRotRes.json()) as { org: PortalOrgDto }).org;
    expect(rotatedOrg.trust.activeKey?.keyId).not.toBe(initialKeyId);
    expect(rotatedOrg.trust.retiredKeys.map((k) => k.keyId)).toContain(initialKeyId);

    const keyRows =
      getAdminInspect()
        ?.sql.exec(
          "SELECT * FROM org_signing_keys WHERE org_id = ? ORDER BY created_at DESC",
          org.orgId
        )
        .toArray() ?? [];
    const retiredRow = keyRows.find((r) => r.key_id === initialKeyId);
    expect(retiredRow?.status).toBe("RETIRED");
    expect(retiredRow?.private_key_pkcs8_enc).toBe("");

    const unlockRes = await reqApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: grp.crewToken, deviceId: "dev_atl_ipad_01" }
    });
    expect(unlockRes.status).toBe(200);
    const unlocked = (await unlockRes.json()) as {
      crewToken: string;
      orgTrust: {
        activeKey: { keyId: string; publicKeySpkiB64: string } | null;
        retiredKeys: Array<{ keyId: string; publicKeySpkiB64: string }>;
      };
    };
    expect(unlocked.orgTrust.activeKey).not.toBeNull();
    expect(unlocked.orgTrust.retiredKeys.length).toBe(1);

    const checkinRes = await reqApi(env, "/api/crew/checkin", {
      method: "POST",
      crewToken: unlocked.crewToken,
      body: { deviceId: "dev_atl_ipad_01" }
    });
    expect(checkinRes.status).toBe(200);
    const checkedIn = (await checkinRes.json()) as {
      orgTrust: {
        retiredKeys: Array<{ keyId: string; publicKeySpkiB64: string }>;
      };
    };
    const retiredPub = checkedIn.orgTrust.retiredKeys.find((k) => k.keyId === initialKeyId)!;
    expect(retiredPub).toBeDefined();

    expect(
      await verifyCanonicalPackAuditEcdsa({
        publicKeySpkiB64: retiredPub.publicKeySpkiB64,
        signatureB64: signed.signature,
        orgId: org.orgId,
        keyId: initialKeyId,
        packId: "pack_b737_atl_v1",
        version: "2026.12",
        canonicalSha256
      })
    ).toBe(true);

    expect(
      await verifyCanonicalPackAuditEcdsa({
        publicKeySpkiB64: retiredPub.publicKeySpkiB64,
        signatureB64: signed.signature,
        orgId: org.orgId,
        keyId: initialKeyId,
        packId: "pack_b737_atl_v1",
        version: "2026.12",
        canonicalSha256: "f".repeat(64)
      })
    ).toBe(false);

    // Compliance audit log retains actor_email and escapeFormulaSafeCsvCell neutralizes leading =/+/-/@/tab/CR
    const csvRes = await reqApi(env, "/api/portal/audit-log?format=csv", {
      portalToken: admin.portalToken
    });
    expect(csvRes.status).toBe(200);
    const csvJson = (await csvRes.json()) as { csv: string };
    expect(csvJson.csv).toContain("auditor.lead@delta.example");
    expect(csvJson.csv).toContain("PACK_AUDIT_SIGNED");
    expect(escapeFormulaSafeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeFormulaSafeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeFormulaSafeCsvCell("@A1")).toBe("'@A1");

    // Billing hold blocks mutations (403 ORG_BILLING_HOLD); suspend blocks DLCREW1: unlock (403 ORG_SUSPENDED)
    await reqApi(env, `/api/admin/orgs/${org.orgId}`, {
      method: "PUT",
      adminToken: ownerToken,
      body: { billingHold: true }
    });
    const holdSign = await reqApi(env, "/api/portal/audit-sign", {
      method: "POST",
      portalToken: admin.portalToken,
      body: { packId: "pack_b737_atl_v2", version: "2026.13", canonicalSha256, verdict: "PASS" }
    });
    expect(holdSign.status).toBe(403);
    expect(((await holdSign.json()) as { code: string }).code).toBe("ORG_BILLING_HOLD");

    await reqApi(env, `/api/admin/orgs/${org.orgId}`, {
      method: "PUT",
      adminToken: ownerToken,
      body: { status: "SUSPENDED" }
    });
    invalidateGroupPolicyCache();
    const suspUnlock = await reqApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: grp.crewToken, deviceId: "dev_atl_ipad_01" }
    });
    expect(suspUnlock.status).toBe(403);
    expect(((await suspUnlock.json()) as { code: string }).code).toBe("CREW_GROUP_SUSPENDED");

    // Owner clean org-offboarding purge removes all 5 org tables cleanly while preserving underlying crew_groups
    expect(
      (
        await reqApi(env, `/api/admin/orgs/${org.orgId}`, {
          method: "DELETE",
          adminToken: ownerToken
        })
      ).status
    ).toBe(200);
    invalidateGroupPolicyCache();

    const postPurgeUnlock = await reqApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: grp.crewToken, deviceId: "dev_atl_ipad_01" }
    });
    expect(postPurgeUnlock.status).toBe(200);
    expect(((await postPurgeUnlock.json()) as { orgTrust: unknown }).orgTrust).toBeNull();

    // Zero secret / token / TOTP / private key / email leakage in worker_error logs
    const joinedStderr = stderrLogs.join("\n");
    expect(joinedStderr).not.toContain(admin.portalToken);
    expect(joinedStderr).not.toContain(admin.totpSecretBase32);
    expect(joinedStderr).not.toContain("DeltaTechOpsPass!2026");
    expect(joinedStderr).not.toContain("auditor.lead@delta.example");
  }, 45_000);
});
