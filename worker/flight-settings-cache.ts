import { z } from "zod";
import { DEFAULT_TRIAL_SETTINGS } from "./do-passes";
import {
  API_SETTINGS_CACHE_TTL_MS,
  TRIAL_SETTINGS_CACHE_TTL_MS,
  buildEnvCacheUrl,
  getAdminDoStub,
  normalizeAppEnv,
  normalizeWorkerAircraftTail,
  type ApiSettingsRecord,
  type TrialDurationDays,
  type TrialSettingsRecord,
  type WorkerEnv
} from "./types";

export interface CompactApiSettingsDto {
  readonly provider: "APIMARKET" | "RAPIDAPI" | "DIRECT";
  readonly monthlyUnitCap: number;
  readonly fidsCacheMinutes: number;
  readonly tailCacheMinutes: number;
}

const DEFAULT_COMPACT_API_SETTINGS: CompactApiSettingsDto = {
  provider: "APIMARKET",
  monthlyUnitCap: 4800,
  fidsCacheMinutes: 15,
  tailCacheMinutes: 5
};

export const FlightLookupQuerySchema = z.object({
  tail: z
    .string()
    .trim()
    .transform((raw) => normalizeWorkerAircraftTail(raw))
    .refine((val) => val.length >= 2, {
      message: "INVALID AIRCRAFT TAIL NUMBER"
    }),
  station: z.string().max(12).optional(),
  force: z.string().max(4).optional()
});

const isolateApiSettingsByEnv = new Map<
  string,
  {
    readonly data: CompactApiSettingsDto;
    readonly expiresAt: number;
  }
>();
const inflightSettingsByEnv = new Map<string, Promise<CompactApiSettingsDto>>();

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function normalizeCompactSettings(
  raw?: Partial<ApiSettingsRecord> | null
): CompactApiSettingsDto {
  if (!raw) return DEFAULT_COMPACT_API_SETTINGS;
  const provRaw = String(raw.provider ?? "APIMARKET").trim().toUpperCase();
  const provider: CompactApiSettingsDto["provider"] =
    provRaw === "RAPIDAPI" || provRaw === "DIRECT" ? provRaw : "APIMARKET";
  return {
    provider,
    monthlyUnitCap: Math.max(
      100,
      Math.min(5_000_000, Number(raw.monthlyUnitCap) || 4800)
    ),
    fidsCacheMinutes: Math.max(
      1,
      Math.min(120, Number(raw.fidsCacheMinutes) || 15)
    ),
    tailCacheMinutes: Math.max(
      1,
      Math.min(60, Number(raw.tailCacheMinutes) || 5)
    )
  };
}

export async function getCachedApiSettings(
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<CompactApiSettingsDto> {
  const envKey = normalizeAppEnv(env.APP_ENV);
  const memHit = isolateApiSettingsByEnv.get(envKey);
  if (memHit && nowMs < memHit.expiresAt) {
    return memHit.data;
  }

  const inflight = inflightSettingsByEnv.get(envKey);
  if (inflight) {
    return inflight;
  }

  const fetchPromise = (async (): Promise<CompactApiSettingsDto> => {
    const edgeCache = getEdgeCache();
    const cacheReq = new Request(
      buildEnvCacheUrl(env.APP_ENV, "api-settings/v2")
    );
    if (edgeCache) {
      const hit = await edgeCache.match(cacheReq);
      if (hit) {
        const parsed = (await hit.json().catch(() => null)) as
          | (Partial<ApiSettingsRecord> & { readonly cachedAt?: number })
          | null;
        if (parsed && typeof parsed === "object") {
          const normalized = normalizeCompactSettings(parsed);
          const ageHeaderMs =
            Math.max(0, Number(hit.headers.get("Age") ?? "0")) * 1_000;
          const embeddedAgeMs =
            typeof parsed.cachedAt === "number" && parsed.cachedAt > 0
              ? Math.max(0, nowMs - parsed.cachedAt)
              : 0;
          const effectiveAgeMs = Math.max(ageHeaderMs, embeddedAgeMs);
          const remainingMs = Math.max(
            1_000,
            API_SETTINGS_CACHE_TTL_MS - effectiveAgeMs
          );
          isolateApiSettingsByEnv.set(envKey, {
            data: normalized,
            expiresAt: nowMs + remainingMs
          });
          return normalized;
        }
      }
    }

    const adminStub = getAdminDoStub(env);
    const settingsRes = await adminStub
      .fetch("https://internal/api-settings")
      .then((r) =>
        r.ok ? (r.json() as Promise<{ settings?: ApiSettingsRecord }>) : null
      )
      .catch(() => null);

    if (!settingsRes?.settings) {
      return DEFAULT_COMPACT_API_SETTINGS;
    }

    const normalized = normalizeCompactSettings(settingsRes.settings);
    isolateApiSettingsByEnv.set(envKey, {
      data: normalized,
      expiresAt: nowMs + API_SETTINGS_CACHE_TTL_MS
    });

    if (edgeCache) {
      const maxAgeSec = Math.floor(API_SETTINGS_CACHE_TTL_MS / 1000);
      await edgeCache
        .put(
          cacheReq,
          new Response(JSON.stringify({ ...normalized, cachedAt: nowMs }), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${maxAgeSec}`
            }
          })
        )
        .catch(() => {});
    }

    return normalized;
  })();

  inflightSettingsByEnv.set(envKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    if (inflightSettingsByEnv.get(envKey) === fetchPromise) {
      inflightSettingsByEnv.delete(envKey);
    }
  }
}

export async function invalidateApiSettingsCache(appEnv?: string): Promise<void> {
  if (appEnv !== undefined) {
    isolateApiSettingsByEnv.delete(normalizeAppEnv(appEnv));
  } else {
    isolateApiSettingsByEnv.clear();
  }
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    const envs = appEnv !== undefined ? [appEnv] : ["production", "staging", "dev"];
    await Promise.all(
      envs.map((e) =>
        edgeCache
          .delete(new Request(buildEnvCacheUrl(e, "api-settings/v2")))
          .catch(() => {})
      )
    );
  }
}

export function clearApiSettingsCacheForTests(): void {
  isolateApiSettingsByEnv.clear();
  inflightSettingsByEnv.clear();
  isolateTrialSettingsByEnv.clear();
  inflightTrialSettingsByEnv.clear();
}

const isolateTrialSettingsByEnv = new Map<
  string,
  {
    readonly data: TrialSettingsRecord;
    readonly expiresAt: number;
  }
>();
const inflightTrialSettingsByEnv = new Map<
  string,
  Promise<TrialSettingsRecord>
>();

function normalizeTrialSettingsDto(
  raw?: Partial<TrialSettingsRecord> | null
): TrialSettingsRecord {
  if (!raw) return DEFAULT_TRIAL_SETTINGS;
  const dur = Number(raw.durationDays);
  const validDur: TrialDurationDays =
    dur === 90 || dur === 60 || dur === 30 || dur === 14 || dur === 0
      ? dur
      : 90;
  return {
    durationDays: validDur,
    spaceJoinVelocityCap30d: Math.max(
      2,
      Math.min(500, Number(raw.spaceJoinVelocityCap30d) || 25)
    ),
    paidFirstThresholdPct: Math.max(
      10,
      Math.min(100, Number(raw.paidFirstThresholdPct) || 80)
    ),
    updatedAt: Number(raw.updatedAt) || 0
  };
}

export async function getCachedTrialSettings(
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<TrialSettingsRecord> {
  const envKey = normalizeAppEnv(env.APP_ENV);
  const memHit = isolateTrialSettingsByEnv.get(envKey);
  if (memHit && nowMs < memHit.expiresAt) {
    return memHit.data;
  }
  const inflight = inflightTrialSettingsByEnv.get(envKey);
  if (inflight) return inflight;

  const fetchPromise = (async (): Promise<TrialSettingsRecord> => {
    const edgeCache = getEdgeCache();
    const cacheReq = new Request(
      buildEnvCacheUrl(env.APP_ENV, "trial-settings/v1")
    );
    if (edgeCache) {
      const hit = await edgeCache.match(cacheReq);
      if (hit) {
        const parsed = (await hit.json().catch(() => null)) as
          | (Partial<TrialSettingsRecord> & { readonly cachedAt?: number })
          | null;
        if (parsed && typeof parsed === "object") {
          const normalized = normalizeTrialSettingsDto(parsed);
          isolateTrialSettingsByEnv.set(envKey, {
            data: normalized,
            expiresAt: nowMs + TRIAL_SETTINGS_CACHE_TTL_MS
          });
          return normalized;
        }
      }
    }

    const adminStub = getAdminDoStub(env);
    const res = await adminStub
      .fetch("https://internal/trial-settings")
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{ settings?: TrialSettingsRecord }>)
          : null
      )
      .catch(() => null);
    const normalized = normalizeTrialSettingsDto(res?.settings);
    isolateTrialSettingsByEnv.set(envKey, {
      data: normalized,
      expiresAt: nowMs + TRIAL_SETTINGS_CACHE_TTL_MS
    });
    if (edgeCache && res?.settings) {
      const maxAgeSec = Math.floor(TRIAL_SETTINGS_CACHE_TTL_MS / 1000);
      await edgeCache
        .put(
          cacheReq,
          new Response(JSON.stringify({ ...normalized, cachedAt: nowMs }), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${maxAgeSec}`
            }
          })
        )
        .catch(() => {});
    }
    return normalized;
  })();

  inflightTrialSettingsByEnv.set(envKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    if (inflightTrialSettingsByEnv.get(envKey) === fetchPromise) {
      inflightTrialSettingsByEnv.delete(envKey);
    }
  }
}

export async function invalidateTrialSettingsCache(
  appEnv?: string
): Promise<void> {
  if (appEnv !== undefined) {
    isolateTrialSettingsByEnv.delete(normalizeAppEnv(appEnv));
  } else {
    isolateTrialSettingsByEnv.clear();
  }
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    const envs =
      appEnv !== undefined ? [appEnv] : ["production", "staging", "dev"];
    await Promise.all(
      envs.map((e) =>
        edgeCache
          .delete(new Request(buildEnvCacheUrl(e, "trial-settings/v1")))
          .catch(() => {})
      )
    );
  }
}
