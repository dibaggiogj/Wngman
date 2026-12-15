import { toAviationSentenceCase } from "../tool-shell";
import {
  computeUtcElapsedMs,
  formatStopwatchHhMmSsTenths,
  formatStopwatchSplitsClipboard,
  type StopwatchLapSplit
} from "./timer-stopwatch-math";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function makeBtn(id: string, cls: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.id = id;
  b.className = cls;
  b.textContent = label;
  return b;
}

export function renderTool(bodyEl: HTMLElement): () => void {
  let disposed = false;
  let swAccMs = 0;
  let swStartUtcMs: number | null = null;
  let swLastLapTotalMs = 0;
  const swSplits: StopwatchLapSplit[] = [];

  const root = document.createElement("div");
  root.className = "tool-modal-stack";

  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(
    purposeEl,
    toAviationSentenceCase(
      "UTC DRIFT-FREE SPLIT STOPWATCH WITH LAP HISTORY & CLIPBOARD EXPORT."
    )
  );

  const swClock = document.createElement("div");
  swClock.id = "sw-clock-readout";
  swClock.className = "tsw-big-clock tabular-nums";

  const swActions = document.createElement("div");
  swActions.className = "tsw-actions-3";
  swActions.dataset.singleRow = "true";

  const swStartPauseBtn = makeBtn("btn-sw-start-pause", "btn-primary", "START");
  const swLapBtn = makeBtn("btn-sw-lap", "btn-secondary", "LAP");
  const swResetBtn = makeBtn("btn-sw-reset", "btn-secondary", "RESET");
  swActions.append(swStartPauseBtn, swLapBtn, swResetBtn);

  const copySplitsBtn = makeBtn(
    "btn-sw-copy-splits",
    "btn-secondary btn-full",
    "COPY SPLITS"
  );
  const splitsHost = document.createElement("div");
  splitsHost.id = "sw-splits-list";
  splitsHost.className = "tsw-splits-list";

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
      row.className = "tsw-split-row tabular-nums";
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
    if (
      typeof navigator === "undefined" ||
      typeof navigator.clipboard?.writeText !== "function"
    ) {
      showToast("CLIPBOARD UNAVAILABLE ON THIS DEVICE", "error");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => showToast("SPLITS COPIED TO CLIPBOARD", "success"),
      () => showToast("CLIPBOARD UNAVAILABLE ON THIS DEVICE", "error")
    );
  });

  const onVisChange = (): void => {
    if (!disposed) tickClock();
  };
  document.addEventListener("visibilitychange", onVisChange);

  const tickTimer = setInterval(() => {
    if (!disposed && swStartUtcMs !== null) tickClock();
  }, 100);

  root.append(purposeEl, swClock, swActions, copySplitsBtn, splitsHost);
  bodyEl.appendChild(root);
  syncSwUi();

  return () => {
    disposed = true;
    clearInterval(tickTimer);
    document.removeEventListener("visibilitychange", onVisChange);
  };
}
