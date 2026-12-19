import type { BrowserContext, Page } from "@playwright/test";
import { createMockOidcIdp } from "../worker/__tests__/helpers/mock-oidc-idp";
import {
  expect,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const TEST_OWNER_EMAIL = "owner@downlock.test";

function b64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function b64UrlDecode(raw: string): Uint8Array {
  const clean = raw.replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean.length % 4 === 0 ? clean : clean + "=".repeat(4 - (clean.length % 4));
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function toAb(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function verifyMockIdTokenRsEs256(params: {
  readonly idToken: string;
  readonly jwksUri: string;
  readonly expectedIssuer: string;
  readonly expectedClientId: string;
  readonly expectedNonce: string;
  readonly mockFetch: typeof fetch;
}): Promise<{ readonly email: string }> {
  const [hB64, pB64, sB64] = params.idToken.split(".") as [string, string, string];
  const header = JSON.parse(Buffer.from(b64UrlDecode(hB64)).toString("utf8")) as {
    alg: string;
    kid: string;
  };
  const claims = JSON.parse(Buffer.from(b64UrlDecode(pB64)).toString("utf8")) as Record<
    string,
    unknown
  >;
  expect(["RS256", "ES256"]).toContain(header.alg);
  const jwksDoc = (await (await params.mockFetch(params.jwksUri)).json()) as {
    keys: Array<JsonWebKey & { kid?: string }>;
  };
  const jwk = jwksDoc.keys.find((k) => k.kid === header.kid)!;
  const pubKey =
    header.alg === "RS256"
      ? await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"]
        )
      : await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, [
          "verify"
        ]);
  const valid = await crypto.subtle.verify(
    header.alg === "RS256" ? "RSASSA-PKCS1-v1_5" : { name: "ECDSA", hash: "SHA-256" },
    pubKey,
    toAb(b64UrlDecode(sB64)),
    toAb(new TextEncoder().encode(`${hB64}.${pB64}`))
  );
  expect(valid).toBe(true);
  expect(claims.iss).toBe(params.expectedIssuer);
  expect(claims.aud).toBe(params.expectedClientId);
  expect(claims.nonce).toBe(params.expectedNonce);
  const email = String(claims.email ?? claims.preferred_username ?? "")
    .trim()
    .toLowerCase();
  return { email };
}

type PortalRole = "ORG_ADMIN" | "PACK_AUDITOR" | "STATION_ADMIN";

interface MockPortalOrgSsoState {
  orgId: string;
  orgName: string;
  enabled: boolean;
  enforceSso: boolean;
  verifiedDomains: string[];
  pendingDomains: Array<{ domain: string; txtHost: string; txtValue: string; createdAt: number }>;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  secretExpiresAt: number;
  roleGroupMap: Record<string, PortalRole>;
  lastTestedAt: number;
  updatedAt: number;
}

async function readContextCookie(ctx: BrowserContext, name: string): Promise<string> {
  const found = (await ctx.cookies()).find((c) => c.name === name);
  return found?.value ?? "";
}

test.describe("Queue #22B — Native Multi-Tenant OIDC Enterprise SSO, DNS TXT Verification, SW /api/ Bypass & Owner Break-Glass", () => {
  test("verifies SW /^\\/api\\// navigation bypass & 0 portal-*/desktop-* precache leaks, ORG_ADMIN DNS TXT + OIDC setup across 4-Tier × DARK|LIGHT|STEALTH, RS256 Entra ID + ES256 Okta PKCE S256 callbacks into volatile RAM, invite-first 403, and Owner /#admin break-glass recovery", async ({
    browser
  }) => {
    const mockIdp = createMockOidcIdp();
    const entraTenantId = "11111111-2222-4333-8444-555555555555";
    const entraIssuer = `https://login.microsoftonline.com/${entraTenantId}/v2.0`;
    const entraClientId = "swa-entra-client-22b";
    const oktaIssuer = "https://id.airline-okta.example.com/oauth2/default";
    const oktaClientId = "ual-okta-client-22b";
    const oktaClientSecret = "ual_okta_secret_22b_strong";
    const secretSentinel = "entra_super_secret_never_echo_998877";
    await mockIdp.registerProvider({
      issuerUrl: entraIssuer,
      clientId: entraClientId,
      clientSecret: secretSentinel,
      defaultAlg: "RS256",
      isEntraId: true,
      entraTenantId
    });
    await mockIdp.registerProvider({
      issuerUrl: oktaIssuer,
      clientId: oktaClientId,
      clientSecret: oktaClientSecret,
      defaultAlg: "ES256"
    });
    const mockFetch: typeof fetch = async (input, init) =>
      (await mockIdp.handleFetch(input, init)) ?? new Response("Not Found", { status: 404 });
    const now = Date.now();
    const orgAId = "ORG_SWA22B01";
    const orgBId = "ORG_UAL22B02";

    const ssoByOrg: Record<string, MockPortalOrgSsoState> = {
      [orgAId]: {
        orgId: orgAId,
        orgName: "SOUTHWEST TECHOPS",
        enabled: false,
        enforceSso: false,
        verifiedDomains: [],
        pendingDomains: [],
        issuerUrl: "",
        clientId: "",
        clientSecret: "",
        secretExpiresAt: 0,
        roleGroupMap: {},
        lastTestedAt: 0,
        updatedAt: now
      },
      [orgBId]: {
        orgId: orgBId,
        orgName: "UNITED TECHOPS",
        enabled: true,
        enforceSso: false,
        verifiedDomains: ["united-mx.com"],
        pendingDomains: [],
        issuerUrl: oktaIssuer,
        clientId: oktaClientId,
        clientSecret: oktaClientSecret,
        secretExpiresAt: now + 90 * 86_400_000,
        roleGroupMap: {},
        lastTestedAt: now,
        updatedAt: now
      }
    };

    const usersByOrg = {
      [orgAId]: {
        userId: "USR_SWA_ADMIN",
        orgId: orgAId,
        email: "qa.lead@wnco.com",
        role: "ORG_ADMIN" as PortalRole,
        status: "ACTIVE" as const,
        displayName: "M. VANCE",
        employeeNumber: "88412",
        authProvider: "password_totp" as "password_totp" | "oidc_sso",
        assignedSpaceIds: [] as string[],
        sessionVersion: 1
      },
      [orgBId]: {
        userId: "USR_UAL_AUDITOR",
        orgId: orgBId,
        email: "auditor@united-mx.com",
        role: "PACK_AUDITOR" as PortalRole,
        status: "ACTIVE" as const,
        displayName: "K. CHEN",
        employeeNumber: "55120",
        authProvider: "oidc_sso" as const,
        assignedSpaceIds: [] as string[],
        sessionVersion: 1
      }
    };

    const txns = new Map<
      string,
      { orgId: string; state: string; nonce: string; codeVerifier: string; ttlHours: number }
    >();
    const handoffs = new Map<string, { orgId: string; portalToken: string; burned: boolean }>();
    let nextSimulatedEmailOverride: string | null = null;

    const toSsoDto = (st: MockPortalOrgSsoState) => ({
      orgId: st.orgId,
      enabled: st.enabled,
      enforceSso: st.enforceSso,
      verifiedDomains: [...st.verifiedDomains],
      pendingDomains: [...st.pendingDomains],
      issuerUrl: st.issuerUrl,
      clientId: st.clientId,
      hasClientSecret: Boolean(st.clientSecret),
      secretExpiresAt: st.secretExpiresAt,
      roleGroupMap: { ...st.roleGroupMap },
      lastTestedAt: st.lastTestedAt,
      updatedAt: st.updatedAt
    });

    const buildOrgDto = (id: string) => ({
      orgId: id,
      name: ssoByOrg[id]!.orgName,
      status: "ACTIVE" as const,
      packReleasePolicy: "STRICT_QA_AUDIT" as const,
      billingHold: false,
      sendTemplate: {
        subject: "DOWNLOCK HUD — CREW ACCESS QR UPDATE (REV {{REV}})",
        body: "SCAN ATTACHED WALL QR OR ENTER {{BACKUP_CODE}}",
        updatedAt: now
      },
      spaceIds: ["GRP_KDAL_LINE"],
      trust: {
        orgId: id,
        orgName: ssoByOrg[id]!.orgName,
        packReleasePolicy: "STRICT_QA_AUDIT" as const,
        activeKey: {
          keyId: `KEY_${id}`,
          publicKeySpkiB64: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE",
          createdAt: now
        },
        retiredKeys: []
      },
      createdAt: now,
      updatedAt: now
    });

    const attachSsoContextRoutes = async (ctx: BrowserContext, page: Page) => {
      await installTypedWorkerApiMocks(page);
      const jsonOk = (data: unknown, status = 200) => ({
        status,
        contentType: "application/json",
        body: JSON.stringify(data)
      });

      const handleIdpAuthorize = async (
        route: Parameters<Parameters<BrowserContext["route"]>[1]>[0]
      ) => {
        const reqUrl = new URL(route.request().url());
        const isEntra = reqUrl.pathname.includes("/entra/");
        const issBase = isEntra ? entraIssuer : oktaIssuer;
        const authorizeUrl = `${issBase}/authorize${reqUrl.search}`;
        const emailClaim =
          nextSimulatedEmailOverride ?? (isEntra ? "qa.lead@wnco.com" : "auditor@united-mx.com");
        nextSimulatedEmailOverride = null;
        const issued = mockIdp.issueAuthorizationCode({
          authorizeUrl,
          claimsOverride: isEntra
            ? {
                preferred_username: emailClaim,
                email: emailClaim,
                oid:
                  emailClaim === "qa.lead@wnco.com"
                    ? "aaaa1111-2222-4333-8444-555555555555"
                    : "ffff9999-2222-4333-8444-555555555555",
                groups: ["a1b2c3d4-0000-4000-8000-000000000001"]
              }
            : { email: emailClaim, email_verified: true, sub: "okta_ual_auditor_01" }
        });
        const cb = new URL(issued.redirectUri);
        cb.searchParams.set("code", issued.code);
        cb.searchParams.set("state", issued.state);
        const safeHref = cb.toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;");
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><html><body><h1>MOCK OIDC IDP</h1><a id="mock-idp-continue" href="${safeHref}">CONTINUE SSO</a></body></html>`
        });
      };
      await ctx.route(/\/api\/mock-oidc-idp\//, handleIdpAuthorize);

      await ctx.route(/\/api\/admin\//, async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/admin/login") {
          await route.fulfill(
            jsonOk({ ok: true, adminToken: "dl_owner_admin_22b", email: TEST_OWNER_EMAIL })
          );
          return;
        }
        if (url.pathname === "/api/admin/summary") {
          await route.fulfill(jsonOk({ openFeedback: 0, unsubmittedCosts: 0 }));
          return;
        }
        if (url.pathname === "/api/admin/orgs" && req.method() === "GET") {
          await route.fulfill(
            jsonOk({
              orgs: [orgAId, orgBId].map((id) => ({
                org: buildOrgDto(id),
                users: [usersByOrg[id as keyof typeof usersByOrg]],
                sso: {
                  enabled: ssoByOrg[id]!.enabled,
                  enforceSso: ssoByOrg[id]!.enforceSso,
                  verifiedDomains: ssoByOrg[id]!.verifiedDomains,
                  issuerUrl: ssoByOrg[id]!.issuerUrl,
                  hasClientSecret: Boolean(ssoByOrg[id]!.clientSecret),
                  secretExpiresAt: ssoByOrg[id]!.secretExpiresAt,
                  lastTestedAt: ssoByOrg[id]!.lastTestedAt,
                  updatedAt: ssoByOrg[id]!.updatedAt
                }
              })),
              groups: []
            })
          );
          return;
        }
        if (
          url.pathname === `/api/admin/orgs/${orgAId}/sso-break-glass` &&
          req.method() === "POST"
        ) {
          ssoByOrg[orgAId]!.enforceSso = false;
          ssoByOrg[orgAId]!.updatedAt = Date.now();
          await route.fulfill(jsonOk({ ok: true, sso: toSsoDto(ssoByOrg[orgAId]!) }));
          return;
        }
        await route.fulfill(
          jsonOk({ groups: [], items: [], nextCursor: null, summary: { total: 0, openCount: 0 } })
        );
      });

      await ctx.route(/\/api\/portal\//, async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const path = url.pathname;
        const htmlRedirect = (target: string) => ({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><meta http-equiv="refresh" content="0;url=${target.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">`
        });

        if (path === "/api/portal/auth/discover" && req.method() === "POST") {
          const body = (req.postDataJSON() ?? {}) as { email?: string };
          const domain = (body.email ?? "").trim().toLowerCase().split("@")[1] ?? "";
          const matched = Object.values(ssoByOrg).find(
            (st) => st.enabled && st.verifiedDomains.includes(domain)
          );
          if (!matched) {
            await route.fulfill(jsonOk({ ok: true, mode: "password_totp", ssoRequired: false }));
            return;
          }
          await route.fulfill(
            jsonOk({
              ok: true,
              mode: matched.enforceSso ? "sso_required" : "sso_optional",
              ssoRequired: matched.enforceSso,
              orgId: matched.orgId,
              ssoLoginPath: `/api/portal/auth/sso/login?orgId=${encodeURIComponent(matched.orgId)}`
            })
          );
          return;
        }

        if (path === "/api/portal/auth/sso/login" && req.method() === "GET") {
          const orgId = url.searchParams.get("orgId") ?? "";
          const ttlHours = Number(url.searchParams.get("ttlHours") ?? "4") || 4;
          const st = ssoByOrg[orgId];
          if (!st || !st.enabled) {
            await route.fulfill(jsonOk({ error: "SSO NOT ENABLED", code: "SSO_NOT_ENABLED" }, 403));
            return;
          }
          const disco = (await (
            await mockFetch(`${st.issuerUrl}/.well-known/openid-configuration`)
          ).json()) as {
            authorization_endpoint: string;
          };
          const state = b64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
          const nonce = b64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
          const codeVerifier = b64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
          const codeChallenge = b64UrlEncode(
            new Uint8Array(
              await crypto.subtle.digest("SHA-256", toAb(new TextEncoder().encode(codeVerifier)))
            )
          );
          const txnId = `txn_${crypto.randomUUID()}`;
          txns.set(txnId, { orgId, state, nonce, codeVerifier, ttlHours });

          const providerSlug = st.issuerUrl.startsWith(entraIssuer) ? "entra" : "okta";
          const authUrl = new URL(`${url.origin}/api/mock-oidc-idp/${providerSlug}/authorize`);
          expect(disco.authorization_endpoint).toContain("/authorize");
          authUrl.searchParams.set("response_type", "code");
          authUrl.searchParams.set("response_mode", "query");
          authUrl.searchParams.set("client_id", st.clientId);
          authUrl.searchParams.set("redirect_uri", `${url.origin}/api/portal/auth/sso/callback`);
          authUrl.searchParams.set("scope", "openid email profile");
          authUrl.searchParams.set("state", state);
          authUrl.searchParams.set("nonce", nonce);
          authUrl.searchParams.set("code_challenge", codeChallenge);
          authUrl.searchParams.set("code_challenge_method", "S256");

          await ctx.addCookies([
            {
              name: "dl_sso_txn",
              value: txnId,
              domain: url.hostname,
              path: "/api/portal/auth/sso",
              httpOnly: true,
              sameSite: "Lax",
              expires: Math.floor(Date.now() / 1000) + 300
            }
          ]);
          await route.fulfill(htmlRedirect(authUrl.toString()));
          return;
        }

        if (path === "/api/portal/auth/sso/callback" && req.method() === "GET") {
          const txnId = await readContextCookie(ctx, "dl_sso_txn");
          await ctx.clearCookies({ name: "dl_sso_txn" });
          const txn = txns.get(txnId);
          txns.delete(txnId);
          const code = url.searchParams.get("code") ?? "";
          const state = url.searchParams.get("state") ?? "";
          if (!txn || !code || state !== txn.state) {
            await route.fulfill(htmlRedirect(`${url.origin}/#portal?sso_error=OIDC_STATE_INVALID`));
            return;
          }
          const st = ssoByOrg[txn.orgId]!;
          const disco = (await (
            await mockFetch(`${st.issuerUrl}/.well-known/openid-configuration`)
          ).json()) as {
            issuer: string;
            token_endpoint: string;
            jwks_uri: string;
          };
          const tokRes = await mockFetch(disco.token_endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              client_id: st.clientId,
              client_secret: st.clientSecret,
              code,
              code_verifier: txn.codeVerifier,
              redirect_uri: `${url.origin}/api/portal/auth/sso/callback`
            }).toString()
          });
          if (!tokRes.ok) {
            await route.fulfill(
              htmlRedirect(`${url.origin}/#portal?sso_error=OIDC_TOKEN_EXCHANGE_FAILED`)
            );
            return;
          }
          const tokJson = (await tokRes.json()) as { id_token: string };
          const verified = await verifyMockIdTokenRsEs256({
            idToken: tokJson.id_token,
            jwksUri: disco.jwks_uri,
            expectedIssuer: disco.issuer,
            expectedClientId: st.clientId,
            expectedNonce: txn.nonce,
            mockFetch
          });
          const orgUser = usersByOrg[st.orgId as keyof typeof usersByOrg];
          if (!orgUser || orgUser.email.toLowerCase() !== verified.email) {
            await route.fulfill(
              htmlRedirect(`${url.origin}/#portal?sso_error=PORTAL_USER_NOT_INVITED`)
            );
            return;
          }

          orgUser.authProvider = "oidc_sso";
          const handoffId = `hoff_${crypto.randomUUID()}`;
          handoffs.set(handoffId, {
            orgId: st.orgId,
            portalToken: `dl_portal_sso_jwt_${st.orgId}`,
            burned: false
          });
          await ctx.addCookies([
            {
              name: "dl_sso_handoff",
              value: handoffId,
              domain: url.hostname,
              path: "/api/portal/auth/sso",
              httpOnly: true,
              sameSite: "Lax",
              expires: Math.floor(Date.now() / 1000) + 60
            }
          ]);
          await route.fulfill(htmlRedirect(`${url.origin}/#portal?sso=complete`));
          return;
        }

        if (path === "/api/portal/auth/sso/exchange" && req.method() === "POST") {
          const handoffId = await readContextCookie(ctx, "dl_sso_handoff");
          const entry = handoffs.get(handoffId);
          await ctx.clearCookies({ name: "dl_sso_handoff" });
          if (!entry || entry.burned) {
            await route.fulfill(
              jsonOk({ error: "HANDOFF EXPIRED", code: "OIDC_HANDOFF_EXPIRED" }, 403)
            );
            return;
          }
          entry.burned = true;
          await route.fulfill(
            jsonOk({
              ok: true,
              portalToken: entry.portalToken,
              expiresAt: Date.now() + 4 * 3_600_000,
              user: usersByOrg[entry.orgId as keyof typeof usersByOrg],
              org: buildOrgDto(entry.orgId)
            })
          );
          return;
        }

        if (path === "/api/portal/login" && req.method() === "POST") {
          if (ssoByOrg[orgAId]!.enabled && ssoByOrg[orgAId]!.enforceSso) {
            await route.fulfill(
              jsonOk({ error: "ENTERPRISE SSO ENFORCED", code: "SSO_ENFORCED" }, 403)
            );
            return;
          }
          await route.fulfill(
            jsonOk({
              ok: true,
              portalToken: `dl_portal_3fa_jwt_${orgAId}`,
              expiresAt: Date.now() + 4 * 3_600_000,
              user: usersByOrg[orgAId],
              org: buildOrgDto(orgAId)
            })
          );
          return;
        }

        const tokHdr = req.headers()["x-downlock-portal-token"] ?? "";
        const authedOrgId = tokHdr.endsWith(orgBId)
          ? orgBId
          : tokHdr.endsWith(orgAId)
            ? orgAId
            : "";
        if (!authedOrgId) {
          await route.fulfill(jsonOk({ error: "UNAUTHORIZED", code: "PORTAL_TOKEN_MISSING" }, 401));
          return;
        }
        const st = ssoByOrg[authedOrgId]!;
        const usr = usersByOrg[authedOrgId as keyof typeof usersByOrg];

        if (path === "/api/portal/bootstrap" && req.method() === "GET") {
          await route.fulfill(
            jsonOk({
              ok: true,
              org: buildOrgDto(authedOrgId),
              user: usr,
              spaces: [],
              team: [usr],
              ...(usr.role === "ORG_ADMIN" ? { sso: toSsoDto(st) } : {})
            })
          );
          return;
        }
        if (path === "/api/portal/sso/domains/challenge" && req.method() === "POST") {
          const d = ((req.postDataJSON() ?? {}) as { domain: string }).domain.trim().toLowerCase();
          st.pendingDomains = [
            {
              domain: d,
              txtHost: `_downlock-verify.${d}`,
              txtValue: "downlock-org-verify=e2e_swa_txt_token_20261217",
              createdAt: Date.now()
            }
          ];
          await route.fulfill(
            jsonOk({ ok: true, challenge: st.pendingDomains[0], sso: toSsoDto(st) })
          );
          return;
        }
        if (path === "/api/portal/sso/domains/verify" && req.method() === "POST") {
          const d = ((req.postDataJSON() ?? {}) as { domain: string }).domain.trim().toLowerCase();
          const pend = st.pendingDomains.find((p) => p.domain === d)!;
          const dohRes = await mockFetch(
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(pend.txtHost)}&type=TXT`,
            { headers: { Accept: "application/dns-json" } }
          );
          const dohJson = (await dohRes.json()) as {
            Answer?: Array<{ type: number; data: string }>;
          };
          const found = (dohJson.Answer ?? []).some(
            (a) => a.type === 16 && a.data.replace(/^"+|"+$/g, "") === pend.txtValue
          );
          if (!found) {
            await route.fulfill(
              jsonOk({ error: "DNS TXT NOT FOUND", code: "DNS_TXT_NOT_FOUND" }, 400)
            );
            return;
          }
          st.pendingDomains = [];
          st.verifiedDomains = [d];
          await route.fulfill(jsonOk({ ok: true, sso: toSsoDto(st) }));
          return;
        }
        if (path === "/api/portal/sso/test-connection" && req.method() === "POST") {
          const b = (req.postDataJSON() ?? {}) as {
            issuerUrl: string;
            clientId: string;
            clientSecret?: string;
          };
          const normIssuer = b.issuerUrl.trim().replace(/\/+$/, "");
          const disco = (await (
            await mockFetch(`${normIssuer}/.well-known/openid-configuration`)
          ).json()) as {
            jwks_uri: string;
          };
          const jwks = (await (await mockFetch(disco.jwks_uri)).json()) as { keys: unknown[] };
          st.issuerUrl = normIssuer;
          st.clientId = b.clientId.trim();
          if (b.clientSecret) st.clientSecret = b.clientSecret;
          st.lastTestedAt = Date.now();
          await route.fulfill(
            jsonOk({ ok: true, jwksKeyCount: jwks.keys.length, sso: toSsoDto(st) })
          );
          return;
        }
        if (path === "/api/portal/sso/config" && req.method() === "PUT") {
          const b = (req.postDataJSON() ?? {}) as {
            issuerUrl: string;
            clientId: string;
            clientSecret?: string;
            secretExpiresAt?: number;
            enabled: boolean;
            enforceSso: boolean;
            roleGroupMap: Record<string, PortalRole>;
          };
          st.issuerUrl = b.issuerUrl.trim().replace(/\/+$/, "");
          st.clientId = b.clientId.trim();
          if (b.clientSecret) st.clientSecret = b.clientSecret;
          st.secretExpiresAt = b.secretExpiresAt ?? 0;
          st.enabled = b.enabled;
          st.enforceSso = b.enabled ? b.enforceSso : false;
          st.roleGroupMap = b.roleGroupMap;
          st.updatedAt = Date.now();
          await route.fulfill(jsonOk({ ok: true, sso: toSsoDto(st) }));
          return;
        }

        await route.fulfill(jsonOk({ ok: true }));
      });
    };

    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 760 },
      hasTouch: false,
      isMobile: false
    });
    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await attachSsoContextRoutes(ctx, page);

    // 1. Install Mechanic Service Worker on shared laptop & prove /^\/api\// denylist + 0 portal-*/desktop-* precache leaks
    await page.goto("/");
    await waitForServiceWorkerController(page);

    const swAudit = await page.evaluate(async () => {
      const swText = await (await fetch("/sw.js")).text();
      const htmlText = await (await fetch("/")).text();
      return {
        hasApiDenylist: /navigateFallbackDenylist.*\\\/api\\\//.test(swText),
        swHasPortal: swText.includes("/assets/portal-"),
        swHasDesktop: swText.includes("/assets/desktop-"),
        htmlHasPortal: htmlText.includes("portal-"),
        htmlHasDesktop: htmlText.includes("desktop-")
      };
    });
    expect(swAudit).toEqual({
      hasApiDenylist: true,
      swHasPortal: false,
      swHasDesktop: false,
      htmlHasPortal: false,
      htmlHasDesktop: false
    });

    // 2. Sign into /#portal via Email-first HRD (3FA before SSO is enabled) & configure ENTERPRISE SSO
    await page.goto("/#portal");
    await expect(page.locator("#portal-root")).toBeVisible();
    await page.fill("#inp-portal-login-email", "qa.lead@wnco.com");
    await page.click("#btn-portal-hrd-continue");
    await page.fill("#inp-portal-login-password", "AirlineAdminPass!2026");
    await page.fill("#inp-portal-login-totp", "654321");
    await page.click("#btn-portal-login-submit");
    await expect(page.locator("#portal-session-badge")).toContainText(
      "SOUTHWEST TECHOPS • ORG_ADMIN"
    );

    await page.click("#btn-portal-tab-sso");
    await page.fill("#inp-portal-sso-domain", "wnco.com");
    await page.click("#btn-portal-sso-add-domain");
    await expect(page.locator("#portal-sso-domains-list")).toContainText(
      "_downlock-verify.wnco.com"
    );
    mockIdp.setDnsTxt("_downlock-verify.wnco.com", [
      "downlock-org-verify=e2e_swa_txt_token_20261217"
    ]);
    await page.click('[data-action="verify-domain"]');
    await expect(page.locator('[data-verified-domain="wnco.com"]')).toContainText("VERIFIED ✓");

    const soonDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    await page.fill("#inp-portal-sso-issuer", entraIssuer);
    await page.fill("#inp-portal-sso-client-id", entraClientId);
    await page.fill("#inp-portal-sso-client-secret", secretSentinel);
    await page.fill("#inp-portal-sso-secret-expires", soonDate);
    await page.click("#btn-portal-sso-test-connection");
    await expect(page.locator("#portal-sso-test-status")).toContainText(
      "LAST VERIFIED CONNECTION:"
    );

    await page.fill("#inp-portal-sso-group-guid", "a1b2c3d4-0000-4000-8000-000000000001");
    await page.selectOption("#sel-portal-sso-group-role", "ORG_ADMIN");
    await page.click("#btn-portal-sso-add-group-map");
    await expect(page.locator("#portal-sso-group-map-list")).toContainText(
      "a1b2c3d4-0000-4000-8000-000000000001 -> ORG_ADMIN"
    );

    await page.click("#btn-portal-sso-toggle-enabled");
    await page.click("#btn-portal-sso-toggle-enforce");
    await page.click("#btn-portal-sso-save");

    await expect(page.locator("#portal-sso-secret-expiry-banner")).toContainText(
      "CLIENT SECRET EXPIRES IN"
    );
    await expect(page.locator("#inp-portal-sso-client-secret")).toHaveValue("");
    expect(await page.content()).not.toContain(secretSentinel);

    for (const vp of [
      { width: 384, height: 744 },
      { width: 598, height: 603 },
      { width: 747, height: 384 },
      { width: 1191, height: 607 },
      { width: 1280, height: 760 }
    ]) {
      await page.setViewportSize(vp);
      for (const theme of ["light", "stealth", "dark"] as const) {
        await page.click(`#btn-portal-theme-${theme}`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(
          overflow,
          `SSO tab overflow at ${vp.width}x${vp.height} ${theme}`
        ).toBeLessThanOrEqual(1);
      }
    }

    // 3. Top-level Entra ID (RS256) OIDC login bypassing active Service Worker into volatile RAM (0 storage writes)
    await page.click("#btn-portal-logout");
    await waitForServiceWorkerController(page);

    await page.fill("#inp-portal-login-email", "qa.lead@wnco.com");
    await page.click("#btn-portal-hrd-continue");
    await expect(page.locator("#portal-sso-enforced-notice")).toBeVisible();
    await expect(page.locator("#inp-portal-login-password")).toHaveCount(0);

    await page.click("#btn-portal-sso-launch");
    await page.click("#mock-idp-continue");
    await expect(page.locator("#portal-session-badge")).toContainText(
      "SOUTHWEST TECHOPS • ORG_ADMIN"
    );
    expect(new URL(page.url()).hash).toBe("#portal");

    const storageCheck = await page.evaluate(() => ({
      ls: JSON.stringify(localStorage),
      ss: JSON.stringify(sessionStorage)
    }));
    expect(storageCheck.ls).not.toContain("dl_portal");
    expect(storageCheck.ss).not.toContain("dl_portal");

    // 4. Okta (ES256) OIDC login (sso_optional) & verify PACK_AUDITOR does NOT see ENTERPRISE SSO tab
    await page.click("#btn-portal-logout");
    await page.fill("#inp-portal-login-email", "auditor@united-mx.com");
    await page.click("#btn-portal-hrd-continue");
    await expect(page.locator("#btn-portal-show-3fa-fallback")).toBeVisible();
    await page.click("#btn-portal-sso-launch");
    await page.click("#mock-idp-continue");
    await expect(page.locator("#portal-session-badge")).toContainText(
      "UNITED TECHOPS • PACK_AUDITOR"
    );
    await expect(page.locator("#btn-portal-tab-sso")).toHaveCount(0);

    // 5. Invite-First 403 top-level browser callback for uninvited corporate user
    await page.click("#btn-portal-logout");
    nextSimulatedEmailOverride = "uninvited.pilot@wnco.com";
    await page.fill("#inp-portal-login-email", "uninvited.pilot@wnco.com");
    await page.click("#btn-portal-hrd-continue");
    await page.click("#btn-portal-sso-launch");
    await page.click("#mock-idp-continue");
    await expect(page.locator("#portal-login-error")).toContainText(
      "NOT INVITED TO THIS AIRLINE PORTAL"
    );
    expect(new URL(page.url()).hash).toBe("#portal");

    // 6. Owner /#admin Emergency Break-Glass DISABLE ENFORCE SSO restores password + 6-digit TOTP sign-in
    await page.goto("/");
    await page.fill("#prof-last-name", "kowalski");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    const footerBtn = page.locator(".profile-version-footer");
    await footerBtn.scrollIntoViewIfNeeded();
    for (let i = 0; i < 5; i++) await footerBtn.click();
    const unlockModal = page.locator(".modal-box", { hasText: "OWNER ADMIN UNLOCK (3FA)" });
    await expect(unlockModal).toBeVisible();
    await unlockModal.locator('input[type="email"]').fill(TEST_OWNER_EMAIL);
    await unlockModal.locator('input[type="password"]').fill("StrongLastPass!2026");
    await unlockModal.locator('input[placeholder="000000"]').fill("123456");
    await unlockModal.getByRole("button", { name: "VERIFY & UNLOCK" }).click();

    await page.click("#admin-tab-crew");
    await page.click("#btn-admin-mode-orgs");
    const swaSsoRow = page.locator(`[data-sso-org-id="${orgAId}"]`);
    await expect(swaSsoRow).toContainText("SSO: ENFORCED (3FA BLOCKED) • DOMAINS: WNCO.COM");
    await swaSsoRow.locator('[data-action="sso-break-glass-disable"]').click();
    const confirmModal = page.locator(".modal-box", { hasText: "EMERGENCY BREAK-GLASS" });
    await expect(confirmModal).toBeVisible();
    await confirmModal.getByRole("button", { name: "DISABLE ENFORCE SSO" }).click();
    await expect(swaSsoRow).toContainText("SSO: ENABLED (3FA ALLOWED) • DOMAINS: WNCO.COM");

    await page.goto("/#portal");
    await page.fill("#inp-portal-login-email", "qa.lead@wnco.com");
    await page.click("#btn-portal-hrd-continue");
    await page.click("#btn-portal-show-3fa-fallback");
    await page.fill("#inp-portal-login-password", "AirlineAdminPass!2026");
    await page.fill("#inp-portal-login-totp", "654321");
    await page.click("#btn-portal-login-submit");
    await expect(page.locator("#portal-session-badge")).toContainText(
      "SOUTHWEST TECHOPS • ORG_ADMIN"
    );

    expect(pageErrors).toEqual([]);
    await ctx.close();
  });
});
