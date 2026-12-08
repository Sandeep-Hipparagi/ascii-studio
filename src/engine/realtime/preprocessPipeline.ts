/**
 * Pure Float32 Image Pre-Processing & Adaptive Auto-Tune Pipeline.
 * Every stage operates as a small pure function over normalized [0, 1] luma buffers
 * and can be individually toggled or overridden via `AutoTuneResult`.
 */

export type DenoiseMode = 'none' | 'gaussian' | 'bilateral';

export interface AutoTuneLevels {
  readonly enabled: boolean;
  readonly lo: number;
  readonly hi: number;
}

export interface AutoTuneResult {
  readonly denoise: DenoiseMode;
  readonly deblock: boolean;
  readonly levels: AutoTuneLevels;
  readonly clahe: boolean;
  readonly gamma: number;
  readonly sharpen: boolean;
  readonly sharpenAmount: number;
  readonly equalise: boolean;
  readonly equaliseStrength: number;
}

export interface LumaAnalysisMetrics {
  readonly width: number;
  readonly height: number;
  readonly mean: number;
  readonly std: number;
  readonly p1: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly pctDark: number;
  readonly pctBright: number;
  readonly laplacianVariance: number;
  readonly highFreqRms: number;
  readonly blockinessScore: number;
  readonly isSilhouetteLike: boolean;
  readonly isWhiteBackground: boolean;
}

export interface PreprocessOptions {
  readonly cols: number;
  readonly rows: number;
  readonly cellSizePx: number;
  readonly tune: AutoTuneResult;
  readonly invert?: boolean;
  readonly claheBlend?: number;
  readonly maxLevelsStretch?: number;
}

export interface PreprocessOutput {
  readonly cols: number;
  readonly rows: number;
  readonly cellLuma: Float32Array;
  readonly linearLuma: Float32Array;
  readonly srgbLuma: Float32Array;
}

const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i += 1) {
  const u = i / 255;
  SRGB_TO_LINEAR_LUT[i] =
    u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function linearToSrgb(y: number): number {
  if (y <= 0) return 0;
  if (y >= 1) return 1;
  return y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
}

export function srgbToLinear(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

/**
 * Step 1: Converts RGBA8 pixels into both linear-light Rec.709 luminance and
 * perceptually sRGB-encoded luminance buffers.
 */
export function rgbaToLinearAndSrgbLuma(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): { readonly linear: Float32Array; readonly srgb: Float32Array } {
  const n = Math.max(0, width * height);
  const linear = new Float32Array(n);
  const srgb = new Float32Array(n);

  for (let i = 0; i < n; i += 1) {
    const p = i * 4;
    const rLin = SRGB_TO_LINEAR_LUT[rgba[p] ?? 0] ?? 0;
    const gLin = SRGB_TO_LINEAR_LUT[rgba[p + 1] ?? 0] ?? 0;
    const bLin = SRGB_TO_LINEAR_LUT[rgba[p + 2] ?? 0] ?? 0;
    const yLin = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
    linear[i] = yLin;
    srgb[i] = linearToSrgb(yLin);
  }

  return { linear, srgb };
}

/**
 * Computes luminance histogram percentiles, noise (Laplacian variance on a 3x3
 * smoothed copy), 8x8 blockiness, and silhouette/white-backdrop indicators.
 */
export function analyzeLumaMetrics(
  luma: Float32Array,
  width: number,
  height: number
): LumaAnalysisMetrics {
  const n = Math.max(1, Math.min(luma.length, width * height));
  const hist = new Uint32Array(1024);
  let sum = 0;
  let darkCount = 0;
  let brightCount = 0;

  for (let i = 0; i < n; i += 1) {
    const y = clamp01(luma[i] ?? 0);
    sum += y;
    if (y < 0.05) darkCount += 1;
    if (y > 0.95) brightCount += 1;
    const bin = Math.min(1023, Math.max(0, Math.round(y * 1023)));
    hist[bin] = (hist[bin] ?? 0) + 1;
  }

  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = clamp01(luma[i] ?? 0) - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / n);

  const quantile = (q: number): number => {
    const target = Math.max(0, Math.min(n - 1, q * (n - 1)));
    let acc = 0;
    for (let b = 0; b < 1024; b += 1) {
      acc += hist[b] ?? 0;
      if (acc > target) return b / 1023;
    }
    return 1;
  };

  const smoothed = gaussianBlurLuma(luma, width, height, 0.8);
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  let residualSqSum = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const lap =
        4 * (smoothed[idx] ?? 0) -
        (smoothed[idx - 1] ?? 0) -
        (smoothed[idx + 1] ?? 0) -
        (smoothed[idx - width] ?? 0) -
        (smoothed[idx + width] ?? 0);
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;

      const diff = (luma[idx] ?? 0) - (smoothed[idx] ?? 0);
      residualSqSum += diff * diff;
    }
  }

  const lapMean = lapSum / Math.max(1, lapCount);
  const laplacianVariance = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);
  const highFreqRms = Math.sqrt(residualSqSum / Math.max(1, lapCount));

  let boundarySum = 0;
  let boundaryCount = 0;
  let interiorSum = 0;
  let interiorCount = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 1; x < width; x += 1) {
      const diff = Math.abs((luma[y * width + x] ?? 0) - (luma[y * width + x - 1] ?? 0));
      if (x % 8 === 0) {
        boundarySum += diff;
        boundaryCount += 1;
      } else {
        interiorSum += diff;
        interiorCount += 1;
      }
    }
  }
  for (let y = 1; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const diff = Math.abs((luma[y * width + x] ?? 0) - (luma[(y - 1) * width + x] ?? 0));
      if (y % 8 === 0) {
        boundarySum += diff;
        boundaryCount += 1;
      } else {
        interiorSum += diff;
        interiorCount += 1;
      }
    }
  }

  const bMean = boundarySum / Math.max(1, boundaryCount);
  const iMean = interiorSum / Math.max(1, interiorCount);
  const blockinessScore = Math.max(0, (bMean - iMean) / Math.max(1e-4, iMean));

  // Corner & border sample to detect uniform white or pure black silhouette backdrops
  let borderSum = 0;
  let borderCount = 0;
  let borderBright = 0;
  const padX = Math.max(1, Math.min(8, Math.floor(width * 0.08)));
  const padY = Math.max(1, Math.min(8, Math.floor(height * 0.08)));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= padX && x < width - padX && y >= padY && y < height - padY) continue;
      const v = clamp01(luma[y * width + x] ?? 0);
      borderSum += v;
      if (v > 0.88) borderBright += 1;
      borderCount += 1;
    }
  }
  const borderMean = borderSum / Math.max(1, borderCount);
  const pctDark = (darkCount / n) * 100;
  const pctBright = (brightCount / n) * 100;
  const isWhiteBackground = borderMean > 0.85 && borderBright / Math.max(1, borderCount) > 0.72;
  const isSilhouetteLike = (pctDark >= 52 && borderMean < 0.05) || isWhiteBackground;

  return {
    width,
    height,
    mean,
    std,
    p1: quantile(0.01),
    p5: quantile(0.05),
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    pctDark,
    pctBright,
    laplacianVariance,
    highFreqRms,
    blockinessScore,
    isSilhouetteLike,
    isWhiteBackground,
  };
}

/**
 * Separable Gaussian blur over a Float32 luma buffer.
 */
export function gaussianBlurLuma(
  src: Float32Array,
  width: number,
  height: number,
  sigma: number
): Float32Array {
  const n = width * height;
  if (n <= 0 || sigma <= 0.05) {
    return new Float32Array(src);
  }

  const radius = Math.max(1, Math.min(6, Math.ceil(sigma * 2.5)));
  const kernel = new Float32Array(radius * 2 + 1);
  const twoSigmaSq = 2 * sigma * sigma;
  let weightSum = 0;
  for (let k = -radius; k <= radius; k += 1) {
    const w = Math.exp(-(k * k) / twoSigmaSq);
    kernel[k + radius] = w;
    weightSum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] = (kernel[i] ?? 0) / weightSum;
  }

  const temp = new Float32Array(n);
  const dst = new Float32Array(n);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k;
        acc += (src[rowOff + sx] ?? 0) * (kernel[k + radius] ?? 0);
      }
      temp[rowOff + x] = acc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k;
        acc += (temp[sy * width + x] ?? 0) * (kernel[k + radius] ?? 0);
      }
      dst[rowOff + x] = acc;
    }
  }

  return dst;
}

/**
 * Edge-preserving bilateral filter (radius 2 by default) to suppress JPEG
 * noise while protecting crisp portrait/jewelry edges.
 */
export function bilateralFilterLuma(
  src: Float32Array,
  width: number,
  height: number,
  radius = 2,
  sigmaSpatial = 1.5,
  sigmaRange = 0.11
): Float32Array {
  const n = width * height;
  const dst = new Float32Array(n);
  const r = Math.max(1, Math.min(4, Math.round(radius)));
  const inv2SpatialSq = 1 / Math.max(1e-6, 2 * sigmaSpatial * sigmaSpatial);
  const inv2RangeSq = 1 / Math.max(1e-6, 2 * sigmaRange * sigmaRange);

  const side = r * 2 + 1;
  const spatialWeights = new Float32Array(side * side);
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      spatialWeights[(dy + r) * side + (dx + r)] = Math.exp(-(dx * dx + dy * dy) * inv2SpatialSq);
    }
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const center = src[y * width + x] ?? 0;
      let wSum = 0;
      let valSum = 0;

      for (let dy = -r; dy <= r; dy += 1) {
        const sy = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
        const wRow = (dy + r) * side;
        for (let dx = -r; dx <= r; dx += 1) {
          const sx = x + dx < 0 ? 0 : x + dx >= width ? width - 1 : x + dx;
          const neighbor = src[sy * width + sx] ?? 0;
          const diff = neighbor - center;
          const w = (spatialWeights[wRow + dx + r] ?? 0) * Math.exp(-(diff * diff) * inv2RangeSq);
          wSum += w;
          valSum += w * neighbor;
        }
      }

      dst[y * width + x] = wSum > 0 ? clamp01(valSum / wSum) : center;
    }
  }

  return dst;
}

/**
 * Step 2a: Adaptive spatial denoise (`none`, `gaussian` sigma 0.6, or edge-preserving `bilateral` r=2).
 */
export function denoiseLuma(
  src: Float32Array,
  width: number,
  height: number,
  mode: DenoiseMode
): Float32Array {
  if (mode === 'none') {
    return new Float32Array(src);
  }
  if (mode === 'gaussian') {
    return gaussianBlurLuma(src, width, height, 0.6);
  }
  return bilateralFilterLuma(src, width, height, 2, 1.5, 0.11);
}

/**
 * Step 2b: Mild 8x8 JPEG block-boundary smoothing that leaves real strong edges intact.
 */
export function deblockLuma(
  src: Float32Array,
  width: number,
  height: number,
  strength = 0.35
): Float32Array {
  const dst = new Float32Array(src);
  const s = clamp01(strength);
  if (s <= 0.001 || width < 8 || height < 8) return dst;

  const threshold = 0.12;

  // Smooth horizontal block seams across vertical boundary columns x % 8 === 0
  for (let y = 0; y < height; y += 1) {
    const off = y * width;
    for (let x = 8; x < width; x += 8) {
      const a = dst[off + x - 1] ?? 0;
      const b = dst[off + x] ?? 0;
      const d = Math.abs(a - b);
      if (d > 1e-4 && d < threshold) {
        const w = s * (1 - d / threshold) * 0.5;
        dst[off + x - 1] = a + (b - a) * w;
        dst[off + x] = b + (a - b) * w;
      }
    }
  }

  // Smooth vertical block seams across horizontal boundary rows y % 8 === 0
  for (let y = 8; y < height; y += 8) {
    const upOff = (y - 1) * width;
    const dnOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const a = dst[upOff + x] ?? 0;
      const b = dst[dnOff + x] ?? 0;
      const d = Math.abs(a - b);
      if (d > 1e-4 && d < threshold) {
        const w = s * (1 - d / threshold) * 0.5;
        dst[upOff + x] = a + (b - a) * w;
        dst[dnOff + x] = b + (a - b) * w;
      }
    }
  }

  return dst;
}

/**
 * Computes `[pLow, pHigh]` percentile bounds on a Float32 luma buffer.
 */
export function computePercentileRange(
  src: Float32Array,
  lowPct = 0.01,
  highPct = 0.99
): { readonly lo: number; readonly hi: number } {
  const n = src.length;
  if (n === 0) return { lo: 0, hi: 1 };

  const hist = new Uint32Array(1024);
  for (let i = 0; i < n; i += 1) {
    const bin = Math.min(1023, Math.max(0, Math.round(clamp01(src[i] ?? 0) * 1023)));
    hist[bin] = (hist[bin] ?? 0) + 1;
  }

  const find = (pct: number): number => {
    const target = Math.max(0, Math.min(n - 1, pct * (n - 1)));
    let acc = 0;
    for (let b = 0; b < 1024; b += 1) {
      acc += hist[b] ?? 0;
      if (acc > target) return b / 1023;
    }
    return 1;
  };

  const lo = find(lowPct);
  const hi = find(highPct);
  if (hi - lo < 1e-3) return { lo: 0, hi: 1 };
  return { lo, hi };
}

/**
 * Step 3a: Stretches `[lo, hi]` toward `[0, 1]` with stretch gain clamped at `<= maxStretch` (4x).
 */
export function stretchLevels(
  src: Float32Array,
  lo: number,
  hi: number,
  maxStretch = 4.0
): Float32Array {
  const dst = new Float32Array(src.length);
  const span = Math.max(1e-4, hi - lo);
  const gain = Math.min(maxStretch, 1 / span);

  for (let i = 0; i < src.length; i += 1) {
    dst[i] = clamp01(((src[i] ?? 0) - lo) * gain);
  }
  return dst;
}

/**
 * Step 3b: Contrast Limited Adaptive Histogram Equalization (8x8 tiles, clip limit 2.0, blend 0.5).
 * Preserves pure black `#000` background pixels so dark studio backdrops stay clean.
 */
export function applyClahe(
  src: Float32Array,
  width: number,
  height: number,
  tilesX = 8,
  tilesY = 8,
  clipLimit = 2.0,
  blend = 0.5
): Float32Array {
  const n = width * height;
  const dst = new Float32Array(src);
  if (n === 0 || width < 4 || height < 4 || blend <= 0.001) return dst;

  const txCount = Math.max(1, Math.min(tilesX, Math.floor(width / 2)));
  const tyCount = Math.max(1, Math.min(tilesY, Math.floor(height / 2)));
  const bins = 128;
  const cdfs = new Float32Array(tyCount * txCount * bins);

  for (let ty = 0; ty < tyCount; ty += 1) {
    const y0 = Math.floor((ty * height) / tyCount);
    const y1 = Math.floor(((ty + 1) * height) / tyCount);
    for (let tx = 0; tx < txCount; tx += 1) {
      const x0 = Math.floor((tx * width) / txCount);
      const x1 = Math.floor(((tx + 1) * width) / txCount);
      const tileArea = Math.max(1, (x1 - x0) * (y1 - y0));

      let tileMax = 0;
      const hist = new Float32Array(bins);
      for (let y = y0; y < y1; y += 1) {
        const off = y * width;
        for (let x = x0; x < x1; x += 1) {
          const val = clamp01(src[off + x] ?? 0);
          if (val > tileMax) tileMax = val;
          const b = Math.min(bins - 1, Math.max(0, Math.round(val * (bins - 1))));
          hist[b] = (hist[b] ?? 0) + 1;
        }
      }

      const cdfOffset = (ty * txCount + tx) * bins;
      // Leave near-black corner/backdrop tiles un-amplified so dark vignettes stay clean
      if (tileMax < 0.14) {
        for (let b = 0; b < bins; b += 1) {
          cdfs[cdfOffset + b] = b / (bins - 1);
        }
        continue;
      }

      const limit = Math.max(1, (clipLimit * tileArea) / bins);
      let excess = 0;
      for (let b = 0; b < bins; b += 1) {
        const h = hist[b] ?? 0;
        if (h > limit) {
          excess += h - limit;
          hist[b] = limit;
        }
      }

      const redist = excess / bins;
      for (let b = 0; b < bins; b += 1) {
        hist[b] = (hist[b] ?? 0) + redist;
      }

      let running = 0;
      for (let b = 0; b < bins; b += 1) {
        running += hist[b] ?? 0;
        cdfs[cdfOffset + b] = running / tileArea;
      }
      // Keep pure black anchored if the tile is predominantly dark backdrop
      if ((hist[0] ?? 0) + (hist[1] ?? 0) + (hist[2] ?? 0) > tileArea * 0.4) {
        cdfs[cdfOffset] = 0;
        cdfs[cdfOffset + 1] = 0;
      }
    }
  }

  const tileW = width / txCount;
  const tileH = height / tyCount;
  const alpha = clamp01(blend);

  for (let y = 0; y < height; y += 1) {
    const gy = (y + 0.5) / tileH - 0.5;
    const ty0 = Math.max(0, Math.min(tyCount - 1, Math.floor(gy)));
    const ty1 = Math.max(0, Math.min(tyCount - 1, ty0 + 1));
    const fy = ty0 === ty1 ? 0 : clamp01(gy - ty0);

    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const v = clamp01(src[idx] ?? 0);
      // Do not turn near-zero studio black backdrops grey
      if (v <= 0.008) {
        dst[idx] = v;
        continue;
      }

      const gx = (x + 0.5) / tileW - 0.5;
      const tx0 = Math.max(0, Math.min(txCount - 1, Math.floor(gx)));
      const tx1 = Math.max(0, Math.min(txCount - 1, tx0 + 1));
      const fx = tx0 === tx1 ? 0 : clamp01(gx - tx0);

      const bin = Math.min(bins - 1, Math.max(0, Math.round(v * (bins - 1))));
      const c00 = cdfs[(ty0 * txCount + tx0) * bins + bin] ?? v;
      const c10 = cdfs[(ty0 * txCount + tx1) * bins + bin] ?? v;
      const c01 = cdfs[(ty1 * txCount + tx0) * bins + bin] ?? v;
      const c11 = cdfs[(ty1 * txCount + tx1) * bins + bin] ?? v;

      const top = c00 + (c10 - c00) * fx;
      const bot = c01 + (c11 - c01) * fx;
      const eq = clamp01(top + (bot - top) * fy);
      // Taper CLAHE smoothly in deep shadows so dark vignettes do not turn grey
      const shadowTaper = v <= 0.03 ? 0 : v >= 0.12 ? 1 : (v - 0.03) / 0.09;
      const wAlpha = alpha * shadowTaper;
      dst[idx] = v * (1 - wAlpha) + eq * wAlpha;
    }
  }

  return dst;
}

/**
 * Step 4a: Solves power-law gamma in `[minGamma, maxGamma]` (`[0.6, 1.6]`) so
 * the image's mean luminance (or active non-black mean on pure-black low-key backdrops)
 * lands near `targetMean` (`0.42`).
 */
export function solveAutoGamma(
  src: Float32Array,
  targetMean = 0.42,
  minGamma = 0.6,
  maxGamma = 1.6
): number {
  if (src.length === 0) return 1;

  let activeCount = 0;
  let totalSum = 0;
  for (let i = 0; i < src.length; i += 1) {
    const v = clamp01(src[i] ?? 0);
    totalSum += v;
    if (v > 0.03) activeCount += 1;
  }

  // On dark studio backdrops (>48% near-black), solve against foreground
  // pixels so a pitch-black background does not over-brighten the subject or vignette.
  const useForeground = activeCount > 16 && activeCount < src.length * 0.52;
  const evalMean = (gamma: number): number => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < src.length; i += 1) {
      const v = clamp01(src[i] ?? 0);
      if (useForeground && v <= 0.03) continue;
      sum += v <= 0 ? 0 : Math.pow(v, gamma);
      count += 1;
    }
    return count > 0 ? sum / count : totalSum / src.length;
  };

  let lo = minGamma;
  let hi = maxGamma;
  // Higher gamma -> lower mean luminance (monotonically decreasing for v in (0,1))
  if (evalMean(lo) <= targetMean) return lo;
  if (evalMean(hi) >= targetMean) return hi;

  for (let iter = 0; iter < 18; iter += 1) {
    const mid = (lo + hi) * 0.5;
    if (evalMean(mid) > targetMean) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return Number((((lo + hi) * 0.5)).toFixed(3));
}

/**
 * Step 4b: Applies power-law gamma (`v^gamma`).
 */
export function applyAutoGamma(src: Float32Array, gamma: number): Float32Array {
  const dst = new Float32Array(src.length);
  const g = Math.max(0.2, Math.min(4.0, gamma));
  if (Math.abs(g - 1) < 1e-4) {
    dst.set(src);
    return dst;
  }
  for (let i = 0; i < src.length; i += 1) {
    const v = clamp01(src[i] ?? 0);
    dst[i] = v <= 0 ? 0 : v >= 1 ? 1 : clamp01(Math.pow(v, g));
  }
  return dst;
}

/**
 * Step 5: Unsharp mask (`src + amount * (src - blur(src, radius))`).
 */
export function unsharpMaskLuma(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
  amount: number
): Float32Array {
  if (amount <= 0.001 || radius <= 0.05) {
    return new Float32Array(src);
  }
  const blurred = gaussianBlurLuma(src, width, height, Math.max(0.4, radius));
  const dst = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 1) {
    const s = src[i] ?? 0;
    const b = blurred[i] ?? 0;
    dst[i] = clamp01(s + amount * (s - b));
  }
  return dst;
}

/**
 * Step 6: Area-average box resampling onto `(dstW, dstH)` so every grid cell
 * equals the exact area-weighted mean of its source pixel footprint.
 */
export function resampleAreaAverage(
  src: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  const cols = Math.max(1, dstW);
  const rows = Math.max(1, dstH);
  const dst = new Float32Array(cols * rows);
  if (srcW <= 0 || srcH <= 0) return dst;

  const scaleX = srcW / cols;
  const scaleY = srcH / rows;

  for (let r = 0; r < rows; r += 1) {
    const sy0 = r * scaleY;
    const sy1 = (r + 1) * scaleY;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(srcH - 1, Math.floor(Math.max(sy0, sy1 - 1e-6)));

    for (let c = 0; c < cols; c += 1) {
      const sx0 = c * scaleX;
      const sx1 = (c + 1) * scaleX;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(srcW - 1, Math.floor(Math.max(sx0, sx1 - 1e-6)));

      let wSum = 0;
      let vSum = 0;
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const oy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        const rowOff = sy * srcW;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const ox = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = Math.max(0, ox) * Math.max(0, oy);
          if (w <= 0) continue;
          wSum += w;
          vSum += w * (src[rowOff + sx] ?? 0);
        }
      }

      dst[r * cols + c] = wSum > 0 ? clamp01(vSum / wSum) : 0;
    }
  }

  return dst;
}

/**
 * Area-average resampler for RGBA8 color pixels so chromatic sources stay
 * spatially aligned with `resampleAreaAverage` luma cells.
 */
export function resampleRgbaAreaAverage(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const cols = Math.max(1, dstW);
  const rows = Math.max(1, dstH);
  const dst = new Uint8ClampedArray(cols * rows * 4);
  if (srcW <= 0 || srcH <= 0) return dst;

  const scaleX = srcW / cols;
  const scaleY = srcH / rows;

  for (let r = 0; r < rows; r += 1) {
    const sy0 = r * scaleY;
    const sy1 = (r + 1) * scaleY;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(srcH - 1, Math.floor(Math.max(sy0, sy1 - 1e-6)));

    for (let c = 0; c < cols; c += 1) {
      const sx0 = c * scaleX;
      const sx1 = (c + 1) * scaleX;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(srcW - 1, Math.floor(Math.max(sx0, sx1 - 1e-6)));

      let wSum = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const oy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        const rowOff = sy * srcW;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const ox = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = Math.max(0, ox) * Math.max(0, oy);
          if (w <= 0) continue;
          const p4 = (rowOff + sx) * 4;
          wSum += w;
          rSum += w * (src[p4] ?? 0);
          gSum += w * (src[p4 + 1] ?? 0);
          bSum += w * (src[p4 + 2] ?? 0);
          aSum += w * (src[p4 + 3] ?? 255);
        }
      }

      const out4 = (r * cols + c) * 4;
      if (wSum > 0) {
        dst[out4] = Math.round(rSum / wSum);
        dst[out4 + 1] = Math.round(gSum / wSum);
        dst[out4 + 2] = Math.round(bSum / wSum);
        dst[out4 + 3] = Math.round(aSum / wSum);
      } else {
        dst[out4 + 3] = 255;
      }
    }
  }

  return dst;
}

/**
 * Step 7: Global histogram equalization blended at `strength` (`0.6` default) so all
 * glyph ramp steps get populated while keeping pure-black background anchored at 0.
 */
export function histogramEqualiseLuma(
  cells: Float32Array,
  strength = 0.6
): Float32Array {
  const n = cells.length;
  const dst = new Float32Array(cells);
  const alpha = clamp01(strength);
  if (n <= 1 || alpha <= 0.001) return dst;

  const bins = 256;
  const hist = new Uint32Array(bins);
  // Ignore near-black studio backdrop pixels below bin 8 (~0.03) when building active CDF
  const bgBinCutoff = 8;
  let activeTotal = 0;
  for (let i = 0; i < n; i += 1) {
    const b = Math.min(bins - 1, Math.max(0, Math.round(clamp01(cells[i] ?? 0) * (bins - 1))));
    hist[b] = (hist[b] ?? 0) + 1;
    if (b > bgBinCutoff) activeTotal += 1;
  }

  const useActiveMask = activeTotal >= n * 0.12 && activeTotal < n * 0.85;
  const startBin = useActiveMask ? bgBinCutoff + 1 : 0;
  const effectiveTotal = useActiveMask ? activeTotal : n;

  const cdf = new Uint32Array(bins);
  let acc = 0;
  let cdfMin = -1;
  for (let b = startBin; b < bins; b += 1) {
    acc += hist[b] ?? 0;
    cdf[b] = acc;
    if (cdfMin < 0 && acc > 0) {
      cdfMin = acc;
    }
  }

  const denom = Math.max(1, effectiveTotal - Math.max(0, cdfMin));
  const bgFloor = startBin / (bins - 1);
  for (let i = 0; i < n; i += 1) {
    const v = clamp01(cells[i] ?? 0);
    if (useActiveMask && v <= bgFloor) {
      dst[i] = v;
      continue;
    }
    const b = Math.min(bins - 1, Math.max(0, Math.round(v * (bins - 1))));
    const rawEq = ((cdf[b] ?? 0) - Math.max(0, cdfMin)) / denom;
    const eq = clamp01(useActiveMask ? bgFloor + rawEq * (1 - bgFloor) : rawEq);
    const darkTaper = useActiveMask
      ? v <= bgFloor + 0.05
        ? clamp01((v - bgFloor) / 0.05)
        : 1
      : 1;
    const wAlpha = alpha * darkTaper;
    dst[i] = clamp01(v * (1 - wAlpha) + eq * wAlpha);
  }

  return dst;
}

/**
 * Computes deterministic `AutoTuneResult` directly from luminance metrics.
 */
export function deriveAutoTuneFromMetrics(metrics: LumaAnalysisMetrics): AutoTuneResult {
  const span = Math.max(0.01, metrics.p99 - metrics.p1);
  const midSpan = Math.max(0.01, metrics.p95 - metrics.p5);

  let denoise: DenoiseMode = 'none';
  if (metrics.laplacianVariance >= 0.0022 || metrics.highFreqRms >= 0.032) {
    denoise = 'bilateral';
  } else if (metrics.laplacianVariance >= 0.0012 || metrics.highFreqRms >= 0.02) {
    denoise = 'gaussian';
  }

  const deblock = metrics.blockinessScore >= 0.12;
  const blackFloorAnchor =
    metrics.pctDark >= 45 && !metrics.isWhiteBackground ? Math.max(metrics.p1, 0.015) : metrics.p1;
  const levels = {
    enabled: metrics.p1 > 0.015 || metrics.p99 < 0.94 || blackFloorAnchor > metrics.p1,
    lo: Number(blackFloorAnchor.toFixed(4)),
    hi: Number(metrics.p99.toFixed(4)),
  };

  // Enable CLAHE for low-contrast or dark/under-exposed images
  const clahe =
    midSpan < 0.55 || metrics.mean < 0.25 || metrics.std < 0.2 || metrics.isSilhouetteLike;

  // Estimate gamma directly using foreground/overall contrast hint before resampling
  const baseGamma =
    metrics.mean < 0.12
      ? 0.62
      : metrics.mean < 0.24
        ? 0.72
        : metrics.mean < 0.36
          ? 0.85
          : metrics.mean > 0.68
            ? 1.28
            : 1.0;

  const sharpenAmount =
    denoise === 'bilateral' ? 0.42 : denoise === 'gaussian' ? 0.58 : 0.76;

  return {
    denoise,
    deblock,
    levels,
    clahe,
    gamma: Number(Math.max(0.6, Math.min(1.6, baseGamma)).toFixed(3)),
    sharpen: true,
    sharpenAmount,
    equalise: span < 0.9 || metrics.std < 0.26 || metrics.pctDark > 45,
    equaliseStrength: 0.6,
  };
}

/**
 * Computes metrics from an sRGB luma buffer and solves the exact `gamma` in
 * `[0.6, 1.6]` after levels/CLAHE so mean luminance lands near `0.42`.
 */
export function buildAutoTuneFromLuma(
  srgb: Float32Array,
  width: number,
  height: number
): { readonly metrics: LumaAnalysisMetrics; readonly tune: AutoTuneResult } {
  const metrics = analyzeLumaMetrics(srgb, width, height);
  const initial = deriveAutoTuneFromMetrics(metrics);

  let graded = denoiseLuma(srgb, width, height, initial.denoise);
  if (initial.deblock) {
    graded = deblockLuma(graded, width, height, 0.35);
  }
  if (initial.levels.enabled) {
    graded = stretchLevels(graded, initial.levels.lo, initial.levels.hi, 4.0);
  }
  if (initial.clahe) {
    graded = applyClahe(graded, width, height, 8, 8, 2.0, 0.5);
  }
  const solvedGamma = solveAutoGamma(graded, 0.42, 0.6, 1.6);

  return {
    metrics,
    tune: {
      ...initial,
      gamma: solvedGamma,
    },
  };
}

/**
 * Executes the ordered 7-stage Float32 luma pre-processing pipeline:
 * 1. Linear & sRGB luma extraction
 * 2. Adaptive denoise + optional mild deblock
 * 3. Percentile levels stretch (<= 4x) + optional CLAHE (8x8, clip 2.0, blend 0.5)
 * 4. Auto-gamma
 * 5. Unsharp mask (`radius = 0.6 * cellSize` scaled cleanly to source raster, `amount = 0.4..0.8`)
 * 6. Area-average resample to `(cols, rows)`
 * 7. Final histogram equalization (strength 0.6)
 */
export function runPreprocessPipeline(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  options: PreprocessOptions
): PreprocessOutput {
  const { linear, srgb } = rgbaToLinearAndSrgbLuma(rgba, srcW, srcH);
  const { cols, rows, cellSizePx, tune } = options;

  let work = denoiseLuma(srgb, srcW, srcH, tune.denoise);
  if (tune.deblock) {
    work = deblockLuma(work, srcW, srcH, 0.35);
  }
  if (tune.levels.enabled) {
    work = stretchLevels(
      work,
      tune.levels.lo,
      tune.levels.hi,
      options.maxLevelsStretch ?? 4.0
    );
  }
  if (tune.clahe) {
    work = applyClahe(work, srcW, srcH, 8, 8, 2.0, options.claheBlend ?? 0.5);
  }
  work = applyAutoGamma(work, tune.gamma);

  if (tune.sharpen) {
    const cellFootprintPx = Math.max(1, srcW / Math.max(1, cols));
    const cellScale = Math.max(0.5, cellSizePx / 6);
    const radius = Math.max(0.5, Math.min(3.0, 0.6 * cellFootprintPx * Math.min(1.5, cellScale)));
    work = unsharpMaskLuma(work, srcW, srcH, radius, tune.sharpenAmount);
  }

  let cellLuma = resampleAreaAverage(work, srcW, srcH, cols, rows);

  if (tune.equalise) {
    cellLuma = histogramEqualiseLuma(cellLuma, tune.equaliseStrength);
  }

  if (options.invert) {
    for (let i = 0; i < cellLuma.length; i += 1) {
      cellLuma[i] = 1 - (cellLuma[i] ?? 0);
    }
  }

  return {
    cols,
    rows,
    cellLuma,
    linearLuma: linear,
    srgbLuma: srgb,
  };
}

export interface AutoRecommendedStyleParams {
  readonly ramp: 'classic' | 'detailed' | 'blocks';
  readonly contrast: number;
  readonly gamma: number;
  readonly edgeBoost: number;
  readonly invert: boolean;
  readonly bgKey?: number;
}

export interface AutoTuneReport {
  readonly metrics: LumaAnalysisMetrics;
  readonly tune: AutoTuneResult;
  readonly params: AutoRecommendedStyleParams;
}

export function buildAutoRecommendedParams(
  metrics: LumaAnalysisMetrics,
  tune: AutoTuneResult
): AutoRecommendedStyleParams {
  const contrast =
    metrics.std < 0.16 ? 0.14 : metrics.std > 0.28 ? 0.04 : 0.08;
  const edgeBoost =
    metrics.std < 0.16 || metrics.laplacianVariance < 0.0012 ? 0.22 : 0.12;
  const invert = metrics.isWhiteBackground;
  const bgKey =
    metrics.isSilhouetteLike && !metrics.isWhiteBackground ? 0.05 : undefined;

  return {
    ramp: 'detailed',
    contrast,
    gamma: tune.gamma,
    edgeBoost,
    invert,
    ...(bgKey !== undefined ? { bgKey } : {}),
  };
}

/**
 * Pure synchronous Auto-Tune evaluation on an RGBA8 pixel buffer (auto-downscales
 * to max 256px long edge before computing metrics and `AutoTuneResult`).
 */
export function computeAutoTuneFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): AutoTuneReport {
  const maxDim = Math.max(width, height);
  let targetW = Math.max(1, width);
  let targetH = Math.max(1, height);
  let workRgba = rgba;

  if (maxDim > 256) {
    const scale = 256 / maxDim;
    targetW = Math.max(1, Math.round(width * scale));
    targetH = Math.max(1, Math.round(height * scale));
    workRgba = resampleRgbaAreaAverage(rgba, width, height, targetW, targetH);
  }

  const { srgb } = rgbaToLinearAndSrgbLuma(workRgba, targetW, targetH);
  const { metrics, tune } = buildAutoTuneFromLuma(srgb, targetW, targetH);
  const params = buildAutoRecommendedParams(metrics, tune);
  return { metrics, tune, params };
}

/**
 * Exponentially smooths webcam `AutoTuneReport` estimates so continuous frames
 * adapt cleanly without luminance pumping.
 */
export function smoothAutoTuneEstimate(
  prev: AutoTuneReport | null,
  next: AutoTuneReport,
  alpha = 0.35
): AutoTuneReport {
  if (!prev) return next;
  const lerp = (a: number, b: number) => Number((a + (b - a) * alpha).toFixed(4));
  const tune: AutoTuneResult = {
    ...next.tune,
    levels: {
      enabled: next.tune.levels.enabled,
      lo: lerp(prev.tune.levels.lo, next.tune.levels.lo),
      hi: lerp(prev.tune.levels.hi, next.tune.levels.hi),
    },
    gamma: Number(lerp(prev.tune.gamma, next.tune.gamma).toFixed(3)),
    sharpenAmount: Number(lerp(prev.tune.sharpenAmount, next.tune.sharpenAmount).toFixed(3)),
  };
  const params: AutoRecommendedStyleParams = {
    ...next.params,
    contrast: Number(lerp(prev.params.contrast, next.params.contrast).toFixed(3)),
    gamma: tune.gamma,
    edgeBoost: Number(lerp(prev.params.edgeBoost, next.params.edgeBoost).toFixed(3)),
  };
  return { metrics: next.metrics, tune, params };
}
