#!/usr/bin/env node

/**
 * Step 1 Audit: Inspects all raster image samples in `public/samples/` for
 * dimensions, JPEG quality, luminance distribution, Laplacian noise, and
 * 8x8 JPEG blockiness, then drives headless Chrome at 1440px (Compare 50%)
 * against the existing `out/` build to capture `docs/samples-before.png` and
 * `docs/samples-audit.json`.
 */

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES_DIR = path.join(ROOT_DIR, 'public', 'samples');
const OUT_DIR = path.join(ROOT_DIR, 'out');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Standard ITU-T T.81 / IJG Annex K Luminance Quantization Matrix (row-major, quality = 50)
const ANNEX_K_LUMA_Q50 = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];

const JPEG_ZIGZAG_TO_ROWMAJOR = [
   0,  1,  8, 16,  9,  2,  3, 10,
  17, 24, 32, 25, 18, 11,  4,  5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13,  6,  7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];

function estimateJpegQuality(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  const tables = [];

  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    if (marker === 0xdb) {
      let pos = offset + 2;
      const end = offset + segLen;
      while (pos < end) {
        const pqTq = buf[pos];
        pos += 1;
        const precision = (pqTq >> 4) & 0x0f; // 0 = 8-bit, 1 = 16-bit
        const tableId = pqTq & 0x0f;
        const elemBytes = precision === 0 ? 1 : 2;
        if (pos + 64 * elemBytes > end) break;
        const vals = new Array(64);
        for (let i = 0; i < 64; i += 1) {
          vals[i] = precision === 0 ? buf[pos + i] : buf.readUInt16BE(pos + i * 2);
        }
        tables.push({ tableId, vals });
        pos += 64 * elemBytes;
      }
    }
    offset += segLen;
  }

  const lumaTable = tables.find((t) => t.tableId === 0) ?? tables[0];
  if (!lumaTable) return null;

  let ratioSum = 0;
  let count = 0;
  for (let i = 1; i < 64; i += 1) {
    const refQ50 = ANNEX_K_LUMA_Q50[JPEG_ZIGZAG_TO_ROWMAJOR[i]];
    ratioSum += (lumaTable.vals[i] * 100) / refQ50;
    count += 1;
  }
  if (count === 0) return 100;
  const scale = ratioSum / count;
  if (scale <= 1.0) return 100;
  const q = scale <= 100 ? (200 - scale) / 2 : 5000 / scale;
  return Math.max(1, Math.min(100, Math.round(q)));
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

function analyzeLuminanceAndArtifacts(rgbData, width, height, channels) {
  const n = width * height;
  const lumaSrgb = new Float32Array(n);
  const lumaLin = new Float32Array(n);

  let sum = 0;
  let sumLin = 0;
  let darkCount = 0;
  let brightCount = 0;
  const hist = new Uint32Array(1024);

  for (let i = 0; i < n; i += 1) {
    const p = i * channels;
    const rByte = rgbData[p] ?? 0;
    const gByte = rgbData[p + 1] ?? rByte;
    const bByte = rgbData[p + 2] ?? rByte;

    const rLin = srgbByteToLinear(rByte);
    const gLin = srgbByteToLinear(gByte);
    const bLin = srgbByteToLinear(bByte);
    const yLin = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
    const ySrgb = linearToSrgb(yLin);

    lumaLin[i] = yLin;
    lumaSrgb[i] = ySrgb;
    sum += ySrgb;
    sumLin += yLin;
    if (ySrgb < 0.05) darkCount += 1;
    if (ySrgb > 0.95) brightCount += 1;
    const bin = Math.min(1023, Math.max(0, Math.round(ySrgb * 1023)));
    hist[bin] += 1;
  }

  const mean = sum / Math.max(1, n);
  const meanLinear = sumLin / Math.max(1, n);
  let varSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = lumaSrgb[i] - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / Math.max(1, n));

  const quantile = (q) => {
    const target = Math.max(0, Math.min(n - 1, q * (n - 1)));
    let acc = 0;
    for (let b = 0; b < 1024; b += 1) {
      acc += hist[b];
      if (acc > target) return b / 1023;
    }
    return 1;
  };

  // Smooth copy with 3x3 Gaussian ([1,2,1;2,4,2;1,2,1]/16), then Laplacian variance
  const smoothed = new Float32Array(n);
  for (let y = 0; y < height; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < width ? x + 1 : width - 1;
      const val =
        (lumaSrgb[ym * width + xm] +
          2 * lumaSrgb[ym * width + x] +
          lumaSrgb[ym * width + xp] +
          2 * lumaSrgb[y * width + xm] +
          4 * lumaSrgb[y * width + x] +
          2 * lumaSrgb[y * width + xp] +
          lumaSrgb[yp * width + xm] +
          2 * lumaSrgb[yp * width + x] +
          lumaSrgb[yp * width + xp]) /
        16;
      smoothed[y * width + x] = val;
    }
  }

  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  let residualSqSum = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const lap =
        4 * smoothed[idx] -
        smoothed[idx - 1] -
        smoothed[idx + 1] -
        smoothed[idx - width] -
        smoothed[idx + width];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;

      const diff = lumaSrgb[idx] - smoothed[idx];
      residualSqSum += diff * diff;
    }
  }
  const lapMean = lapSum / Math.max(1, lapCount);
  const laplacianVariance = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);
  const highFreqRms = Math.sqrt(residualSqSum / Math.max(1, lapCount));

  // 8x8 JPEG blockiness score: compare differences across 8-px boundaries vs interior neighbors
  let boundarySum = 0;
  let boundaryCount = 0;
  let interiorSum = 0;
  let interiorCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 1; x < width; x += 1) {
      const diff = Math.abs(lumaSrgb[y * width + x] - lumaSrgb[y * width + x - 1]);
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
      const diff = Math.abs(lumaSrgb[y * width + x] - lumaSrgb[(y - 1) * width + x]);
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

  return {
    lumaMean: Number(mean.toFixed(4)),
    lumaMeanLinear: Number(meanLinear.toFixed(4)),
    lumaStd: Number(std.toFixed(4)),
    p1: Number(quantile(0.01).toFixed(4)),
    p5: Number(quantile(0.05).toFixed(4)),
    p50: Number(quantile(0.5).toFixed(4)),
    p95: Number(quantile(0.95).toFixed(4)),
    p99: Number(quantile(0.99).toFixed(4)),
    pctDarkUnder05: Number(((darkCount / n) * 100).toFixed(2)),
    pctBrightOver95: Number(((brightCount / n) * 100).toFixed(2)),
    laplacianVariance: Number(laplacianVariance.toFixed(6)),
    highFreqRms: Number(highFreqRms.toFixed(5)),
    blockinessScore: Number(blockinessScore.toFixed(4)),
  };
}

async function resolveStaticFile(urlPathname) {
  const safePath = decodeURIComponent(urlPathname.split('?')[0] ?? '/');
  const rel = safePath === '/' ? 'index.html' : safePath.replace(/^\/+/, '');
  for (const c of [
    path.join(OUT_DIR, rel),
    path.join(OUT_DIR, `${rel}.html`),
    path.join(OUT_DIR, rel, 'index.html'),
  ]) {
    try {
      const s = await fs.stat(c);
      if (s.isFile()) return c;
    } catch {}
  }
  return null;
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          const id = ++seq;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((res, rej) => pending.set(id, { res, rej }));
        },
        close: () => ws.close(),
      });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(msg.error.message));
        else p.res(msg.result);
      }
    };
    ws.onerror = reject;
  });
}

function escapeXml(str) {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function captureCurrentStudioRenders(samplePaths) {
  const server = http.createServer(async (req, res) => {
    const filePath = await resolveStaticFile(req.url ?? '/');
    if (!filePath) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    res.setHeader('Content-Type', MIME_TYPES[path.extname(filePath)] ?? 'application/octet-stream');
    res.end(await fs.readFile(filePath));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const userDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ascii-audit-'));
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDir}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const captures = new Map();

  try {
    const wsBase = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stderr.on('data', (c) => {
        buf += c.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      });
      setTimeout(() => reject(new Error('DevTools timeout')), 15000);
    });
    const listRes = await fetch(wsBase.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
    const pageWs = (await listRes.json()).find((p) => p.type === 'page').webSocketDebuggerUrl;
    const cdp = await connectWs(pageWs);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: 1440,
      screenHeight: 900,
    });

    await cdp.send('Page.navigate', { url: `${baseUrl}/#studio` });

    // Wait for Studio section + compare button + file input to mount
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const check = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const studio = document.getElementById('studio');
          if (studio) studio.scrollIntoView({ behavior: 'instant', block: 'start' });
          const cmp = document.querySelector('button[aria-label="Compare before and after split"]');
          const fileInput = document.querySelector('input[type="file"][accept="image/*,video/*"]');
          return Boolean(cmp && fileInput);
        })()`,
        returnByValue: true,
      });
      if (check.result?.value) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    // Turn Compare mode ON (defaults to 50%)
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const cmp = document.querySelector('button[aria-label="Compare before and after split"]');
        if (cmp && cmp.getAttribute('aria-pressed') !== 'true') cmp.click();
      })()`,
      returnByValue: true,
    });
    await new Promise((r) => setTimeout(r, 350));

    for (const filePath of samplePaths) {
      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const inputNode = await cdp.send('DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector: 'input[type="file"][accept="image/*,video/*"]',
      });
      await cdp.send('DOM.setFileInputFiles', {
        nodeId: inputNode.nodeId,
        files: [filePath],
      });

      await new Promise((r) => setTimeout(r, 850));

      const stageInfo = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const studio = document.getElementById('studio');
          const stage = studio?.querySelector('div.relative.flex.h-full.w-full.flex-1');
          if (stage) stage.scrollIntoView({ behavior: 'instant', block: 'center' });
          const gridText = Array.from(studio?.querySelectorAll('span') ?? [])
            .map((s) => s.textContent?.trim() ?? '')
            .find((t) => /^\\d+\\s*×\\s*\\d+$/.test(t)) ?? '';
          const r = stage ? stage.getBoundingClientRect() : null;
          const canvases = Array.from(stage?.querySelectorAll('canvas') ?? []).map((c) => ({ w: c.width, h: c.height }));
          return {
            rect: r ? { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height } : null,
            gridText,
            canvases,
          };
        })()`,
        returnByValue: true,
      });

      await new Promise((r) => setTimeout(r, 150));

      const rect = stageInfo.result?.value?.rect;
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;

      const fullShot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
      });
      const fullPng = Buffer.from(fullShot.data, 'base64');
      const fullMeta = await sharp(fullPng).metadata();
      const left = Math.max(0, Math.min((fullMeta.width ?? 1440) - 1, Math.round(rect.x)));
      const top = Math.max(0, Math.min((fullMeta.height ?? 900) - 1, Math.round(rect.y)));
      const width = Math.max(1, Math.min((fullMeta.width ?? 1440) - left, Math.round(rect.width)));
      const height = Math.max(1, Math.min((fullMeta.height ?? 900) - top, Math.round(rect.height)));

      const croppedPng = await sharp(fullPng)
        .extract({ left, top, width, height })
        .png()
        .toBuffer();

      captures.set(path.basename(filePath), {
        pngBuffer: croppedPng,
        gridText: stageInfo.result.value.gridText,
        canvases: stageInfo.result.value.canvases,
      });
    }

    cdp.close();
  } finally {
    proc.kill();
    server.close();
    await fs.rm(userDir, { recursive: true, force: true }).catch(() => {});
  }

  return captures;
}

async function buildBeforeContactSheet(rows) {
  const cols = 2;
  const tileW = 700;
  const headerH = 38;
  const imgH = 360;
  const tileH = headerH + imgH;
  const pad = 16;
  const totalW = cols * tileW + (cols + 1) * pad;
  const rowCount = Math.ceil(rows.length / cols);
  const totalH = rowCount * tileH + (rowCount + 1) * pad + 54;

  const composites = [];
  const titleSvg = Buffer.from(
    `<svg width="${totalW}" height="54" xmlns="http://www.w3.org/2000/svg">
      <rect width="${totalW}" height="54" fill="#09090b"/>
      <text x="${pad}" y="33" fill="#fafafa" font-family="monospace" font-size="18" font-weight="bold">ASCII STUDIO · SAMPLES BEFORE AUDIT (1440px, COMPARE 50%, CURRENT DEFAULTS)</text>
    </svg>`
  );
  composites.push({ input: titleSvg, left: 0, top: 0 });

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + pad);
    const y = 54 + pad + row * (tileH + pad);

    const headerSvg = Buffer.from(
      `<svg width="${tileW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${tileW}" height="${headerH}" fill="#111113"/>
        <text x="10" y="24" fill="#f4f4f5" font-family="monospace" font-size="13" font-weight="bold">${escapeXml(r.file)}</text>
        <text x="275" y="24" fill="#a1a1aa" font-family="monospace" font-size="12">${r.width}x${r.height} · Q${r.estimatedJpegQuality ?? '?'} · mean:${r.lumaMean.toFixed(2)} · grid:${escapeXml(r.currentGrid || '?')}</text>
      </svg>`
    );
    composites.push({ input: headerSvg, left: x, top: y });

    if (r.captureBuffer) {
      const resized = await sharp(r.captureBuffer)
        .resize(tileW, imgH, { fit: 'contain', background: { r: 9, g: 9, b: 11, alpha: 1 } })
        .png()
        .toBuffer();
      composites.push({ input: resized, left: x, top: y + headerH });
    }
  }

  await sharp({
    create: {
      width: totalW,
      height: totalH,
      channels: 4,
      background: { r: 9, g: 9, b: 11, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toFile(path.join(DOCS_DIR, 'samples-before.png'));
}

async function run() {
  await fs.mkdir(DOCS_DIR, { recursive: true });
  const entries = (await fs.readdir(SAMPLES_DIR))
    .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
    .sort((a, b) => a.localeCompare(b));

  const samplePaths = entries.map((name) => path.join(SAMPLES_DIR, name));
  const auditRows = [];

  for (let i = 0; i < entries.length; i += 1) {
    const file = entries[i];
    const fullPath = samplePaths[i];
    const buf = await fs.readFile(fullPath);
    const meta = await sharp(buf).metadata();
    const { data, info } = await sharp(buf)
      .rotate()
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const metrics = analyzeLuminanceAndArtifacts(data, info.width, info.height, info.channels);
    const estimatedJpegQuality = estimateJpegQuality(buf);

    // Composite severity score for ranking worst current defaults:
    // low contrast/spread, extreme dark/clipping, low resolution, compression blockiness, high noise
    const dynamicSpan = Math.max(0.01, metrics.p95 - metrics.p5);
    const lowResPenalty = Math.max(0, 600 - Math.max(info.width, info.height)) / 250;
    const collapsePenalty = Math.max(0, 0.45 - dynamicSpan) * 4 + (metrics.pctDarkUnder05 > 40 ? (metrics.pctDarkUnder05 - 40) / 25 : 0);
    const artifactPenalty = metrics.blockinessScore * 3 + metrics.laplacianVariance * 400;
    const severityScore = Number((lowResPenalty + collapsePenalty + artifactPenalty).toFixed(3));

    auditRows.push({
      file,
      width: info.width,
      height: info.height,
      exifOrientation: meta.orientation ?? 1,
      aspect: Number((info.width / info.height).toFixed(4)),
      fileSize: buf.length,
      estimatedJpegQuality,
      ...metrics,
      severityScore,
    });
  }

  const captures = await captureCurrentStudioRenders(samplePaths);
  const sheetInputs = auditRows.map((row) => {
    const cap = captures.get(row.file);
    row.currentGrid = cap?.gridText ?? null;
    return { ...row, captureBuffer: cap?.pngBuffer ?? null };
  });

  await buildBeforeContactSheet(sheetInputs);

  const rankedWorst = [...auditRows]
    .sort((a, b) => b.severityScore - a.severityScore)
    .slice(0, 3)
    .map((r) => ({
      file: r.file,
      severityScore: r.severityScore,
      reasons: [
        Math.max(r.width, r.height) < 600 ? `low-res(${r.width}x${r.height})` : null,
        r.pctDarkUnder05 > 40 ? `shadow-crush(${r.pctDarkUnder05}%<0.05)` : null,
        r.p95 - r.p5 < 0.45 ? `compressed-range(p5..p95=${r.p5}..${r.p95})` : null,
        r.blockinessScore > 0.08 ? `blocky(${r.blockinessScore})` : null,
        r.laplacianVariance > 0.0015 ? `noisy(lapVar=${r.laplacianVariance})` : null,
      ].filter(Boolean),
    }));

  const payload = {
    generatedAt: new Date().toISOString(),
    sampleCount: auditRows.length,
    worstThree: rankedWorst,
    samples: auditRows,
  };

  await fs.writeFile(
    path.join(DOCS_DIR, 'samples-audit.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8'
  );

  console.table(
    auditRows.map((r) => ({
      file: r.file,
      dims: `${r.width}x${r.height}`,
      KB: Number((r.fileSize / 1024).toFixed(1)),
      Q: r.estimatedJpegQuality,
      mean: r.lumaMean,
      std: r.lumaStd,
      p1_p99: `${r.p1}..${r.p99}`,
      darkPct: r.pctDarkUnder05,
      brightPct: r.pctBrightOver95,
      lapVar: r.laplacianVariance,
      block: r.blockinessScore,
      grid: r.currentGrid,
      sev: r.severityScore,
    }))
  );
  console.log('\n3 WORST IMAGES:');
  for (const w of rankedWorst) {
    console.log(` - ${w.file} (severity=${w.severityScore}): ${w.reasons.join(', ') || 'combined tonal/noise degradation'}`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
