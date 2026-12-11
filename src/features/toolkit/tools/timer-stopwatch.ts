import { toAviationSentenceCase } from "../tool-shell";
import {
  formatCountdownHhMmSs,
  mountStopwatchPane,
  parseNonNegativeIntBound,
  resolveTimerAlertDisclosureTone
} from "./timer-stopwatch-math";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface WakeLockSentinelLike {
  readonly released?: boolean;
  readonly release: () => Promise<void>;
  readonly addEventListener?: (type: "release", fn: () => void) => void;
}

interface NavigatorWithWakeLock {
  readonly wakeLock?: {
    readonly request?: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
}

interface BenchAudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: AudioDestinationNode;
  readonly resume: () => Promise<void>;
  readonly close: () => Promise<void>;
  readonly createOscillator: () => OscillatorNode;
  readonly createGain: () => GainNode;
}

type AudioCtor = new () => BenchAudioContextLike;

function getAudioConstructor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function supportsWakeLock(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as unknown as NavigatorWithWakeLock;
  return typeof nav.wakeLock?.request === "function";
}

function makeNumericField(id: string, labelText: string, initialVal: string) {
  const wrap = document.createElement("div");
  wrap.className = "field-group";
  const lbl = document.createElement("label");
  lbl.htmlFor = id;
  lbl.textContent = labelText;
  const inp = document.createElement("input");
  inp.type = "text";
  inp.inputMode = "numeric";
  inp.pattern = "[0-9]*";
  inp.autocomplete = "off";
  inp.id = id;
  inp.value = initialVal;
  wrap.append(lbl, inp);
  return { wrap, inp };
}

function makeBtn(id: string, cls: string, text: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.id = id;
  b.className = cls;
  b.textContent = text;
  return b;
}

export function renderTool(bodyEl: HTMLElement): () => void {
  let disposed = false;

  let tmrRemainingMs = 5 * 60 * 1000;
  let tmrEndsAtUtcMs: number | null = null;
  let tmrRunning = false;
  let tmrExpired = false;
  let keepAwakeRequested = false;
  let activeSentinel: WakeLockSentinelLike | null = null;
  let wakeLockActive = false;
  let benchAudioCtx: BenchAudioContextLike | null = null;

  const root = document.createElement("div");
  root.className = "tool-modal-stack";

  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(
    purposeEl,
    toAviationSentenceCase(
      "PERSONAL BENCH COUNTDOWN TIMER (SEPARATE FROM A/C CURE TIMERS) & UTC DRIFT-FREE SPLIT STOPWATCH."
    )
  );

  const tabsRow = document.createElement("div");
  tabsRow.className = "q19-tabs-2";
  tabsRow.dataset.singleRow = "true";
  const tmrTabBtn = makeBtn("btn-tsw-tab-timer", "q19-tab-btn active", "TIMER");
  const swTabBtn = makeBtn("btn-tsw-tab-stopwatch", "q19-tab-btn", "STOPWATCH");
  tabsRow.append(tmrTabBtn, swTabBtn);

  const tmrPane = document.createElement("div");
  tmrPane.className = "tool-modal-stack";

  const tmrClock = document.createElement("div");
  tmrClock.id = "tmr-clock-readout";
  tmrClock.className = "tsw-big-clock";

  const expiredBanner = document.createElement("div");
  expiredBanner.id = "tmr-expired-banner";
  expiredBanner.className = "q19-success-banner hidden";
  const expiredText = document.createElement("span");
  expiredText.textContent = "BENCH TIMER COMPLETE — 00:00:00";
  const dismissExpBtn = makeBtn("btn-tmr-dismiss", "btn-secondary btn-xs", "DISMISS");
  expiredBanner.append(expiredText, dismissExpBtn);

  const hmsGrid = document.createElement("div");
  hmsGrid.className = "tsw-hms-grid";
  const fHh = makeNumericField("inp-tmr-hh", "HH", "00");
  const fMm = makeNumericField("inp-tmr-mm", "MM", "05");
  const fSs = makeNumericField("inp-tmr-ss", "SS", "00");
  hmsGrid.append(fHh.wrap, fMm.wrap, fSs.wrap);

  const presetsRow = document.createElement("div");
  presetsRow.className = "tool-chip-row";
  const presetBtns: [number, HTMLButtonElement][] = [];
  for (const [lbl, mins] of [["1M", 1], ["5M", 5], ["10M", 10], ["15M", 15], ["30M", 30]] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-chip-btn";
    b.dataset.tmrPresetMin = String(mins);
    b.textContent = lbl;
    b.addEventListener("click", () => {
      if (tmrRunning) return;
      fHh.inp.value = "00";
      fMm.inp.value = String(mins).padStart(2, "0");
      fSs.inp.value = "00";
      tmrRemainingMs = mins * 60 * 1000;
      tmrExpired = false;
      syncUi();
    });
    presetBtns.push([mins, b]);
    presetsRow.appendChild(b);
  }

  const tmrActions = document.createElement("div");
  tmrActions.className = "tsw-actions-2";
  tmrActions.dataset.singleRow = "true";
  const tmrStartPauseBtn = makeBtn("btn-tmr-start-pause", "btn-primary", "START");
  const tmrResetBtn = makeBtn("btn-tmr-reset", "btn-secondary", "RESET");
  tmrActions.append(tmrStartPauseBtn, tmrResetBtn);

  const wakeBtn = makeBtn(
    "btn-tmr-wake-lock",
    supportsWakeLock() ? "tool-chip-btn btn-full" : "tool-chip-btn btn-full hidden",
    "KEEP SCREEN AWAKE: OFF"
  );
  wakeBtn.setAttribute("aria-pressed", "false");

  const screenDisclosure = document.createElement("div");
  screenDisclosure.id = "tmr-screen-disclosure";
  screenDisclosure.className = "q19-neutral-banner";
  screenDisclosure.textContent = "SCREEN MUST STAY ON FOR AUDIO ALERT";
  tmrPane.append(tmrClock, expiredBanner, hmsGrid, presetsRow, tmrActions, wakeBtn, screenDisclosure);

  const swTab = mountStopwatchPane();

  const releaseWakeLock = async (): Promise<void> => {
    const s = activeSentinel;
    activeSentinel = null;
    wakeLockActive = false;
    if (s) {
      try { await s.release(); } catch { /* ignore */ }
    }
  };

  const acquireWakeLockIfNeeded = async (): Promise<void> => {
    if (disposed || !keepAwakeRequested || !tmrRunning || !supportsWakeLock()) {
      await releaseWakeLock();
      if (!disposed) syncUi();
      return;
    }
    if (activeSentinel && activeSentinel.released !== true) {
      wakeLockActive = true;
      syncUi();
      return;
    }
    try {
      const nav = navigator as unknown as NavigatorWithWakeLock;
      const sentinel = await nav.wakeLock!.request!("screen");
      if (disposed || !keepAwakeRequested || !tmrRunning) {
        await sentinel.release().catch(() => {});
        return;
      }
      activeSentinel = sentinel;
      wakeLockActive = true;
      sentinel.addEventListener?.("release", () => {
        if (activeSentinel === sentinel) {
          activeSentinel = null;
          wakeLockActive = false;
          if (!disposed) syncUi();
        }
      });
    } catch {
      activeSentinel = null;
      wakeLockActive = false;
    }
    if (!disposed) syncUi();
  };

  const primeAudioOnGesture = (): void => {
    const Ctor = getAudioConstructor();
    if (!Ctor) return;
    try {
      if (!benchAudioCtx || benchAudioCtx.state === "closed") benchAudioCtx = new Ctor();
      if (benchAudioCtx.state === "suspended") void benchAudioCtx.resume().catch(() => {});
    } catch {
      benchAudioCtx = null;
    }
  };

  const playGentleChime = (): void => {
    try {
      const Ctor = getAudioConstructor();
      if (!benchAudioCtx && Ctor) benchAudioCtx = new Ctor();
      const ctx = benchAudioCtx;
      if (!ctx || ctx.state === "closed") return;
      void ctx.resume().catch(() => {});
      const base = ctx.currentTime;
      for (const [idx, freq] of [587.33, 739.99, 880].entries()) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, base + idx * 0.16);
        gain.gain.setValueAtTime(0.0001, base + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.14, base + idx * 0.16 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, base + idx * 0.16 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(base + idx * 0.16);
        osc.stop(base + idx * 0.16 + 0.3);
      }
    } catch {
      // Degrade gracefully if Web Audio unavailable
    }
  };

  const readInputDurationMs = (): number | null => {
    const hh = parseNonNegativeIntBound(fHh.inp.value, 99);
    const mm = parseNonNegativeIntBound(fMm.inp.value, 59);
    const ss = parseNonNegativeIntBound(fSs.inp.value, 59);
    return hh === null || mm === null || ss === null ? null : (hh * 3600 + mm * 60 + ss) * 1000;
  };

  const syncClocksAndBanner = (): void => {
    const now = Date.now();
    if (tmrRunning && tmrEndsAtUtcMs !== null) {
      const rem = tmrEndsAtUtcMs - now;
      if (rem <= 0) {
        tmrRemainingMs = 0;
        tmrEndsAtUtcMs = null;
        tmrRunning = false;
        tmrExpired = true;
        void releaseWakeLock();
        playGentleChime();
      } else {
        tmrRemainingMs = rem;
      }
    }
    tmrClock.textContent = formatCountdownHhMmSs(tmrRemainingMs);
    tmrClock.classList.toggle("is-expired", tmrExpired);
    expiredBanner.classList.toggle("hidden", !tmrExpired);
    const matchMs = tmrRunning ? null : readInputDurationMs();
    for (const [mins, btn] of presetBtns) {
      btn.classList.toggle("active", matchMs === mins * 60_000);
    }

    const tone = resolveTimerAlertDisclosureTone({ timerRunning: tmrRunning, wakeLockActive });
    screenDisclosure.className = tone === "amber" ? "q19-amber-banner" : "q19-neutral-banner";
    screenDisclosure.dataset.disclosureTone = tone;
    swTab.tickClock();
  };

  const syncUi = (): void => {
    fHh.inp.disabled = tmrRunning;
    fMm.inp.disabled = tmrRunning;
    fSs.inp.disabled = tmrRunning;
    tmrStartPauseBtn.textContent = tmrRunning ? "PAUSE" : "START";
    wakeBtn.classList.toggle("active", keepAwakeRequested);
    wakeBtn.setAttribute("aria-pressed", String(keepAwakeRequested));
    wakeBtn.textContent = keepAwakeRequested
      ? wakeLockActive ? "KEEP SCREEN AWAKE: ACTIVE" : "KEEP SCREEN AWAKE: ON"
      : "KEEP SCREEN AWAKE: OFF";
    syncClocksAndBanner();
  };

  for (const field of [fHh, fMm, fSs]) {
    field.inp.addEventListener("input", () => {
      if (tmrRunning) return;
      const ms = readInputDurationMs();
      if (ms !== null) {
        tmrRemainingMs = ms;
        tmrExpired = false;
        syncClocksAndBanner();
      }
    });
  }

  tmrStartPauseBtn.addEventListener("click", () => {
    if (tmrRunning) {
      tmrRemainingMs = tmrEndsAtUtcMs !== null ? Math.max(0, tmrEndsAtUtcMs - Date.now()) : tmrRemainingMs;
      tmrEndsAtUtcMs = null;
      tmrRunning = false;
      void releaseWakeLock().then(() => { if (!disposed) syncUi(); });
      return syncUi();
    }
    if (tmrRemainingMs <= 0) {
      const fromInputs = readInputDurationMs();
      if (fromInputs === null || fromInputs <= 0) {
        return showToast("ENTER COUNTDOWN DURATION > 00:00:00", "error");
      }
      tmrRemainingMs = fromInputs;
    }
    primeAudioOnGesture();
    tmrExpired = false;
    tmrEndsAtUtcMs = Date.now() + tmrRemainingMs;
    tmrRunning = true;
    void acquireWakeLockIfNeeded();
    syncUi();
  });

  tmrResetBtn.addEventListener("click", () => {
    tmrEndsAtUtcMs = null;
    tmrRunning = false;
    tmrExpired = false;
    tmrRemainingMs = Math.max(0, readInputDurationMs() ?? 5 * 60 * 1000);
    void releaseWakeLock().then(() => { if (!disposed) syncUi(); });
    syncUi();
  });

  dismissExpBtn.addEventListener("click", () => { tmrExpired = false; syncUi(); });
  wakeBtn.addEventListener("click", () => {
    keepAwakeRequested = !keepAwakeRequested;
    void acquireWakeLockIfNeeded();
    syncUi();
  });

  const switchTab = (next: "timer" | "stopwatch"): void => {
    tmrTabBtn.classList.toggle("active", next === "timer");
    swTabBtn.classList.toggle("active", next === "stopwatch");
    tmrPane.classList.toggle("hidden", next !== "timer");
    swTab.paneEl.classList.toggle("hidden", next !== "stopwatch");
    syncUi();
  };
  tmrTabBtn.addEventListener("click", () => switchTab("timer"));
  swTabBtn.addEventListener("click", () => switchTab("stopwatch"));

  const onVisChange = (): void => {
    if (disposed) return;
    if (document.visibilityState === "visible" && tmrRunning && keepAwakeRequested) {
      void acquireWakeLockIfNeeded();
    }
    syncClocksAndBanner();
  };
  document.addEventListener("visibilitychange", onVisChange);

  const tickTimer = setInterval(() => {
    if (!disposed && (tmrRunning || swTab.isRunning())) syncClocksAndBanner();
  }, 100);

  root.append(purposeEl, tabsRow, tmrPane, swTab.paneEl);
  bodyEl.appendChild(root);
  syncUi();

  return () => {
    disposed = true;
    clearInterval(tickTimer);
    document.removeEventListener("visibilitychange", onVisChange);
    void releaseWakeLock();
    if (benchAudioCtx) {
      const ctxToClose = benchAudioCtx;
      benchAudioCtx = null;
      void ctxToClose.close().catch(() => {});
    }
  };
}
