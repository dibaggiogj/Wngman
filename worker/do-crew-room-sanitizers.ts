export interface StoredAircraftTimer {
  readonly id: string;
  readonly label: string;
  readonly endsAt: number;
  readonly durationSec: number;
  readonly createdBy: string;
}

export interface StoredItemAttribution {
  readonly updatedBy?: string;
  readonly updatedAt?: number;
  readonly openedBy?: string;
}

const MAX_WORKER_TIMERS = 5;
const MAX_TIMER_DURATION_SEC = 359_940; // 99h 59m
const MAX_TIMER_ENDS_HORIZON_MS = 105 * 3_600 * 1_000;
const MAX_CLOCK_SKEW_MS = 60_000;

export function cleanWorkerCallsign(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\.+$/g, "")
    .replace(/[^A-Z0-9 /'-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 22)
    .trim();
}

export function sanitizeWorkerAttributionFields(
  obj: Record<string, unknown>,
  nowMs: number
): StoredItemAttribution {
  const updatedBy = cleanWorkerCallsign(obj.updatedBy);
  const openedBy = cleanWorkerCallsign(obj.openedBy);
  const rawTs = Number(obj.updatedAt);
  const updatedAt =
    Number.isFinite(rawTs) && rawTs > 0
      ? Math.min(nowMs + MAX_CLOCK_SKEW_MS, Math.floor(rawTs))
      : undefined;

  return {
    ...(updatedBy ? { updatedBy } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(openedBy ? { openedBy } : {})
  };
}

export function sanitizeWorkerAircraftTimers(
  raw: unknown,
  nowMs: number
): readonly StoredAircraftTimer[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: StoredAircraftTimer[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    if (!id || seen.has(id)) continue;

    const endsNum = Number(obj.endsAt);
    const durNum = Number(obj.durationSec);
    if (!Number.isFinite(endsNum) || endsNum <= 0) continue;
    if (!Number.isFinite(durNum) || durNum < 1) continue;

    const label =
      String(obj.label ?? "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, " ")
        .slice(0, 40) || "TIMER";
    const createdBy = cleanWorkerCallsign(obj.createdBy) || "MECH";
    const durationSec = Math.min(
      MAX_TIMER_DURATION_SEC,
      Math.max(1, Math.floor(durNum))
    );
    const endsAt = Math.min(
      nowMs + MAX_TIMER_ENDS_HORIZON_MS,
      Math.floor(endsNum)
    );

    seen.add(id);
    out.push({ id, label, endsAt, durationSec, createdBy });
  }

  return out
    .sort((a, b) => a.endsAt - b.endsAt || a.id.localeCompare(b.id))
    .slice(0, MAX_WORKER_TIMERS);
}

export function sanitizeWorkerCowlDoorMeta(
  raw: unknown,
  nowMs: number
): Readonly<Record<string, StoredItemAttribution>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, StoredItemAttribution> = {};
  let count = 0;

  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 64) break;
    const cleanKey = k.trim().replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 48);
    if (!cleanKey || !v || typeof v !== "object") continue;
    const attr = sanitizeWorkerAttributionFields(
      v as Record<string, unknown>,
      nowMs
    );
    if (attr.updatedBy || attr.openedBy || attr.updatedAt !== undefined) {
      out[cleanKey] = attr;
      count += 1;
    }
  }
  return out;
}

export function sanitizeWorkerLotoList(
  raw: unknown,
  nowMs: number
): readonly Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];

  for (const entry of raw) {
    if (out.length >= 120) break;
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "").trim().slice(0, 64);
    if (!id) continue;

    const attr = sanitizeWorkerAttributionFields(obj, nowMs);
    const customOut: Record<string, string> = {};
    if (obj.custom && typeof obj.custom === "object" && !Array.isArray(obj.custom)) {
      let cCount = 0;
      for (const [ck, cv] of Object.entries(obj.custom as Record<string, unknown>)) {
        if (cCount >= 16) break;
        const cleanK = ck.trim().toUpperCase().slice(0, 32);
        const cleanV = String(cv ?? "").trim().toUpperCase().slice(0, 48);
        if (cleanK && cleanV) {
          customOut[cleanK] = cleanV;
          cCount += 1;
        }
      }
    }

    const panel = String(obj.panel ?? "").trim().toUpperCase().slice(0, 24);
    const gridRow = String(obj.gridRow ?? "").trim().toUpperCase().slice(0, 12);
    const gridCol = String(obj.gridCol ?? "").trim().toUpperCase().slice(0, 12);
    const gridLoc = String(obj.gridLoc ?? "").trim().toUpperCase().slice(0, 16);
    const createdNum = Number(obj.createdAt);

    out.push({
      id,
      type: String(obj.type ?? "cb").trim().slice(0, 32),
      location: String(obj.location ?? "").trim().toUpperCase().slice(0, 32),
      description: String(obj.description ?? "").trim().toUpperCase().slice(0, 80),
      ...(panel ? { panel } : {}),
      ...(gridRow ? { gridRow } : {}),
      ...(gridCol ? { gridCol } : {}),
      ...(gridLoc ? { gridLoc } : {}),
      custom: customOut,
      done: Boolean(obj.done),
      pulledBy: String(obj.pulledBy ?? "").trim().toUpperCase().slice(0, 32),
      verifiedBy: String(obj.verifiedBy ?? "").trim().toUpperCase().slice(0, 32),
      createdAt:
        Number.isFinite(createdNum) && createdNum > 0
          ? Math.floor(createdNum)
          : nowMs,
      ...attr
    });
  }
  return out;
}

export function sanitizeWorkerNotesList(
  raw: unknown,
  nowMs: number
): readonly Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];

  for (const entry of raw) {
    if (out.length >= 120) break;
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "").trim().slice(0, 64);
    const text = String(obj.text ?? "").trim().toUpperCase().slice(0, 400);
    if (!id || !text) continue;

    const attr = sanitizeWorkerAttributionFields(obj, nowMs);
    const createdNum = Number(obj.createdAt);
    const doneAtNum = Number(obj.doneAt);

    out.push({
      id,
      text,
      done: Boolean(obj.done),
      by: String(obj.by ?? "MECH").trim().toUpperCase().slice(0, 32),
      doneBy: String(obj.doneBy ?? "").trim().toUpperCase().slice(0, 32),
      createdAt:
        Number.isFinite(createdNum) && createdNum > 0
          ? Math.floor(createdNum)
          : nowMs,
      doneAt:
        Number.isFinite(doneAtNum) && doneAtNum > 0 ? Math.floor(doneAtNum) : 0,
      ...attr
    });
  }
  return out;
}
