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
const BACKUP_WORDS = [
  "ALFA", "BRAVO", "DELTA", "ECHO", "FOXTROT", "GOLF", "HOTEL", "KILO",
  "LIMA", "MIKE", "OSCAR", "PAPA", "ROMEO", "SIERRA", "TANGO", "VICTOR",
  "XRAY", "YANKEE", "ZULU", "RAMP", "WING", "APRON", "GATE", "NOSE"
] as const;

const MAX_QR_INFLATED_BYTES = 8_192;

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
  deviceId: z.string().max(64).optional(),
  currentGroupId: z.string().max(24).optional(),
  confirmSwitch: z.boolean().optional()
});

export const CrewCheckinBodySchema = z.object({
  deviceId: z.string().trim().min(3).max(64)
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
    out += GROUP_ID_ALPHABET[bytes[i]! % GROUP_ID_ALPHABET.length];
  }
  return out;
}

export function generateReadableBackupCode(): string {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  const digits = 1000 + (rand[0]! % 9000);
  const word = BACKUP_WORDS[rand[1]! % BACKUP_WORDS.length]!;
  return `WNG-${digits}-${word}`;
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
          const cachedAt =
            typeof parsed.cachedAt === "number" && parsed.cachedAt > 0
              ? parsed.cachedAt
              : nowMs;
          const remainingMs = Math.max(
            1_000,
            Math.min(
              GROUP_POLICY_CACHE_TTL_MS,
              cachedAt + GROUP_POLICY_CACHE_TTL_MS - nowMs
            )
          );
          const cleanMap: CompactPolicyMapDto = {
            defaultGroupId: parsed.defaultGroupId,
            groups: parsed.groups
          };
          isolatePolicyCacheByEnv.set(envKey, {
            data: cleanMap,
            expiresAt: nowMs + remainingMs
          });
          return cleanMap;
        }
      }
    }

    const stub = getAdminDoStub(env);
    const res = await stub.fetch("https://internal/groups/policy-map");
    if (!res.ok) {
      return { defaultGroupId: "DEFAULT", groups: {} };
    }
    const data = (await res.json()) as Partial<CompactPolicyMapDto>;
    const normalized: CompactPolicyMapDto = {
      defaultGroupId: data.defaultGroupId ?? "DEFAULT",
      groups: data.groups ?? {}
    };

    isolatePolicyCacheByEnv.set(envKey, {
      data: normalized,
      expiresAt: nowMs + GROUP_POLICY_CACHE_TTL_MS
    });

    if (edgeCache && Object.keys(normalized.groups).length > 0) {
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
    isolatePolicyCacheByEnv.delete(normalizeAppEnv(appEnv));
  } else {
    isolatePolicyCacheByEnv.clear();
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
  inflightPolicyFetchByEnv.clear();
  deviceCheckinThrottleMap.clear();
}
