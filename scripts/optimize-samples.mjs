#!/usr/bin/env node

/**
 * Step 6 Non-Destructive Sample Image Optimizer.
 * 1. Backs up original sample JPGs to `media-src/samples-orig/` (never overwrites existing backups).
 * 2. Leaves any image with long edge < 600px untouched (`replace with a higher-resolution original`).
 * 3. Re-encodes >= 600px samples using mozjpeg quality 82, max edge 1600px (no upscaling),
 *    with EXIF orientation baked in and metadata stripped.
 * 4. Writes `docs/samples-audit.md` with audit + before/after size report.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES_DIR = path.join(ROOT_DIR, 'public', 'samples');
const ORIG_BACKUP_DIR = path.join(ROOT_DIR, 'media-src', 'samples-orig');
const AUDIT_JSON_PATH = path.join(ROOT_DIR, 'docs', 'samples-audit.json');
const AUDIT_MD_PATH = path.join(ROOT_DIR, 'docs', 'samples-audit.md');

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function run() {
  await fs.mkdir(ORIG_BACKUP_DIR, { recursive: true });
  await fs.mkdir(path.dirname(AUDIT_MD_PATH), { recursive: true });

  const files = (await fs.readdir(SAMPLES_DIR))
    .filter((f) => /\.jpe?g$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  const results = [];

  for (const file of files) {
    const publicPath = path.join(SAMPLES_DIR, file);
    const origPath = path.join(ORIG_BACKUP_DIR, file);

    // Preserve virgin original in media-src/samples-orig/ once
    if (!(await exists(origPath))) {
      await fs.copyFile(publicPath, origPath);
    }

    const origBuf = await fs.readFile(origPath);
    const origStat = await fs.stat(origPath);
    const meta = await sharp(origBuf).rotate().metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    const longEdge = Math.max(width, height);

    if (longEdge < 600) {
      results.push({
        file,
        dims: `${width}x${height}`,
        longEdge,
        beforeBytes: origStat.size,
        afterBytes: origStat.size,
        action: 'left as-is (<600px)',
        status: 'replace with a higher-resolution original',
      });
      continue;
    }

    const optimizedBuf = await sharp(origBuf)
      .rotate()
      .resize({
        width: 1600,
        height: 1600,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({
        quality: 82,
        mozjpeg: true,
      })
      .toBuffer();

    await fs.writeFile(publicPath, optimizedBuf);

    results.push({
      file,
      dims: `${width}x${height}`,
      longEdge,
      beforeBytes: origStat.size,
      afterBytes: optimizedBuf.length,
      action: 'mozjpeg q82 (stripped/rotated)',
      status: 'ok',
    });
  }

  console.table(
    results.map((r) => ({
      file: r.file,
      dims: r.dims,
      beforeKB: Number((r.beforeBytes / 1024).toFixed(1)),
      afterKB: Number((r.afterBytes / 1024).toFixed(1)),
      deltaPct: `${(((r.afterBytes - r.beforeBytes) / Math.max(1, r.beforeBytes)) * 100).toFixed(1)}%`,
      action: r.action,
      note: r.status,
    }))
  );

  // Build docs/samples-audit.md combining Step 1 audit & Step 6 optimization report
  let auditData = null;
  try {
    auditData = JSON.parse(await fs.readFile(AUDIT_JSON_PATH, 'utf8'));
  } catch {
    auditData = null;
  }

  const lines = [
    '# Sample Assets Audit & Optimization Report',
    '',
    '## Summary',
    `- Audited ${results.length} raster sample JPGs in \`public/samples/\`.`,
    '- Originals preserved unmodified in `media-src/samples-orig/`.',
    '- Samples with long edge `>= 600px` re-encoded non-destructively via `mozjpeg` (`quality: 82`), longest edge capped at `1600px` (no upscaling), EXIF orientation baked in, and metadata stripped.',
    '- Samples under `600px` on the long edge were left untouched and flagged below for source replacement.',
    '',
  ];

  if (auditData?.worstThree?.length) {
    lines.push('## 3 Worst Pre-Fix Samples', '');
    for (const w of auditData.worstThree) {
      lines.push(`- **\`${w.file}\`** (severity ${w.severityScore}): ${w.reasons.join(', ')}`);
    }
    lines.push('');
  }

  lines.push(
    '## Flagged for Replacement (< 600 px Long Edge)',
    '',
    '| File | Dimensions | Action Taken | Status |',
    '| :--- | :---: | :--- | :--- |'
  );
  for (const r of results.filter((x) => x.longEdge < 600)) {
    lines.push(`| \`${r.file}\` | ${r.dims} | ${r.action} | **${r.status}** |`);
  }
  lines.push('');

  lines.push(
    '## Optimization & Audit Metrics',
    '',
    '| File | Dims | Before (KB) | After (KB) | Delta | Mean Luma | Dark <0.05 | LapVar | Blockiness | Action / Status |',
    '| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |'
  );
  for (const r of results) {
    const a = auditData?.samples?.find((s) => s.file === r.file);
    const delta = (((r.afterBytes - r.beforeBytes) / Math.max(1, r.beforeBytes)) * 100).toFixed(1);
    lines.push(
      `| \`${r.file}\` | ${r.dims} | ${(r.beforeBytes / 1024).toFixed(1)} | ${(r.afterBytes / 1024).toFixed(1)} | ${delta}% | ${a ? a.lumaMean.toFixed(4) : '-'} | ${a ? `${a.pctDarkUnder05}%` : '-'} | ${a ? a.laplacianVariance.toFixed(6) : '-'} | ${a ? a.blockinessScore.toFixed(4) : '-'} | ${r.status === 'ok' ? r.action : r.status} |`
    );
  }
  lines.push('');

  await fs.writeFile(AUDIT_MD_PATH, `${lines.join('\n')}\n`, 'utf8');
  console.log(`Wrote ${AUDIT_MD_PATH}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
