#!/usr/bin/env node
/**
 * Generates `public/samples/manifest.json` from all curated sample JPGs in
 * `public/samples/` using the shared `computeAutoTuneFromRgba` pipeline so
 * offline manifest tuning stays bit-identical to browser/Worker Auto Mode.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { computeAutoTuneFromRgba } from '../src/engine/realtime/preprocessPipeline.ts';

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

function round(val, digits = 4) {
  return Number(val.toFixed(digits));
}

async function run() {
  let existingSamples = {};
  try {
    const existing = JSON.parse(await fs.readFile(MANIFEST_PATH, 'utf8'));
    existingSamples = existing.samples || {};
  } catch {
    existingSamples = {};
  }

  const entries = (await fs.readdir(SAMPLES_DIR))
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  const samples = {};

  for (const file of entries) {
    const id = path.basename(file, path.extname(file));
    const filePath = path.join(SAMPLES_DIR, file);
    const { data, info } = await sharp(filePath)
      .rotate()
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const report = computeAutoTuneFromRgba(new Uint8ClampedArray(data), info.width, info.height);
    const meta = SAMPLE_METADATA[id] || { label: id, description: '' };
    const prevOverrides = existingSamples[id]?.overrides ?? {};

    samples[id] = {
      id,
      file,
      src: `/samples/${file}`,
      label: meta.label,
      description: meta.description,
      width: info.width,
      height: info.height,
      metrics: {
        width: report.metrics.width,
        height: report.metrics.height,
        mean: round(report.metrics.mean),
        std: round(report.metrics.std),
        p1: round(report.metrics.p1),
        p5: round(report.metrics.p5),
        p50: round(report.metrics.p50),
        p95: round(report.metrics.p95),
        p99: round(report.metrics.p99),
        pctDark: round(report.metrics.pctDark, 2),
        pctBright: round(report.metrics.pctBright, 2),
        laplacianVariance: round(report.metrics.laplacianVariance, 6),
        highFreqRms: round(report.metrics.highFreqRms, 5),
        blockinessScore: round(report.metrics.blockinessScore, 4),
        isSilhouetteLike: report.metrics.isSilhouetteLike,
        isWhiteBackground: report.metrics.isWhiteBackground,
      },
      autoTune: report.tune,
      recommendedParams: report.params,
      overrides: prevOverrides,
    };
  }

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    samples,
  };

  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Generated ${MANIFEST_PATH} for ${entries.length} sample images.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
