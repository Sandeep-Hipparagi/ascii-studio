#!/usr/bin/env node

/**
 * Generates `public/samples/manifest.json` by running the Auto-Tune image
 * analysis pipeline (EXIF orientation applied, max 256px downscale) on all
 * sample image files in `public/samples/`, preserving any hand `overrides`.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES_DIR = path.join(ROOT_DIR, 'public', 'samples');
const MANIFEST_PATH = path.join(SAMPLES_DIR, 'manifest.json');

const SAMPLE_METADATA = {
  'bharatanatyam-offering': {
    label: 'Bharatanatyam Offering',
    description: 'Side-profile Bharatanatyam dancer in low-key spotlight with extended hands.',
  },
  'classical-gaze': {
    label: 'Classical Gaze',
    description: 'Close-up classical dancer framing eyes with ornate silver bangles and rings.',
  },
  'cosmic-bloom': {
    label: 'Cosmic Bloom',
    description: 'Luminous sapphire-cyan nebula flower study on pure black.',
  },
  'golden-lotus': {
    label: 'Golden Lotus',
    description: 'Golden illuminated lotus blossom emerging from dark chiaroscuro ground.',
  },
  'hasta-mudra-silver': {
    label: 'Hasta Mudra (Silver)',
    description: 'High-contrast silver-bangled classical dance hand mudras on pure black.',
  },
  'hasta-mudra-sketch': {
    label: 'Hasta Mudra (Sketch)',
    description: 'Charcoal-textured classical dance hand mudras on pure black.',
  },
  'luminous-butterfly': {
    label: 'Luminous Butterfly',
    description: 'Radiant silver-violet butterfly silhouette study on dark backdrop.',
  },
  'natya-portrait': {
    label: 'Natya Portrait',
    description: 'Centered low-key studio portrait of classical dancer in traditional jewelry.',
  },
  'odissi-trio': {
    label: 'Odissi Trio',
    description: 'Classical Odissi dancers in dramatic chiaroscuro pose.',
  },
  'prism-flower': {
    label: 'Prism Flower',
    description: 'Iridescent violet-magenta translucent flower study on pure black.',
  },
};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function srgbByteToLinear(uByte) {
  const u = uByte / 255;
  return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

function linearToSrgb(y) {
  if (y <= 0) return 0;
  if (y >= 1) return 1;
  return y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
}

function gaussianBlurLuma(src, width, height, sigma) {
  const n = width * height;
  if (n <= 0 || sigma <= 0.05) return new Float32Array(src);
  const radius = Math.max(1, Math.min(6, Math.ceil(sigma * 2.5)));
  const kernel = new Float32Array(radius * 2 + 1);
  const twoSigmaSq = 2 * sigma * sigma;
  let wSum = 0;
  for (let k = -radius; k <= radius; k += 1) {
    const w = Math.exp(-(k * k) / twoSigmaSq);
    kernel[k + radius] = w;
    wSum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= wSum;
  const temp = new Float32Array(n);
  const dst = new Float32Array(n);
  for (let y = 0; y < height; y += 1) {
    const off = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k;
        acc += src[off + sx] * kernel[k + radius];
      }
      temp[off + x] = acc;
    }
  }
  for (let y = 0; y < height; y += 1) {
    const off = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k;
        acc += temp[sy * width + x] * kernel[k + radius];
      }
      dst[off + x] = acc;
    }
  }
  return dst;
}

function bilateralFilterLuma(src, width, height, radius = 2, sigmaSpatial = 1.5, sigmaRange = 0.11) {
  const n = width * height;
  const dst = new Float32Array(n);
  const inv2S = 1 / (2 * sigmaSpatial * sigmaSpatial);
  const inv2R = 1 / (2 * sigmaRange * sigmaRange);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c = src[y * width + x];
      let ws = 0;
      let vs = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        const sy = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
        for (let dx = -radius; dx <= radius; dx += 1) {
          const sx = x + dx < 0 ? 0 : x + dx >= width ? width - 1 : x + dx;
          const nb = src[sy * width + sx];
          const d = nb - c;
          const w = Math.exp(-(dx * dx + dy * dy) * inv2S) * Math.exp(-(d * d) * inv2R);
          ws += w;
          vs += w * nb;
        }
      }
      dst[y * width + x] = ws > 0 ? clamp01(vs / ws) : c;
    }
  }
  return dst;
}

function deblockLuma(src, width, height, strength = 0.35) {
  const dst = new Float32Array(src);
  const threshold = 0.12;
  for (let y = 0; y < height; y += 1) {
    const off = y * width;
    for (let x = 8; x < width; x += 8) {
      const a = dst[off + x - 1];
      const b = dst[off + x];
      const d = Math.abs(a - b);
      if (d > 1e-4 && d < threshold) {
        const w = strength * (1 - d / threshold) * 0.5;
        dst[off + x - 1] = a + (b - a) * w;
        dst[off + x] = b + (a - b) * w;
      }
    }
  }
  for (let y = 8; y < height; y += 8) {
    const up = (y - 1) * width;
    const dn = y * width;
    for (let x = 0; x < width; x += 1) {
      const a = dst[up + x];
      const b = dst[dn + x];
      const d = Math.abs(a - b);
      if (d > 1e-4 && d < threshold) {
        const w = strength * (1 - d / threshold) * 0.5;
        dst[up + x] = a + (b - a) * w;
        dst[dn + x] = b + (a - b) * w;
      }
    }
  }
  return dst;
}

function stretchLevels(src, lo, hi, maxStretch = 4.0) {
  const dst = new Float32Array(src.length);
  const gain = Math.min(maxStretch, 1 / Math.max(1e-4, hi - lo));
  for (let i = 0; i < src.length; i += 1) {
    dst[i] = clamp01((src[i] - lo) * gain);
  }
  return dst;
}

function applyClahe(src, width, height, tilesX = 8, tilesY = 8, clipLimit = 2.0, blend = 0.5) {
  const dst = new Float32Array(src);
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
      const area = Math.max(1, (x1 - x0) * (y1 - y0));
      const hist = new Float32Array(bins);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const b = Math.min(bins - 1, Math.max(0, Math.round(clamp01(src[y * width + x]) * (bins - 1))));
          hist[b] += 1;
        }
      }
      const limit = Math.max(1, (clipLimit * area) / bins);
      let excess = 0;
      for (let b = 0; b < bins; b += 1) {
        if (hist[b] > limit) {
          excess += hist[b] - limit;
          hist[b] = limit;
        }
      }
      const redist = excess / bins;
      const cdfOff = (ty * txCount + tx) * bins;
      let run = 0;
      for (let b = 0; b < bins; b += 1) {
        run += hist[b] + redist;
        cdfs[cdfOff + b] = run / area;
      }
      if (hist[0] > area * 0.5) cdfs[cdfOff] = 0;
    }
  }
  const tileW = width / txCount;
  const tileH = height / tyCount;
  for (let y = 0; y < height; y += 1) {
    const gy = (y + 0.5) / tileH - 0.5;
    const ty0 = Math.max(0, Math.min(tyCount - 1, Math.floor(gy)));
    const ty1 = Math.max(0, Math.min(tyCount - 1, ty0 + 1));
    const fy = ty0 === ty1 ? 0 : clamp01(gy - ty0);
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const v = clamp01(src[idx]);
      if (v <= 0.008) continue;
      const gx = (x + 0.5) / tileW - 0.5;
      const tx0 = Math.max(0, Math.min(txCount - 1, Math.floor(gx)));
      const tx1 = Math.max(0, Math.min(txCount - 1, tx0 + 1));
      const fx = tx0 === tx1 ? 0 : clamp01(gx - tx0);
      const bin = Math.min(bins - 1, Math.max(0, Math.round(v * (bins - 1))));
      const c00 = cdfs[(ty0 * txCount + tx0) * bins + bin];
      const c10 = cdfs[(ty0 * txCount + tx1) * bins + bin];
      const c01 = cdfs[(ty1 * txCount + tx0) * bins + bin];
      const c11 = cdfs[(ty1 * txCount + tx1) * bins + bin];
      const eq = clamp01(c00 + (c10 - c00) * fx + (c01 + (c11 - c01) * fx - (c00 + (c10 - c00) * fx)) * fy);
      dst[idx] = v * (1 - blend) + eq * blend;
    }
  }
  return dst;
}

function solveAutoGamma(src, targetMean = 0.42, minGamma = 0.6, maxGamma = 1.6) {
  let activeCount = 0;
  let totalSum = 0;
  for (let i = 0; i < src.length; i += 1) {
    const v = clamp01(src[i]);
    totalSum += v;
    if (v > 0.025) activeCount += 1;
  }
  const useForeground = activeCount > 16 && activeCount < src.length * 0.35;
  const evalMean = (g) => {
    let s = 0;
    let c = 0;
    for (let i = 0; i < src.length; i += 1) {
      const v = clamp01(src[i]);
      if (useForeground && v <= 0.025) continue;
      s += v <= 0 ? 0 : Math.pow(v, g);
      c += 1;
    }
    return c > 0 ? s / c : totalSum / src.length;
  };
  let lo = minGamma;
  let hi = maxGamma;
  if (evalMean(lo) <= targetMean) return lo;
  if (evalMean(hi) >= targetMean) return hi;
  for (let iter = 0; iter < 18; iter += 1) {
    const mid = (lo + hi) * 0.5;
    if (evalMean(mid) > targetMean) lo = mid;
    else hi = mid;
  }
  return Number(((lo + hi) * 0.5).toFixed(3));
}

function analyzeAndBuildTune(rawData, width, height, channels) {
  const n = width * height;
  const srgb = new Float32Array(n);
  const hist = new Uint32Array(1024);
  let sum = 0;
  let darkCount = 0;
  let brightCount = 0;
  for (let i = 0; i < n; i += 1) {
    const p = i * channels;
    const yLin =
      0.2126 * srgbByteToLinear(rawData[p]) +
      0.7152 * srgbByteToLinear(rawData[p + 1]) +
      0.0722 * srgbByteToLinear(rawData[p + 2]);
    const y = linearToSrgb(yLin);
    srgb[i] = y;
    sum += y;
    if (y < 0.05) darkCount += 1;
    if (y > 0.95) brightCount += 1;
    hist[Math.min(1023, Math.max(0, Math.round(y * 1023)))] += 1;
  }
  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i += 1) varSum += (srgb[i] - mean) ** 2;
  const std = Math.sqrt(varSum / n);
  const quantile = (q) => {
    const target = q * (n - 1);
    let acc = 0;
    for (let b = 0; b < 1024; b += 1) {
      acc += hist[b];
      if (acc > target) return b / 1023;
    }
    return 1;
  };
  const p1 = quantile(0.01);
  const p5 = quantile(0.05);
  const p50 = quantile(0.5);
  const p95 = quantile(0.95);
  const p99 = quantile(0.99);

  const smoothed = gaussianBlurLuma(srgb, width, height, 0.8);
  let lapSum = 0;
  let lapSq = 0;
  let lapN = 0;
  let resSq = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const lap = 4 * smoothed[idx] - smoothed[idx - 1] - smoothed[idx + 1] - smoothed[idx - width] - smoothed[idx + width];
      lapSum += lap;
      lapSq += lap * lap;
      lapN += 1;
      const d = srgb[idx] - smoothed[idx];
      resSq += d * d;
    }
  }
  const lapMean = lapSum / Math.max(1, lapN);
  const laplacianVariance = Math.max(0, lapSq / Math.max(1, lapN) - lapMean * lapMean);
  const highFreqRms = Math.sqrt(resSq / Math.max(1, lapN));

  let bSum = 0;
  let bN = 0;
  let iSum = 0;
  let iN = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 1; x < width; x += 1) {
      const d = Math.abs(srgb[y * width + x] - srgb[y * width + x - 1]);
      if (x % 8 === 0) { bSum += d; bN += 1; } else { iSum += d; iN += 1; }
    }
  }
  for (let y = 1; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const d = Math.abs(srgb[y * width + x] - srgb[(y - 1) * width + x]);
      if (y % 8 === 0) { bSum += d; bN += 1; } else { iSum += d; iN += 1; }
    }
  }
  const bMean = bSum / Math.max(1, bN);
  const iMean = iSum / Math.max(1, iN);
  const blockinessScore = Math.max(0, (bMean - iMean) / Math.max(1e-4, iMean));

  let borderSum = 0;
  let borderN = 0;
  let borderBright = 0;
  const padX = Math.max(1, Math.min(8, Math.floor(width * 0.08)));
  const padY = Math.max(1, Math.min(8, Math.floor(height * 0.08)));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= padX && x < width - padX && y >= padY && y < height - padY) continue;
      const v = srgb[y * width + x];
      borderSum += v;
      if (v > 0.88) borderBright += 1;
      borderN += 1;
    }
  }
  const borderMean = borderSum / Math.max(1, borderN);
  const pctDark = (darkCount / n) * 100;
  const pctBright = (brightCount / n) * 100;
  const isWhiteBackground = borderMean > 0.85 && borderBright / Math.max(1, borderN) > 0.72;
  const isSilhouetteLike = (pctDark >= 72 && borderMean < 0.06) || isWhiteBackground;

  let denoise = 'none';
  if (laplacianVariance >= 0.0022 || highFreqRms >= 0.032) denoise = 'bilateral';
  else if (laplacianVariance >= 0.0012 || highFreqRms >= 0.02) denoise = 'gaussian';

  const deblock = blockinessScore >= 0.12;
  const levels = {
    enabled: p1 > 0.015 || p99 < 0.94,
    lo: Number(p1.toFixed(4)),
    hi: Number(p99.toFixed(4)),
  };
  const midSpan = Math.max(0.01, p95 - p5);
  const clahe = midSpan < 0.55 || mean < 0.25 || std < 0.2 || isSilhouetteLike;

  let work = denoise === 'none'
    ? new Float32Array(srgb)
    : denoise === 'gaussian'
      ? gaussianBlurLuma(srgb, width, height, 0.6)
      : bilateralFilterLuma(srgb, width, height, 2, 1.5, 0.11);
  if (deblock) work = deblockLuma(work, width, height, 0.35);
  if (levels.enabled) work = stretchLevels(work, levels.lo, levels.hi, 4.0);
  if (clahe) work = applyClahe(work, width, height, 8, 8, 2.0, 0.5);
  const gamma = solveAutoGamma(work, 0.42, 0.6, 1.6);

  const sharpenAmount = denoise === 'bilateral' ? 0.42 : denoise === 'gaussian' ? 0.58 : 0.76;
  const equalise = Math.max(0.01, p99 - p1) < 0.9 || std < 0.26 || pctDark > 45;
  const contrast = std < 0.16 ? 0.14 : std > 0.28 ? 0.04 : 0.08;
  const edgeBoost = std < 0.16 || laplacianVariance < 0.0012 ? 0.22 : 0.12;

  return {
    metrics: {
      width,
      height,
      mean: Number(mean.toFixed(4)),
      std: Number(std.toFixed(4)),
      p1: Number(p1.toFixed(4)),
      p5: Number(p5.toFixed(4)),
      p50: Number(p50.toFixed(4)),
      p95: Number(p95.toFixed(4)),
      p99: Number(p99.toFixed(4)),
      pctDark: Number(pctDark.toFixed(2)),
      pctBright: Number(pctBright.toFixed(2)),
      laplacianVariance: Number(laplacianVariance.toFixed(6)),
      highFreqRms: Number(highFreqRms.toFixed(5)),
      blockinessScore: Number(blockinessScore.toFixed(4)),
      isSilhouetteLike,
      isWhiteBackground,
    },
    autoTune: {
      denoise,
      deblock,
      levels,
      clahe,
      gamma,
      sharpen: true,
      sharpenAmount,
      equalise,
      equaliseStrength: 0.6,
    },
    recommendedParams: {
      ramp: 'detailed',
      contrast,
      gamma,
      edgeBoost,
      invert: isWhiteBackground,
      ...(isSilhouetteLike && !isWhiteBackground ? { bgKey: 0.05 } : {}),
    },
  };
}

async function run() {
  let existingOverrides = {};
  try {
    const prev = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
    if (prev && prev.samples) {
      for (const [id, entry] of Object.entries(prev.samples)) {
        if (entry && entry.overrides && typeof entry.overrides === 'object') {
          existingOverrides[id] = entry.overrides;
        }
      }
    }
  } catch {
    // Fresh manifest
  }

  const files = (await fs.readdir(SAMPLES_DIR))
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  const samples = {};
  for (const file of files) {
    const id = file.replace(/\.[^.]+$/, '');
    const fullPath = path.join(SAMPLES_DIR, file);
    const metaInfo = await sharp(fullPath).rotate().metadata();
    const { data, info } = await sharp(fullPath)
      .rotate()
      .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const { metrics, autoTune, recommendedParams } = analyzeAndBuildTune(
      data,
      info.width,
      info.height,
      info.channels
    );

    const meta = SAMPLE_METADATA[id] ?? {
      label: id.replace(/-/g, ' '),
      description: `Curated sample image (${file}).`,
    };

    samples[id] = {
      id,
      file,
      src: `/samples/${file}`,
      label: meta.label,
      description: meta.description,
      width: metaInfo.width ?? info.width,
      height: metaInfo.height ?? info.height,
      metrics,
      autoTune,
      recommendedParams,
      overrides: existingOverrides[id] ?? {},
    };
  }

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    samples,
  };

  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Generated ${MANIFEST_PATH} for ${Object.keys(samples).length} sample images.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
