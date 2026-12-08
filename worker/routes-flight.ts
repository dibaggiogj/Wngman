import {
  checkEdgeRateLimit,
  verifyCrewRequest,
  verifyWngmanToken
} from "./auth";
import { getCachedGroupPolicyMap } from "./crew-groups";
import {
  FlightLookupQuerySchema,
  getCachedApiSettings
} from "./flight-settings-cache";
import {
  WORKER_USER_AGENT,
  errorJson,
  getAdminDoStub,
  jsonResponse,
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

const STATION_TZ_BY_IATA3: Readonly<Record<string, string>> = {
  ANC: "America/Anchorage",
  HNL: "Pacific/Honolulu",
  OGG: "Pacific/Honolulu",
  SJU: "America/Puerto_Rico",
  PHX: "America/Phoenix",
  SEA: "America/Los_Angeles",
  PDX: "America/Los_Angeles",
  SFO: "America/Los_Angeles",
  OAK: "America/Los_Angeles",
  SJC: "America/Los_Angeles",
  SMF: "America/Los_Angeles",
  LAX: "America/Los_Angeles",
  BUR: "America/Los_Angeles",
  LGB: "America/Los_Angeles",
  ONT: "America/Los_Angeles",
  SNA: "America/Los_Angeles",
  SAN: "America/Los_Angeles",
  LAS: "America/Los_Angeles",
  DEN: "America/Denver",
  SLC: "America/Denver",
  ABQ: "America/Denver",
  ELP: "America/Denver",
  DAL: "America/Chicago",
  DFW: "America/Chicago",
  HOU: "America/Chicago",
  IAH: "America/Chicago",
  AUS: "America/Chicago",
  SAT: "America/Chicago",
  MCI: "America/Chicago",
  STL: "America/Chicago",
  MSP: "America/Chicago",
  ORD: "America/Chicago",
  MDW: "America/Chicago",
  BNA: "America/Chicago",
  MSY: "America/Chicago",
  ATL: "America/New_York",
  CLT: "America/New_York",
  MCO: "America/New_York",
  TPA: "America/New_York",
  FLL: "America/New_York",
  MIA: "America/New_York",
  DTW: "America/Detroit",
  PHL: "America/New_York",
  BWI: "America/New_York",
  DCA: "America/New_York",
  IAD: "America/New_York",
  EWR: "America/New_York",
  JFK: "America/New_York",
  LGA: "America/New_York",
  BOS: "America/New_York"
};

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function formatEtaInStationTz(isoRaw: string, stationIcao: string): string {
  if (!isoRaw) return "";
  const date = new Date(isoRaw);
  if (Number.isNaN(date.getTime())) return "";
  const sta3 = toWorkerStation3(stationIcao);
  const tz = STATION_TZ_BY_IATA3[sta3];
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(tz ? { timeZone: tz } : { timeZone: "UTC" })
    }).format(date);
  } catch {
    return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}Z`;
  }
}

function mapApiModelToFleet(rawModel: string): string {
  const s = rawModel.trim().toUpperCase();
  if (!s) return "";
  if (/B38M|MAX[\s-]*8|^737-8$/.test(s)) return "737-MAX 8";
  if (/B39M|MAX[\s-]*9|^737-9$/.test(s)) return "737-MAX 9";
  if (/B37M|MAX[\s-]*7|^737-7$/.test(s)) return "737-MAX 7";
  if (/B738|737-800|737-8[A-Z0-9]/.test(s)) return "737-800";
  if (/B737|737-700|737-7[A-Z0-9]/.test(s)) return "737-700";
  if (/B739|737-900/.test(s)) return "737-900";
  if (/A319|A19N/.test(s)) return "A319";
  if (/A320|A20N/.test(s)) return "A320";
  if (/A321|A21N/.test(s)) return "A321";
  if (/E75|E175|170-200/.test(s)) return "E175";
  if (/B752|757-2/.test(s)) return "757-200";
  if (/B763|767-3/.test(s)) return "767-300";
  if (/B772|B77W|777/.test(s)) return "777-200";
  if (/B788|787-8/.test(s)) return "787-8";
  if (/B789|787-9/.test(s)) return "787-9";
  return "";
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
    eta: formatEtaInStationTz(etaIso, targetStationIcao),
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

export async function handleFlightLookupRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  // 1. Fail-closed Crew QR Edge Gate BEFORE flight cache, GlobalAdminDO, or upstream APIs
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

  const rawToken =
    request.headers.get("X-Wngman-Crew-Token")?.trim() ||
    url.searchParams.get("token")?.trim() ||
    "";
  if (!rawToken) {
    return errorJson(
      "CREW QR REQUIRED FOR LIVE FLIGHT DATA",
      "CREW_ACCESS_REQUIRED",
      401,
      request,
      env.APP_ENV
    );
  }

  const verifiedSig = await verifyWngmanToken(rawToken, jwtSecret);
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
    return errorJson(
      crewAuth.error,
      "CREW_TOKEN_REVOKED",
      403,
      request,
      env.APP_ENV
    );
  }

  // 2. Strict NAT-safe rate limiting keyed ONLY by groupId:deviceId (never shared airport IP)
  const actorDevice = (
    crewAuth.payload.deviceId ||
    request.headers.get("X-Wngman-Device-Id") ||
    url.searchParams.get("deviceId") ||
    `iat_${crewAuth.payload.iat}`
  )
    .trim()
    .slice(0, 48);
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

  // 3. Shared Zod input validation on query string parameters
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
  const stationIcao =
    normalizeWorkerStationIcao(parsedQuery.data.station ?? "") || "KDAL";
  const force = parsedQuery.data.force === "1";

  const edgeCache = getEdgeCache();
  const tailCacheReq = new Request(
    `https://cache.wngman.internal/flight/v2/${stationIcao}/${tail}`
  );

  if (!force && edgeCache) {
    const hit = await edgeCache.match(tailCacheReq);
    if (hit) {
      const cachedPayload = (await hit.json()) as Record<string, unknown>;
      return jsonResponse(
        { ...cachedPayload, cached: true },
        200,
        request,
        env.APP_ENV
      );
    }
  }

  // 4. 60-second isolate + Edge Cache api-settings shield ahead of GlobalAdminDO
  const settings = await getCachedApiSettings(env);
  const adminStub = getAdminDoStub(env);

  let matched: NormalizedFlightCandidate | null = null;
  let capExceeded = false;
  const adbCfg = resolveAeroDataBoxConfig(env, settings.provider);
  const minIntervalMs = Math.max(
    0,
    Math.min(3_000, Number(env.FLIGHT_API_MIN_INTERVAL_MS) || 1_100)
  );

  if (adbCfg) {
    let fetchedBoardUpstream = false;
    const boardCacheReq = new Request(
      `https://cache.wngman.internal/fids-board/v2/${stationIcao}`
    );
    let boardFlights: Record<string, unknown>[] | null = null;

    if (edgeCache) {
      const cachedBoard = await edgeCache.match(boardCacheReq);
      if (cachedBoard) {
        boardFlights = (await cachedBoard.json()) as Record<string, unknown>[];
      }
    }

    if (!boardFlights) {
      const quotaRes = await adminStub
        .fetch("https://internal/api-usage/consume", {
          method: "POST",
          body: JSON.stringify({ units: 2, kind: "board" })
        })
        .then((r) => r.json() as Promise<{ allowed: boolean }>)
        .catch(() => ({ allowed: false }));

      if (!quotaRes.allowed) {
        capExceeded = true;
      } else {
        fetchedBoardUpstream = true;
        const boardUrl = `${adbCfg.baseUrl}/flights/airports/icao/${stationIcao}?offsetMinutes=-120&durationMinutes=720&withLeg=true&direction=Both&withCancelled=false&withCodeshared=false&withCargo=false&withPrivate=false`;
        const up = await fetchTimedJson(boardUrl, adbCfg.headers);
        if (up.ok && up.data && typeof up.data === "object") {
          const obj = up.data as { arrivals?: unknown[]; departures?: unknown[] };
          boardFlights = [
            ...(Array.isArray(obj.arrivals) ? obj.arrivals : []),
            ...(Array.isArray(obj.departures) ? obj.departures : [])
          ] as Record<string, unknown>[];

          if (edgeCache) {
            const ttl = Math.max(300, settings.fidsCacheMinutes * 60);
            ctx.waitUntil(
              edgeCache.put(
                boardCacheReq,
                new Response(JSON.stringify(boardFlights), {
                  headers: {
                    "Content-Type": "application/json",
                    "Cache-Control": `public, max-age=${ttl}`
                  }
                })
              )
            );
          }
        }
      }
    }

    if (boardFlights) {
      const hits = boardFlights
        .map((f) => normalizeAdbLeg(f, stationIcao))
        .filter((f) => f.registration === tail);
      matched = selectBestLeg(hits);
    }

    if (!matched && !capExceeded) {
      if (fetchedBoardUpstream && minIntervalMs > 0) {
        await sleepMs(minIntervalMs);
      }
      const quotaTail = await adminStub
        .fetch("https://internal/api-usage/consume", {
          method: "POST",
          body: JSON.stringify({ units: 2, kind: "tail" })
        })
        .then((r) => r.json() as Promise<{ allowed: boolean }>)
        .catch(() => ({ allowed: false }));

      if (!quotaTail.allowed) {
        capExceeded = true;
      } else {
        const regUrl = `${adbCfg.baseUrl}/flights/reg/${encodeURIComponent(tail)}?withAircraftImage=false&withLocation=false`;
        const upTail = await fetchTimedJson(regUrl, adbCfg.headers);
        if (upTail.ok && Array.isArray(upTail.data)) {
          const legs = (upTail.data as Record<string, unknown>[]).map((f) =>
            normalizeAdbLeg(f, stationIcao)
          );
          matched = selectBestLeg(legs);
        }
      }
    }
  } else if (env.FLIGHTAWARE_API_KEY) {
    const faUrl = `https://aeroapi.flightaware.com/aeroapi/flights/${encodeURIComponent(tail)}?ident_type=registration`;
    const faRes = await fetchTimedJson(faUrl, {
      "x-apikey": env.FLIGHTAWARE_API_KEY.trim(),
      Accept: "application/json",
      "User-Agent": WORKER_USER_AGENT
    });
    if (faRes.ok && faRes.data && typeof faRes.data === "object") {
      const flights = (faRes.data as { flights?: Record<string, unknown>[] }).flights ?? [];
      const first = flights[0];
      if (first) {
        const dest = (first.destination as { code_icao?: string } | undefined)?.code_icao ?? "";
        const etaIso = String(first.estimated_in ?? first.scheduled_in ?? "");
        matched = {
          flight: String(first.ident_iata ?? first.ident ?? "").toUpperCase(),
          arrivalStation: toWorkerStation3(dest || stationIcao),
          gate: String(first.gate_destination ?? "").toUpperCase(),
          eta: formatEtaInStationTz(etaIso, stationIcao),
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

  const responsePayload = {
    tail,
    flight: matched?.flight ?? "",
    arrivalStation: matched?.arrivalStation || toWorkerStation3(stationIcao),
    gate: matched?.gate ?? "",
    eta: matched?.eta ?? "",
    status:
      matched?.status ||
      (capExceeded ? "MONTHLY QUOTA REACHED" : "PARKED / MANUAL"),
    fleet: matched?.fleet ?? "",
    cached: false
  };

  if (edgeCache) {
    const ttl = Math.max(60, settings.tailCacheMinutes * 60);
    ctx.waitUntil(
      edgeCache.put(
        tailCacheReq,
        new Response(JSON.stringify(responsePayload), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${ttl}`
          }
        })
      )
    );
  }

  return jsonResponse(responsePayload, 200, request, env.APP_ENV);
}
