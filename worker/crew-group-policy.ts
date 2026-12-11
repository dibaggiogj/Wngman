import { inflateSync } from "fflate";
import { z } from "zod";
import { base64UrlDecode } from "./auth";
import {
  DEVICE_CHECKIN_THROTTLE_MS,
  GROUP_POLICY_CACHE_TTL_MS,
  buildEnvCacheUrl,
  getAdminDoStub,
  normalizeAppEnv,
  type CompactPolicyMapDto,
  type SendTemplateRecord,
  type WorkerEnv
} from "./types";

const GROUP_ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_QR_INFLATED_BYTES = 8_192;
const POLICY_FAILSAFE_GRACE_MS = 5 * 60 * 1000;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr32(v: number, n: number): number {
  return (v >>> n) | (v << (32 - n));
}

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export function hashNormalizedBackupCode(normalizedCode: string): string {
  return sha256HexSync(`downlock-backup-code:v1:${normalizedCode}`);
}

export const DEFAULT_SEND_TEMPLATE: SendTemplateRecord = {
  subject: "DOWNLOCK HUD — CREW ACCESS QR UPDATE (REV {{REV}})",
  body: [
    "CREW ACCESS HAS BEEN UPDATED TO REV {{REV}}.",
    "",
    "1. OPEN {{APP_URL}} -> CREW LOBBIES",
    "2. TAP SCAN CREW QR TO SCAN THE ATTACHED QR CODE (OR ENTER BACKUP CODE: {{BACKUP_CODE}})",
    "3. PREVIOUS QR ACCESS REMAINS ACTIVE FOR {{GRACE_DAYS}} DAYS (UNTIL {{GRACE_DEADLINE}})."
  ].join("\n"),
  updatedAt: 0
};

export const CrewUnlockBodySchema = z.object({
  inviteCode: z.string().max(4096).optional(),
  qrPayload: z.string().max(4096).optional(),
  deviceId: z.string().trim().min(3).max(64),
  currentGroupId: z.string().max(24).optional(),
  confirmSwitch: z.boolean().optional()
});

export const CrewCheckinBodySchema = z.object({
  deviceId: z.string().trim().max(64).optional()
});

export const AdminCreateGroupSchema = z.object({
  label: z.string().trim().min(1).max(80),
  graceDays: z.number().int().min(0).max(90).optional(),
  backupCode: z.string().trim().max(40).optional(),
  contacts: z.array(z.string().trim().email().max(120)).max(25).optional(),
  headcountLimit: z.number().int().min(0).max(1_000_000).optional(),
  blockOverLimit: z.boolean().optional(),
  notes: z.string().max(1000).optional()
});

export const AdminUpdateGroupSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  graceDays: z.number().int().min(0).max(90).optional(),
  backupCode: z.string().trim().max(40).optional(),
  contacts: z.array(z.string().trim().email().max(120)).max(25).optional(),
  headcountLimit: z.number().int().min(0).max(1_000_000).optional(),
  blockOverLimit: z.boolean().optional(),
  status: z.enum(["ACTIVE", "SUSPENDED", "ARCHIVED"]).optional(),
  notes: z.string().max(1000).optional()
});

export const AdminRotateGroupSchema = z.object({
  graceDays: z.number().int().min(0).max(90).optional()
});

export const AdminSendTemplateSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000)
});

export const AdminApiSettingsUpdateSchema = z.object({
  provider: z.enum(["APIMARKET", "RAPIDAPI", "DIRECT"]).optional(),
  monthlyUnitCap: z.number().min(100).max(5_000_000).optional(),
  fidsCacheMinutes: z.number().min(1).max(120).optional(),
  tailCacheMinutes: z.number().min(1).max(60).optional()
});

const isolatePolicyCacheByEnv = new Map<
  string,
  {
    readonly data: CompactPolicyMapDto;
    readonly expiresAt: number;
  }
>();
const lastKnownGoodPolicyByEnv = new Map<
  string,
  {
    readonly data: CompactPolicyMapDto;
    readonly savedAt: number;
  }
>();
const inflightPolicyFetchByEnv = new Map<string, Promise<CompactPolicyMapDto>>();

const deviceCheckinThrottleMap = new Map<string, number>();

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

export function normalizeBackupCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, "");
}

export function formatBackupCodeDisplay(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function isValidManualBackupCode(raw: string): boolean {
  return /^[A-Z0-9]{8,32}$/.test(normalizeBackupCode(raw));
}

export function generateOpaqueGroupId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += GROUP_ID_ALPHABET[bytes[i]! & 31];
  }
  return out;
}

/**
 * Generates a high-entropy 50-bit backup code (`WNG-XXXXX-XXXXX`) using 10
 * unbiased characters from the 32-symbol unambiguous alphabet (32^10 = 2^50).
 */
export function generateReadableBackupCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let chars = "";
  for (let i = 0; i < 10; i++) {
    chars += GROUP_ID_ALPHABET[bytes[i]! & 31];
  }
  return `WNG-${chars.slice(0, 5)}-${chars.slice(5, 10)}`;
}

export function unpackCrewInviteQrToken(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (trimmed.startsWith("wng_")) return trimmed;
  if (!trimmed.startsWith("WNGCREW2:")) return null;

  const body = trimmed.slice("WNGCREW2:".length);
  try {
    let jsonText = "";
    if (body.startsWith("{")) {
      jsonText = body;
    } else if (body.startsWith("Z:")) {
      const compressed = base64UrlDecode(body.slice(2));
      const inflated = inflateSync(compressed, {
        out: new Uint8Array(MAX_QR_INFLATED_BYTES)
      });
      let end = inflated.length;
      while (end > 0 && inflated[end - 1] === 0) end -= 1;
      jsonText = new TextDecoder().decode(inflated.subarray(0, end));
    } else {
      const cleanB64 = body.startsWith("J:") ? body.slice(2) : body;
      jsonText = new TextDecoder().decode(base64UrlDecode(cleanB64));
    }
    const parsed = JSON.parse(jsonText) as { k?: unknown };
    const tok = typeof parsed.k === "string" ? parsed.k.trim() : "";
    return tok.startsWith("wng_") ? tok : null;
  } catch {
    return null;
  }
}

export async function getCachedGroupPolicyMap(
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<CompactPolicyMapDto> {
  const envKey = normalizeAppEnv(env.APP_ENV);
  const memHit = isolatePolicyCacheByEnv.get(envKey);
  if (memHit && nowMs < memHit.expiresAt) {
    return memHit.data;
  }

  const inflight = inflightPolicyFetchByEnv.get(envKey);
  if (inflight) {
    return inflight;
  }

  const fetchPromise = (async (): Promise<CompactPolicyMapDto> => {
    const edgeCache = getEdgeCache();
    const cacheReq = new Request(
      buildEnvCacheUrl(env.APP_ENV, "crew-policy-map/v2")
    );
    if (edgeCache) {
      const hit = await edgeCache.match(cacheReq);
      if (hit) {
        const parsed = (await hit.json().catch(() => null)) as
          | (CompactPolicyMapDto & { readonly cachedAt?: number })
          | null;
        if (parsed && parsed.groups && Object.keys(parsed.groups).length > 0) {
          const ageHeaderMs = Math.max(0, Number(hit.headers.get("Age") ?? "0")) * 1_000;
          const embeddedAgeMs =
            typeof parsed.cachedAt === "number" && parsed.cachedAt > 0
              ? Math.max(0, nowMs - parsed.cachedAt)
              : 0;
          const effectiveAgeMs = Math.max(ageHeaderMs, embeddedAgeMs);
          const remainingMs = Math.max(
            1_000,
            GROUP_POLICY_CACHE_TTL_MS - effectiveAgeMs
          );
          const cleanMap: CompactPolicyMapDto = {
            defaultGroupId: parsed.defaultGroupId,
            groups: parsed.groups
          };
          isolatePolicyCacheByEnv.set(envKey, {
            data: cleanMap,
            expiresAt: nowMs + remainingMs
          });
          lastKnownGoodPolicyByEnv.set(envKey, {
            data: cleanMap,
            savedAt: nowMs
          });
          return cleanMap;
        }
      }
    }

    const fallbackOnDoError = (): CompactPolicyMapDto => {
      const lkg = lastKnownGoodPolicyByEnv.get(envKey);
      if (lkg && nowMs - lkg.savedAt <= POLICY_FAILSAFE_GRACE_MS) {
        isolatePolicyCacheByEnv.set(envKey, {
          data: lkg.data,
          expiresAt: nowMs + 5_000
        });
        return lkg.data;
      }
      return { defaultGroupId: "", groups: {}, unavailable: true };
    };

    try {
      const stub = getAdminDoStub(env);
      const res = await stub.fetch("https://internal/groups/policy-map");
      if (!res.ok) {
        return fallbackOnDoError();
      }
      const data = (await res.json()) as Partial<CompactPolicyMapDto>;
      if (!data.groups || Object.keys(data.groups).length === 0) {
        return fallbackOnDoError();
      }
      const normalized: CompactPolicyMapDto = {
        defaultGroupId: data.defaultGroupId ?? "DEFAULT",
        groups: data.groups
      };

      isolatePolicyCacheByEnv.set(envKey, {
        data: normalized,
        expiresAt: nowMs + GROUP_POLICY_CACHE_TTL_MS
      });
      lastKnownGoodPolicyByEnv.set(envKey, {
        data: normalized,
        savedAt: nowMs
      });

      if (edgeCache) {
        await edgeCache
          .put(
            cacheReq,
            new Response(JSON.stringify({ ...normalized, cachedAt: nowMs }), {
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": `public, max-age=${Math.floor(
                  GROUP_POLICY_CACHE_TTL_MS / 1000
                )}`
              }
            })
          )
          .catch(() => {});
      }
      return normalized;
    } catch {
      return fallbackOnDoError();
    }
  })();

  inflightPolicyFetchByEnv.set(envKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    if (inflightPolicyFetchByEnv.get(envKey) === fetchPromise) {
      inflightPolicyFetchByEnv.delete(envKey);
    }
  }
}

export async function invalidateGroupPolicyCache(appEnv?: string): Promise<void> {
  if (appEnv !== undefined) {
    const key = normalizeAppEnv(appEnv);
    isolatePolicyCacheByEnv.delete(key);
    lastKnownGoodPolicyByEnv.delete(key);
  } else {
    isolatePolicyCacheByEnv.clear();
    lastKnownGoodPolicyByEnv.clear();
  }
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    const envs = appEnv !== undefined ? [appEnv] : ["production", "staging", "dev"];
    await Promise.all(
      envs.map((e) =>
        edgeCache
          .delete(new Request(buildEnvCacheUrl(e, "crew-policy-map/v2")))
          .catch(() => {})
      )
    );
  }
}

export async function shouldThrottleDeviceCheckin(
  groupId: string,
  deviceId: string,
  nowMs = Date.now(),
  appEnv?: string,
  ctx?: ExecutionContext
): Promise<boolean> {
  const envKey = normalizeAppEnv(appEnv);
  if (deviceCheckinThrottleMap.size > 5_000) {
    for (const [k, ts] of deviceCheckinThrottleMap.entries()) {
      if (nowMs - ts >= DEVICE_CHECKIN_THROTTLE_MS) {
        deviceCheckinThrottleMap.delete(k);
      }
    }
  }
  const key = `${envKey}:${groupId}:${deviceId}`;
  const prev = deviceCheckinThrottleMap.get(key);
  if (prev !== undefined && nowMs - prev < DEVICE_CHECKIN_THROTTLE_MS) {
    return true;
  }

  const edgeCache = getEdgeCache();
  const cacheReq = new Request(
    buildEnvCacheUrl(
      appEnv,
      `device-checkin/v1/${encodeURIComponent(groupId)}/${encodeURIComponent(deviceId)}`
    )
  );
  if (edgeCache) {
    const hit = await edgeCache.match(cacheReq);
    if (hit) {
      deviceCheckinThrottleMap.set(key, nowMs);
      return true;
    }
  }

  deviceCheckinThrottleMap.set(key, nowMs);
  if (edgeCache) {
    const putPromise = edgeCache
      .put(
        cacheReq,
        new Response(JSON.stringify({ ok: true, ts: nowMs }), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${Math.floor(
              DEVICE_CHECKIN_THROTTLE_MS / 1000
            )}`
          }
        })
      )
      .catch(() => {});
    if (ctx) ctx.waitUntil(putPromise);
    else await putPromise;
  }
  return false;
}

export function clearCrewGroupCachesForTests(): void {
  isolatePolicyCacheByEnv.clear();
  lastKnownGoodPolicyByEnv.clear();
  inflightPolicyFetchByEnv.clear();
  deviceCheckinThrottleMap.clear();
}
