import { copyTextWithToast, mkBtn, mkEl, mkRow, pairEls, setHidden } from "../tool-shell";
import {
  computeUtcElapsedMs,
  formatStopwatchHhMmSsTenths,
  formatStopwatchSplitsClipboard,
  type StopwatchLapSplit
} from "./timer-stopwatch-math";

export function renderTool(bodyEl: HTMLElement): () => void {
  let disposed = false;
  let swAccMs = 0;
  let swStartUtcMs: number | null = null;
  let swLastLapTotalMs = 0;
  const swSplits: StopwatchLapSplit[] = [];

  const stateKicker = mkEl("div", "tsw-state-kicker hidden", "PAUSED", "sw-state-kicker");
  const swClock = mkEl("div", "tsw-big-clock tabular-nums", "00.0", "sw-clock-readout");
  const splitSub = mkEl("div", "tsw-split-sub tabular-nums hidden", undefined, "sw-split-sub");
  const clockCard = pairEls("tsw-clock-card is-idle", stateKicker, swClock, splitSub);
  clockCard.id = "sw-clock-card";
  clockCard.addEventListener("click", () => {
    if (swStartUtcMs !== null || swAccMs > 0) {
      copyTextWithToast(swClock.textContent ?? "", "COPIED");
    }
  });

  const swStartPauseBtn = mkBtn("btn-primary", "START", undefined, "btn-sw-start-pause");
  const swLapBtn = mkBtn("btn-secondary", "LAP", undefined, "btn-sw-lap");
  const swResetBtn = mkBtn("btn-secondary", "RESET", undefined, "btn-sw-reset");
  const swActions = mkRow("tsw-actions-3", swStartPauseBtn, swLapBtn, swResetBtn);

  const lapsTitle = mkEl("label", undefined, "LAPS");
  const copySplitsBtn = mkBtn(
    "btn-secondary btn-xs tool-min44",
    "COPY SPLITS",
    undefined,
    "btn-sw-copy-splits"
  );
  const splitsHeadRow = mkRow("tool-head-row", lapsTitle, copySplitsBtn);
  const colHead = pairEls(
    "tsw-split-head",
    mkEl("span", undefined, "#"),
    mkEl("span", undefined, "SPLIT"),
    mkEl("span", undefined, "TOTAL")
  );
  const splitsHost = mkEl("div", "tsw-splits-list", undefined, "sw-splits-list");
  const splitsWrap = pairEls("tsw-splits-wrap hidden", splitsHeadRow, colHead, splitsHost);
  splitsWrap.id = "sw-splits-wrap";

  const tickClock = (): void => {
    const totalMs = computeUtcElapsedMs(swAccMs, swStartUtcMs, Date.now());
    swClock.textContent = formatStopwatchHhMmSsTenths(totalMs);
    if (swSplits.length > 0) {
      const curSplitMs = Math.max(0, totalMs - swLastLapTotalMs);
      splitSub.textContent = `SPLIT #${swSplits.length + 1} \u2022 ${formatStopwatchHhMmSsTenths(curSplitMs)}`;
    }
  };

  const renderSplits = (): void => {
    splitsHost.replaceChildren();
    const hasLaps = swSplits.length > 0;
    setHidden(splitsWrap, !hasLaps);
    setHidden(splitSub, !hasLaps);
    lapsTitle.textContent = `LAPS (${swSplits.length})`;
    for (const split of swSplits) {
      splitsHost.appendChild(
        pairEls(
          "tsw-split-row tabular-nums",
          mkEl("span", undefined, `#${split.lapNumber}`),
          mkEl("span", undefined, formatStopwatchHhMmSsTenths(split.lapMs)),
          mkEl("span", undefined, formatStopwatchHhMmSsTenths(split.totalMs))
        )
      );
    }
  };

  const syncSwUi = (): void => {
    const running = swStartUtcMs !== null;
    const isIdle = !running && swAccMs === 0;
    const isPaused = !running && swAccMs > 0;
    clockCard.classList.toggle("is-idle", isIdle);
    clockCard.classList.toggle("is-paused", isPaused);
    setHidden(stateKicker, !isPaused);
    swStartPauseBtn.textContent = running ? "PAUSE" : isPaused ? "RESUME" : "START";
    swLapBtn.disabled = !running;
    swResetBtn.disabled = isIdle || running;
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
    tickClock();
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
    if (text) copyTextWithToast(text, "SPLITS COPIED TO CLIPBOARD");
  });

  const onVisChange = (): void => {
    if (!disposed) tickClock();
  };
  document.addEventListener("visibilitychange", onVisChange);
  const tickTimer = setInterval(() => {
    if (!disposed && swStartUtcMs !== null) tickClock();
  }, 100);

  bodyEl.appendChild(
    pairEls("tool-two-col-bespoke", clockCard, pairEls("tool-col-stack", swActions, splitsWrap))
  );
  syncSwUi();

  return () => {
    disposed = true;
    clearInterval(tickTimer);
    document.removeEventListener("visibilitychange", onVisChange);
  };
}
