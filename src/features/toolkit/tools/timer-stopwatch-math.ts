import { showToast } from "@shared/ui/toast-modal";

export interface StopwatchLapSplit {
  readonly lapNumber: number;
  readonly lapMs: number;
  readonly totalMs: number;
}

export type TimerAlertDisclosureTone = "neutral" | "amber";

export function computeUtcElapsedMs(
  accumulatedMs: number,
  startedAtUtcMs: number | null,
  nowUtcMs: number
): number {
  const acc = Math.max(0, accumulatedMs);
  if (startedAtUtcMs === null) return acc;
  return acc + Math.max(0, nowUtcMs - startedAtUtcMs);
}

export function formatStopwatchHhMmSsTenths(elapsedMs: number): string {
  const clamped = Math.max(0, Math.floor(elapsedMs));
  const totalTenths = Math.floor(clamped / 100);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n: number): string => String(n).padStart(2, "0");
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}.${tenths}`;
}

export function formatCountdownHhMmSs(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n: number): string => String(n).padStart(2, "0");
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}`;
}

export function formatStopwatchSplitsClipboard(
  splits: readonly StopwatchLapSplit[]
): string {
  if (splits.length === 0) return "";
  const lines = ["DOWNLOCK HUD — STOPWATCH SPLITS", "LAP\tSPLIT\tTOTAL"];
  for (const s of [...splits].reverse()) {
    lines.push(
      `#${s.lapNumber}\t${formatStopwatchHhMmSsTenths(s.lapMs)}\t${formatStopwatchHhMmSsTenths(s.totalMs)}`
    );
  }
  return lines.join("\n");
}

export function resolveTimerAlertDisclosureTone(params: {
  readonly timerRunning: boolean;
  readonly wakeLockActive: boolean;
}): TimerAlertDisclosureTone {
  return params.timerRunning && !params.wakeLockActive ? "amber" : "neutral";
}

export function parseNonNegativeIntBound(
  raw: string,
  maxVal: number
): number | null {
  const s = raw.trim();
  if (!s) return 0;
  if (!/^\d+$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  if (!Number.isFinite(n) || n < 0 || n > maxVal) return null;
  return n;
}

export interface StopwatchPaneHandle {
  readonly paneEl: HTMLDivElement;
  readonly isRunning: () => boolean;
  readonly tickClock: () => void;
}

export function mountStopwatchPane(): StopwatchPaneHandle {
  let swAccMs = 0;
  let swStartUtcMs: number | null = null;
  let swLastLapTotalMs = 0;
  const swSplits: StopwatchLapSplit[] = [];

  const paneEl = document.createElement("div");
  paneEl.className = "tool-modal-stack hidden";

  const swClock = document.createElement("div");
  swClock.id = "sw-clock-readout";
  swClock.className = "tsw-big-clock";

  const swActions = document.createElement("div");
  swActions.className = "tsw-actions-3";
  swActions.dataset.singleRow = "true";

  const makeBtn = (id: string, cls: string, label: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.id = id;
    b.className = cls;
    b.textContent = label;
    return b;
  };

  const swStartPauseBtn = makeBtn("btn-sw-start-pause", "btn-primary", "START");
  const swLapBtn = makeBtn("btn-sw-lap", "btn-secondary", "LAP");
  const swResetBtn = makeBtn("btn-sw-reset", "btn-secondary", "RESET");
  swActions.append(swStartPauseBtn, swLapBtn, swResetBtn);

  const copySplitsBtn = makeBtn("btn-sw-copy-splits", "btn-secondary btn-full", "COPY SPLITS");
  const splitsHost = document.createElement("div");
  splitsHost.id = "sw-splits-list";
  splitsHost.className = "tsw-splits-list";
  paneEl.append(swClock, swActions, copySplitsBtn, splitsHost);

  const tickClock = (): void => {
    swClock.textContent = formatStopwatchHhMmSsTenths(
      computeUtcElapsedMs(swAccMs, swStartUtcMs, Date.now())
    );
  };

  const renderSplits = (): void => {
    splitsHost.replaceChildren();
    copySplitsBtn.disabled = swSplits.length === 0;
    if (swSplits.length === 0) {
      const empty = document.createElement("div");
      empty.className = "q19-neutral-banner";
      empty.textContent = "NO LAPS RECORDED YET";
      splitsHost.appendChild(empty);
      return;
    }
    for (const split of swSplits) {
      const row = document.createElement("div");
      row.className = "tsw-split-row";
      for (const txt of [
        `LAP #${split.lapNumber}`,
        `LAP ${formatStopwatchHhMmSsTenths(split.lapMs)}`,
        `TOT ${formatStopwatchHhMmSsTenths(split.totalMs)}`
      ]) {
        const s = document.createElement("span");
        s.textContent = txt;
        row.appendChild(s);
      }
      splitsHost.appendChild(row);
    }
  };

  const syncSwUi = (): void => {
    const running = swStartUtcMs !== null;
    swStartPauseBtn.textContent = running ? "PAUSE" : "START";
    swLapBtn.disabled = !running;
    renderSplits();
    tickClock();
  };

  swStartPauseBtn.addEventListener("click", () => {
    const now = Date.now();
    if (swStartUtcMs !== null) {
      swAccMs = computeUtcElapsedMs(swAccMs, swStartUtcMs, now);
      swStartUtcMs = null;
    } else {
      swStartUtcMs = now;
    }
    syncSwUi();
  });

  swLapBtn.addEventListener("click", () => {
    if (swStartUtcMs === null) return;
    const totalMs = computeUtcElapsedMs(swAccMs, swStartUtcMs, Date.now());
    const lapMs = Math.max(0, totalMs - swLastLapTotalMs);
    swLastLapTotalMs = totalMs;
    swSplits.unshift({ lapNumber: swSplits.length + 1, lapMs, totalMs });
    renderSplits();
  });

  swResetBtn.addEventListener("click", () => {
    swAccMs = 0;
    swStartUtcMs = null;
    swLastLapTotalMs = 0;
    swSplits.length = 0;
    syncSwUi();
  });

  copySplitsBtn.addEventListener("click", () => {
    const text = formatStopwatchSplitsClipboard(swSplits);
    if (!text) return;
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      showToast("CLIPBOARD UNAVAILABLE ON THIS DEVICE", "error");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => showToast("SPLITS COPIED TO CLIPBOARD", "success"),
      () => showToast("CLIPBOARD UNAVAILABLE ON THIS DEVICE", "error")
    );
  });

  syncSwUi();
  return {
    paneEl,
    isRunning: () => swStartUtcMs !== null,
    tickClock
  };
}
