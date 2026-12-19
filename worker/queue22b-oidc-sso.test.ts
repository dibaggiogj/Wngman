import { afterEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode } from "./auth";
import { invalidateGroupPolicyCache } from "./crew-group-policy";
import type { PortalOrgDto } from "./do-portal";
import type { OrgSsoConfigDto } from "./do-portal-sso";
import worker from "./index";
import { createMockOidcIdp } from "./__tests__/helpers/mock-oidc-idp";
import { normalizeObservedRoute } from "./observability";
import { clearOidcCachesForTests } from "./oidc-client";
import {
  createMockExecutionContext,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  TEST_OWNER_EMAIL,
  TEST_TOTP_BASE32
} from "./__tests__/helpers/test-do-harness";
import type { WorkerEnv } from "./types";

const ORIGIN = "https://staging.downlockhud.app";
const ENTRA_TID = "11111111-2222-4333-8444-555555555555";
const ENTRA_ISSUER = `https://login.microsoftonline.com/${ENTRA_TID}/v2.0`;
const ENTRA_CLIENT_ID = "entra_client_swa_portal_01";
const ENTRA_CLIENT_SECRET = "entra_super_secret_val_99887766";

const OKTA_ISSUER = "https://sso.dal-tech.example/oauth2/default";
const OKTA_CLIENT_ID = "okta_client_dal_portal_02";
const OKTA_CLIENT_SECRET = "okta_super_secret_val_55443322";

async function reqApi(
  env: WorkerEnv,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    ip?: string;
    cookie?: string;
    adminToken?: string;
    portalToken?: string;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<Response> {
  const ctx = createMockExecutionContext();
  const headers: Record<string, string> = {
    Origin: ORIGIN,
    "CF-Connecting-IP": init.ip ?? "198.51.100.80",
    ...(init.extraHeaders ?? {})
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.cookie) headers.Cookie = init.cookie;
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
  return decodeURIComponent(inviteUrl.slice(inviteUrl.indexOf("invite=") + 7));
}

async function acceptInvite3fa(
  env: WorkerEnv,
  inviteUrl: string,
  password: string,
  ip = "198.51.100.81"
): Promise<{ portalToken: string; totpSecretBase32: string; userId: string }> {
  const inviteToken = extractInviteToken(inviteUrl);
  const ins = await reqApi(env, "/api/portal/invite/inspect", {
    method: "POST",
    ip,
    body: { inviteToken }
  });
  expect(ins.status).toBe(200);
  const { totpSecretBase32 } = (await ins.json()) as { totpSecretBase32: string };
  const totpCode = await computeTotpCode(totpSecretBase32, nowStep());
  const acc = await reqApi(env, "/api/portal/invite/accept", {
    method: "POST",
    ip,
    body: { inviteToken, password, totpCode }
  });
  expect(acc.status).toBe(200);
  const data = (await acc.json()) as { portalToken: string; user: { userId: string } };
  return { portalToken: data.portalToken, totpSecretBase32, userId: data.user.userId };
}

function readSetCookies(res: Response): string[] {
  const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === "function") return anyHeaders.getSetCookie();
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function extractCookiePair(cookies: readonly string[], name: string): string {
  const hit = cookies.find((c) => c.trim().startsWith(`${name}=`) && !c.includes("Max-Age=0"));
  return hit ? hit.split(";")[0]!.trim() : "";
}

describe("Queue #22B — Native Multi-Tenant OIDC Enterprise SSO, DNS TXT Verification, Mock IdP & Entra ID / Okta Hardening", () => {
  let edgeCache = installMockCloudflareEdgeCache();

  afterEach(() => {
    edgeCache.restore();
    edgeCache = installMockCloudflareEdgeCache();
    invalidateGroupPolicyCache();
    clearEdgeRateLimitsForTests();
    clearOidcCachesForTests();
    vi.restoreAllMocks();
  });

  it("verifies DNS TXT DoH ownership, global domain uniqueness (409), consumer-domain & SSRF blocks, Entra ID (RS256) + Okta (ES256) PKCE S256 flows, single-use volatile handoff, and group-GUID role mapping", async () => {
    const mockIdp = createMockOidcIdp();
    await mockIdp.registerProvider({
      issuerUrl: ENTRA_ISSUER,
      clientId: ENTRA_CLIENT_ID,
      clientSecret: ENTRA_CLIENT_SECRET,
      defaultAlg: "RS256",
      isEntraId: true,
      entraTenantId: ENTRA_TID
    });
    await mockIdp.registerProvider({
      issuerUrl: OKTA_ISSUER,
      clientId: OKTA_CLIENT_ID,
      clientSecret: OKTA_CLIENT_SECRET,
      defaultAlg: "ES256"
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://ssrf-redirect.airline.example/.well-known/openid-configuration") {
        if (init?.redirect === "error") throw new TypeError("redirect mode is set to error");
        return Response.redirect("http://169.254.169.254/latest/meta-data/", 302);
      }
      const handled = await mockIdp.handleFetch(input, init);
      if (handled) return handled;
      throw new Error(`Unexpected external fetch: ${urlStr}`);
    });

    const { env } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const ownerToken = await loginOwner(env);

    const orgARes = await reqApi(env, "/api/admin/orgs", {
      method: "POST",
      adminToken: ownerToken,
      body: {
        name: "Southwest TechOps",
        initialAdminEmail: "qa.lead@wnco.com",
        initialAdminDisplayName: "M. Vance"
      }
    });
    const orgAPayload = (await orgARes.json()) as { org: PortalOrgDto; inviteUrl: string };
    const orgA = orgAPayload.org;
    const adminA = await acceptInvite3fa(env, orgAPayload.inviteUrl, "AirlineAdminPass!2026");

    const orgBRes = await reqApi(env, "/api/admin/orgs", {
      method: "POST",
      adminToken: ownerToken,
      body: { name: "Delta TechOps", initialAdminEmail: "ops.auditor@dal-tech.example" }
    });
    const orgBPayload = (await orgBRes.json()) as { org: PortalOrgDto; inviteUrl: string };
    const orgB = orgBPayload.org;
    const adminB = await acceptInvite3fa(
      env,
      orgBPayload.inviteUrl,
      "DeltaAdminPass!2026",
      "198.51.100.82"
    );

    // 1. Consumer freemail domains rejected (400 CONSUMER_DOMAIN_FORBIDDEN)
    for (const badDom of [
      "gmail.com",
      "outlook.com",
      "hotmail.com",
      "yahoo.com",
      "icloud.com",
      "proton.me",
      "aol.com"
    ]) {
      const r = await reqApi(env, "/api/portal/sso/domains/challenge", {
        method: "POST",
        portalToken: adminA.portalToken,
        body: { domain: badDom }
      });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { code: string }).code).toBe("CONSUMER_DOMAIN_FORBIDDEN");
    }

    // 2. SSRF & Entra wildcard (/common, /organizations) issuer URLs blocked
    for (const badIssuer of [
      "http://sso.wnco.com/oauth2",
      "https://localhost/oidc",
      "https://127.0.0.1/oidc",
      "https://[::1]/oidc",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/oidc",
      "https://172.16.4.1/oidc",
      "https://192.168.1.1/oidc",
      "https://100.64.0.10/oidc",
      "https://[fe80::1]/oidc",
      "https://sso.airline.internal/oidc",
      "https://sso.airline.local/oidc",
      "https://sso.wnco.com:8443/oidc",
      "https://login.microsoftonline.com/common/v2.0",
      "https://login.microsoftonline.com/organizations/v2.0"
    ]) {
      const r = await reqApi(env, "/api/portal/sso/config", {
        method: "PUT",
        portalToken: adminA.portalToken,
        body: { issuerUrl: badIssuer }
      });
      expect(r.status, `SSRF block for ${badIssuer}`).toBe(400);
    }

    expect(
      (
        await reqApi(env, "/api/portal/sso/test-connection", {
          method: "POST",
          portalToken: adminA.portalToken,
          body: {
            issuerUrl: "https://ssrf-redirect.airline.example",
            clientId: "cid",
            clientSecret: "secret12345"
          }
        })
      ).status
    ).toBe(502);

    // 3. _downlock-verify.<domain> DNS TXT challenge, DoH verification & global 409 uniqueness
    const chalARes = await reqApi(env, "/api/portal/sso/domains/challenge", {
      method: "POST",
      portalToken: adminA.portalToken,
      body: { domain: "wnco.com" }
    });
    expect(chalARes.status).toBe(200);
    const chalA = ((await chalARes.json()) as { challenge: { txtHost: string; txtValue: string } })
      .challenge;
    expect(chalA.txtHost).toBe("_downlock-verify.wnco.com");

    expect(
      (
        await reqApi(env, "/api/portal/sso/domains/verify", {
          method: "POST",
          portalToken: adminA.portalToken,
          body: { domain: "wnco.com" }
        })
      ).status
    ).toBe(400);

    mockIdp.setDnsTxt("_downlock-verify.wnco.com", [chalA.txtValue]);
    const verARes = await reqApi(env, "/api/portal/sso/domains/verify", {
      method: "POST",
      portalToken: adminA.portalToken,
      body: { domain: "wnco.com" }
    });
    expect(verARes.status).toBe(200);
    expect(((await verARes.json()) as { sso: OrgSsoConfigDto }).sso.verifiedDomains).toEqual([
      "wnco.com"
    ]);

    const conflictRes = await reqApi(env, "/api/portal/sso/domains/challenge", {
      method: "POST",
      portalToken: adminB.portalToken,
      body: { domain: "wnco.com" }
    });
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { code: string }).code).toBe("DOMAIN_ALREADY_CLAIMED");

    // 4. Prerequisites & group-map validation before enabling SSO
    expect(
      (
        await reqApi(env, "/api/portal/sso/config", {
          method: "PUT",
          portalToken: adminA.portalToken,
          body: {
            issuerUrl: ENTRA_ISSUER,
            clientId: ENTRA_CLIENT_ID,
            clientSecret: ENTRA_CLIENT_SECRET,
            enabled: true
          }
        })
      ).status
    ).toBe(400);

    expect(
      (
        await reqApi(env, "/api/portal/sso/config", {
          method: "PUT",
          portalToken: adminA.portalToken,
          body: { roleGroupMap: { "TechOps Admins Display Name": "ORG_ADMIN" } }
        })
      ).status
    ).toBe(400);

    expect(
      (
        await reqApi(env, "/api/portal/sso/test-connection", {
          method: "POST",
          portalToken: adminA.portalToken,
          body: {
            issuerUrl: ENTRA_ISSUER,
            clientId: ENTRA_CLIENT_ID,
            clientSecret: ENTRA_CLIENT_SECRET
          }
        })
      ).status
    ).toBe(200);

    const saveA = await reqApi(env, "/api/portal/sso/config", {
      method: "PUT",
      portalToken: adminA.portalToken,
      body: {
        issuerUrl: ENTRA_ISSUER,
        clientId: ENTRA_CLIENT_ID,
        enabled: true,
        enforceSso: false,
        secretExpiresAt: Date.now() + 14 * 86_400_000,
        roleGroupMap: { "7f4e2c10-9b3a-4d12-8c55-1a2b3c4d5e6f": "PACK_AUDITOR" }
      }
    });
    expect(saveA.status).toBe(200);
    const saveAText = await saveA.text();
    expect(saveAText).not.toContain(ENTRA_CLIENT_SECRET);
    expect((JSON.parse(saveAText) as { sso: OrgSsoConfigDto }).sso.hasClientSecret).toBe(true);

    const inv2Res = await reqApi(env, "/api/portal/users/invite", {
      method: "POST",
      portalToken: adminA.portalToken,
      body: { email: "auditor.sso@wnco.com", role: "STATION_ADMIN", displayName: "K. Patel" }
    });
    expect(inv2Res.status).toBe(200);
    const ssoUserId = ((await inv2Res.json()) as { user: { userId: string } }).user.userId;

    // 5. Home Realm Discovery: neutral for unknown/non-SSO, sso_optional for wnco.com
    expect(
      await (
        await reqApi(env, "/api/portal/auth/discover", {
          method: "POST",
          body: { email: "nobody@random.example" }
        })
      ).json()
    ).toEqual({ ok: true, mode: "password_totp", ssoRequired: false });

    const hrdSwa = (await (
      await reqApi(env, "/api/portal/auth/discover", {
        method: "POST",
        body: { email: "auditor.sso@wnco.com" }
      })
    ).json()) as { mode: string; orgId: string };
    expect(hrdSwa.mode).toBe("sso_optional");
    expect(hrdSwa.orgId).toBe(orgA.orgId);

    // 6. Entra ID RS256 Login (native member token omitting claims.idp -> 200 + group-GUID role upgrade)
    const startA = await reqApi(env, `/api/portal/auth/sso/login?orgId=${orgA.orgId}&ttlHours=4`);
    expect(startA.status).toBe(302);
    const locA = startA.headers.get("location")!;
    expect(locA).toContain("response_mode=query");
    expect(locA).toContain("code_challenge_method=S256");
    const txnSetCookiesA = readSetCookies(startA);
    expect(txnSetCookiesA[0]).toContain(
      "HttpOnly; Secure; SameSite=Lax; Path=/api/portal/auth/sso; Max-Age=300"
    );
    const txnCookieA = extractCookiePair(txnSetCookiesA, "dl_sso_txn");

    const issuedA = mockIdp.issueAuthorizationCode({
      authorizeUrl: locA,
      claimsOverride: {
        oid: "22222222-3333-4444-8555-666666666666",
        preferred_username: "auditor.sso@wnco.com",
        idp: undefined,
        groups: ["7f4e2c10-9b3a-4d12-8c55-1a2b3c4d5e6f"]
      }
    });

    const cbA = await reqApi(
      env,
      `/api/portal/auth/sso/callback?code=${encodeURIComponent(issuedA.code)}&state=${encodeURIComponent(issuedA.state)}`,
      { cookie: txnCookieA }
    );
    expect(cbA.status).toBe(302);
    expect(cbA.headers.get("location")).toBe(`${ORIGIN}/#portal?sso=complete`);
    const cbCookiesA = readSetCookies(cbA);
    expect(cbCookiesA.some((c) => c.startsWith("dl_sso_txn=;") && c.includes("Max-Age=0"))).toBe(
      true
    );
    const handoffCookieA = extractCookiePair(cbCookiesA, "dl_sso_handoff");

    const exA = await reqApi(env, "/api/portal/auth/sso/exchange", {
      method: "POST",
      cookie: handoffCookieA,
      body: {}
    });
    expect(exA.status).toBe(200);
    const sessionA = (await exA.json()) as {
      portalToken: string;
      user: { email: string; status: string; role: string; authProvider: string };
    };
    expect(sessionA.user).toMatchObject({
      email: "auditor.sso@wnco.com",
      status: "ACTIVE",
      authProvider: "oidc_sso",
      role: "PACK_AUDITOR"
    });

    // Replaying single-use handoff cookie fails closed (403)
    expect(
      (
        await reqApi(env, "/api/portal/auth/sso/exchange", {
          method: "POST",
          cookie: handoffCookieA,
          body: {}
        })
      ).status
    ).toBe(403);

    // SSO Portal token works on /api/portal/*, 403-isolated from Owner /api/admin/*, and revokes instantly on disable
    expect(
      (await reqApi(env, "/api/portal/bootstrap", { portalToken: sessionA.portalToken })).status
    ).toBe(200);
    expect(
      (await reqApi(env, "/api/admin/orgs", { portalToken: sessionA.portalToken })).status
    ).toBe(403);
    expect(
      (await reqApi(env, "/api/admin/orgs", { adminToken: sessionA.portalToken })).status
    ).toBe(403);
    await reqApi(env, `/api/portal/users/${ssoUserId}`, {
      method: "PUT",
      portalToken: adminA.portalToken,
      body: { status: "DISABLED" }
    });
    expect(
      (await reqApi(env, "/api/portal/bootstrap", { portalToken: sessionA.portalToken })).status
    ).toBe(403);

    // 7. Okta ES256 Login on Org B
    const chalB = (
      (await (
        await reqApi(env, "/api/portal/sso/domains/challenge", {
          method: "POST",
          portalToken: adminB.portalToken,
          body: { domain: "dal-tech.example" }
        })
      ).json()) as { challenge: { txtValue: string } }
    ).challenge;
    mockIdp.setDnsTxt("_downlock-verify.dal-tech.example", [chalB.txtValue]);
    await reqApi(env, "/api/portal/sso/domains/verify", {
      method: "POST",
      portalToken: adminB.portalToken,
      body: { domain: "dal-tech.example" }
    });
    await reqApi(env, "/api/portal/sso/test-connection", {
      method: "POST",
      portalToken: adminB.portalToken,
      body: { issuerUrl: OKTA_ISSUER, clientId: OKTA_CLIENT_ID, clientSecret: OKTA_CLIENT_SECRET }
    });
    await reqApi(env, "/api/portal/sso/config", {
      method: "PUT",
      portalToken: adminB.portalToken,
      body: { issuerUrl: OKTA_ISSUER, clientId: OKTA_CLIENT_ID, enabled: true, enforceSso: true }
    });

    const startB = await reqApi(env, `/api/portal/auth/sso/start?orgId=${orgB.orgId}`);
    expect(startB.status).toBe(302);
    const issuedB = mockIdp.issueAuthorizationCode({
      authorizeUrl: startB.headers.get("location")!
    });
    const cbB = await reqApi(
      env,
      `/api/portal/auth/sso/callback?code=${encodeURIComponent(issuedB.code)}&state=${encodeURIComponent(issuedB.state)}`,
      { cookie: extractCookiePair(readSetCookies(startB), "dl_sso_txn") }
    );
    expect(cbB.status).toBe(302);
    const exB = await reqApi(env, "/api/portal/auth/sso/exchange", {
      method: "POST",
      cookie: extractCookiePair(readSetCookies(cbB), "dl_sso_handoff"),
      body: {}
    });
    expect(exB.status).toBe(200);
  }, 45_000);

  it("blocks forged/none/HS256 tokens, state/nonce/PKCE tampering, Entra guest idp!==iss & recycled-email takeover, enforces <=1/60s/org unknown-kid JWKS refresh, invite-first 403, enforceSso + Owner break-glass, and 0 secret/token log leaks", async () => {
    const stderrLogs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      stderrLogs.push(args.map((a) => String(a)).join(" "));
    });

    const mockIdp = createMockOidcIdp();
    const initialEntraKey = await mockIdp.registerProvider({
      issuerUrl: ENTRA_ISSUER,
      clientId: ENTRA_CLIENT_ID,
      clientSecret: ENTRA_CLIENT_SECRET,
      defaultAlg: "RS256",
      isEntraId: true,
      entraTenantId: ENTRA_TID
    });
    const initialOktaKey = await mockIdp.registerProvider({
      issuerUrl: OKTA_ISSUER,
      clientId: OKTA_CLIENT_ID,
      clientSecret: OKTA_CLIENT_SECRET,
      defaultAlg: "ES256"
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const handled = await mockIdp.handleFetch(input, init);
      if (handled) return handled;
      throw new Error("Unexpected fetch");
    });

    const { env, getAdminInspect } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const ownerToken = await loginOwner(env);

    const orgAPayload = (await (
      await reqApi(env, "/api/admin/orgs", {
        method: "POST",
        adminToken: ownerToken,
        body: { name: "Southwest TechOps", initialAdminEmail: "qa.lead@wnco.com" }
      })
    ).json()) as { org: PortalOrgDto; inviteUrl: string };
    const orgA = orgAPayload.org;
    const adminA = await acceptInvite3fa(env, orgAPayload.inviteUrl, "AirlineAdminPass!2026");

    const chalA = (
      (await (
        await reqApi(env, "/api/portal/sso/domains/challenge", {
          method: "POST",
          portalToken: adminA.portalToken,
          body: { domain: "wnco.com" }
        })
      ).json()) as { challenge: { txtValue: string } }
    ).challenge;
    mockIdp.setDnsTxt("_downlock-verify.wnco.com", [chalA.txtValue]);
    await reqApi(env, "/api/portal/sso/domains/verify", {
      method: "POST",
      portalToken: adminA.portalToken,
      body: { domain: "wnco.com" }
    });
    await reqApi(env, "/api/portal/sso/test-connection", {
      method: "POST",
      portalToken: adminA.portalToken,
      body: {
        issuerUrl: ENTRA_ISSUER,
        clientId: ENTRA_CLIENT_ID,
        clientSecret: ENTRA_CLIENT_SECRET
      }
    });
    await reqApi(env, "/api/portal/sso/config", {
      method: "PUT",
      portalToken: adminA.portalToken,
      body: { issuerUrl: ENTRA_ISSUER, clientId: ENTRA_CLIENT_ID, enabled: true, enforceSso: true }
    });

    const orgBPayload = (await (
      await reqApi(env, "/api/admin/orgs", {
        method: "POST",
        adminToken: ownerToken,
        body: { name: "Delta TechOps", initialAdminEmail: "ops.auditor@dal-tech.example" }
      })
    ).json()) as { org: PortalOrgDto; inviteUrl: string };
    const orgB = orgBPayload.org;
    const adminB = await acceptInvite3fa(
      env,
      orgBPayload.inviteUrl,
      "DeltaAdminPass!2026",
      "198.51.100.84"
    );
    const chalB = (
      (await (
        await reqApi(env, "/api/portal/sso/domains/challenge", {
          method: "POST",
          portalToken: adminB.portalToken,
          body: { domain: "dal-tech.example" }
        })
      ).json()) as { challenge: { txtValue: string } }
    ).challenge;
    mockIdp.setDnsTxt("_downlock-verify.dal-tech.example", [chalB.txtValue]);
    await reqApi(env, "/api/portal/sso/domains/verify", {
      method: "POST",
      portalToken: adminB.portalToken,
      body: { domain: "dal-tech.example" }
    });
    await reqApi(env, "/api/portal/sso/test-connection", {
      method: "POST",
      portalToken: adminB.portalToken,
      body: { issuerUrl: OKTA_ISSUER, clientId: OKTA_CLIENT_ID, clientSecret: OKTA_CLIENT_SECRET }
    });
    await reqApi(env, "/api/portal/sso/config", {
      method: "PUT",
      portalToken: adminB.portalToken,
      body: { issuerUrl: OKTA_ISSUER, clientId: OKTA_CLIENT_ID, enabled: true, enforceSso: false }
    });

    const runEntraCallback = async (opts: {
      claimsOverride?: Record<string, unknown>;
      customIdToken?: string;
      tamperState?: string;
      tamperCode?: string;
      omitCookie?: boolean;
    }): Promise<Response> => {
      const st = await reqApi(env, `/api/portal/auth/sso/login?orgId=${orgA.orgId}`);
      const txnCookie = extractCookiePair(readSetCookies(st), "dl_sso_txn");
      const nowSec = Math.floor(Date.now() / 1_000);
      const nonce = new URL(st.headers.get("location")!).searchParams.get("nonce")!;
      let customIdToken = opts.customIdToken;
      if (
        customIdToken === "__FORGED__" ||
        customIdToken === "__NONE__" ||
        customIdToken === "__HS256__"
      ) {
        customIdToken = await mockIdp.mintForgedOrAttackToken({
          mode:
            customIdToken === "__NONE__"
              ? "alg_none"
              : customIdToken === "__HS256__"
                ? "alg_hs256"
                : "forged_sig",
          kid: initialEntraKey.kid,
          algHeader: "RS256",
          hsSecret: ENTRA_CLIENT_SECRET,
          claims: {
            iss: ENTRA_ISSUER,
            aud: ENTRA_CLIENT_ID,
            iat: nowSec,
            exp: nowSec + 3600,
            nonce,
            tid: ENTRA_TID,
            oid: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333",
            preferred_username: "qa.lead@wnco.com"
          }
        });
      }
      const issued = mockIdp.issueAuthorizationCode({
        authorizeUrl: st.headers.get("location")!,
        ...(opts.claimsOverride ? { claimsOverride: opts.claimsOverride } : {}),
        ...(customIdToken ? { customIdToken } : {})
      });
      return reqApi(
        env,
        `/api/portal/auth/sso/callback?code=${encodeURIComponent(opts.tamperCode ?? issued.code)}&state=${encodeURIComponent(opts.tamperState ?? issued.state)}`,
        opts.omitCookie ? {} : { cookie: txnCookie }
      );
    };

    // 1. Forged sig, alg: "none", HS256 -> 403 + dl_sso_txn cleared (Max-Age=0)
    for (const marker of ["__FORGED__", "__NONE__", "__HS256__"] as const) {
      const r = await runEntraCallback({ customIdToken: marker });
      expect(r.status).toBe(403);
      expect(
        readSetCookies(r).some((c) => c.startsWith("dl_sso_txn=;") && c.includes("Max-Age=0"))
      ).toBe(true);
    }

    // 2. Missing cookie, tampered state, invalid PKCE/code, mismatched nonce, expired exp, future nbf
    expect((await runEntraCallback({ omitCookie: true })).status).toBe(403);
    expect((await runEntraCallback({ tamperState: "tampered_state_1234567890" })).status).toBe(403);
    expect((await runEntraCallback({ tamperCode: "wrong_pkce_bound_code_99" })).status).toBe(403);
    expect(
      (await runEntraCallback({ claimsOverride: { nonce: "wrong_nonce_value" } })).status
    ).toBe(403);
    expect(
      (await runEntraCallback({ claimsOverride: { exp: Math.floor(Date.now() / 1000) - 300 } }))
        .status
    ).toBe(403);
    expect(
      (await runEntraCallback({ claimsOverride: { nbf: Math.floor(Date.now() / 1000) + 300 } }))
        .status
    ).toBe(403);

    // 3. Entra guest pass-through (idp !== iss -> 403), xms_edov: false -> 403, cross-tenant tid -> 403, unverified domain -> 403
    const guestRes = await runEntraCallback({
      claimsOverride: { idp: "https://sts.windows.net/99999999-8888-4777-8666-555555555555/" }
    });
    expect(guestRes.status).toBe(403);
    expect(((await guestRes.json()) as { code: string }).code).toBe(
      "OIDC_EXTERNAL_GUEST_FORBIDDEN"
    );
    expect(
      (await runEntraCallback({ claimsOverride: { email: "qa.lead@wnco.com", xms_edov: false } }))
        .status
    ).toBe(403);
    expect(
      (await runEntraCallback({ claimsOverride: { tid: "99999999-8888-4777-8666-555555555555" } }))
        .status
    ).toBe(403);
    expect(
      (
        await runEntraCallback({
          claimsOverride: { preferred_username: "qa.lead@other-domain.com" }
        })
      ).status
    ).toBe(403);

    // Okta email_verified: false -> 403 OIDC_EMAIL_UNVERIFIED
    const stOkta = await reqApi(env, `/api/portal/auth/sso/login?orgId=${orgB.orgId}`);
    const issuedOktaUnver = mockIdp.issueAuthorizationCode({
      authorizeUrl: stOkta.headers.get("location")!,
      claimsOverride: { email_verified: false, kid: initialOktaKey.kid }
    });
    expect(
      (
        await reqApi(
          env,
          `/api/portal/auth/sso/callback?code=${encodeURIComponent(issuedOktaUnver.code)}&state=${encodeURIComponent(issuedOktaUnver.state)}`,
          { cookie: extractCookiePair(readSetCookies(stOkta), "dl_sso_txn") }
        )
      ).status
    ).toBe(403);

    // 4. Invite-first hard 403 for uninvited corporate user
    const uninvRes = await runEntraCallback({
      claimsOverride: { preferred_username: "random.pilot@wnco.com" }
    });
    expect(uninvRes.status).toBe(403);
    expect(((await uninvRes.json()) as { code: string }).code).toBe("PORTAL_USER_NOT_INVITED");

    // 5. Immutable (tid, oid) binding -> recycled-email takeover with oid #2 -> 403 OIDC_SUBJECT_MISMATCH
    expect(
      (await runEntraCallback({ claimsOverride: { oid: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333" } }))
        .status
    ).toBe(302);
    const takeover = await runEntraCallback({
      claimsOverride: { oid: "ffff9999-bbbb-4ccc-8ddd-eeee22223333" }
    });
    expect(takeover.status).toBe(403);
    expect(((await takeover.json()) as { code: string }).code).toBe("OIDC_SUBJECT_MISMATCH");

    // 6. Rate-limited (<= 1/60s/org) silent JWKS refresh on unknown kid
    await mockIdp.rotateSigningKey(ENTRA_ISSUER, "RS256", "kid_rs256_rotated_v2");
    expect(
      (await runEntraCallback({ claimsOverride: { oid: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333" } }))
        .status
    ).toBe(302);

    await mockIdp.rotateSigningKey(ENTRA_ISSUER, "RS256", "kid_rs256_flood_v3");
    const rotatedRateLimited = await runEntraCallback({
      claimsOverride: { oid: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333" }
    });
    expect(rotatedRateLimited.status).toBe(403);
    expect(((await rotatedRateLimited.json()) as { code: string }).code).toBe(
      "OIDC_JWKS_KID_UNKNOWN"
    );

    // 7. enforceSso blocks POST /api/portal/login (403 SSO_ENFORCED); Owner break-glass restores 3FA
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(35_000);
      const blocked3fa = await reqApi(env, "/api/portal/login", {
        method: "POST",
        body: {
          email: "qa.lead@wnco.com",
          password: "AirlineAdminPass!2026",
          totpCode: await computeTotpCode(adminA.totpSecretBase32, nowStep())
        }
      });
      expect(blocked3fa.status).toBe(403);
      expect(((await blocked3fa.json()) as { code: string }).code).toBe("SSO_ENFORCED");

      const breakGlass = await reqApi(env, `/api/admin/orgs/${orgA.orgId}/sso-break-glass`, {
        method: "POST",
        adminToken: ownerToken,
        body: {}
      });
      expect(breakGlass.status).toBe(200);
      expect(
        ((await breakGlass.json()) as { sso: { enabled: boolean; enforceSso: boolean } }).sso
      ).toMatchObject({
        enabled: true,
        enforceSso: false
      });

      vi.advanceTimersByTime(35_000);
      expect(
        (
          await reqApi(env, "/api/portal/login", {
            method: "POST",
            body: {
              email: "qa.lead@wnco.com",
              password: "AirlineAdminPass!2026",
              totpCode: await computeTotpCode(adminA.totpSecretBase32, nowStep())
            }
          })
        ).status
      ).toBe(200);
    } finally {
      vi.useRealTimers();
    }

    // 8. Observability route normalization & 0 secret/token/code/verifier/PII leakage
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/portal/auth/sso/callback?code=secret_code_123&state=st_456"
      )
    ).toBe("/api/portal/auth/sso/callback");
    expect(
      normalizeObservedRoute(
        `https://staging.downlockhud.app/api/admin/orgs/${orgA.orgId}/sso-break-glass`
      )
    ).toBe("/api/admin/orgs/:orgId/sso-break-glass");

    const joinedStderr = stderrLogs.join("\n");
    const auditDump = JSON.stringify(
      getAdminInspect()
        ?.sql.exec(
          "SELECT * FROM org_audit_log WHERE org_id = ? ORDER BY created_at DESC LIMIT ?",
          orgA.orgId,
          100
        )
        .toArray() ?? []
    );
    for (const secretFrag of [
      ENTRA_CLIENT_SECRET,
      OKTA_CLIENT_SECRET,
      "mock_oidc_code_",
      "mock_discarded_access_token_secret_999",
      "random.pilot@wnco.com"
    ]) {
      expect(joinedStderr).not.toContain(secretFrag);
      expect(auditDump).not.toContain(secretFrag);
    }
  }, 45_000);
});
