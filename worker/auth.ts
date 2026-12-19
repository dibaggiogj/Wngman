import { timingSafeEqualStrings, verifyDownLockToken } from "./auth-crypto";
import {
  clearPassSpaceAuthCachesForTests,
  evaluateSpacePolicyAccess,
  getCachedCrewSpacePolicy,
  getCachedPassInspection
} from "./auth-space-policy";
import {
  getAdminDoStub,
  normalizeAppEnv,
  spaceIdToOperationalGroupId,
  type CompactPolicyMapDto,
  type SignedTokenPayload,
  type WorkerEnv
} from "./types";

export * from "./auth-crypto";
export * from "./auth-space-policy";

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_RATE_BUCKETS = 4_096;
const rateBuckets = new Map<string, RateBucket>();

export function isAllowedAdminEmail(emailRaw: string, env: WorkerEnv): boolean {
  const candidate = emailRaw.trim().toLowerCase();
  const rawList = (env.ADMIN_EMAILS ?? "").trim();
  if (!candidate || !rawList) return false;

  const allowed = rawList
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  let matched = false;
  for (const entry of allowed) {
    if (timingSafeEqualStrings(candidate, entry)) {
      matched = true;
    }
  }
  return matched;
}

export function resolveDedicatedAdminJwtSecret(
  env: WorkerEnv
):
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly code: string; readonly error: string } {
  const adminSecret = (env.ADMIN_JWT_SECRET ?? "").trim();
  const crewSecret = (env.JWT_SECRET ?? "").trim();
  if (adminSecret.length < 16) {
    return {
      ok: false,
      code: "ADMIN_SECRET_UNCONFIGURED",
      error: "DEDICATED ADMIN_JWT_SECRET NOT CONFIGURED"
    };
  }
  if (crewSecret && timingSafeEqualStrings(adminSecret, crewSecret)) {
    return {
      ok: false,
      code: "ADMIN_SECRET_UNCONFIGURED",
      error: "ADMIN_JWT_SECRET MUST BE DISTINCT FROM JWT_SECRET"
    };
  }
  return { ok: true, secret: adminSecret };
}

export function evaluateGroupTokenAccess(
  policyMap: CompactPolicyMapDto,
  tokenGroupId: string | undefined,
  tokenVersion: number | undefined,
  nowMs = Date.now()
):
  | {
      readonly ok: true;
      readonly groupId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    } {
  if (policyMap.unavailable) {
    return {
      ok: false,
      status: 503,
      code: "AUTH_UNAVAILABLE",
      error: "CREW POLICY TEMPORARILY UNAVAILABLE"
    };
  }
  const resolvedGroupId = tokenGroupId?.trim().toUpperCase() || policyMap.defaultGroupId;
  const policy = resolvedGroupId ? policyMap.groups[resolvedGroupId] : undefined;
  if (!policy) {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "INVALID CREW ACCESS TOKEN"
    };
  }
  if (policy.status === "SUSPENDED") {
    return { ok: false, status: 403, code: "CREW_GROUP_SUSPENDED", error: "CREW ACCESS SUSPENDED" };
  }
  if (policy.status !== "ACTIVE") {
    return { ok: false, status: 403, code: "CREW_TOKEN_REVOKED", error: "CREW ACCESS REVOKED" };
  }
  const ver = tokenVersion ?? 1;
  if (ver === policy.activeVersion) {
    return { ok: true, groupId: policy.groupId, isGrace: false, graceExpiresAt: null };
  }
  if (
    policy.graceVersion !== null &&
    ver === policy.graceVersion &&
    policy.graceExpiresAt !== null &&
    nowMs < policy.graceExpiresAt
  ) {
    return {
      ok: true,
      groupId: policy.groupId,
      isGrace: true,
      graceExpiresAt: policy.graceExpiresAt
    };
  }
  return {
    ok: false,
    status: 403,
    code: "CREW_TOKEN_REVOKED",
    error: "CREW QR ROTATED — SCAN UPDATED CREW QR"
  };
}

export async function evaluateUnifiedTenantPolicy(
  env: WorkerEnv,
  loadGroupPolicyMap: () => Promise<CompactPolicyMapDto>,
  groupIdRaw: string,
  tokenVersion: number | undefined,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly groupId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    }
> {
  const cleanGroup = groupIdRaw.trim().toUpperCase();
  if (cleanGroup.startsWith("P_")) {
    return { ok: true, groupId: cleanGroup, isGrace: false, graceExpiresAt: null };
  }
  if (cleanGroup.startsWith("SPC_")) {
    const spacePolicy = await getCachedCrewSpacePolicy(env, cleanGroup, nowMs);
    const check = evaluateSpacePolicyAccess(spacePolicy, tokenVersion, nowMs);
    if (!check.ok) return check;
    return {
      ok: true,
      groupId: check.spaceId,
      isGrace: check.isGrace,
      graceExpiresAt: check.graceExpiresAt
    };
  }
  const policyMap = await loadGroupPolicyMap();
  return evaluateGroupTokenAccess(policyMap, cleanGroup, tokenVersion, nowMs);
}

export async function verifyCrewRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  policyMap: CompactPolicyMapDto,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly payload: SignedTokenPayload;
      readonly groupId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    }
> {
  const secret = (env.JWT_SECRET ?? "").trim();
  if (secret.length < 16) {
    return {
      ok: false,
      status: 503,
      code: "AUTH_UNCONFIGURED",
      error: "CREW AUTHENTICATION NOT CONFIGURED"
    };
  }

  if (url.searchParams.has("token")) {
    return {
      ok: false,
      status: 401,
      code: "CREW_QUERY_TOKEN_FORBIDDEN",
      error: "QUERY TOKEN FORBIDDEN — USE HEADER AUTH"
    };
  }

  const rawToken = request.headers.get("X-DownLock-Crew-Token")?.trim() ?? "";

  if (!rawToken) {
    return {
      ok: false,
      status: 401,
      code: "CREW_TOKEN_MISSING",
      error: "CREW INVITE QR REQUIRED"
    };
  }

  const verified = await verifyDownLockToken(rawToken, secret, nowMs);
  if (!verified || verified.role !== "crew") {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "INVALID CREW ACCESS TOKEN"
    };
  }

  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  if (verified.env && verified.env !== expectedEnv) {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "CROSS-ENVIRONMENT CREW TOKEN REJECTED"
    };
  }

  if (verified.typ !== "crew_session") {
    return {
      ok: false,
      status: 403,
      code: "CREW_INVITE_NOT_SESSION",
      error: "CREW SESSION UPGRADE REQUIRED — RE-SCAN CREW QR"
    };
  }

  const pinnedDeviceId = typeof verified.deviceId === "string" ? verified.deviceId.trim() : "";
  if (pinnedDeviceId.length < 3 || typeof verified.exp !== "number" || nowMs > verified.exp) {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "INVALID OR EXPIRED CREW SESSION"
    };
  }

  if (verified.passId) {
    const inspect = await getCachedPassInspection(env, verified.passId, pinnedDeviceId, nowMs);
    if (inspect.unavailable) {
      return {
        ok: false,
        status: 503,
        code: "AUTH_UNAVAILABLE",
        error: "PASS POLICY TEMPORARILY UNAVAILABLE"
      };
    }
    if (
      !inspect.found ||
      !inspect.pass ||
      !inspect.deviceBound ||
      inspect.pass.status !== "active" ||
      nowMs >= inspect.pass.expiresAt ||
      (verified.passVer ?? 1) !== inspect.pass.passVer
    ) {
      return {
        ok: false,
        status: 403,
        code: "CREW_TOKEN_REVOKED",
        error: "PASS EXPIRED OR REVOKED"
      };
    }

    const spaceId = verified.spaceId || `personal:${verified.passId}`;
    const spaceType = verified.spaceType ?? "PERSONAL";
    if (spaceType === "BYOP") {
      const spacePolicy = await getCachedCrewSpacePolicy(env, spaceId, nowMs);
      const spaceCheck = evaluateSpacePolicyAccess(spacePolicy, verified.spaceVer, nowMs);
      if (!spaceCheck.ok) return spaceCheck;
      return {
        ok: true,
        payload: { ...verified, v: verified.spaceVer ?? 1 },
        groupId: spaceIdToOperationalGroupId(spaceCheck.spaceId, "BYOP"),
        isGrace: spaceCheck.isGrace,
        graceExpiresAt: spaceCheck.graceExpiresAt
      };
    }
    if (spaceType === "SPONSORED") {
      const sponsoredCheck = evaluateGroupTokenAccess(
        policyMap,
        spaceId,
        verified.spaceVer ?? verified.v,
        nowMs
      );
      if (!sponsoredCheck.ok) return sponsoredCheck;
      return {
        ok: true,
        payload: { ...verified, v: verified.spaceVer ?? verified.v ?? 1 },
        groupId: sponsoredCheck.groupId,
        isGrace: sponsoredCheck.isGrace,
        graceExpiresAt: sponsoredCheck.graceExpiresAt
      };
    }
    return {
      ok: true,
      payload: { ...verified, v: 1 },
      groupId: spaceIdToOperationalGroupId(spaceId, "PERSONAL"),
      isGrace: false,
      graceExpiresAt: null
    };
  }

  const groupCheck = evaluateGroupTokenAccess(policyMap, verified.g, verified.v, nowMs);
  if (!groupCheck.ok) {
    return groupCheck;
  }

  return {
    ok: true,
    payload: verified,
    groupId: groupCheck.groupId,
    isGrace: groupCheck.isGrace,
    graceExpiresAt: groupCheck.graceExpiresAt
  };
}

export async function verifyAdminRequest(
  request: Request,
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<
  | { readonly ok: true; readonly email: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const secretCheck = resolveDedicatedAdminJwtSecret(env);
  if (!secretCheck.ok) {
    return {
      ok: false,
      status: 503,
      code: secretCheck.code,
      error: secretCheck.error
    };
  }

  const token = request.headers.get("X-DownLock-Admin-Token")?.trim() ?? "";
  if (!token) {
    if (request.headers.get("X-DownLock-Portal-Token")?.trim()) {
      return {
        ok: false,
        status: 403,
        code: "PORTAL_FORBIDDEN_ON_ADMIN",
        error: "PORTAL SESSION FORBIDDEN ON OWNER ADMIN ROUTES"
      };
    }
    return {
      ok: false,
      status: 401,
      code: "ADMIN_TOKEN_MISSING",
      error: "ADMIN SESSION REQUIRED"
    };
  }

  const payload = await verifyDownLockToken(token, secretCheck.secret, nowMs);
  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  if (
    !payload ||
    payload.role !== "admin" ||
    typeof payload.exp !== "number" ||
    nowMs > payload.exp ||
    (payload.env && payload.env !== expectedEnv) ||
    !payload.email ||
    !isAllowedAdminEmail(payload.email, env)
  ) {
    return {
      ok: false,
      status: 403,
      code: "ADMIN_TOKEN_INVALID",
      error: "UNAUTHORIZED ADMIN SESSION"
    };
  }

  try {
    const adminStub = getAdminDoStub(env);
    const stateRes = await adminStub.fetch("https://internal/admin-auth/state");
    if (!stateRes.ok) {
      return {
        ok: false,
        status: 503,
        code: "ADMIN_AUTH_UNAVAILABLE",
        error: "ADMIN SESSION STORE UNAVAILABLE"
      };
    }
    const stateJson = (await stateRes.json()) as { sessionVersion?: number };
    const activeSv = Math.max(1, Number(stateJson.sessionVersion) || 1);
    if ((payload.sv ?? 1) !== activeSv) {
      return {
        ok: false,
        status: 403,
        code: "ADMIN_TOKEN_REVOKED",
        error: "ADMIN SESSION LOCKED OR EXPIRED"
      };
    }
  } catch {
    return {
      ok: false,
      status: 503,
      code: "ADMIN_AUTH_UNAVAILABLE",
      error: "ADMIN SESSION STORE UNAVAILABLE"
    };
  }

  return { ok: true, email: payload.email };
}

function enforceRateBucketsBound(nowMs: number): void {
  if (rateBuckets.size < MAX_RATE_BUCKETS) return;
  for (const [k, v] of rateBuckets.entries()) {
    if (nowMs >= v.resetAt) rateBuckets.delete(k);
  }
  while (rateBuckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = rateBuckets.keys().next().value;
    if (!oldestKey) break;
    rateBuckets.delete(oldestKey);
  }
}

export function checkEdgeRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs = 60_000,
  nowMs = Date.now()
): boolean {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) {
    rateBuckets.delete(bucketKey);
    enforceRateBucketsBound(nowMs);
    rateBuckets.set(bucketKey, { count: 1, resetAt: nowMs + windowMs });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  rateBuckets.delete(bucketKey);
  rateBuckets.set(bucketKey, existing);
  return true;
}

export function isRateBucketExhausted(
  bucketKey: string,
  maxFailures: number,
  nowMs = Date.now()
): boolean {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) return false;
  return existing.count >= maxFailures;
}

export function recordRateBucketFailure(
  bucketKey: string,
  windowMs: number,
  nowMs = Date.now()
): void {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) {
    rateBuckets.delete(bucketKey);
    enforceRateBucketsBound(nowMs);
    rateBuckets.set(bucketKey, { count: 1, resetAt: nowMs + windowMs });
    return;
  }
  existing.count += 1;
  rateBuckets.delete(bucketKey);
  rateBuckets.set(bucketKey, existing);
}

export function clearEdgeRateLimitsForTests(): void {
  rateBuckets.clear();
  clearPassSpaceAuthCachesForTests();
}
