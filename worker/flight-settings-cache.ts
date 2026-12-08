import { z } from "zod";
import {
  API_SETTINGS_CACHE_TTL_MS,
  getAdminDoStub,
  type ApiSettingsRecord,
  type WorkerEnv
} from "./types";

export interface CompactApiSettingsDto {
  readonly provider: "APIMARKET" | "RAPIDAPI" | "DIRECT";
  readonly monthlyUnitCap: number;
  readonly fidsCacheMinutes: number;
  readonly tailCacheMinutes: number;
}

const API_SETTINGS_CACHE_URL = "https://cache.wngman.internal/api-settings/v1";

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

let isolateApiSettingsCache: {
  readonly data: CompactApiSettingsDto;
  readonly expiresAt: number;
} | null = null;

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
  if (isolateApiSettingsCache && nowMs < isolateApiSettingsCache.expiresAt) {
    return isolateApiSettingsCache.data;
  }

  const edgeCache = getEdgeCache();
  const cacheReq = new Request(API_SETTINGS_CACHE_URL);
  if (edgeCache) {
    const hit = await edgeCache.match(cacheReq);
    if (hit) {
      const parsed = (await hit.json().catch(() => null)) as
        | Partial<ApiSettingsRecord>
        | null;
      if (parsed && typeof parsed === "object") {
        const normalized = normalizeCompactSettings(parsed);
        isolateApiSettingsCache = {
          data: normalized,
          expiresAt: nowMs + API_SETTINGS_CACHE_TTL_MS
        };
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
  isolateApiSettingsCache = {
    data: normalized,
    expiresAt: nowMs + API_SETTINGS_CACHE_TTL_MS
  };

  if (edgeCache) {
    const maxAgeSec = Math.floor(API_SETTINGS_CACHE_TTL_MS / 1000);
    await edgeCache
      .put(
        cacheReq,
        new Response(JSON.stringify(normalized), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${maxAgeSec}`
          }
        })
      )
      .catch(() => {});
  }

  return normalized;
}

export async function invalidateApiSettingsCache(): Promise<void> {
  isolateApiSettingsCache = null;
  const edgeCache = getEdgeCache();
  if (edgeCache) {
    await edgeCache.delete(new Request(API_SETTINGS_CACHE_URL)).catch(() => {});
  }
}

export function clearApiSettingsCacheForTests(): void {
  isolateApiSettingsCache = null;
}
