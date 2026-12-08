import { describe, expect, it } from 'vitest';

import {
  RAMP_CANDIDATE_POOLS,
  RAMP_TARGET_COUNTS,
  calibrateRampByCoverage,
  fallbackMeasureGlyphCoverage,
} from '../core/rampCalibration';

describe('rampCalibration', () => {
  it('calibrates Classic (10), Detailed (~70), and Blocks ramps in strictly monotonic coverage order', () => {
    for (const id of ['classic', 'detailed', 'blocks'] as const) {
      const res = calibrateRampByCoverage(
        RAMP_CANDIDATE_POOLS[id],
        fallbackMeasureGlyphCoverage,
        { targetCount: RAMP_TARGET_COUNTS[id] }
      );

      expect(Array.from(res.ramp).length).toBe(RAMP_TARGET_COUNTS[id]);
      expect(res.entries[0]?.char).toBe(' ');
      expect(res.entries[0]?.coverage).toBe(0);

      for (let i = 1; i < res.entries.length; i += 1) {
        expect(res.entries[i]!.coverage).toBeGreaterThanOrEqual(res.entries[i - 1]!.coverage);
        expect(res.entries[i]!.normalizedCoverage).toBeGreaterThan(
          res.entries[i - 1]!.normalizedCoverage
        );
      }
    }
  });

  it('de-duplicates near-equal coverages and respects arbitrary rasterizer coverage rankings', () => {
    // Reversed synthetic coverage ranking to verify sorting comes from measured coverage, not input string order
    const syntheticMeasure = (ch: string) => {
      const table: Record<string, number> = {
        ' ': 0.0,
        a: 0.9,
        b: 0.902, // Near-duplicate of 'a' -> dropped when targetCount=4
        c: 0.6,
        d: 0.3,
        e: 0.15,
      };
      return table[ch] ?? 0.5;
    };

    const res = calibrateRampByCoverage(' abcde', syntheticMeasure, {
      targetCount: 4,
      dedupEps: 0.01,
    });

    expect(Array.from(res.ramp).length).toBe(4);
    expect(res.ramp[0]).toBe(' ');
    expect(res.ramp[res.ramp.length - 1]).toMatch(/[ab]/);
    for (let i = 1; i < res.entries.length; i += 1) {
      expect(res.entries[i]!.coverage).toBeGreaterThan(res.entries[i - 1]!.coverage);
    }
  });
});
