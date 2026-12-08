import { UNDO_TOAST_MS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import { dismissToast } from "@shared/ui/toast-modal";

export interface GlobalUndoToastRequest {
  readonly actionLabel: string;
  readonly itemTitle: string;
  readonly originTailId?: string;
  readonly durationMs?: number;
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
  readonly commitTimer: ReturnType<typeof setTimeout>;
  readonly tickTimer: ReturnType<typeof setInterval>;
  readonly onCommit: () => void | Promise<void>;
  readonly onUndo: () => void | Promise<void>;
}

let undoSeq = 0;
let activeEntry: ActiveUndoEntry | null = null;
let lifecycleListenersBound = false;

let hostEl: HTMLDivElement | null = null;
let pillEl: HTMLDivElement | null = null;
let statusLineEl: HTMLDivElement | null = null;
let titleLineEl: HTMLDivElement | null = null;
let undoBtnEl: HTMLButtonElement | null = null;
let barFillEl: HTMLDivElement | null = null;

function ensureUndoToastDom(): void {
  if (typeof document === "undefined") return;
  if (hostEl && hostEl.isConnected) return;

  const existing = document.getElementById("wngman-undo-toast-host");
  if (existing) existing.remove();

  hostEl = document.createElement("div");
  hostEl.id = "wngman-undo-toast-host";
  hostEl.className = "undo-toast-host hidden";

  pillEl = document.createElement("div");
  pillEl.id = "wngman-undo-toast";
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

  onAppEvent("navigate", () => {
    if (activeEntry) {
      void flushPendingGlobalUndo();
    }
  });

  onAppEvent("aircraft_changed", ({ activeAircraftId, reason }) => {
    if (!activeEntry) return;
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
}

export function hasActiveGlobalUndo(): boolean {
  return activeEntry !== null;
}

export function getActiveGlobalUndoOriginId(): string {
  return activeEntry?.originTailId ?? "";
}

export async function flushPendingGlobalUndo(): Promise<void> {
  const cur = teardownActiveEntryDomAndTimers();
  if (!cur) return;
  await cur.onCommit();
}

export async function triggerGlobalUndoRestore(): Promise<boolean> {
  const cur = teardownActiveEntryDomAndTimers();
  if (!cur) return false;
  await cur.onUndo();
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

  // Single-level queue: flush any prior pending undo immediately to its origin before replacing
  if (activeEntry) {
    const prior = teardownActiveEntryDomAndTimers();
    if (prior) {
      void prior.onCommit();
    }
  }

  // Ensure standard transient bottom toast never overlaps the Global Undo Toast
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
