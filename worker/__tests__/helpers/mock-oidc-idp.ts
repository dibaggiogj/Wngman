/**
 * Permanent Zero-Dependency Pure Web Crypto Mock OIDC Identity Provider (RS256 & ES256).
 * Runs 100% locally in-memory for Vitest (`worker/queue22b-oidc-sso.test.ts`) and
 * Playwright (`e2e/queue22-portal-sso.spec.ts`) with 0 external internet requests.
 */

function b64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toAb(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function sha256B64Url(ascii: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toAb(new TextEncoder().encode(ascii)));
  return b64UrlEncode(new Uint8Array(digest));
}

export interface MockOidcPublicJwk extends JsonWebKey {
  readonly kid: string;
}

export interface MockOidcSigningKey {
  readonly kid: string;
  readonly alg: "RS256" | "ES256";
  readonly privateKey: CryptoKey;
  readonly publicJwk: MockOidcPublicJwk;
}

export interface MockOidcIssuedAuthCode {
  readonly code: string;
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly nonce: string;
  readonly claimsOverride?: Readonly<Record<string, unknown>>;
  readonly customIdToken?: string;
}

export interface MockOidcProviderProfile {
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly defaultAlg: "RS256" | "ES256";
  readonly isEntraId?: boolean;
  readonly entraTenantId?: string;
}

export interface MockOidcIdpHandle {
  readonly keysByIssuer: Map<string, MockOidcSigningKey[]>;
  readonly dnsTxtRecords: Map<string, string[]>;
  registerProvider(profile: MockOidcProviderProfile): Promise<MockOidcSigningKey>;
  rotateSigningKey(
    issuerUrl: string,
    alg: "RS256" | "ES256",
    newKid: string,
    keepOldPublic?: boolean
  ): Promise<MockOidcSigningKey>;
  setDnsTxt(fqdn: string, values: readonly string[]): void;
  issueAuthorizationCode(params: {
    readonly authorizeUrl: string;
    readonly claimsOverride?: Readonly<Record<string, unknown>>;
    readonly customIdToken?: string;
  }): {
    readonly code: string;
    readonly state: string;
    readonly redirectUri: string;
    readonly nonce: string;
  };
  mintSignedIdToken(params: {
    readonly issuerUrl: string;
    readonly claims: Readonly<Record<string, unknown>>;
    readonly signingKey?: MockOidcSigningKey;
    readonly headerOverride?: Readonly<Record<string, unknown>>;
  }): Promise<string>;
  mintForgedOrAttackToken(params: {
    readonly mode: "alg_none" | "alg_hs256" | "forged_sig";
    readonly kid: string;
    readonly algHeader?: string;
    readonly claims: Readonly<Record<string, unknown>>;
    readonly hsSecret?: string;
  }): Promise<string>;
  handleFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null>;
}

async function generateMockSigningKey(
  alg: "RS256" | "ES256",
  kid: string
): Promise<MockOidcSigningKey> {
  if (alg === "RS256") {
    const pair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256"
      },
      true,
      ["sign", "verify"]
    )) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    return {
      kid,
      alg: "RS256",
      privateKey: pair.privateKey,
      publicJwk: { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", use: "sig", kid }
    };
  }
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return {
    kid,
    alg: "ES256",
    privateKey: pair.privateKey,
    publicJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, alg: "ES256", use: "sig", kid }
  };
}

export function createMockOidcIdp(): MockOidcIdpHandle {
  const providers = new Map<string, MockOidcProviderProfile>();
  const keysByIssuer = new Map<string, MockOidcSigningKey[]>();
  const activeKeyByIssuer = new Map<string, MockOidcSigningKey>();
  const authCodes = new Map<string, MockOidcIssuedAuthCode>();
  const dnsTxtRecords = new Map<string, string[]>();
  let codeCounter = 0;

  const jsonRes = (data: unknown, status = 200, ct = "application/json"): Response =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": ct } });

  const mintSignedIdToken: MockOidcIdpHandle["mintSignedIdToken"] = async (params) => {
    const cleanIss = params.issuerUrl.replace(/\/+$/, "");
    const key = params.signingKey ?? activeKeyByIssuer.get(cleanIss);
    if (!key) throw new Error(`Mock IdP signing key not registered for ${cleanIss}`);
    const header = params.headerOverride ?? { typ: "JWT", alg: key.alg, kid: key.kid };
    const hB64 = b64UrlEncode(new TextEncoder().encode(JSON.stringify(header)));
    const pB64 = b64UrlEncode(new TextEncoder().encode(JSON.stringify(params.claims)));
    const signingInput = new TextEncoder().encode(`${hB64}.${pB64}`);
    const signAlg =
      key.alg === "RS256" ? "RSASSA-PKCS1-v1_5" : ({ name: "ECDSA", hash: "SHA-256" } as const);
    const sigBuf = await crypto.subtle.sign(signAlg, key.privateKey, toAb(signingInput));
    return `${hB64}.${pB64}.${b64UrlEncode(new Uint8Array(sigBuf))}`;
  };

  const mintForgedOrAttackToken: MockOidcIdpHandle["mintForgedOrAttackToken"] = async (params) => {
    const pB64 = b64UrlEncode(new TextEncoder().encode(JSON.stringify(params.claims)));
    if (params.mode === "alg_none") {
      const hB64 = b64UrlEncode(
        new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "none", kid: params.kid }))
      );
      return `${hB64}.${pB64}.`;
    }
    if (params.mode === "alg_hs256") {
      const hB64 = b64UrlEncode(
        new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "HS256", kid: params.kid }))
      );
      const secretBytes = new TextEncoder().encode(
        params.hsSecret ?? "client_secret_confusion_key"
      );
      const hKey = await crypto.subtle.importKey(
        "raw",
        toAb(secretBytes),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign(
        "HMAC",
        hKey,
        toAb(new TextEncoder().encode(`${hB64}.${pB64}`))
      );
      return `${hB64}.${pB64}.${b64UrlEncode(new Uint8Array(sig))}`;
    }
    const hB64 = b64UrlEncode(
      new TextEncoder().encode(
        JSON.stringify({ typ: "JWT", alg: params.algHeader ?? "ES256", kid: params.kid })
      )
    );
    const badSig = crypto.getRandomValues(
      new Uint8Array((params.algHeader ?? "ES256") === "RS256" ? 256 : 64)
    );
    return `${hB64}.${pB64}.${b64UrlEncode(badSig)}`;
  };

  return {
    keysByIssuer,
    dnsTxtRecords,

    async registerProvider(profile) {
      const iss = profile.issuerUrl.replace(/\/+$/, "");
      providers.set(iss, { ...profile, issuerUrl: iss });
      const key = await generateMockSigningKey(
        profile.defaultAlg,
        `kid_${profile.defaultAlg.toLowerCase()}_v1`
      );
      keysByIssuer.set(iss, [key]);
      activeKeyByIssuer.set(iss, key);
      return key;
    },

    async rotateSigningKey(issuerUrl, alg, newKid, keepOldPublic = false) {
      const iss = issuerUrl.replace(/\/+$/, "");
      const next = await generateMockSigningKey(alg, newKid);
      const prev = keysByIssuer.get(iss) ?? [];
      keysByIssuer.set(iss, keepOldPublic ? [next, ...prev] : [next]);
      activeKeyByIssuer.set(iss, next);
      return next;
    },

    setDnsTxt(fqdn, values) {
      dnsTxtRecords.set(fqdn.trim().toLowerCase().replace(/\.$/, ""), [...values]);
    },

    issueAuthorizationCode({ authorizeUrl, claimsOverride, customIdToken }) {
      const u = new URL(authorizeUrl);
      let matchedIss = "";
      for (const iss of providers.keys()) {
        if (authorizeUrl.startsWith(iss) || u.origin === new URL(iss).origin) {
          if (authorizeUrl.startsWith(`${iss}/authorize`)) {
            matchedIss = iss;
            break;
          }
        }
      }
      if (!matchedIss) throw new Error(`Unregistered Mock IdP authorize URL: ${authorizeUrl}`);
      if (u.searchParams.get("response_type") !== "code")
        throw new Error("Expected response_type=code");
      if (u.searchParams.get("response_mode") !== "query")
        throw new Error("Expected response_mode=query");
      if (u.searchParams.get("code_challenge_method") !== "S256")
        throw new Error("Expected PKCE S256");

      const clientId = u.searchParams.get("client_id") ?? "";
      const redirectUri = u.searchParams.get("redirect_uri") ?? "";
      const state = u.searchParams.get("state") ?? "";
      const nonce = u.searchParams.get("nonce") ?? "";
      const codeChallenge = u.searchParams.get("code_challenge") ?? "";
      codeCounter += 1;
      const code = `mock_oidc_code_${codeCounter}_${b64UrlEncode(crypto.getRandomValues(new Uint8Array(12)))}`;
      authCodes.set(code, {
        code,
        issuerUrl: matchedIss,
        clientId,
        redirectUri,
        codeChallenge,
        nonce,
        ...(claimsOverride ? { claimsOverride } : {}),
        ...(customIdToken ? { customIdToken } : {})
      });
      return { code, state, redirectUri, nonce };
    },

    mintSignedIdToken,
    mintForgedOrAttackToken,

    async handleFetch(input, init) {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);

      // 1. Simulated Cloudflare DoH TXT Responder
      if (u.origin === "https://cloudflare-dns.com" && u.pathname === "/dns-query") {
        const qName = (u.searchParams.get("name") ?? "").trim().toLowerCase().replace(/\.$/, "");
        const txts = dnsTxtRecords.get(qName) ?? [];
        return jsonRes(
          {
            Status: 0,
            Answer: txts.map((val) => ({ name: qName, type: 16, TTL: 60, data: `"${val}"` }))
          },
          200,
          "application/dns-json"
        );
      }

      // 2. Simulated OIDC Discovery, JWKS, and Token Exchange Endpoints
      for (const [iss, prof] of providers.entries()) {
        if (urlStr === `${iss}/.well-known/openid-configuration`) {
          return jsonRes({
            issuer: iss,
            authorization_endpoint: `${iss}/authorize`,
            token_endpoint: `${iss}/token`,
            jwks_uri: `${iss}/jwks`,
            response_types_supported: ["code"],
            response_modes_supported: ["query"],
            id_token_signing_alg_values_supported: ["RS256", "ES256"],
            code_challenge_methods_supported: ["S256"]
          });
        }
        if (urlStr === `${iss}/jwks`) {
          const keys = (keysByIssuer.get(iss) ?? []).map((k) => k.publicJwk);
          return jsonRes({ keys }, 200, "application/jwk-set+json");
        }
        if (urlStr === `${iss}/token`) {
          const rawBody =
            typeof init?.body === "string"
              ? init.body
              : input instanceof Request
                ? await input.text()
                : "";
          const params = new URLSearchParams(rawBody);
          const code = params.get("code") ?? "";
          const verifier = params.get("code_verifier") ?? "";
          const clientId = params.get("client_id") ?? "";
          const clientSecret = params.get("client_secret") ?? "";
          const redirectUri = params.get("redirect_uri") ?? "";
          const entry = authCodes.get(code);
          authCodes.delete(code);

          if (
            !entry ||
            entry.issuerUrl !== iss ||
            clientId !== prof.clientId ||
            clientSecret !== prof.clientSecret ||
            redirectUri !== entry.redirectUri
          ) {
            return jsonRes({ error: "invalid_grant" }, 400);
          }
          const computedChallenge = await sha256B64Url(verifier);
          if (computedChallenge !== entry.codeChallenge) {
            return jsonRes({ error: "invalid_grant", error_description: "PKCE mismatch" }, 400);
          }
          if (entry.customIdToken) {
            return jsonRes({
              token_type: "Bearer",
              expires_in: 3600,
              access_token: "mock_discarded_access_token_secret_999",
              id_token: entry.customIdToken
            });
          }

          const nowSec = Math.floor(Date.now() / 1_000);
          const baseClaims: Record<string, unknown> = prof.isEntraId
            ? {
                iss,
                aud: prof.clientId,
                iat: nowSec,
                nbf: nowSec - 5,
                exp: nowSec + 3600,
                nonce: entry.nonce,
                tid: prof.entraTenantId,
                oid: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333",
                sub: "pairwise_entra_sub_01",
                preferred_username: "qa.lead@wnco.com",
                name: "M. VANCE"
              }
            : {
                iss,
                aud: prof.clientId,
                iat: nowSec,
                nbf: nowSec - 5,
                exp: nowSec + 3600,
                nonce: entry.nonce,
                sub: "okta_uid_00u88412swa",
                email: "ops.auditor@dal-tech.example",
                email_verified: true,
                name: "R. GOMEZ"
              };
          const mergedClaims = { ...baseClaims, ...(entry.claimsOverride ?? {}) };
          for (const [k, v] of Object.entries(mergedClaims)) {
            if (v === undefined) delete mergedClaims[k];
          }
          const idToken = await mintSignedIdToken({ issuerUrl: iss, claims: mergedClaims });
          return jsonRes({
            token_type: "Bearer",
            expires_in: 3600,
            access_token: "mock_discarded_access_token_secret_999",
            id_token: idToken
          });
        }
      }
      return null;
    }
  };
}
