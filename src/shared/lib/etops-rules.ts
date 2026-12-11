export interface EtopsScopeValue {
  readonly etops: boolean;
  readonly nonEtops: boolean;
}

export type EtopsSignificantOverrideMode = "auto" | "on" | "off";
export type EtopsMode = "none" | "by_tail";
export type EtopsControlVisibility = "show" | "hide";

export const DEFAULT_ETOPS_ATA_PRESET = [
  "21",
  "22",
  "23",
  "24",
  "26",
  "27",
  "28",
  "29",
  "30",
  "31",
  "32",
  "34",
  "35",
  "36",
  "49",
  "71",
  "72",
  "73",
  "74",
  "75",
  "76",
  "77",
  "78",
  "79",
  "80"
] as const;

export function normalizeEtopsAtaChapterCode(raw: unknown): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(num) || num < 1 || num > 99) return null;
  return String(num).padStart(2, "0");
}

export function normalizeEtopsAtaChaptersList(
  rawList: readonly string[] | undefined
): string[] {
  const seen = new Set<string>();
  for (const item of rawList ?? []) {
    const code = normalizeEtopsAtaChapterCode(item);
    if (code) seen.add(code);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}

export function extractLeadingAtaChapterCodes(ataRaw: string): string[] {
  const trimmed = ataRaw.trim().toUpperCase();
  const lead = /^(\d{1,2}(?:[/-]\d{1,2})*)(?:\b|\s|$)/.exec(trimmed);
  if (!lead?.[1]) return [];
  const out: string[] = [];
  for (const part of lead[1].split(/[/-]/)) {
    const code = normalizeEtopsAtaChapterCode(part);
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

export function findMatchedEtopsAtaChapter(
  ataRaw: string,
  etopsAtaChapters: readonly string[]
): string | null {
  if (etopsAtaChapters.length === 0) return null;
  const activeSet = new Set(normalizeEtopsAtaChaptersList(etopsAtaChapters));
  for (const code of extractLeadingAtaChapterCodes(ataRaw)) {
    if (activeSet.has(code)) return code;
  }
  return null;
}

export function normalizeItemEtopsScope(
  scope?: EtopsScopeValue | null
): EtopsScopeValue {
  if (!scope || (!scope.etops && !scope.nonEtops)) {
    return { etops: true, nonEtops: true };
  }
  return { etops: Boolean(scope.etops), nonEtops: Boolean(scope.nonEtops) };
}

export function isDefaultAllEtopsScope(
  scope?: EtopsScopeValue | null
): boolean {
  const norm = normalizeItemEtopsScope(scope);
  return norm.etops && norm.nonEtops;
}

export function doesEtopsScopeMatchAircraft(
  scope: EtopsScopeValue | null | undefined,
  isAircraftEtops: boolean
): boolean {
  const norm = normalizeItemEtopsScope(scope);
  return isAircraftEtops ? norm.etops !== false : norm.nonEtops !== false;
}

export function formatEtopsScopeG2Label(
  scope?: EtopsScopeValue | null
): string {
  const norm = normalizeItemEtopsScope(scope);
  if (norm.etops && !norm.nonEtops) return "ETOPS ONLY";
  if (!norm.etops && norm.nonEtops) return "NON-ETOPS ONLY";
  return "";
}

export function getEtopsScopeSortRank(scope?: EtopsScopeValue | null): number {
  const norm = normalizeItemEtopsScope(scope);
  if (norm.etops && !norm.nonEtops) return 0;
  if (!norm.etops && norm.nonEtops) return 1;
  return 2;
}

export function resolveTaskEtopsSignificant(params: {
  readonly etopsScope?: EtopsScopeValue | null;
  readonly etopsSignificantOverride?: EtopsSignificantOverrideMode | null;
  readonly ata: string;
  readonly etopsAtaChapters: readonly string[];
}): {
  readonly effective: boolean;
  readonly autoMatchedAta: string | null;
  readonly override: EtopsSignificantOverrideMode;
} {
  const scope = normalizeItemEtopsScope(params.etopsScope);
  const override: EtopsSignificantOverrideMode =
    params.etopsSignificantOverride === "on" ||
    params.etopsSignificantOverride === "off"
      ? params.etopsSignificantOverride
      : "auto";
  const autoMatchedAta = findMatchedEtopsAtaChapter(
    params.ata,
    params.etopsAtaChapters
  );
  if (!scope.etops) {
    return { effective: false, autoMatchedAta, override };
  }
  if (override === "on") {
    return { effective: true, autoMatchedAta, override };
  }
  if (override === "off") {
    return { effective: false, autoMatchedAta, override };
  }
  return { effective: autoMatchedAta !== null, autoMatchedAta, override };
}
