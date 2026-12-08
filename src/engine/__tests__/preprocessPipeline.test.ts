import { describe, expect, it } from 'vitest';

import {
  analyzeLumaMetrics,
  applyAutoGamma,
  applyClahe,
  buildAutoTuneFromLuma,
  deblockLuma,
  denoiseLuma,
  deriveAutoTuneFromMetrics,
  histogramEqualiseLuma,
  resampleAreaAverage,
  rgbaToLinearAndSrgbLuma,
  runPreprocessPipeline,
  solveAutoGamma,
  stretchLevels,
  unsharpMaskLuma,
} from '../realtime/preprocessPipeline';

describe('preprocessPipeline', () => {
  it('converts RGBA8 into linear Rec.709 and perceptual sRGB luma buffers', () => {
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 255,
      128, 128, 128, 255,
      255, 255, 255, 255,
      255, 0, 0, 255,
    ]);
    const { linear, srgb } = rgbaToLinearAndSrgbLuma(rgba, 4, 1);

    expect(linear[0]).toBe(0);
    expect(srgb[0]).toBe(0);
    expect(linear[1]).toBeCloseTo(0.2158, 3);
    expect(srgb[1]).toBeCloseTo(128 / 255, 3);
    expect(linear[2]).toBeCloseTo(1, 5);
    expect(srgb[2]).toBeCloseTo(1, 5);
    // Pure red luminance weight ~0.2126 in linear light
    expect(linear[3]).toBeCloseTo(0.2126, 3);
    expect(srgb[3]).toBeGreaterThan(linear[3]!);
  });

  it('adaptively denoises (gaussian + edge-preserving bilateral) and deblocks', () => {
    const w = 16;
    const h = 16;
    const stepImg = new Float32Array(w * h);
    // Sharp vertical edge at x = 8, plus noisy spike inside left half
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        stepImg[y * w + x] = x < 8 ? 0.2 : 0.85;
      }
    }
    stepImg[4 * w + 3] = 0.7;

    const noneOut = denoiseLuma(stepImg, w, h, 'none');
    expect(noneOut[4 * w + 3]).toBeCloseTo(0.7, 5);

    const gaussOut = denoiseLuma(stepImg, w, h, 'gaussian');
    expect(gaussOut[4 * w + 3]!).toBeLessThan(0.5);

    const bilatOut = denoiseLuma(stepImg, w, h, 'bilateral');
    // Preserves sharp 0.2 -> 0.85 step across x=7 -> x=8 better than wide blur
    expect(bilatOut[4 * w + 8]! - bilatOut[4 * w + 7]!).toBeGreaterThan(0.55);

    // Blocky seam at x=8 (mild 0.05 step across 8-px block border)
    const blocky = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        blocky[y * w + x] = x < 8 ? 0.4 : 0.45;
      }
    }
    const deblocked = deblockLuma(blocky, w, h, 0.5);
    expect(deblocked[8]! - deblocked[7]!).toBeLessThan(0.05);
  });

  it('stretches p1..p99 levels with <= 4x gain cap and applies CLAHE without lifting #000', () => {
    const narrow = new Float32Array([0.1, 0.15, 0.2, 0.25]);
    const stretched = stretchLevels(narrow, 0.1, 0.25, 4.0);
    // Span 0.15 would need 6.67x, clamped at 4.0x: (0.25 - 0.10) * 4 = 0.60
    expect(stretched[0]).toBeCloseTo(0, 5);
    expect(stretched[3]).toBeCloseTo(0.6, 5);

    const w = 16;
    const h = 16;
    const lowContrast = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        lowContrast[y * w + x] = x < 4 ? 0 : 0.25 + ((x + y) % 4) * 0.04;
      }
    }
    const eq = applyClahe(lowContrast, w, h, 4, 4, 2.0, 0.5);
    expect(eq[0]).toBe(0);
    expect(eq[8 * w + 10]!).toBeGreaterThan(lowContrast[8 * w + 10]!);
  });

  it('solves auto-gamma near target 0.42 clamped to [0.6, 1.6] and applies unsharp mask', () => {
    const dark = new Float32Array(64).fill(0.25);
    const gammaDark = solveAutoGamma(dark, 0.42, 0.6, 1.6);
    const adjusted = applyAutoGamma(dark, gammaDark);
    const mean = adjusted.reduce((a, b) => a + b, 0) / adjusted.length;
    expect(gammaDark).toBeGreaterThanOrEqual(0.6);
    expect(gammaDark).toBeLessThan(1.0);
    expect(mean).toBeCloseTo(0.42, 2);

    const veryDark = new Float32Array(64).fill(0.05);
    expect(solveAutoGamma(veryDark, 0.42, 0.6, 1.6)).toBe(0.6);

    const w = 8;
    const h = 8;
    const edge = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        edge[y * w + x] = x < 4 ? 0.3 : 0.7;
      }
    }
    const sharpOut = unsharpMaskLuma(edge, w, h, 1.0, 0.6);
    expect(sharpOut[4 * w + 4]!).toBeGreaterThanOrEqual(0.7);
    expect(sharpOut[4 * w + 3]!).toBeLessThanOrEqual(0.3);
  });

  it('resamples by exact area-average footprint and equalises final cells', () => {
    // 4x2 image: left 2x2 is 0.2, right 2x2 is 0.8
    const src = new Float32Array([
      0.2, 0.2, 0.8, 0.8,
      0.2, 0.2, 0.8, 0.8,
    ]);
    const resampled = resampleAreaAverage(src, 4, 2, 2, 1);
    expect(resampled[0]).toBeCloseTo(0.2, 5);
    expect(resampled[1]).toBeCloseTo(0.8, 5);

    // Non-integer footprint: 3 pixels downsampled to 2 cells
    const src3 = new Float32Array([0.0, 0.6, 0.6]);
    const res2 = resampleAreaAverage(src3, 3, 1, 2, 1);
    // Left cell covers [0, 1.5] => (1*0 + 0.5*0.6)/1.5 = 0.2
    expect(res2[0]).toBeCloseTo(0.2, 4);
    expect(res2[1]).toBeCloseTo(0.6, 4);

    // Histogram equalization spreads clustered mid-tones across [0, 1]
    const clustered = new Float32Array([0.4, 0.42, 0.44, 0.46, 0.48, 0.5]);
    const eq = histogramEqualiseLuma(clustered, 0.6);
    expect(eq[5]! - eq[0]!).toBeGreaterThan(clustered[5]! - clustered[0]!);
    expect(eq[0]!).toBeLessThan(clustered[0]!);
    expect(eq[5]!).toBeGreaterThan(clustered[5]!);
  });

  it('produces valid end-to-end pipeline output and auto-tune toggles', () => {
    const w = 32;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4;
        const val = Math.round(((x + y) / (w + h - 2)) * 90) + 15;
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
        rgba[idx + 3] = 255;
      }
    }

    const { srgb } = rgbaToLinearAndSrgbLuma(rgba, w, h);
    const { metrics, tune } = buildAutoTuneFromLuma(srgb, w, h);
    expect(metrics.mean).toBeLessThan(0.45);
    expect(tune.levels.enabled).toBe(true);
    expect(tune.gamma).toBeGreaterThanOrEqual(0.6);
    expect(tune.gamma).toBeLessThanOrEqual(1.6);

    const fromMetrics = deriveAutoTuneFromMetrics(metrics);
    expect(fromMetrics.equaliseStrength).toBe(0.6);

    const out = runPreprocessPipeline(rgba, w, h, {
      cols: 16,
      rows: 16,
      cellSizePx: 8,
      tune,
    });
    expect(out.cellLuma.length).toBe(256);
    const outMin = Math.min(...out.cellLuma);
    const outMax = Math.max(...out.cellLuma);
    expect(outMax - outMin).toBeGreaterThan(0.5);

    const analyzed = analyzeLumaMetrics(out.cellLuma, 16, 16);
    expect(analyzed.mean).toBeGreaterThan(0.25);
  });
});
