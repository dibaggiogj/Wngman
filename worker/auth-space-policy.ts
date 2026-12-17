import { verifyDownLockToken } from "./auth-crypto";
import type { PassDto } from "./do-passes";
import {
  PASS_INSPECT_CACHE_TTL_MS,
  SPACE_POLICY_CACHE_TTL_MS,
  buildEnvCacheUrl,
  getAdminDoStub,
  getCrewSpaceStub,
  normalizeAppEnv,
  type CompactCrewSpacePolicy,
  type CrewSpaceType,
  type SignedTokenPayload,
  type WorkerEnv
} from "./types";

const isolateSpacePolicyCache = new Map<
  string,
  { readonly data: CompactCrewSpacePolicy; readonly expiresAt: number }
>();
const isolatePassInspectCache = new Map<
  string,
  {
    readonly found: boolean;
    readonly pass?: PassDto;
    readonly deviceBound: boolean;
    readonly expiresAt: number;
  }
>();

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

export function clearPassSpaceAuthCachesForTests(): void {
  isolateSpacePolicyCache.clear();
  isolatePassInspectCache.clear();
}

export function primeCachedPassInspection(
  appEnv: string | undefined,
  pass: PassDto,
  deviceId: string,
  nowMs = Date.now()
): void {
  const key = `${normalizeAppEnv(appEnv)}:${pass.passId}:${deviceId}`;
  isolatePassInspectCache.set(key, {
    found: true,
    pass,
    deviceBound: true,
    expiresAt: nowMs + PASS_INSPECT_CACHE_TTL_MS
  });
}

export function invalidatePassInspectionCache(passId?: string): void {
  if (!passId) {
    isolatePassInspectCache.clear();
    return;
  }
  const needle = `:${passId.trim().toUpperCase()}:`;
  for (const k of Array.from(isolatePassInspectCache.keys())) {
    if (k.includes(needle)) isolatePassInspectCache.delete(k);
  }
}

export async function getCachedPassInspection(
  env: WorkerEnv,
  passId: string,
  deviceId: string,
  nowMs = Date.now()
): Promise<{
  readonly found: boolean;
  readonly pass?: PassDto;
  readonly deviceBound: boolean;
  readonly unavailable?: boolean;
}> {
  const cleanPass = passId.trim().toUpperCase();
  const cleanDev = deviceId.trim();
  const key = `${normalizeAppEnv(env.APP_ENV)}:${cleanPass}:${cleanDev}`;
  const hit = isolatePassInspectCache.get(key);
  if (hit && nowMs < hit.expiresAt) {
    return hit;
  }
  try {
    const stub = getAdminDoStub(env);
    const res = await stub.fetch(
      `https://internal/passes/inspect?passId=${encodeURIComponent(cleanPass)}&deviceId=${encodeURIComponent(cleanDev)}`
    );
    if (!res.ok) return { found: false, deviceBound: false, unavailable: true };
    const data = (await res.json()) as {
      found?: boolean;
      pass?: PassDto;
      deviceBound?: boolean;
    };
    const entry = {
      found: Boolean(data.found && data.pass),
      ...(data.pass ? { pass: data.pass } : {}),
      deviceBound: Boolean(data.deviceBound),
      expiresAt: nowMs + PASS_INSPECT_CACHE_TTL_MS
    };
    if (isolatePassInspectCache.size > 4_096) isolatePassInspectCache.clear();
    isolatePassInspectCache.set(key, entry);
    return entry;
  } catch {
    return { found: false, deviceBound: false, unavailable: true };
  }
}

export async function getCachedCrewSpacePolicy(
  env: WorkerEnv,
  spaceIdRaw: string,
  nowMs = Date.now()
): Promise<CompactCrewSpacePolicy | null> {
  const spaceId = spaceIdRaw.trim().toUpperCase();
  const envSlug = normalizeAppEnv(env.APP_ENV);
  const memKey = `${envSlug}:${spaceId}`;
  const memHit = isolateSpacePolicyCache.get(memKey);
  if (memHit && nowMs < memHit.expiresAt) {
    return memHit.data;
  }

  const edgeCache = getEdgeCache();
  const cacheReq = new Request(
    buildEnvCacheUrl(
      env.APP_ENV,
      `space-policy/v1/${encodeURIComponent(spaceId)}`
    )
  );
  if (edgeCache) {
    const hit = await edgeCache.match(cacheReq);
    if (hit) {
      const parsed = (await hit.json().catch(() => null)) as
        | CompactCrewSpacePolicy
        | null;
      if (parsed && parsed.spaceId === spaceId) {
        isolateSpacePolicyCache.set(memKey, {
          data: parsed,
          expiresAt: nowMs + SPACE_POLICY_CACHE_TTL_MS
        });
        return parsed;
      }
    }
  }

  const stub = getCrewSpaceStub(env, `space:${spaceId}`);
  if (!stub) {
    return {
      spaceId,
      spaceType: "BYOP",
      creatorPassId: "",
      activeVersion: 1,
      graceVersion: null,
      graceExpiresAt: null,
      frozen: false,
      unavailable: true
    };
  }
  try {
    const res = await stub.fetch("https://internal/policy");
    if (res.status === 404) return null;
    if (!res.ok) {
      return {
        spaceId,
        spaceType: "BYOP",
        creatorPassId: "",
        activeVersion: 1,
        graceVersion: null,
        graceExpiresAt: null,
        frozen: false,
        unavailable: true
      };
    }
    const policy = (await res.json()) as CompactCrewSpacePolicy;
    if (isolateSpacePolicyCache.size > 4_096) isolateSpacePolicyCache.clear();
    isolateSpacePolicyCache.set(memKey, {
      data: policy,
      expiresAt: nowMs + SPACE_POLICY_CACHE_TTL_MS
    });
    if (edgeCache) {
      const maxAge = Math.floor(SPACE_POLICY_CACHE_TTL_MS / 1000);
      await edgeCache
        .put(
          cacheReq,
          new Response(JSON.stringify(policy), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${maxAge}`
            }
          })
        )
        .catch(() => {});
    }
    return policy;
  } catch {
    return {
      spaceId,
      spaceType: "BYOP",
      creatorPassId: "",
      activeVersion: 1,
      graceVersion: null,
      graceExpiresAt: null,
      frozen: false,
      unavailable: true
    };
  }
}

export async function invalidateCrewSpacePolicyCache(
  spaceIdRaw: string,
  appEnv?: string
): Promise<void> {
  const spaceId = spaceIdRaw.trim().toUpperCase();
  if (appEnv !== undefined) {
    isolateSpacePolicyCache.delete(`${normalizeAppEnv(appEnv)}:${spaceId}`);
  } else {
    for (const k of Array.from(isolateSpacePolicyCache.keys())) {
      if (k.endsWith(`:${spaceId}`)) isolateSpacePolicyCache.delete(k);
    }
  }
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    const envs =
      appEnv !== undefined ? [appEnv] : ["production", "staging", "dev"];
    await Promise.all(
      envs.map((e) =>
        edgeCache
          .delete(
            new Request(
              buildEnvCacheUrl(
                e,
                `space-policy/v1/${encodeURIComponent(spaceId)}`
              )
            )
          )
          .catch(() => {})
      )
    );
  }
}

export function evaluateSpacePolicyAccess(
  policy: CompactCrewSpacePolicy | null,
  tokenSpaceVer: number | undefined,
  nowMs = Date.now()
):
  | {
      readonly ok: true;
      readonly spaceId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    } {
  if (!policy) {
    return {
      ok: false,
      status: 403,
      code: "SPACE_NOT_FOUND",
      error: "CREW SPACE NOT FOUND"
    };
  }
  if (policy.unavailable) {
    return {
      ok: false,
      status: 503,
      code: "AUTH_UNAVAILABLE",
      error: "CREW SPACE POLICY TEMPORARILY UNAVAILABLE"
    };
  }
  if (policy.frozen) {
    return {
      ok: false,
      status: 403,
      code: "SPACE_FROZEN",
      error: "CREW SPACE ACCESS FROZEN"
    };
  }
  const ver = tokenSpaceVer ?? 1;
  if (ver === policy.activeVersion) {
    return {
      ok: true,
      spaceId: policy.spaceId,
      isGrace: false,
      graceExpiresAt: null
    };
  }
  if (
    policy.graceVersion !== null &&
    ver === policy.graceVersion &&
    policy.graceExpiresAt !== null &&
    nowMs < policy.graceExpiresAt
  ) {
    return {
      ok: true,
      spaceId: policy.spaceId,
      isGrace: true,
      graceExpiresAt: policy.graceExpiresAt
    };
  }
  return {
    ok: false,
    status: 403,
    code: "SPACE_QR_ROTATED",
    error: "CREW SPACE QR ROTATED — SCAN UPDATED CREW SPACE QR"
  };
}

export async function resolvePassActiveSpaceBinding(
  env: WorkerEnv,
  pass: PassDto
): Promise<{
  readonly activeSpaceId: string;
  readonly spaceType: CrewSpaceType;
  readonly spaceVer: number;
}> {
  const personalStub = getCrewSpaceStub(env, `space:personal:${pass.passId}`);
  if (personalStub) {
    const res = await personalStub
      .fetch(
        `https://internal/active-space?passId=${encodeURIComponent(pass.passId)}`
      )
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{
              found?: boolean;
              activeSpaceId?: string;
              spaceType?: CrewSpaceType;
              spaceVer?: number;
            }>)
          : null
      )
      .catch(() => null);
    if (res?.found && res.activeSpaceId) {
      return {
        activeSpaceId: res.activeSpaceId,
        spaceType:
          res.spaceType === "BYOP" || res.spaceType === "SPONSORED"
            ? res.spaceType
            : "PERSONAL",
        spaceVer: Math.max(1, Number(res.spaceVer) || 1)
      };
    }
  }
  if (pass.passType === "SPONSORED" && pass.sponsoredGroupId) {
    return {
      activeSpaceId: pass.sponsoredGroupId,
      spaceType: "SPONSORED",
      spaceVer: 1
    };
  }
  const fallbackSpace = pass.activeSpaceId || `personal:${pass.passId}`;
  const isByop = fallbackSpace.toUpperCase().startsWith("SPC_");
  return {
    activeSpaceId: fallbackSpace,
    spaceType: isByop ? "BYOP" : "PERSONAL",
    spaceVer: 1
  };
}

export async function verifyPassBearerRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly payload: SignedTokenPayload;
      readonly pass: PassDto;
      readonly deviceId: string;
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
      error: "PASS AUTHENTICATION NOT CONFIGURED"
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
      code: "PASS_TOKEN_MISSING",
      error: "ACTIVE PASS SESSION REQUIRED"
    };
  }
  const verified = await verifyDownLockToken(rawToken, secret, nowMs);
  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  const deviceId =
    typeof verified?.deviceId === "string" ? verified.deviceId.trim() : "";
  if (
    !verified ||
    verified.role !== "crew" ||
    verified.typ !== "crew_session" ||
    !verified.passId ||
    deviceId.length < 3 ||
    typeof verified.exp !== "number" ||
    nowMs > verified.exp ||
    (verified.env && verified.env !== expectedEnv)
  ) {
    return {
      ok: false,
      status: 403,
      code: "PASS_TOKEN_INVALID",
      error: "INVALID OR EXPIRED PASS SESSION"
    };
  }

  const inspect = await getCachedPassInspection(
    env,
    verified.passId,
    deviceId,
    nowMs
  );
  if (inspect.unavailable) {
    return {
      ok: false,
      status: 503,
      code: "AUTH_UNAVAILABLE",
      error: "PASS STORE TEMPORARILY UNAVAILABLE"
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
      code: "PASS_REVOKED",
      error: "PASS EXPIRED OR REVOKED"
    };
  }

  return {
    ok: true,
    payload: verified,
    pass: inspect.pass,
    deviceId
  };
}
