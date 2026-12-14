import {
  checkEdgeRateLimit,
  verifyCrewRequest,
  verifyDownLockToken
} from "./auth";
import { getCachedGroupPolicyMap } from "./crew-groups";
import {
  FlightLookupQuerySchema,
  getCachedApiSettings,
  type CompactApiSettingsDto
} from "./flight-settings-cache";
import {
  formatEtaInStationTz,
  isAllowedFlightLookupStationIcao,
  mapApiModelToFleet
} from "./station-fleet-catalog";
import {
  WORKER_USER_AGENT,
  buildEnvCacheUrl,
  errorJson,
  getAdminDoStub,
  jsonResponse,
  normalizeAppEnv,
  normalizeWorkerStationIcao,
  toWorkerStation3,
  type WorkerEnv
} from "./types";

interface AeroDataBoxConfig {
  readonly provider: string;
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface NormalizedFlightCandidate {
  readonly flight: string;
  readonly arrivalStation: string;
  readonly gate: string;
  readonly eta: string;
  readonly etaIso: string;
  readonly status: string;
  readonly fleet: string;
  readonly registration: string;
  readonly touchesStation: boolean;
  readonly arrivesAtStation: boolean;
}

interface FlightLookupOutcome {
  readonly matched: NormalizedFlightCandidate | null;
  readonly capExceeded: boolean;
}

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

async function fetchTimedJson(
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs = 8_500
): Promise<{ readonly ok: boolean; readonly status: number; readonly data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok || res.status === 204) {
      return { ok: false, status: res.status, data: null };
    }
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.includes("application/json")) {
      return { ok: false, status: 502, data: null };
    }
    return { ok: true, status: 200, data: await res.json() };
  } catch {
    return { ok: false, status: 504, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function resolveAeroDataBoxConfig(
  env: WorkerEnv,
  providerPref: string
): AeroDataBoxConfig | null {
  const key = (env.AERODATABOX_API_KEY ?? "").trim();
  if (!key) return null;
  const prov = (providerPref || env.AERODATABOX_PROVIDER || "APIMARKET")
    .trim()
    .toUpperCase();

  if (prov === "RAPIDAPI") {
    return {
      provider: "RAPIDAPI",
      baseUrl: "https://aerodatabox.p.rapidapi.com",
      headers: {
        "X-RapidAPI-Key": key,
        "X-RapidAPI-Host": "aerodatabox.p.rapidapi.com",
        Accept: "application/json",
        "User-Agent": WORKER_USER_AGENT
      }
    };
  }
  if (prov === "DIRECT") {
    return {
      provider: "DIRECT",
      baseUrl: "https://api.magicapi.dev/api/v1/aedbx/aerodatabox",
      headers: {
        "x-magicapi-key": key,
        Accept: "application/json",
        "User-Agent": WORKER_USER_AGENT
      }
    };
  }
  return {
    provider: "APIMARKET",
    baseUrl: "https://prod.api.market/api/v1/aedbx/aerodatabox",
    headers: {
      "x-api-market-key": key,
      Accept: "application/json",
      "User-Agent": WORKER_USER_AGENT
    }
  };
}

function normalizeAdbLeg(
  raw: Record<string, unknown>,
  targetStationIcao: string
): NormalizedFlightCandidate {
  const dep = (raw.departure as Record<string, unknown> | undefined) ?? {};
  const arr = (raw.arrival as Record<string, unknown> | undefined) ?? {};
  const depAirport = (dep.airport as Record<string, unknown> | undefined) ?? {};
  const arrAirport = (arr.airport as Record<string, unknown> | undefined) ?? {};
  const aircraft = (raw.aircraft as Record<string, unknown> | undefined) ?? {};

  const depIcao = normalizeWorkerStationIcao(
    String(depAirport.icao ?? depAirport.iata ?? "")
  );
  const arrIcao = normalizeWorkerStationIcao(
    String(arrAirport.icao ?? arrAirport.iata ?? "")
  );
  const arrivesAtStation = Boolean(arrIcao && arrIcao === targetStationIcao);
  const departsAtStation = Boolean(depIcao && depIcao === targetStationIcao);

  const pickTimeUtc = (leg: Record<string, unknown>): string => {
    for (const k of ["revisedTime", "predictedTime", "runwayTime", "scheduledTime"]) {
      const t = leg[k] as { utc?: string } | undefined;
      if (t?.utc) return t.utc;
    }
    return "";
  };

  const rawGate = String(
    (arrivesAtStation ? arr.gate : departsAtStation ? dep.gate : arr.gate ?? dep.gate) ?? ""
  )
    .trim()
    .toUpperCase()
    .replace(/^GATE\s*/i, "");

  const etaIso = arrivesAtStation
    ? pickTimeUtc(arr)
    : departsAtStation
      ? pickTimeUtc(dep)
      : pickTimeUtc(arr) || pickTimeUtc(dep);

  const reg = String(aircraft.reg ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  return {
    flight: String(raw.number ?? raw.callSign ?? "")
      .replace(/\s+/g, "")
      .toUpperCase(),
    arrivalStation: toWorkerStation3(arrIcao || targetStationIcao),
    gate: rawGate,
    eta: formatEtaInStationTz(etaIso, targetStationIcao, toWorkerStation3),
    etaIso,
    status: String(raw.status ?? "SCHEDULED").toUpperCase(),
    fleet: mapApiModelToFleet(String(aircraft.model ?? "")),
    registration: reg,
    touchesStation: arrivesAtStation || departsAtStation,
    arrivesAtStation
  };
}

function selectBestLeg(
  legs: readonly NormalizedFlightCandidate[]
): NormalizedFlightCandidate | null {
  if (legs.length === 0) return null;
  const now = Date.now();
  const scored = legs.map((leg) => {
    let score = 0;
    const ms = Date.parse(leg.etaIso);
    const deltaHrs = Number.isFinite(ms) ? Math.abs(ms - now) / 3_600_000 : 99;
    if (leg.touchesStation && deltaHrs <= 18) score += 1000;
    if (leg.arrivesAtStation && deltaHrs <= 12) score += 250;
    if (leg.gate) score += 120;
    score -= Math.min(deltaHrs * 25, 500);
    return { leg, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.leg ?? null;
}

async function checkQuotaBeforeFetch(
  adminStub: DurableObjectStub,
  units: number,
  groupId: string
): Promise<boolean> {
  const res = await adminStub
    .fetch("https://internal/api-usage/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ units, groupId })
    })
    .then((r) => r.json() as Promise<{ allowed?: boolean }>)
    .catch(() => ({ allowed: false }));
  return Boolean(res.allowed);
}

async function deductQuotaAfter2xx(
  adminStub: DurableObjectStub,
  units: number,
  kind: "board" | "tail",
  groupId: string
): Promise<void> {
  await adminStub
    .fetch("https://internal/api-usage/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ units, kind, groupId })
    })
    .catch(() => {});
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
        const allowedFa = await checkQuotaBeforeFetch(
          adminStub,
          2,
          crewAuth.groupId
        );
        if (!allowedFa) {
          capExceeded = true;
        } else {
          const faUrl = `https://aeroapi.flightaware.com/aeroapi/flights/${encodeURIComponent(
            tail
          )}?ident_type=registration`;
          const faRes = await fetchTimedJson(faUrl, {
            "x-apikey": env.FLIGHTAWARE_API_KEY.trim(),
            Accept: "application/json",
            "User-Agent": WORKER_USER_AGENT
          });
          if (faRes.ok && faRes.data && typeof faRes.data === "object") {
            await deductQuotaAfter2xx(adminStub, 2, "tail", crewAuth.groupId);
            const flights =
              (faRes.data as { flights?: Record<string, unknown>[] }).flights ??
              [];
            const first = flights[0];
            if (first) {
              const dest =
                (first.destination as { code_icao?: string } | undefined)
                  ?.code_icao ?? "";
              const etaIso = String(
                first.estimated_in ?? first.scheduled_in ?? ""
              );
              matched = {
                flight: String(
                  first.ident_iata ?? first.ident ?? ""
                ).toUpperCase(),
                arrivalStation: toWorkerStation3(dest || stationIcao),
                gate: String(first.gate_destination ?? "").toUpperCase(),
                eta: formatEtaInStationTz(etaIso, stationIcao, toWorkerStation3),
                etaIso,
                status: String(first.status ?? "SCHEDULED").toUpperCase(),
                fleet: mapApiModelToFleet(String(first.aircraft_type ?? "")),
                registration: tail,
                touchesStation: true,
                arrivesAtStation: true
              };
            }
          }
        }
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
