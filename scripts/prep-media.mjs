#!/usr/bin/env node

/**
 * Media Asset Pipeline for ASCII Studio Motion Clips.
 *
 * Reads raw clips from `/media-src` and generates normalized, grayscale,
 * seamlessly looping MP4 (H.264), WebM (VP9), and frame-0 WebP posters in
 * `/public/motion/` sized 720x900 (4:5) at 25 fps, targeting < 1.5 MB each.
 *
 * Usage:
 *   node scripts/prep-media.mjs
 */

import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'media-src');
const OUT_DIR = path.join(ROOT_DIR, 'public', 'motion');

const SUPPORTED_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi']);
const TARGET_WIDTH = 720;
const TARGET_HEIGHT = 900;
const TARGET_FPS = 25;
const CROSSFADE_SEC = 0.4;
const MAX_BYTES = 1.5 * 1024 * 1024; // 1.5 MB ceiling

function probeDurationSec(inputPath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      inputPath,
    ],
    { encoding: 'utf8' }
  ).trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    stdio: 'inherit',
  });
}

function buildFilterGraph(durationSec) {
  const base = `scale=${TARGET_WIDTH}:${TARGET_HEIGHT}:force_original_aspect_ratio=increase,crop=${TARGET_WIDTH}:${TARGET_HEIGHT},fps=${TARGET_FPS},format=gray`;

  // Clamp total raw window to <= 11.4s so crossfaded loop lands in 6..11s range
  const effectiveDur = Math.min(durationSec, 11.4);
  if (effectiveDur >= 2.0) {
    const offset = Math.max(0.4, effectiveDur - CROSSFADE_SEC * 2).toFixed(3);
    const endTs = effectiveDur.toFixed(3);
    return {
      filterComplex:
        `[0:v]${base},split=2[vA][vB];` +
        `[vA]trim=start=${CROSSFADE_SEC}:end=${endTs},setpts=PTS-STARTPTS[main];` +
        `[vB]trim=start=0:end=${CROSSFADE_SEC},setpts=PTS-STARTPTS[head];` +
        `[main][head]xfade=transition=fade:duration=${CROSSFADE_SEC}:offset=${offset},format=yuv420p[outv]`,
      usesComplex: true,
    };
  }

  return {
    filterSimple: `${base},format=yuv420p`,
    usesComplex: false,
  };
}

async function encodeClip(inputPath, baseName) {
  const durationSec = probeDurationSec(inputPath);
  const filter = buildFilterGraph(durationSec);

  const outMp4 = path.join(OUT_DIR, `${baseName}.mp4`);
  const outWebm = path.join(OUT_DIR, `${baseName}.webm`);
  const outWebp = path.join(OUT_DIR, `${baseName}.webp`);

  const filterArgs = filter.usesComplex
    ? ['-filter_complex', filter.filterComplex, '-map', '[outv]']
    : ['-vf', filter.filterSimple];

  // 1. Encode H.264 MP4 (step up CRF slightly if > 1.5 MB)
  let mp4Crf = 26;
  while (mp4Crf <= 34) {
    runFfmpeg([
      '-i',
      inputPath,
      ...filterArgs,
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      String(mp4Crf),
      '-preset',
      'slow',
      '-movflags',
      '+faststart',
      outMp4,
    ]);
    const stat = await fs.stat(outMp4);
    if (stat.size <= MAX_BYTES || mp4Crf >= 34) break;
    mp4Crf += 2;
  }

  // 2. Encode VP9 WebM twin (re-encode directly from normalized MP4 for identical loop frames)
  let webmCrf = 34;
  while (webmCrf <= 44) {
    runFfmpeg([
      '-i',
      outMp4,
      '-an',
      '-c:v',
      'libvpx-vp9',
      '-crf',
      String(webmCrf),
      '-b:v',
      '0',
      '-row-mt',
      '1',
      '-deadline',
      'good',
      outWebm,
    ]);
    const stat = await fs.stat(outWebm);
    if (stat.size <= MAX_BYTES || webmCrf >= 44) break;
    webmCrf += 3;
  }

  // 3. Extract frame 0 poster WebP
  runFfmpeg([
    '-i',
    outMp4,
    '-vframes',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    '82',
    outWebp,
  ]);

  const [mp4Stat, webmStat, webpStat] = await Promise.all([
    fs.stat(outMp4),
    fs.stat(outWebm),
    fs.stat(outWebp),
  ]);
  const outDur = probeDurationSec(outMp4);

  return {
    name: baseName,
    durationSec: outDur,
    mp4Kb: Math.round(mp4Stat.size / 1024),
    webmKb: Math.round(webmStat.size / 1024),
    webpKb: Math.round(webpStat.size / 1024),
  };
}

async function main() {
  try {
    await fs.access(SRC_DIR);
  } catch {
    console.error(`Missing source directory: ${SRC_DIR}`);
    process.exit(1);
  }

  await fs.mkdir(OUT_DIR, { recursive: true });
  const entries = await fs.readdir(SRC_DIR, { withFileTypes: true });
  const clips = entries
    .filter((e) => e.isFile() && SUPPORTED_EXTS.has(path.extname(e.name).toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (clips.length === 0) {
    console.log(`No raw video clips found in ${SRC_DIR}.`);
    return;
  }

  for (const clip of clips) {
    const inputPath = path.join(SRC_DIR, clip.name);
    const baseName = path.basename(clip.name, path.extname(clip.name));
    console.log(`Processing ${clip.name} -> public/motion/${baseName}.{mp4,webm,webp}...`);
    const summary = await encodeClip(inputPath, baseName);
    console.log(
      `  done: ${summary.durationSec.toFixed(2)}s | mp4=${summary.mp4Kb}KB | webm=${summary.webmKb}KB | webp=${summary.webpKb}KB`
    );
  }
}

main().catch((err) => {
  console.error('prep-media failed:', err);
  process.exit(1);
});
