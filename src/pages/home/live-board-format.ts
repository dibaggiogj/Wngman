import type { StoredCompanyEtopsPrefsRecord } from "@entities/profile/company-pack-prefs";
import type { EtopsMode } from "@shared/lib/etops-rules";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { createUiIcon } from "@shared/ui/icons";

export type LiveBoardColumnKey =
  | "tail"
  | "type"
  | "etops"
  | "gate"
  | "ron"
  | "eta";

export interface LiveBoardColumnHeader {
  readonly key: LiveBoardColumnKey;
  readonly label: string;
}

const RON_CODE_PREFIX_RE = /^RON\s+(.+)$/i;

export function isLiveBoardEtopsColumnVisible(
  prefs: Pick<
    StoredCompanyEtopsPrefsRecord,
    "etopsControl" | "activePackId" | "etopsMode"
  >
): boolean {
  if (prefs.etopsControl === "hide") return false;
  if (prefs.activePackId !== null && prefs.etopsMode === "none") return false;
  return true;
}

export function resolveLiveBoardEntryEtops(params: {
  readonly entryEtops?: boolean;
  readonly openTabEtops?: boolean;
  readonly knownTailEtops?: boolean;
  readonly rosterEtops?: boolean;
  readonly companyEtopsMode: EtopsMode;
}): boolean {
  if (typeof params.openTabEtops === "boolean") return params.openTabEtops;
  if (typeof params.entryEtops === "boolean") return params.entryEtops;
  if (typeof params.knownTailEtops === "boolean") return params.knownTailEtops;
  if (
    params.companyEtopsMode === "by_tail" &&
    typeof params.rosterEtops === "boolean"
  ) {
    return params.rosterEtops;
  }
  return false;
}

export function stripLiveBoardRonPrefix(rawRon: string): string {
  const clean = rawRon.trim().toUpperCase().replace(/\s+/g, " ");
  if (!clean) return "--";
  const match = RON_CODE_PREFIX_RE.exec(clean);
  if (match && match[1]) {
    return match[1].trim() || "RON";
  }
  return clean;
}

export function formatLiveBoardTelemetryCell(rawVal: string): string {
  const clean = rawVal.trim().toUpperCase();
  return clean || "--";
}

export function formatLiveBoardLocalStamp(params: {
  readonly offline: boolean;
  readonly fetchedAt: number;
  readonly stationRaw: string;
}): string {
  const hasTimestamp =
    Number.isFinite(params.fetchedAt) && params.fetchedAt > 0;
  const tz = getStationTimezone(params.stationRaw);
  if (params.offline) {
    return hasTimestamp
      ? `OFFLINE - ${formatTime24(params.fetchedAt, tz)}`
      : "OFFLINE - NO CACHED BOARD YET";
  }
  return hasTimestamp ? `LIVE - ${formatTime24(params.fetchedAt, tz)}` : "LIVE";
}

export function getLiveBoardColumnHeaders(
  compact: boolean,
  showEtops: boolean
): readonly LiveBoardColumnHeader[] {
  const cols: LiveBoardColumnHeader[] = [
    { key: "tail", label: "A/C" },
    { key: "type", label: "TYPE" }
  ];
  if (showEtops) {
    cols.push({ key: "etops", label: compact ? "ET" : "ETOPS" });
  }
  cols.push(
    { key: "gate", label: compact ? "GT" : "GATE" },
    { key: "ron", label: "RON" },
    { key: "eta", label: "ETA" }
  );
  return cols;
}

export function buildLiveBoardColumnHeaderRow(
  compact: boolean,
  showEtops: boolean
): HTMLElement {
  const headRow = document.createElement("div");
  headRow.className = "live-board-col-head";
  for (const col of getLiveBoardColumnHeaders(compact, showEtops)) {
    const cell = document.createElement("span");
    cell.className = `live-board-head-cell is-col-${col.key}`;
    cell.dataset.colKey = col.key;
    const lbl = document.createElement("span");
    lbl.className = "live-board-head-label";
    lbl.textContent = col.label;
    cell.appendChild(lbl);
    if (col.key === "gate") {
      const seamArrow = document.createElement("span");
      seamArrow.className = "live-board-seam-arrow";
      seamArrow.setAttribute("aria-hidden", "true");
      seamArrow.appendChild(
        createUiIcon("arrowRight", { className: "gate-ron-arrow-svg" })
      );
      cell.appendChild(seamArrow);
    }
    headRow.appendChild(cell);
  }
  return headRow;
}
