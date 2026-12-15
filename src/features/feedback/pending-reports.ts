import type { TechnicalDiagnosticsSnapshot } from "./diagnostics-report";
import { IDB_STORES } from "@shared/config/constants";
import { scrubDiagnosticText } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { isStudioHashRoute, makeId } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { idbDelete, idbGet, idbPut } from "@shared/storage/idb";

export const PENDING_BUG_REPORTS_PREFS_KEY = "pending_bug_reports_v1" as const;
export const MAX_PENDING_BUG_REPORTS = 5;

export const FEEDBACK_AREAS = [
  "HOME",
  "AIRCRAFT",
  "CREW COMMS",
  "LIBRARY",
  "WEATHER",
  "TOOL BOX",
  "BACKUP / PACK",
  "PROFILE / OTHER"
] as const;

export type FeedbackAreaId = (typeof FEEDBACK_AREAS)[number];
export type FeedbackReportType = "bug" | "suggestion";

export interface FeedbackContextFlags {
  readonly offline?: boolean;
  readonly always?: boolean;
}

export interface FeedbackSubmissionPayload {
  readonly type: FeedbackReportType;
  readonly area?: FeedbackAreaId;
  readonly flags?: FeedbackContextFlags;
  readonly description: string;
  readonly diagnostics?: TechnicalDiagnosticsSnapshot;
}

export interface PendingFeedbackReportItem {
  readonly id: string;
  readonly createdAt: number;
  readonly type: FeedbackReportType;
  readonly area?: FeedbackAreaId;
  readonly flags?: FeedbackContextFlags;
  readonly description: string;
  readonly includeDiagnostics: boolean;
  readonly diagnostics?: TechnicalDiagnosticsSnapshot;
}

interface StoredPendingBugReportsRecord {
  readonly key: typeof PENDING_BUG_REPORTS_PREFS_KEY;
  readonly items: readonly PendingFeedbackReportItem[];
  readonly updatedAt: number;
}

export interface FeedbackSubmitApiResponse {
  readonly ok: boolean;
  readonly id?: string;
  readonly reportCode?: string;
}

const queueListeners = new Set<(items: readonly PendingFeedbackReportItem[]) => void>();
let cachedPendingItems: PendingFeedbackReportItem[] = [];
let hydratedOnce = false;
let activeFlushPromise: Promise<{
  readonly sentCount: number;
  readonly remainingCount: number;
  readonly lastReportCode: string | null;
}> | null = null;

function isStudioRoute(): boolean {
  return typeof location !== "undefined" && isStudioHashRoute(location.hash);
}

function notifyQueueListeners(): void {
  const copy = [...cachedPendingItems];
  for (const fn of Array.from(queueListeners)) {
    try {
      fn(copy);
    } catch {
      // Isolate UI listener errors
    }
  }
}

export function onPendingBugReportsChange(
  listener: (items: readonly PendingFeedbackReportItem[]) => void
): () => void {
  queueListeners.add(listener);
  return (): void => {
    queueListeners.delete(listener);
  };
}

function sanitizeStoredItems(raw: unknown): PendingFeedbackReportItem[] {
  if (!Array.isArray(raw)) return [];
  const validAreas = new Set<string>(FEEDBACK_AREAS);
  const out: PendingFeedbackReportItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Partial<PendingFeedbackReportItem>;
    const type: FeedbackReportType =
      obj.type === "suggestion" ? "suggestion" : "bug";
    const description =
      typeof obj.description === "string"
        ? obj.description.trim().slice(0, 2_000)
        : "";
    if (!description) continue;
    const area =
      typeof obj.area === "string" && validAreas.has(obj.area)
        ? (obj.area as FeedbackAreaId)
        : undefined;
    const flagsObj = obj.flags;
    const flags: FeedbackContextFlags | undefined =
      flagsObj && typeof flagsObj === "object"
        ? {
            ...(flagsObj.offline ? { offline: true } : {}),
            ...(flagsObj.always ? { always: true } : {})
          }
        : undefined;
    const includeDiagnostics = Boolean(obj.includeDiagnostics);
    out.push({
      id:
        typeof obj.id === "string" && obj.id.trim()
          ? obj.id.trim().slice(0, 48)
          : makeId("fbr"),
      createdAt:
        typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
          ? obj.createdAt
          : Date.now(),
      type,
      ...(area ? { area } : {}),
      ...(flags && (flags.offline || flags.always) ? { flags } : {}),
      description,
      includeDiagnostics,
      ...(includeDiagnostics && obj.diagnostics && typeof obj.diagnostics === "object"
        ? { diagnostics: obj.diagnostics }
        : {})
    });
  }
  return out.slice(-MAX_PENDING_BUG_REPORTS);
}

export async function loadPendingBugReports(): Promise<
  readonly PendingFeedbackReportItem[]
> {
  if (isStudioRoute()) return [];
  try {
    const stored = await idbGet<StoredPendingBugReportsRecord>(
      IDB_STORES.PROFILE_PREFS,
      PENDING_BUG_REPORTS_PREFS_KEY
    );
    cachedPendingItems = sanitizeStoredItems(stored?.items);
    hydratedOnce = true;
  } catch {
    if (!hydratedOnce) cachedPendingItems = [];
  }
  return [...cachedPendingItems];
}

async function persistPendingBugReports(
  next: readonly PendingFeedbackReportItem[]
): Promise<void> {
  if (isStudioRoute()) return;
  cachedPendingItems = [...next].slice(-MAX_PENDING_BUG_REPORTS);
  hydratedOnce = true;
  if (cachedPendingItems.length === 0) {
    await idbDelete(
      IDB_STORES.PROFILE_PREFS,
      PENDING_BUG_REPORTS_PREFS_KEY
    ).catch(() => {});
  } else {
    const record: StoredPendingBugReportsRecord = {
      key: PENDING_BUG_REPORTS_PREFS_KEY,
      items: cachedPendingItems,
      updatedAt: Date.now()
    };
    await idbPut(IDB_STORES.PROFILE_PREFS, record);
  }
  notifyQueueListeners();
}

export function isQueueableFeedbackFailure(err: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (err instanceof ApiError) {
    return err.status === 0 || err.status >= 500;
  }
  return true;
}

export async function submitFeedbackReportLive(
  payload: FeedbackSubmissionPayload
): Promise<FeedbackSubmitApiResponse> {
  if (isStudioRoute()) {
    throw new Error("STUDIO_ZERO_NETWORK_GUARD");
  }
  const cleanDescription = scrubDiagnosticText(payload.description, 2_000);
  return apiFetchJson<FeedbackSubmitApiResponse>("/api/feedback", {
    method: "POST",
    auth: "public",
    body: {
      type: payload.type,
      ...(payload.area ? { area: payload.area } : {}),
      ...(payload.flags && (payload.flags.offline || payload.flags.always)
        ? { flags: payload.flags }
        : {}),
      description: cleanDescription,
      ...(payload.diagnostics ? { diagnostics: payload.diagnostics } : {})
    },
    diagnosticScope: "FEEDBACK"
  });
}

export async function enqueuePendingBugReport(input: {
  readonly type: FeedbackReportType;
  readonly area?: FeedbackAreaId;
  readonly flags?: FeedbackContextFlags;
  readonly description: string;
  readonly includeDiagnostics: boolean;
  readonly diagnostics?: TechnicalDiagnosticsSnapshot;
}): Promise<{
  readonly item: PendingFeedbackReportItem;
  readonly pendingCount: number;
  readonly droppedOldest: boolean;
}> {
  if (isStudioRoute()) {
    throw new Error("STUDIO_ZERO_STORAGE_GUARD");
  }
  const existing = [...(await loadPendingBugReports())];
  const item: PendingFeedbackReportItem = {
    id: makeId("fbr"),
    createdAt: Date.now(),
    type: input.type,
    ...(input.area ? { area: input.area } : {}),
    ...(input.flags && (input.flags.offline || input.flags.always)
      ? { flags: input.flags }
      : {}),
    description: scrubDiagnosticText(input.description, 2_000),
    includeDiagnostics: input.includeDiagnostics,
    ...(input.includeDiagnostics && input.diagnostics
      ? { diagnostics: input.diagnostics }
      : {})
  };
  const combined = [...existing, item];
  const droppedOldest = combined.length > MAX_PENDING_BUG_REPORTS;
  const trimmed = combined.slice(-MAX_PENDING_BUG_REPORTS);
  await persistPendingBugReports(trimmed);
  return {
    item,
    pendingCount: trimmed.length,
    droppedOldest
  };
}

export async function flushPendingBugReports(): Promise<{
  readonly sentCount: number;
  readonly remainingCount: number;
  readonly lastReportCode: string | null;
}> {
  if (isStudioRoute()) {
    return { sentCount: 0, remainingCount: 0, lastReportCode: null };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    const items = await loadPendingBugReports();
    return {
      sentCount: 0,
      remainingCount: items.length,
      lastReportCode: null
    };
  }
  if (activeFlushPromise) return activeFlushPromise;

  activeFlushPromise = (async () => {
    const queue = [...(await loadPendingBugReports())];
    if (queue.length === 0) {
      return { sentCount: 0, remainingCount: 0, lastReportCode: null };
    }
    let sentCount = 0;
    let lastReportCode: string | null = null;
    const remaining = [...queue];

    while (remaining.length > 0) {
      if (isStudioRoute() || (typeof navigator !== "undefined" && !navigator.onLine)) {
        break;
      }
      const head = remaining[0]!;
      try {
        const res = await submitFeedbackReportLive({
          type: head.type,
          ...(head.area ? { area: head.area } : {}),
          ...(head.flags ? { flags: head.flags } : {}),
          description: head.description,
          ...(head.includeDiagnostics && head.diagnostics
            ? { diagnostics: head.diagnostics }
            : {})
        });
        remaining.shift();
        sentCount += 1;
        if (res.reportCode) lastReportCode = res.reportCode;
        await persistPendingBugReports(remaining);
      } catch (err: unknown) {
        if (err instanceof ApiError && (err.status === 400 || err.status === 413)) {
          remaining.shift();
          await persistPendingBugReports(remaining);
          continue;
        }
        break;
      }
    }

    return {
      sentCount,
      remainingCount: remaining.length,
      lastReportCode
    };
  })();

  try {
    return await activeFlushPromise;
  } finally {
    activeFlushPromise = null;
  }
}

onAppEvent("storage_reset_pre_teardown", () => {
  cachedPendingItems = [];
  hydratedOnce = false;
  notifyQueueListeners();
});
