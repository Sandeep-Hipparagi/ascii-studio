#!/usr/bin/env node

/**
 * Media Asset Pipeline for ASCII Studio Motion Clips.
 *
 * Reads raw clips from `/media-src` and generates normalized, grayscale
 * MP4 (H.264), WebM (VP9), and frame-0 WebP posters in `/public/motion/`.
 * - Portrait 4:5 clips (`eye`, `eye-alt`, `flower-bloom`): 720x900 @ 25 fps with 0.4s crossfade, < 1.5 MB.
 * - `horse-ref` -> `horse-gallop`: green-plane extracted, blurred dot-free tone, background crushed,
 *   720x400 @ 30 fps, seamless-loop scan over last 2s (no crossfade!), < 900 KB + 50-frame RGB neutrality & black-bg assertion.
 *
 * Usage:
 *   node scripts/prep-media.mjs
 *   node scripts/prep-media.mjs --only=horse-ref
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
const HORSE_MAX_BYTES = 900 * 1024; // 900 KB ceiling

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

/**
 * Finds the best seamless cut frame in the last 2 seconds (`60` frames @ 30fps)
 * by comparing 160x90 downscaled grayscale frames to frame 0 via MAD.
 */
function findBestLoopCutFrame(inputPath, filterChain, fps = 30) {
  const scanW = 160;
  const scanH = 90;
  const frameBytes = scanW * scanH;

  const rawBuf = execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inputPath,
      '-an',
      '-vf',
      `${filterChain},scale=${scanW}:${scanH},format=gray`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );

  const totalFrames = Math.floor(rawBuf.length / frameBytes);
  if (totalFrames < 10) {
    return { cutFrameCount: totalFrames, bestScoreMad: 0, totalFrames };
  }

  const windowFrames = Math.min(totalFrames - 1, Math.round(fps * 2));
  const startCandidate = Math.max(30, totalFrames - windowFrames);

  let bestIdx = totalFrames;
  let bestMad = Number.POSITIVE_INFINITY;

  for (let idx = startCandidate; idx < totalFrames; idx += 1) {
    const baseOff = idx * frameBytes;
    let sumAbsDiff = 0;
    for (let k = 0; k < frameBytes; k += 1) {
      sumAbsDiff += Math.abs(rawBuf[baseOff + k] - rawBuf[k]);
    }
    const mad = sumAbsDiff / frameBytes;
    if (mad < bestMad) {
      bestMad = mad;
      // Cut right BEFORE idx so wrapping from frame (idx - 1) -> frame 0 is seamless
      bestIdx = idx;
    }
  }

  return {
    cutFrameCount: bestIdx,
    bestScoreMad: bestMad,
    totalFrames,
  };
}

/**
 * Programmatically samples 50 frames across the encoded output MP4 to assert:
 * - max(|R - G|, |G - B|) <= 2 across all pixels (strict monochrome)
 * - corner background luminance <= 2 (pure #000 key backdrop)
 */
function verifyOutputMonochromeAndBg(mp4Path) {
  const outW = 720;
  const outH = 400;
  const rgbFrameBytes = outW * outH * 3;
  const rawRgb = execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      mp4Path,
      '-an',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { maxBuffer: 320 * 1024 * 1024 }
  );

  const totalFrames = Math.floor(rawRgb.length / rgbFrameBytes);
  if (totalFrames < 50) {
    throw new Error(`Expected >= 50 output frames in ${mp4Path}, got ${totalFrames}`);
  }

  // Deterministic spread covering 50 pseudo-random / stratified frames
  const sampledIndices = new Set();
  for (let i = 0; i < 50; i += 1) {
    const hash = ((i * 73 + 17) % totalFrames);
    let candidate = hash;
    while (sampledIndices.has(candidate)) {
      candidate = (candidate + 1) % totalFrames;
    }
    sampledIndices.add(candidate);
  }

  let maxChannelDelta = 0;
  let maxCornerLum = 0;

  for (const frameIdx of sampledIndices) {
    const fBase = frameIdx * rgbFrameBytes;
    for (let p = 0; p < outW * outH; p += 1) {
      const idx = fBase + p * 3;
      const r = rawRgb[idx];
      const g = rawRgb[idx + 1];
      const b = rawRgb[idx + 2];
      const d1 = Math.abs(r - g);
      const d2 = Math.abs(g - b);
      if (d1 > maxChannelDelta) maxChannelDelta = d1;
      if (d2 > maxChannelDelta) maxChannelDelta = d2;
    }

    // Check four 32x32 outer corner background margins on every sampled frame
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 32; x += 1) {
        const corners = [
          y * outW + x,
          y * outW + (outW - 1 - x),
          (outH - 1 - y) * outW + x,
          (outH - 1 - y) * outW + (outW - 1 - x),
        ];
        for (const p of corners) {
          const lum = rawRgb[fBase + p * 3 + 1];
          if (lum > maxCornerLum) maxCornerLum = lum;
        }
      }
    }
  }

  if (maxChannelDelta > 2) {
    throw new Error(
      `Verification failed: max(|R-G|,|G-B|)=${maxChannelDelta} > 2 in ${mp4Path}`
    );
  }
  if (maxCornerLum > 2) {
    throw new Error(
      `Verification failed: corner background luminance=${maxCornerLum} > 2 in ${mp4Path}`
    );
  }

  return {
    sampledFrames: sampledIndices.size,
    totalFrames,
    maxChannelDelta,
    maxCornerLum,
  };
}

async function encodeHorseGallopClip(inputPath) {
  const baseName = 'horse-gallop';
  const outMp4 = path.join(OUT_DIR, `${baseName}.mp4`);
  const outWebm = path.join(OUT_DIR, `${baseName}.webm`);
  const outWebp = path.join(OUT_DIR, `${baseName}.webp`);

  const toneFilter =
    "format=rgb24,extractplanes=g,gblur=sigma=1.2,curves=all='0/0 0.17/0 0.7/0.85 1/1',format=gray,scale=720:400,fps=30";

  const loopInfo = findBestLoopCutFrame(inputPath, toneFilter, 30);
  console.log(
    `  [horse-loop] scanned last 2s of ${loopInfo.totalFrames} frames -> cut at frame ${loopInfo.cutFrameCount} (${(loopInfo.cutFrameCount / 30).toFixed(2)}s), MAD=${loopInfo.bestScoreMad.toFixed(2)}/255`
  );

  // 1. Encode H.264 MP4 (NO crossfade, crisp yuv420p tv-range black via format=gray -> yuv420p)
  let mp4Crf = 26;
  while (mp4Crf <= 34) {
    runFfmpeg([
      '-i',
      inputPath,
      '-frames:v',
      String(loopInfo.cutFrameCount),
      '-vf',
      `${toneFilter},format=yuv420p,lutyuv=u=128:v=128`,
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
    if (stat.size <= HORSE_MAX_BYTES || mp4Crf >= 34) break;
    mp4Crf += 2;
  }

  // 2. Encode VP9 WebM twin directly from the exact cut/graded MP4
  let webmCrf = 32;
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
    if (stat.size <= HORSE_MAX_BYTES || webmCrf >= 44) break;
    webmCrf += 3;
  }

  // 3. Extract frame-0 poster WebP
  runFfmpeg([
    '-i',
    outMp4,
    '-vframes',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    '85',
    outWebp,
  ]);

  const verify = verifyOutputMonochromeAndBg(outMp4);
  console.log(
    `  [horse-verify] sampled=${verify.sampledFrames}/${verify.totalFrames} frames | max(|R-G|,|G-B|)=${verify.maxChannelDelta} | maxCornerLum=${verify.maxCornerLum}`
  );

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
    loopCutFrame: loopInfo.cutFrameCount,
    loopMadScore: Number(loopInfo.bestScoreMad.toFixed(2)),
  };
}

async function encodeClip(inputPath, baseName) {
  if (baseName === 'horse-ref') {
    return encodeHorseGallopClip(inputPath);
  }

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
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const onlyTarget = onlyArg ? onlyArg.slice('--only='.length) : null;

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
    if (onlyTarget && baseName !== onlyTarget && !clip.name.startsWith(onlyTarget)) {
      continue;
    }
    const outName = baseName === 'horse-ref' ? 'horse-gallop' : baseName;
    console.log(`Processing ${clip.name} -> public/motion/${outName}.{mp4,webm,webp}...`);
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
