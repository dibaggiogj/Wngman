function splitNormalizedWords(text: string): string[] {
  return text
    .toUpperCase()
    .replace(/[^A-Z0-9-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function isLikelyRevisedAndroidUtterance(prev: string, cur: string): boolean {
  const prevWords = splitNormalizedWords(prev);
  const curWords = splitNormalizedWords(cur);
  if (prevWords.length === 0 || curWords.length === 0) return false;
  if (curWords.length < prevWords.length) return false;

  const firstPrev = prevWords[0]!;
  const firstCur = curWords[0]!;
  if (firstPrev === firstCur) {
    return true;
  }
  const stemLen = Math.min(firstPrev.length, firstCur.length);
  if (stemLen >= 4 && firstPrev.slice(0, 4) === firstCur.slice(0, 4)) {
    return true;
  }
  return false;
}

/**
 * Deduplicates cumulative & revised single-shot chunks emitted by Android OEM
 * speech engines (e.g., ["CHECK", "CHECK LEFT", "CHECK RIGHT TIRE"] -> "CHECK RIGHT TIRE").
 */
export function mergeSpeechSegments(
  segments: readonly string[],
  isAndroid: boolean
): string {
  const cleaned = segments.map((s) => s.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  if (!isAndroid) {
    return cleaned.join(" ");
  }

  const deduped: string[] = [];
  for (const current of cleaned) {
    const prev = deduped[deduped.length - 1];
    if (!prev) {
      deduped.push(current);
      continue;
    }
    const curUp = current.toUpperCase();
    const prevUp = prev.toUpperCase();
    if (curUp === prevUp || prevUp.startsWith(curUp)) {
      continue;
    }
    if (
      curUp.startsWith(prevUp) ||
      isLikelyRevisedAndroidUtterance(prevUp, curUp)
    ) {
      deduped[deduped.length - 1] = current;
      continue;
    }
    deduped.push(current);
  }
  return deduped.join(" ");
}
