import { UNDO_TOAST_MS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import { dismissToast } from "@shared/ui/toast-modal";

export interface GlobalUndoToastRequest {
  readonly actionLabel: string;
  readonly itemTitle: string;
  readonly originTailId?: string;
  readonly durationMs?: number;
  readonly exemptHomeRedirect?: boolean;
  readonly onCommit: () => void | Promise<void>;
  readonly onUndo: () => void | Promise<void>;
}

interface ActiveUndoEntry {
  readonly id: number;
  readonly actionLabel: string;
  readonly itemTitle: string;
  readonly originTailId: string;
  readonly durationMs: number;
  readonly deadlineAt: number;
  readonly exemptHomeRedirect: boolean;
  readonly commitTimer: ReturnType<typeof setTimeout>;
  readonly tickTimer: ReturnType<typeof setInterval>;
  readonly onCommit: () => void | Promise<void>;
  readonly onUndo: () => void | Promise<void>;
}

let undoSeq = 0;
let activeEntry: ActiveUndoEntry | null = null;
let lifecycleListenersBound = false;
let serializedOpChain: Promise<void> = Promise.resolve();

let hostEl: HTMLDivElement | null = null;
let pillEl: HTMLDivElement | null = null;
let statusLineEl: HTMLDivElement | null = null;
let titleLineEl: HTMLDivElement | null = null;
let undoBtnEl: HTMLButtonElement | null = null;
let barFillEl: HTMLDivElement | null = null;

function enqueueSerializedOp(fn: () => void | Promise<void>): Promise<void> {
  const run = async (): Promise<void> => {
    await fn();
  };
  const next = serializedOpChain.then(run, run);
  serializedOpChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function ensureUndoToastDom(): void {
  if (typeof document === "undefined") return;
  if (hostEl && hostEl.isConnected) return;

  const existing = document.getElementById("downlock-undo-toast-host");
  if (existing) existing.remove();

  hostEl = document.createElement("div");
  hostEl.id = "downlock-undo-toast-host";
  hostEl.className = "undo-toast-host hidden";

  pillEl = document.createElement("div");
  pillEl.id = "downlock-undo-toast";
  pillEl.className = "undo-toast-pill";
  pillEl.setAttribute("role", "status");
  pillEl.setAttribute("aria-live", "polite");

  const rowEl = document.createElement("div");
  rowEl.className = "undo-toast-row";

  const copyEl = document.createElement("div");
  copyEl.className = "undo-toast-copy";

  statusLineEl = document.createElement("div");
  statusLineEl.className = "undo-toast-status slashed-nums";

  titleLineEl = document.createElement("div");
  titleLineEl.className = "undo-toast-title";

  copyEl.append(statusLineEl, titleLineEl);

  undoBtnEl = document.createElement("button");
  undoBtnEl.type = "button";
  undoBtnEl.id = "btn-global-undo-toast";
  undoBtnEl.className = "undo-toast-btn";
  undoBtnEl.setAttribute("aria-label", "UNDO");
  undoBtnEl.appendChild(createUiIcon("undo", { className: "undo-toast-svg" }));
  const btnText = document.createElement("span");
  btnText.textContent = "UNDO";
  undoBtnEl.appendChild(btnText);

  undoBtnEl.addEventListener("click", () => {
    void triggerGlobalUndoRestore();
  });

  rowEl.append(copyEl, undoBtnEl);

  const barTrack = document.createElement("div");
  barTrack.className = "undo-toast-bar-track";
  barTrack.setAttribute("aria-hidden", "true");

  barFillEl = document.createElement("div");
  barFillEl.className = "undo-toast-bar-fill";
  barTrack.appendChild(barFillEl);

  pillEl.append(rowEl, barTrack);
  hostEl.appendChild(pillEl);
  document.body.appendChild(hostEl);
}

function teardownActiveEntryDomAndTimers(): ActiveUndoEntry | null {
  const cur = activeEntry;
  activeEntry = null;
  if (cur) {
    clearTimeout(cur.commitTimer);
    clearInterval(cur.tickTimer);
  }
  if (hostEl) {
    hostEl.classList.add("hidden");
  }
  return cur;
}

function renderActiveCountdown(entry: ActiveUndoEntry, nowMs = Date.now()): void {
  const remainingMs = Math.max(0, entry.deadlineAt - nowMs);
  const secsLeft = Math.max(1, Math.ceil(remainingMs / 1_000));
  if (statusLineEl) {
    statusLineEl.textContent = `${entry.actionLabel} • ${secsLeft}S`;
  }
  if (titleLineEl) {
    titleLineEl.textContent = entry.itemTitle;
  }
  if (barFillEl) {
    const pct = Math.max(0, Math.min(100, (remainingMs / entry.durationMs) * 100));
    barFillEl.style.width = `${pct.toFixed(2)}%`;
  }
}

function bindUndoLifecycleOnce(): void {
  if (lifecycleListenersBound) return;
  lifecycleListenersBound = true;

  onAppEvent("navigate", ({ page }) => {
    if (!activeEntry) return;
    if (activeEntry.exemptHomeRedirect && page === "home") {
      return;
    }
    void flushPendingGlobalUndo();
  });

  onAppEvent("aircraft_changed", ({ activeAircraftId, reason }) => {
    if (!activeEntry) return;
    if (reason === "rail_remove_staged" || reason === "rail_remove_undone") {
      return;
    }
    if (activeEntry.exemptHomeRedirect) {
      if (
        reason === "focus" ||
        reason === "closed_out" ||
        reason === "remote_closeout"
      ) {
        void flushPendingGlobalUndo();
      }
      return;
    }
    if (
      reason === "focus" ||
      reason === "closed_out" ||
      reason === "remote_closeout" ||
      (activeEntry.originTailId &&
        activeAircraftId !== null &&
        activeAircraftId !== activeEntry.originTailId)
    ) {
      void flushPendingGlobalUndo();
    }
  });

  if (typeof window !== "undefined") {
    const flushOnUnload = (): void => {
      if (activeEntry) {
        void flushPendingGlobalUndo();
      }
    };
    window.addEventListener("pagehide", flushOnUnload);
  }
}

export function hasActiveGlobalUndo(): boolean {
  return activeEntry !== null;
}

export function getActiveGlobalUndoOriginId(): string {
  return activeEntry?.originTailId ?? "";
}

/**
 * Flushes any active 5s undo action immediately in strict FIFO order.
 * When `matchOriginTailId` is provided (e.g. closeout on a specific tail),
 * flushes strictly if `activeEntry.originTailId === matchOriginTailId`
 * while awaiting any already-in-flight commit in the serialized queue.
 */
export async function flushPendingGlobalUndo(
  matchOriginTailId?: string
): Promise<void> {
  if (
    activeEntry &&
    (matchOriginTailId === undefined ||
      activeEntry.originTailId === matchOriginTailId)
  ) {
    const cur = teardownActiveEntryDomAndTimers();
    if (cur) {
      await enqueueSerializedOp(cur.onCommit);
      return;
    }
  }
  await serializedOpChain;
}

export async function triggerGlobalUndoRestore(): Promise<boolean> {
  const cur = teardownActiveEntryDomAndTimers();
  if (!cur) return false;
  await enqueueSerializedOp(cur.onUndo);
  return true;
}

export function dismissGlobalUndoWithoutCommit(matchOriginTailId?: string): void {
  if (!activeEntry) return;
  if (matchOriginTailId && activeEntry.originTailId !== matchOriginTailId) {
    return;
  }
  teardownActiveEntryDomAndTimers();
}

export function showGlobalUndoToast(request: GlobalUndoToastRequest): void {
  bindUndoLifecycleOnce();

  // Single-level serialized queue: flush any prior pending undo to its origin BEFORE new commits/undos run
  if (activeEntry) {
    const prior = teardownActiveEntryDomAndTimers();
    if (prior) {
      void enqueueSerializedOp(prior.onCommit);
    }
  }

  // Clear any stale standard bottom toast before displaying Global Undo pill;
  // any subsequent transient toast auto-lifts above #downlock-undo-toast-host via tokens.css :has()
  dismissToast();
  ensureUndoToastDom();

  const durationMs = Math.max(500, request.durationMs ?? UNDO_TOAST_MS);
  const nowMs = Date.now();
  const id = ++undoSeq;
  const actionLabel = request.actionLabel.trim().toUpperCase() || "REMOVING";
  const itemTitle = request.itemTitle.trim().toUpperCase() || "ITEM";
  const originTailId = (request.originTailId ?? "").trim();

  const commitTimer = setTimeout(() => {
    if (activeEntry?.id !== id) return;
    void flushPendingGlobalUndo();
  }, durationMs);

  const tickTimer = setInterval(() => {
    if (!activeEntry || activeEntry.id !== id) return;
    renderActiveCountdown(activeEntry, Date.now());
  }, 80);

  const entry: ActiveUndoEntry = {
    id,
    actionLabel,
    itemTitle,
    originTailId,
    durationMs,
    deadlineAt: nowMs + durationMs,
    exemptHomeRedirect: Boolean(request.exemptHomeRedirect),
    commitTimer,
    tickTimer,
    onCommit: request.onCommit,
    onUndo: request.onUndo
  };

  activeEntry = entry;
  if (pillEl) {
    pillEl.dataset.originTailId = originTailId;
  }
  if (undoBtnEl) {
    undoBtnEl.setAttribute("aria-label", `UNDO ${itemTitle}`);
  }
  renderActiveCountdown(entry, nowMs);
  hostEl?.classList.remove("hidden");
}
