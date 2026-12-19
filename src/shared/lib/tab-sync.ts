import { isStudioHashRoute, makeId } from "@shared/lib/format";

export type TabSyncScope =
  | "profile"
  | "aircraft"
  | "docs"
  | "tasks"
  | "loto_config"
  | "known_tails"
  | "home_workspace"
  | "toolkit"
  | "all";

export interface TabSyncBroadcastMessage {
  readonly senderTabId: string;
  readonly opId: string;
  readonly scope: TabSyncScope;
  readonly ts: number;
}

export type AircraftEchoOpKind = "update" | "close" | "leave";

interface OutgoingAircraftEchoEntry {
  readonly key: string;
  readonly kind: AircraftEchoOpKind;
  expiresAt: number;
  inFlight: boolean;
  consumedFallback: boolean;
}

export const TAB_SYNC_CHANNEL_NAME = "downlock_tab_sync_v1" as const;
export const TAB_CLIENT_ID: string = makeId("tab");

const OUTGOING_ECHO_TTL_MS = 12_000;
const outgoingAircraftOps = new Map<string, OutgoingAircraftEchoEntry>();
const rehydrateHandlers = new Map<TabSyncScope, () => Promise<void> | void>();

let channel: BroadcastChannel | null = null;
let lifecycleBound = false;
let rehydrating = false;

const makeOpKey = (tail: string, station: string): string =>
  `${station.trim().toUpperCase()}:${tail.trim().toUpperCase()}`;

function pruneExpiredOps(nowMs = Date.now()): void {
  for (const [opId, entry] of outgoingAircraftOps.entries()) {
    if (!entry.inFlight && entry.expiresAt <= nowMs) outgoingAircraftOps.delete(opId);
  }
}

export function recordOutgoingTabAircraftOp(params: {
  readonly tail: string;
  readonly stationIcao: string;
  readonly kind: AircraftEchoOpKind;
  readonly inFlight?: boolean;
  readonly nowMs?: number;
}): string {
  const now = params.nowMs ?? Date.now();
  pruneExpiredOps(now);
  const opId = makeId("acop");
  outgoingAircraftOps.set(opId, {
    key: makeOpKey(params.tail, params.stationIcao),
    kind: params.kind,
    expiresAt: now + OUTGOING_ECHO_TTL_MS,
    inFlight: Boolean(params.inFlight),
    consumedFallback: false
  });
  return opId;
}

export function settleOutgoingTabAircraftOp(opId: string, keepTtl = true): void {
  const entry = outgoingAircraftOps.get(opId);
  if (!entry) return;
  if (!keepTtl) outgoingAircraftOps.delete(opId);
  else {
    entry.inFlight = false;
    entry.expiresAt = Date.now() + OUTGOING_ECHO_TTL_MS;
  }
}

export function hasInFlightAircraftOps(tailRaw: string): boolean {
  const suffix = `:${tailRaw.trim().toUpperCase()}`;
  for (const entry of outgoingAircraftOps.values()) {
    if (entry.inFlight && entry.key.endsWith(suffix)) return true;
  }
  return false;
}

export function shouldSuppressOwnTabAircraftEcho(params: {
  readonly senderDeviceId?: string;
  readonly myDeviceId: string;
  readonly senderClientId?: string;
  readonly opId?: string;
  readonly tail: string;
  readonly stationIcao: string;
  readonly kind: AircraftEchoOpKind;
  readonly nowMs?: number;
}): boolean {
  const now = params.nowMs ?? Date.now();
  pruneExpiredOps(now);
  if (params.senderClientId) return params.senderClientId === TAB_CLIENT_ID;
  if (params.opId) {
    const entry = outgoingAircraftOps.get(params.opId);
    if (entry && (entry.inFlight || entry.expiresAt > now)) {
      entry.consumedFallback = true;
      return true;
    }
    return false;
  }
  if (!params.senderDeviceId || params.senderDeviceId !== params.myDeviceId) return false;
  const key = makeOpKey(params.tail, params.stationIcao);
  for (const entry of outgoingAircraftOps.values()) {
    if (
      !entry.consumedFallback &&
      entry.key === key &&
      entry.kind === params.kind &&
      (entry.inFlight || entry.expiresAt > now)
    ) {
      entry.consumedFallback = true;
      return true;
    }
  }
  return false;
}

export function clearOutgoingTabAircraftOpsForTests(): void {
  outgoingAircraftOps.clear();
}

async function runScopeRehydration(scope: TabSyncScope): Promise<void> {
  if (rehydrating || (typeof window !== "undefined" && isStudioHashRoute(window.location.hash))) {
    return;
  }
  rehydrating = true;
  try {
    if (scope === "all") {
      for (const fn of rehydrateHandlers.values()) {
        await fn();
      }
      return;
    }
    const target = rehydrateHandlers.get(scope) ?? rehydrateHandlers.get("all");
    if (target) {
      await target();
    }
  } catch {
    // Isolate cross-tab rehydration errors
  } finally {
    rehydrating = false;
  }
}

export function registerTabSyncRehydrator(
  scope: TabSyncScope,
  handler: () => Promise<void> | void
): void {
  rehydrateHandlers.set(scope, handler);
}

export function broadcastTabStoreMutation(scope: TabSyncScope): void {
  if (!channel || rehydrating) return;
  const msg: TabSyncBroadcastMessage = {
    senderTabId: TAB_CLIENT_ID,
    opId: makeId("tsync"),
    scope,
    ts: Date.now()
  };
  try {
    channel.postMessage(msg);
  } catch {
    // Ignore closed channel errors
  }
}

export function initMultiTabSyncChannel(): void {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(TAB_SYNC_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent<unknown>): void => {
        const data = ev.data as Partial<TabSyncBroadcastMessage> | null;
        if (!data || typeof data !== "object") return;
        if (!data.senderTabId || data.senderTabId === TAB_CLIENT_ID) return;
        const scope = (data.scope as TabSyncScope | undefined) ?? "all";
        void runScopeRehydration(scope);
      };
    } catch {
      channel = null;
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void runScopeRehydration("all");
      }
    });
  }
}
