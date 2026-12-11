import { makeId } from "@shared/lib/format";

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
  readonly opId: string;
  readonly key: string;
  readonly kind: AircraftEchoOpKind;
  readonly expiresAt: number;
}

export const TAB_SYNC_CHANNEL_NAME = "wngman_tab_sync_v1" as const;
export const TAB_CLIENT_ID: string = makeId("tab");

const OUTGOING_ECHO_TTL_MS = 8_000;
const outgoingAircraftOps: OutgoingAircraftEchoEntry[] = [];
const rehydrateHandlers = new Map<TabSyncScope, () => Promise<void> | void>();

let channel: BroadcastChannel | null = null;
let lifecycleBound = false;
let rehydrating = false;

function normalizeAircraftOpKey(tailRaw: string, stationRaw: string): string {
  return `${stationRaw.trim().toUpperCase()}:${tailRaw.trim().toUpperCase()}`;
}

function pruneExpiredOps(nowMs = Date.now()): void {
  for (let i = outgoingAircraftOps.length - 1; i >= 0; i--) {
    if (outgoingAircraftOps[i]!.expiresAt <= nowMs) {
      outgoingAircraftOps.splice(i, 1);
    }
  }
}

export function recordOutgoingTabAircraftOp(params: {
  readonly tail: string;
  readonly stationIcao: string;
  readonly kind: AircraftEchoOpKind;
  readonly nowMs?: number;
}): string {
  const now = params.nowMs ?? Date.now();
  pruneExpiredOps(now);
  const opId = makeId("acop");
  outgoingAircraftOps.push({
    opId,
    key: normalizeAircraftOpKey(params.tail, params.stationIcao),
    kind: params.kind,
    expiresAt: now + OUTGOING_ECHO_TTL_MS
  });
  return opId;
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

  if (params.senderClientId) {
    return params.senderClientId === TAB_CLIENT_ID;
  }

  if (params.opId) {
    const exactIdx = outgoingAircraftOps.findIndex((e) => e.opId === params.opId);
    if (exactIdx !== -1) {
      outgoingAircraftOps.splice(exactIdx, 1);
      return true;
    }
    return false;
  }

  if (!params.senderDeviceId || params.senderDeviceId !== params.myDeviceId) {
    return false;
  }

  const key = normalizeAircraftOpKey(params.tail, params.stationIcao);
  const matchIdx = outgoingAircraftOps.findIndex(
    (e) => e.key === key && e.kind === params.kind && e.expiresAt > now
  );
  if (matchIdx === -1) {
    // Same deviceId, but originated from another Split-View / background tab!
    return false;
  }

  outgoingAircraftOps.splice(matchIdx, 1);
  return true;
}

export function clearOutgoingTabAircraftOpsForTests(): void {
  outgoingAircraftOps.length = 0;
}

async function runScopeRehydration(scope: TabSyncScope): Promise<void> {
  if (rehydrating) return;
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
