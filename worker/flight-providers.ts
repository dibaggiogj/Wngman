import {
  formatEtaInStationTz,
  mapApiModelToFleet
} from "./station-fleet-catalog";
import {
  WORKER_USER_AGENT,
  normalizeWorkerStationIcao,
  toWorkerStation3,
  type WorkerEnv
} from "./types";

export interface AeroDataBoxConfig {
  readonly provider: string;
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface NormalizedFlightCandidate {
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

export interface FlightLookupOutcome {
  readonly matched: NormalizedFlightCandidate | null;
  readonly capExceeded: boolean;
}

export async function fetchTimedJson(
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

export function resolveAeroDataBoxConfig(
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

export function normalizeAdbLeg(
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

export function selectBestLeg(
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

export async function checkQuotaBeforeFetch(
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

export async function deductQuotaAfter2xx(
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

export async function fetchFlightAwareTailFallback(params: {
  readonly adminStub: DurableObjectStub;
  readonly apiKey: string;
  readonly tail: string;
  readonly stationIcao: string;
  readonly groupId: string;
}): Promise<FlightLookupOutcome> {
  const { adminStub, apiKey, tail, stationIcao, groupId } = params;
  const allowedFa = await checkQuotaBeforeFetch(adminStub, 2, groupId);
  if (!allowedFa) {
    return { matched: null, capExceeded: true };
  }

  const faUrl = `https://aeroapi.flightaware.com/aeroapi/flights/${encodeURIComponent(
    tail
  )}?ident_type=registration`;
  const faRes = await fetchTimedJson(faUrl, {
    "x-apikey": apiKey.trim(),
    Accept: "application/json",
    "User-Agent": WORKER_USER_AGENT
  });
  if (!faRes.ok || !faRes.data || typeof faRes.data !== "object") {
    return { matched: null, capExceeded: false };
  }

  await deductQuotaAfter2xx(adminStub, 2, "tail", groupId);
  const flights =
    (faRes.data as { flights?: Record<string, unknown>[] }).flights ?? [];
  const first = flights[0];
  if (!first) {
    return { matched: null, capExceeded: false };
  }

  const dest =
    (first.destination as { code_icao?: string } | undefined)?.code_icao ?? "";
  const etaIso = String(first.estimated_in ?? first.scheduled_in ?? "");
  return {
    capExceeded: false,
    matched: {
      flight: String(first.ident_iata ?? first.ident ?? "").toUpperCase(),
      arrivalStation: toWorkerStation3(dest || stationIcao),
      gate: String(first.gate_destination ?? "").toUpperCase(),
      eta: formatEtaInStationTz(etaIso, stationIcao, toWorkerStation3),
      etaIso,
      status: String(first.status ?? "SCHEDULED").toUpperCase(),
      fleet: mapApiModelToFleet(String(first.aircraft_type ?? "")),
      registration: tail,
      touchesStation: true,
      arrivesAtStation: true
    }
  };
}
