export interface StopwatchLapSplit {
  readonly lapNumber: number;
  readonly lapMs: number;
  readonly totalMs: number;
}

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
  if (hr > 0) return `${hr}:${pad2(min)}:${pad2(sec)}.${tenths}`;
  if (min >= 10) return `${pad2(min)}:${pad2(sec)}.${tenths}`;
  if (min >= 1) return `${min}:${pad2(sec)}.${tenths}`;
  return `${pad2(sec)}.${tenths}`;
}

export function formatStopwatchSplitsClipboard(
  splits: readonly StopwatchLapSplit[]
): string {
  if (splits.length === 0) return "";
  const lines = ["DOWNLOCK HUD \u2014 STOPWATCH SPLITS", "LAP\tSPLIT\tTOTAL"];
  for (const s of [...splits].reverse()) {
    lines.push(
      `#${s.lapNumber}\t${formatStopwatchHhMmSsTenths(s.lapMs)}\t${formatStopwatchHhMmSsTenths(s.totalMs)}`
    );
  }
  return lines.join("\n");
}
