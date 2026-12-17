import {
  checkEdgeRateLimit,
  verifyCrewRequest,
  verifyDownLockToken
} from "./auth";
import { getCachedGroupPolicyMap } from "./crew-groups";
import {
  checkQuotaBeforeFetch,
  deductQuotaAfter2xx,
  fetchFlightAwareTailFallback,
  fetchTimedJson,
  normalizeAdbLeg,
  resolveAeroDataBoxConfig,
  selectBestLeg,
  type AeroDataBoxConfig,
  type FlightLookupOutcome,
  type NormalizedFlightCandidate
} from "./flight-providers";
import {
  FlightLookupQuerySchema,
  getCachedApiSettings,
  getCachedTrialSettings,
  type CompactApiSettingsDto
} from "./flight-settings-cache";
import { tagObservedErrorResponse } from "./observability";
import { isAllowedFlightLookupStationIcao } from "./station-fleet-catalog";
import {
  buildEnvCacheUrl,
  errorJson,
  getAdminDoStub,
  jsonResponse,
  normalizeAppEnv,
  normalizeWorkerStationIcao,
  toWorkerStation3,
  type WorkerEnv
} from "./types";

const FLIGHT_FORCE_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_ENTRIES = 2_048;

const inflightFidsBoardFetches = new Map<
  string,
  Promise<{
    readonly flights: Record<string, unknown>[] | null;
    readonly capExceeded: boolean;
    readonly fetchedUpstream: boolean;
  }>
>();
const inflightTailLookups = new Map<string, Promise<FlightLookupOutcome>>();
const tailForceCooldownMap = new Map<string, number>();

export function clearFlightRouteCachesForTests(): void {
  inflightFidsBoardFetches.clear();
  inflightTailLookups.clear();
  tailForceCooldownMap.clear();
}

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function recordForceCooldown(key: string, nowMs: number): void {
  if (!tailForceCooldownMap.has(key) && tailForceCooldownMap.size >= MAX_COOLDOWN_ENTRIES) {
    const oldest = tailForceCooldownMap.keys().next().value;
    if (oldest) tailForceCooldownMap.delete(oldest);
  }
  tailForceCooldownMap.set(key, nowMs);
}

async function getOrFetchCoalescedFidsBoard(params: {
  readonly env: WorkerEnv;
  readonly ctx: ExecutionContext;
  readonly adminStub: DurableObjectStub;
  readonly adbCfg: AeroDataBoxConfig;
  readonly settings: CompactApiSettingsDto;
  readonly stationIcao: string;
  readonly groupId: string;
  readonly force: boolean;
}): Promise<{
  readonly flights: Record<string, unknown>[] | null;
  readonly capExceeded: boolean;
  readonly fetchedUpstream: boolean;
}> {
  const { env, ctx, adminStub, adbCfg, settings, stationIcao, groupId, force } = params;
  const edgeCache = getEdgeCache();
  const boardCacheReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `fids-board/v3/${stationIcao}`)
  );

  if (!force && edgeCache) {
    const cachedBoard = await edgeCache.match(boardCacheReq);
    if (cachedBoard) {
      const parsed = (await cachedBoard.json().catch(() => null)) as unknown;
      if (Array.isArray(parsed)) {
        return {
          flights: parsed as Record<string, unknown>[],
          capExceeded: false,
          fetchedUpstream: false
        };
      }
    }
  }

  const coalesceKey = `${normalizeAppEnv(env.APP_ENV)}:${adbCfg.provider}:${stationIcao}`;
  const existing = inflightFidsBoardFetches.get(coalesceKey);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const allowed = await checkQuotaBeforeFetch(adminStub, 2, groupId);
    if (!allowed) {
      return { flights: null, capExceeded: true, fetchedUpstream: false };
    }
    const boardUrl = `${adbCfg.baseUrl}/flights/airports/icao/${stationIcao}?offsetMinutes=-120&durationMinutes=720&withLeg=true&direction=Both&withCancelled=false&withCodeshared=false&withCargo=false&withPrivate=false`;
    const up = await fetchTimedJson(boardUrl, adbCfg.headers);
    if (!up.ok || !up.data || typeof up.data !== "object") {
      return { flights: null, capExceeded: false, fetchedUpstream: true };
    }
    await deductQuotaAfter2xx(adminStub, 2, "board", groupId);
    const obj = up.data as { arrivals?: unknown[]; departures?: unknown[] };
    const boardFlights = [
      ...(Array.isArray(obj.arrivals) ? obj.arrivals : []),
      ...(Array.isArray(obj.departures) ? obj.departures : [])
    ] as Record<string, unknown>[];

    if (edgeCache) {
      const ttl = Math.max(300, settings.fidsCacheMinutes * 60);
      ctx.waitUntil(
        edgeCache
          .put(
            boardCacheReq,
            new Response(JSON.stringify(boardFlights), {
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": `public, max-age=${ttl}`
              }
            })
          )
          .catch(() => {})
      );
    }
    return { flights: boardFlights, capExceeded: false, fetchedUpstream: true };
  })();

  inflightFidsBoardFetches.set(coalesceKey, promise);
  try {
    return await promise;
  } finally {
    if (inflightFidsBoardFetches.get(coalesceKey) === promise) {
      inflightFidsBoardFetches.delete(coalesceKey);
    }
  }
}

export async function handleFlightLookupRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (jwtSecret.length < 16) {
    return errorJson(
      "CREW AUTHENTICATION NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  if (url.searchParams.has("token")) {
    return errorJson(
      "QUERY TOKEN FORBIDDEN — USE HEADER AUTH",
      "CREW_QUERY_TOKEN_FORBIDDEN",
      401,
      request,
      env.APP_ENV
    );
  }

  const rawToken = request.headers.get("X-DownLock-Crew-Token")?.trim() ?? "";
  if (!rawToken) {
    return errorJson(
      "CREW QR REQUIRED FOR LIVE FLIGHT DATA",
      "CREW_ACCESS_REQUIRED",
      401,
      request,
      env.APP_ENV
    );
  }

  const verifiedSig = await verifyDownLockToken(rawToken, jwtSecret);
  if (!verifiedSig || verifiedSig.role !== "crew") {
    return errorJson(
      "INVALID CREW ACCESS TOKEN",
      "CREW_ACCESS_REQUIRED",
      401,
      request,
      env.APP_ENV
    );
  }

  const policyMap = await getCachedGroupPolicyMap(env);
  const crewAuth = await verifyCrewRequest(request, url, env, policyMap);
  if (!crewAuth.ok) {
    const code =
      crewAuth.status === 503 || crewAuth.code === "CREW_INVITE_NOT_SESSION"
        ? crewAuth.code
        : "CREW_TOKEN_REVOKED";
    return errorJson(
      crewAuth.error,
      code,
      crewAuth.status,
      request,
      env.APP_ENV
    );
  }

  const actorDevice = crewAuth.payload.deviceId!.trim().slice(0, 48);
  const rateKey = `flight:crew:${crewAuth.groupId}:${actorDevice}`;
  if (!checkEdgeRateLimit(rateKey, 45, 60_000)) {
    return errorJson(
      "RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const parsedQuery = FlightLookupQuerySchema.safeParse({
    tail: url.searchParams.get("tail") ?? "",
    station: url.searchParams.get("station") ?? undefined,
    force: url.searchParams.get("force") ?? undefined
  });
  if (!parsedQuery.success) {
    return errorJson(
      "INVALID US TAIL NUMBER",
      "INVALID_TAIL",
      400,
      request,
      env.APP_ENV
    );
  }

  const tail = parsedQuery.data.tail;
  const rawStation = (parsedQuery.data.station ?? "").trim();
  const stationIcao = rawStation ? normalizeWorkerStationIcao(rawStation) : "KDAL";
  if (!stationIcao || !isAllowedFlightLookupStationIcao(stationIcao)) {
    return errorJson(
      "UNRECOGNIZED AIRPORT STATION ICAO",
      "INVALID_STATION",
      400,
      request,
      env.APP_ENV
    );
  }
  const force = parsedQuery.data.force === "1";
  const nowMs = Date.now();
  const envKey = normalizeAppEnv(env.APP_ENV);

  // Paid-First AeroDataBox priority guard: degrade AUTO_TRIAL before monthly cap while INDIVIDUAL/SPONSORED/Queue #8 stay live
  if (crewAuth.payload.passType === "AUTO_TRIAL") {
    const trialSettings = await getCachedTrialSettings(env, nowMs);
    const adminStub = getAdminDoStub(env);
    const trialQuotaCheck = await adminStub
      .fetch("https://internal/api-usage/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          units: 2,
          groupId: crewAuth.groupId,
          paidFirstThresholdPct: trialSettings.paidFirstThresholdPct
        })
      })
      .then((r) => r.json() as Promise<{ allowed?: boolean; reason?: string }>)
      .catch(() => ({ allowed: true, reason: "" }));
    if (
      !trialQuotaCheck.allowed &&
      (trialQuotaCheck.reason === "trial_paid_first_threshold" ||
        trialQuotaCheck.reason === "monthly_cap")
    ) {
      return tagObservedErrorResponse(
        jsonResponse(
          {
            error:
              "TRIAL LIVE FLIGHT LOOKUP PAUSED TO PRESERVE PAID QUOTA — ENTER FLIGHT DETAILS MANUALLY",
            code: "TRIAL_FLIGHT_QUOTA_DEGRADED",
            degradedToManual: true,
            tail,
            arrivalStation: toWorkerStation3(stationIcao),
            status: "PARKED / MANUAL"
          },
          402,
          request,
          env.APP_ENV
        ),
        "TRIAL_FLIGHT_QUOTA_DEGRADED"
      );
    }
  }

  // Warm / read 60s api-settings cache ahead of cooldown/cache checks
  const settings = await getCachedApiSettings(env, nowMs);
  const edgeCache = getEdgeCache();
  const tailCacheReq = new Request(
    buildEnvCacheUrl(
      env.APP_ENV,
      `flight/v3/${settings.provider}/${stationIcao}/${tail}`
    )
  );
  const forceKey = `${envKey}:${settings.provider}:${stationIcao}:${tail}`;
  const lastForcedAt = tailForceCooldownMap.get(forceKey) ?? 0;
  const withinForceCooldown =
    force && lastForcedAt > 0 && nowMs - lastForcedAt < FLIGHT_FORCE_COOLDOWN_MS;

  if ((!force || withinForceCooldown) && edgeCache) {
    const hit = await edgeCache.match(tailCacheReq);
    if (hit) {
      const cachedPayload = (await hit.json().catch(() => null)) as
        | Record<string, unknown>
        | null;
      if (cachedPayload && typeof cachedPayload === "object") {
        return jsonResponse(
          { ...cachedPayload, cached: true },
          200,
          request,
          env.APP_ENV
        );
      }
    }
  }

  const tailCoalesceKey = `${envKey}:${settings.provider}:${stationIcao}:${tail}`;
  let lookupPromise = inflightTailLookups.get(tailCoalesceKey);
  if (!lookupPromise) {
    lookupPromise = (async (): Promise<FlightLookupOutcome> => {
      const adminStub = getAdminDoStub(env);
      let matched: NormalizedFlightCandidate | null = null;
      let capExceeded = false;
      const adbCfg = resolveAeroDataBoxConfig(env, settings.provider);
      const minIntervalMs = Math.max(
        0,
        Math.min(3_000, Number(env.FLIGHT_API_MIN_INTERVAL_MS) || 1_100)
      );

      if (adbCfg) {
        const boardRes = await getOrFetchCoalescedFidsBoard({
          env,
          ctx,
          adminStub,
          adbCfg,
          settings,
          stationIcao,
          groupId: crewAuth.groupId,
          force: force && !withinForceCooldown
        });
        capExceeded = boardRes.capExceeded;

        if (boardRes.flights) {
          const hits = boardRes.flights
            .map((f) => normalizeAdbLeg(f, stationIcao))
            .filter((f) => f.registration === tail);
          matched = selectBestLeg(hits);
        }

        if (!matched && !capExceeded) {
          if (boardRes.fetchedUpstream && minIntervalMs > 0) {
            await sleepMs(minIntervalMs);
          }
          const allowedTail = await checkQuotaBeforeFetch(
            adminStub,
            2,
            crewAuth.groupId
          );
          if (!allowedTail) {
            capExceeded = true;
          } else {
            const regUrl = `${adbCfg.baseUrl}/flights/reg/${encodeURIComponent(
              tail
            )}?withAircraftImage=false&withLocation=false`;
            const upTail = await fetchTimedJson(regUrl, adbCfg.headers);
            if (upTail.ok && Array.isArray(upTail.data)) {
              await deductQuotaAfter2xx(
                adminStub,
                2,
                "tail",
                crewAuth.groupId
              );
              const legs = (upTail.data as Record<string, unknown>[]).map((f) =>
                normalizeAdbLeg(f, stationIcao)
              );
              matched = selectBestLeg(legs);
            }
          }
        }
      } else if (env.FLIGHTAWARE_API_KEY) {
        return fetchFlightAwareTailFallback({
          adminStub,
          apiKey: env.FLIGHTAWARE_API_KEY,
          tail,
          stationIcao,
          groupId: crewAuth.groupId
        });
      }

      return { matched, capExceeded };
    })();

    inflightTailLookups.set(tailCoalesceKey, lookupPromise);
  }

  let outcome: FlightLookupOutcome;
  try {
    outcome = await lookupPromise;
  } finally {
    if (inflightTailLookups.get(tailCoalesceKey) === lookupPromise) {
      inflightTailLookups.delete(tailCoalesceKey);
    }
  }

  const responsePayload = {
    tail,
    flight: outcome.matched?.flight ?? "",
    arrivalStation:
      outcome.matched?.arrivalStation || toWorkerStation3(stationIcao),
    gate: outcome.matched?.gate ?? "",
    eta: outcome.matched?.eta ?? "",
    status:
      outcome.matched?.status ||
      (outcome.capExceeded ? "MONTHLY QUOTA REACHED" : "PARKED / MANUAL"),
    fleet: outcome.matched?.fleet ?? "",
    cached: false
  };

  // NEVER cache upstream 429/5xx/504 errors, MONTHLY QUOTA REACHED, or PARKED / MANUAL fallbacks
  if (edgeCache && outcome.matched !== null) {
    recordForceCooldown(forceKey, nowMs);
    const ttl = Math.max(60, settings.tailCacheMinutes * 60);
    ctx.waitUntil(
      edgeCache
        .put(
          tailCacheReq,
          new Response(JSON.stringify(responsePayload), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${ttl}`
            }
          })
        )
        .catch(() => {})
    );
  }

  return jsonResponse(responsePayload, 200, request, env.APP_ENV);
}
