import { describe, expect, it } from 'vitest';

import {
  computeAutoTuneFromRgba,
  smoothAutoTuneEstimate,
} from '../realtime/autoTune';
import { CURATED_SAMPLE_ASSETS } from '../realtime/samplePresets';

describe('autoTune', () => {
  it('detects white background and sets invert=true while avoiding bgKey on bright scenes', () => {
    const w = 48;
    const h = 48;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const p = (y * w + x) * 4;
        const inSubject = x >= 16 && x <= 31 && y >= 16 && y <= 31;
        const v = inSubject ? 35 : 248;
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
        rgba[p + 3] = 255;
      }
    }

    const report = computeAutoTuneFromRgba(rgba, w, h);
    expect(report.metrics.isWhiteBackground).toBe(true);
    expect(report.params.invert).toBe(true);
    expect(report.params.ramp).toBe('detailed');
    expect(report.params.bgKey).toBeUndefined();
  });

  it('sets bgKey only for dark silhouette-like images and smooths webcam estimates', () => {
    const w = 64;
    const h = 64;
    const darkSil = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const p = (y * w + x) * 4;
        const inSubject = x >= 24 && x <= 38 && y >= 24 && y <= 38;
        const v = inSubject ? 210 : 3;
        darkSil[p] = v;
        darkSil[p + 1] = v;
        darkSil[p + 2] = v;
        darkSil[p + 3] = 255;
      }
    }

    const reportA = computeAutoTuneFromRgba(darkSil, w, h);
    expect(reportA.metrics.isSilhouetteLike).toBe(true);
    expect(reportA.params.invert).toBe(false);
    expect(reportA.params.bgKey).toBe(0.05);

    const midImg = new Uint8ClampedArray(w * h * 4).fill(140);
    for (let i = 3; i < midImg.length; i += 4) midImg[i] = 255;
    const reportB = computeAutoTuneFromRgba(midImg, w, h);
    expect(reportB.metrics.isSilhouetteLike).toBe(false);
    expect(reportB.params.bgKey).toBeUndefined();

    const smoothed = smoothAutoTuneEstimate(reportA, reportB, 0.35);
    expect(smoothed.tune.gamma).toBeGreaterThanOrEqual(Math.min(reportA.tune.gamma, reportB.tune.gamma));
    expect(smoothed.tune.gamma).toBeLessThanOrEqual(Math.max(reportA.tune.gamma, reportB.tune.gamma));
  });

  it('loads tuned presets from public/samples/manifest.json for all 10 image samples', () => {
    const imageAssets = CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'image');
    expect(imageAssets.length).toBe(10);
    for (const asset of imageAssets) {
      expect(asset.autoTune).toBeDefined();
      expect(asset.recommendedParams).toBeDefined();
      expect(asset.recommendedParams?.ramp).toBe('detailed');
    }
  });
});
