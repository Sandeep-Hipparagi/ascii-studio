/**
 * Ink-Coverage Glyph Ramp Calibration.
 * Measures actual rasterized alpha coverage (0..1) per candidate glyph, sorts
 * ascending, de-duplicates near-equal coverages, and normalizes to evenly
 * spaced luminance levels so tonal ramps are perceptually monotonic.
 */

export type CalibratedRampId = 'classic' | 'detailed' | 'blocks';

export interface CalibratedRampEntry {
  readonly char: string;
  readonly coverage: number;
  readonly normalizedCoverage: number;
}

export interface CalibratedRampResult {
  readonly ramp: string;
  readonly entries: readonly CalibratedRampEntry[];
}

export const RAMP_CANDIDATE_POOLS: Readonly<Record<CalibratedRampId, string>> = {
  classic: ' .:-=+*#%@,~o0',
  detailed: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  blocks: ' ░▒▓█',
};

export const RAMP_TARGET_COUNTS: Readonly<Record<CalibratedRampId, number>> = {
  classic: 10,
  detailed: 70,
  blocks: 5,
};

/**
 * Deterministic fallback coverage table (normalized 0..1) used when a Canvas2D
 * font rasterizer is unavailable (e.g. headless Node unit tests).
 */
export const FALLBACK_GLYPH_COVERAGE: Readonly<Record<string, number>> = {
  ' ': 0.0,
  '.': 0.04,
  '`': 0.05,
  '\'': 0.06,
  ',': 0.075,
  '-': 0.09,
  ':': 0.105,
  '^': 0.115,
  '"': 0.125,
  '~': 0.14,
  ';': 0.155,
  '_': 0.17,
  '!': 0.185,
  'i': 0.2,
  '>': 0.215,
  '<': 0.218,
  '+': 0.235,
  '=': 0.255,
  '\\': 0.27,
  '/': 0.275,
  '|': 0.29,
  '(': 0.305,
  ')': 0.308,
  'l': 0.32,
  'I': 0.335,
  'r': 0.35,
  '1': 0.365,
  '?': 0.38,
  ']': 0.39,
  '[': 0.395,
  '}': 0.405,
  '{': 0.41,
  't': 0.425,
  'f': 0.44,
  'j': 0.45,
  'v': 0.465,
  'c': 0.48,
  'x': 0.495,
  'n': 0.51,
  'u': 0.525,
  'z': 0.54,
  's': 0.555,
  'o': 0.57,
  '*': 0.585,
  'a': 0.6,
  'k': 0.615,
  'h': 0.63,
  'e': 0.645,
  'Y': 0.655,
  'J': 0.665,
  'C': 0.675,
  'L': 0.685,
  'X': 0.695,
  'U': 0.705,
  'Z': 0.715,
  'O': 0.725,
  '0': 0.735,
  'q': 0.745,
  'p': 0.755,
  'd': 0.765,
  'b': 0.775,
  'm': 0.79,
  'w': 0.805,
  'Q': 0.82,
  'H': 0.835,
  'K': 0.845,
  'D': 0.855,
  'G': 0.865,
  'P': 0.875,
  'R': 0.885,
  'A': 0.895,
  'S': 0.902,
  '#': 0.912,
  '8': 0.922,
  '&': 0.932,
  '%': 0.942,
  'B': 0.955,
  'W': 0.968,
  'M': 0.98,
  '@': 0.992,
  '$': 0.998,
  '░': 0.25,
  '▒': 0.5,
  '▓': 0.75,
  '█': 1.0,
};

export function fallbackMeasureGlyphCoverage(char: string): number {
  const known = FALLBACK_GLYPH_COVERAGE[char];
  if (known !== undefined) return known;
  if (char.trim().length === 0) return 0;
  const cp = char.codePointAt(0) ?? 65;
  return 0.2 + ((cp % 53) / 53) * 0.6;
}

export interface CalibrateRampOptions {
  readonly targetCount?: number;
  readonly dedupEps?: number;
}

/**
 * Calibrates candidate characters by measured ink coverage:
 * 1. Measures each unique character in `[0..1]`.
 * 2. Sorts ascending by measured ink coverage.
 * 3. De-duplicates near-equal coverages within `dedupEps` while protecting target cardinality.
 * 4. Normalizes coverages across `[0..1]` and selects `targetCount` evenly spaced levels.
 */
export function calibrateRampByCoverage(
  candidates: string,
  measureCoverage: (char: string) => number,
  options: CalibrateRampOptions = {}
): CalibratedRampResult {
  const uniqueChars = Array.from(new Set(Array.from(candidates)));
  if (uniqueChars.length === 0) {
    return { ramp: ' ', entries: [{ char: ' ', coverage: 0, normalizedCoverage: 0 }] };
  }

  const measured = uniqueChars.map((ch) => ({
    char: ch,
    coverage: ch === ' ' ? 0 : Math.max(0, Math.min(1, measureCoverage(ch))),
    codePoint: ch.codePointAt(0) ?? 0,
  }));

  measured.sort((a, b) => {
    if (a.coverage !== b.coverage) return a.coverage - b.coverage;
    return a.codePoint - b.codePoint;
  });

  const requestedCount = options.targetCount
    ? Math.max(2, Math.min(measured.length, options.targetCount))
    : measured.length;
  const dedupEps = options.dedupEps ?? (requestedCount <= 16 ? 0.008 : 0.0015);

  // De-duplicate near-equal coverage entries while ensuring enough remain to satisfy requestedCount
  let deduped = measured;
  if (dedupEps > 0 && measured.length > 2) {
    const filtered = [measured[0]!];
    for (let i = 1; i < measured.length - 1; i += 1) {
      const cur = measured[i]!;
      const prev = filtered[filtered.length - 1]!;
      const remainingPossible = measured.length - 1 - i;
      if (
        cur.coverage - prev.coverage >= dedupEps ||
        filtered.length + remainingPossible < requestedCount
      ) {
        filtered.push(cur);
      }
    }
    filtered.push(measured[measured.length - 1]!);
    deduped = filtered;
  }

  const minCov = deduped[0]!.coverage;
  const maxCov = deduped[deduped.length - 1]!.coverage;
  const covSpan = Math.max(1e-5, maxCov - minCov);

  const normalizedAll = deduped.map((item) => ({
    char: item.char,
    coverage: item.coverage,
    normalizedCoverage: (item.coverage - minCov) / covSpan,
  }));

  if (normalizedAll.length <= requestedCount) {
    return {
      ramp: normalizedAll.map((e) => e.char).join(''),
      entries: normalizedAll,
    };
  }

  // Pick evenly spaced target levels from [0..1] cleanly without repeating characters
  const picked: CalibratedRampEntry[] = [];
  let searchStart = 0;
  for (let k = 0; k < requestedCount; k += 1) {
    const target = requestedCount === 1 ? 0 : k / (requestedCount - 1);
    const maxAllowedIdx = normalizedAll.length - (requestedCount - k);
    let bestIdx = searchStart;
    let bestDist = Math.abs(normalizedAll[bestIdx]!.normalizedCoverage - target);

    for (let idx = searchStart + 1; idx <= maxAllowedIdx; idx += 1) {
      const dist = Math.abs(normalizedAll[idx]!.normalizedCoverage - target);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    }

    const entry = normalizedAll[bestIdx]!;
    picked.push(entry);
    searchStart = bestIdx + 1;
  }

  return {
    ramp: picked.map((e) => e.char).join(''),
    entries: picked,
  };
}
