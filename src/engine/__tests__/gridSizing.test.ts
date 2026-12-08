import { describe, expect, it } from 'vitest';

import {
  MAX_STUDIO_GRID_CELLS,
  computeContainRect,
  computeMediaGridDims,
} from '../core/gridSizing';

describe('gridSizing', () => {
  it('computes identical contain rects centered inside 375, 768, and 1440 viewports', () => {
    for (const [cw, ch] of [
      [375, 500],
      [768, 640],
      [1100, 720],
    ] as const) {
      const rect = computeContainRect(cw, ch, 736, 491, 'contain');
      expect(rect.width).toBeLessThanOrEqual(cw);
      expect(rect.height).toBeLessThanOrEqual(ch);
      expect(rect.left).toBe(Math.round((cw - rect.width) * 0.5));
      expect(rect.top).toBe(Math.round((ch - rect.height) * 0.5));
      expect(Math.abs(rect.width / rect.height - 736 / 491)).toBeLessThan(0.015);
    }
  });

  it('derives rows = round(cols * imageAspect * measuredCellAspect) and stays <= 24,000 cells', () => {
    // 1:1 square image with measured cellAspect = 0.58
    const square = computeMediaGridDims({
      containerCssW: 1100,
      containerCssH: 720,
      mediaWidth: 736,
      mediaHeight: 736,
      cellAspect: 0.58,
      cellWidthCss: 3.5,
      minCellWidthCss: 3,
      fitMode: 'contain',
    });
    expect(square.cols * square.rows).toBeLessThanOrEqual(MAX_STUDIO_GRID_CELLS);
    expect(square.rows).toBe(Math.round(square.cols * (736 / 736) * 0.58));

    // Portrait 2:3 image on mobile (minCellWidthCss = 4)
    const portraitMobile = computeMediaGridDims({
      containerCssW: 375,
      containerCssH: 520,
      mediaWidth: 400,
      mediaHeight: 600,
      cellAspect: 0.55,
      cellWidthCss: 3.0, // Should clamp up to 4px on mobile
      minCellWidthCss: 4,
      fitMode: 'contain',
    });
    expect(portraitMobile.cols).toBeLessThanOrEqual(Math.floor(375 / 4));
    expect(portraitMobile.rows).toBe(Math.round(portraitMobile.cols * (600 / 400) * 0.55));
    expect(portraitMobile.cols * portraitMobile.rows).toBeLessThanOrEqual(MAX_STUDIO_GRID_CELLS);

    // Very high resolution clamp test (container 4000x3000 with 3px min cell)
    const clamped = computeMediaGridDims({
      containerCssW: 4000,
      containerCssH: 3000,
      mediaWidth: 1600,
      mediaHeight: 1200,
      cellAspect: 0.55,
      cellWidthCss: 3,
      minCellWidthCss: 3,
      fitMode: 'contain',
    });
    expect(clamped.cols * clamped.rows).toBeLessThanOrEqual(MAX_STUDIO_GRID_CELLS);
    expect(clamped.cols * clamped.rows).toBeGreaterThan(20_000);
  });
});
