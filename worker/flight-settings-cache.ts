import { z } from "zod";
import {
  API_SETTINGS_CACHE_TTL_MS,
  buildEnvCacheUrl,
  getAdminDoStub,
  normalizeAppEnv,
  type ApiSettingsRecord,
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
    .transform((raw) => {
      const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
      return clean.startsWith("N") ? clean : clean ? `N${clean}` : "";
    })
    .refine((val) => /^N[1-9][0-9A-Z]{0,4}$/.test(val) && val.length >= 2, {
      message: "INVALID US TAIL NUMBER"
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
}
