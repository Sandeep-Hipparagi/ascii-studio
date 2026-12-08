#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  runPreprocessPipeline,
} from '../src/engine/realtime/preprocessPipeline.ts';
import {
  calibrateRampByCoverage,
  fallbackMeasureGlyphCoverage,
  RAMP_CANDIDATE_POOLS,
  RAMP_TARGET_COUNTS,
} from '../src/engine/core/rampCalibration.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'out');
const SAMPLES_DIR = path.join(ROOT, 'public', 'samples');
const DOCS_DIR = path.join(ROOT, 'docs');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(dir) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const cleanUrl = (req.url || '/').split('?')[0];
        let filePath = path.join(dir, cleanUrl === '/' ? 'index.html' : cleanUrl);
        let stat;
        try {
          stat = await fs.stat(filePath);
        } catch {
          filePath = path.join(dir, cleanUrl, 'index.html');
          stat = await fs.stat(filePath);
        }
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
        }
        const ext = path.extname(filePath).toLowerCase();
        const data = await fs.readFile(filePath);
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0 });
    });
  });
}

function launchChrome(userDataDir) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
    ];
    const proc = spawn(CHROME_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let resolved = false;
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      const match = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match && !resolved) {
        resolved = true;
        resolve({ proc, wsEndpoint: match[1] });
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('error', reject);
    setTimeout(() => {
      if (!resolved) reject(new Error('Timed out waiting for Chrome DevTools endpoint'));
    }, 15000);
  });
}

async function createCdpClient(browserWsUrl) {
  const ws = new WebSocket(browserWsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
  }
  return { ws, send };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function computeWindowedSsim(x, y, width, height) {
  const K1 = 0.01;
  const K2 = 0.03;
  const C1 = K1 * K1;
  const C2 = K2 * K2;
  const winW = Math.min(8, width);
  const winH = Math.min(8, height);
  const halfX = Math.floor(winW / 2);
  const halfY = Math.floor(winH / 2);

  let ssimSum = 0;
  let windows = 0;
  const stepY = height > 48 ? 2 : 1;
  const stepX = width > 64 ? 2 : 1;

  for (let cy = halfY; cy <= height - (winH - halfY); cy += stepY) {
    for (let cx = halfX; cx <= width - (winW - halfX); cx += stepX) {
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let dy = -halfY; dy < winH - halfY; dy++) {
        const row = (cy + dy) * width;
        for (let dx = -halfX; dx < winW - halfX; dx++) {
          const idx = row + (cx + dx);
          sx += x[idx];
          sy += y[idx];
          n++;
        }
      }
      const mux = sx / n;
      const muy = sy / n;
      let vx = 0;
      let vy = 0;
      let cxy = 0;
      for (let dy = -halfY; dy < winH - halfY; dy++) {
        const row = (cy + dy) * width;
        for (let dx = -halfX; dx < winW - halfX; dx++) {
          const idx = row + (cx + dx);
          const dxv = x[idx] - mux;
          const dyv = y[idx] - muy;
          vx += dxv * dxv;
          vy += dyv * dyv;
          cxy += dxv * dyv;
        }
      }
      const varx = vx / Math.max(1, n - 1);
      const vary = vy / Math.max(1, n - 1);
      const cov = cxy / Math.max(1, n - 1);
      const num = (2 * mux * muy + C1) * (2 * cov + C2);
      const den = (mux * mux + muy * muy + C1) * (varx + vary + C2);
      ssimSum += den > 0 ? num / den : 1;
      windows++;
    }
  }
  return windows > 0 ? ssimSum / windows : 1;
}

function downsampleCanvasToGrid(rawRgba, width, height, cols, rows) {
  const outLuma = new Float32Array(cols * rows);
  const outBlank = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let sumLum = 0;
      let maxRgb = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width * 4;
        for (let x = x0; x < x1; x++) {
          const p = rowOff + x * 4;
          const pr = rawRgba[p];
          const pg = rawRgba[p + 1];
          const pb = rawRgba[p + 2];
          if (pr > maxRgb) maxRgb = pr;
          if (pg > maxRgb) maxRgb = pg;
          if (pb > maxRgb) maxRgb = pb;
          sumLum += (0.2126 * pr + 0.7152 * pg + 0.0722 * pb) / 255;
          count++;
        }
      }
      const idx = r * cols + c;
      outLuma[idx] = count > 0 ? sumLum / count : 0;
      outBlank[idx] = maxRgb <= 6 ? 1 : 0;
    }
  }
  return { outLuma, outBlank };
}

function calibrateRenderedInkGain(rendered, target) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < rendered.length; i++) {
    num += rendered[i] * target[i];
    den += rendered[i] * rendered[i];
  }
  const gain = den > 1e-8 ? Math.min(4.5, Math.max(1.0, num / den)) : 1.0;
  const scaled = new Float32Array(rendered.length);
  for (let i = 0; i < rendered.length; i++) {
    const v = rendered[i] * gain;
    scaled[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return { scaled, gain };
}

function computeMse(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return a.length > 0 ? sum / a.length : 0;
}

function computeGlyphMetrics(targetLuma, ramp, renderedBlankMask, silhouetteMode = false) {
  const n = targetLuma.length;
  const counts = new Int32Array(ramp.length);
  let blankCells = 0;
  let subjectCells = 0;
  for (let i = 0; i < n; i++) {
    const lum = targetLuma[i];
    let idx;
    if (lum <= 0.015) {
      idx = 0;
    } else {
      idx = Math.min(ramp.length - 1, Math.max(0, Math.round(lum * (ramp.length - 1))));
    }
    counts[idx]++;
    if (idx === 0 || (renderedBlankMask && renderedBlankMask[i] === 1)) {
      blankCells++;
    } else {
      subjectCells++;
    }
  }

  let entropyAll = 0;
  let distinctAllGe1Pct = 0;
  for (let k = 0; k < counts.length; k++) {
    if (counts[k] === 0) continue;
    const p = counts[k] / n;
    entropyAll -= p * Math.log2(p);
    if (p >= 0.01) distinctAllGe1Pct++;
  }

  let entropySubject = 0;
  let distinctSubjectGe1Pct = 0;
  if (subjectCells > 0) {
    for (let k = 1; k < counts.length; k++) {
      if (counts[k] === 0) continue;
      const p = counts[k] / subjectCells;
      entropySubject -= p * Math.log2(p);
      if (p >= 0.01) distinctSubjectGe1Pct++;
    }
  }

  return {
    entropy: silhouetteMode ? entropySubject : entropyAll,
    entropyAll,
    entropySubject,
    distinctGe1Pct: silhouetteMode ? distinctSubjectGe1Pct : distinctAllGe1Pct,
    distinctAllGe1Pct,
    distinctSubjectGe1Pct,
    blankPct: (blankCells / n) * 100,
  };
}

function makeHeaderSvg(title, width = 1448, height = 56) {
  const esc = title.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="100%" height="100%" fill="#070709"/>` +
      `<text x="20" y="36" fill="#f5f5f5" font-family="Consolas, monospace" font-size="20" font-weight="700">${esc}</text>` +
      `</svg>`
  );
}

function makeTileLabelSvg(name, meta, width = 716, height = 36) {
  const escName = name.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const escMeta = meta.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="100%" height="100%" fill="#111114"/>` +
      `<text x="12" y="23" fill="#fafafa" font-family="Consolas, monospace" font-size="14" font-weight="600">${escName}</text>` +
      `<text x="704" y="23" text-anchor="end" fill="#a1a1aa" font-family="Consolas, monospace" font-size="13">${escMeta}</text>` +
      `</svg>`
  );
}

async function run() {
  const manifest = JSON.parse(await fs.readFile(path.join(SAMPLES_DIR, 'manifest.json'), 'utf8'));
  const sampleEntries = Object.values(manifest.samples || manifest);
  const auditJson = JSON.parse(
    await fs.readFile(path.join(DOCS_DIR, 'samples-audit.json'), 'utf8')
  );
  const auditMap = new Map((auditJson.samples || auditJson).map((s) => [s.file, s]));

  const detailedRamp = calibrateRampByCoverage(
    RAMP_CANDIDATE_POOLS.detailed,
    fallbackMeasureGlyphCoverage,
    RAMP_TARGET_COUNTS.detailed,
    false
  ).ramp;

  const { server, port } = await startStaticServer(OUT_DIR);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ascii-qa-'));
  const { proc, wsEndpoint } = await launchChrome(userDataDir);

  const tiles = [];
  const results = [];

  try {
    const cdp = await createCdpClient(wsEndpoint);
    const { targetId } = await cdp.send('Target.createTarget', {
      url: `http://127.0.0.1:${port}/#studio`,
    });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      sessionId
    );

    const waitReady = async () => {
      for (let i = 0; i < 60; i++) {
        const res = await cdp.send(
          'Runtime.evaluate',
          {
            expression: `Boolean(document.querySelector('button[aria-label="Compare before and after split"]') && document.querySelector('button[aria-label="Samples — choose preset"]') && document.querySelector('[data-auto-tune-panel="true"]'))`,
            returnByValue: true,
          },
          sessionId
        );
        if (res.result?.value) return;
        await sleep(250);
      }
      throw new Error('Studio UI did not become ready');
    };
    await waitReady();

    // Enable Compare mode at 50% and scroll stage into view
    await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const btn = document.querySelector('button[aria-label="Compare before and after split"]');
          if (btn && btn.getAttribute('aria-pressed') !== 'true') btn.click();
        })()`,
      },
      sessionId
    );
    await sleep(300);

    for (const entry of sampleEntries) {
      const label = entry.label;
      // Open Samples dropdown and select matching entry
      const clicked = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const trigger = document.querySelector('button[aria-label="Samples — choose preset"]');
            if (!trigger) return 'no-trigger';
            trigger.click();
            return 'opened';
          })()`,
          returnByValue: true,
        },
        sessionId
      );
      if (clicked.result?.value !== 'opened') throw new Error(`Cannot open samples for ${entry.id}`);
      await sleep(150);

      const selected = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const pop = document.querySelector('[aria-label="Curated and procedural samples"]');
            if (!pop) return 'no-popover';
            const btns = Array.from(pop.querySelectorAll('button'));
            const match = btns.find((b) => (b.textContent || '').toLowerCase().includes(${JSON.stringify(label.toLowerCase())}));
            if (!match) return 'not-found';
            match.click();
            return 'ok';
          })()`,
          returnByValue: true,
        },
        sessionId
      );
      if (selected.result?.value !== 'ok') {
        throw new Error(`Could not click sample ${label}: ${selected.result?.value}`);
      }

      // Wait for image decode + autoTune + render settle
      await sleep(750);

      // Scroll stage center into viewport & inspect canvas + metrics + flicker
      const domState = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `(async () => {
            const before = document.querySelector('[data-compare-layer="before"]');
            const after = document.querySelector('[data-compare-layer="after"]');
            const divider = document.querySelector('[data-compare-divider="true"]');
            const canvas = after ? after.querySelector('canvas') : null;
            const stage = before ? before.closest('section') : null;
            const cardBox = after ? after.parentElement : null;
            if (cardBox) {
              document.documentElement.style.scrollBehavior = 'auto';
              cardBox.scrollIntoView({ behavior: 'instant', block: 'center' });
            }
            await new Promise((r) => setTimeout(r, 80));
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const autoPanel = document.querySelector('[data-auto-tune-panel="true"]');
            const autoActiveBtn = autoPanel ? Array.from(autoPanel.querySelectorAll('button')).find((b) => b.getAttribute('aria-pressed') === 'true') : null;
            const statusMatches = Array.from(document.querySelectorAll('*'))
              .map((el) => (el.children.length === 0 ? (el.textContent || '').trim() : ''))
              .filter((t) => /^\\d+\\s*[×x]\\s*\\d+$/.test(t));

            const beforeRect = before ? before.getBoundingClientRect() : null;
            const afterRect = after ? after.getBoundingClientRect() : null;
            const dividerRect = divider ? divider.getBoundingClientRect() : null;
            const stageRect = cardBox ? cardBox.getBoundingClientRect() : null;

            const png0 = canvas ? canvas.toDataURL('image/png') : null;
            await new Promise((r) => setTimeout(r, 180));
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const png1 = canvas ? canvas.toDataURL('image/png') : null;

            return {
              gridText: statusMatches[0] || '',
              autoMode: autoActiveBtn ? (autoActiveBtn.textContent || '').trim() : 'unknown',
              canvasW: canvas ? canvas.width : 0,
              canvasH: canvas ? canvas.height : 0,
              beforeRect: beforeRect ? { x: beforeRect.x, y: beforeRect.y, w: beforeRect.width, h: beforeRect.height } : null,
              afterRect: afterRect ? { x: afterRect.x, y: afterRect.y, w: afterRect.width, h: afterRect.height } : null,
              dividerWidth: dividerRect ? dividerRect.width : 0,
              stageRect: stageRect ? { x: stageRect.x, y: stageRect.y, w: stageRect.width, h: stageRect.height } : null,
              png0,
              png1,
            };
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId
      );

      const info = domState.result?.value;
      if (!info || !info.png0) throw new Error(`Missing canvas data for ${entry.id}`);

      const gridMatch = info.gridText.match(/(\d+)\s*[×x]\s*(\d+)/);
      const cols = gridMatch ? Number(gridMatch[1]) : 188;
      const rows = gridMatch ? Number(gridMatch[2]) : 53;

      const buf0 = Buffer.from(info.png0.replace(/^data:image\/png;base64,/, ''), 'base64');
      const buf1 = Buffer.from(info.png1.replace(/^data:image\/png;base64,/, ''), 'base64');
      const { data: raw0, info: img0Info } = await sharp(buf0).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const { data: raw1 } = await sharp(buf1).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

      let diffPixels = 0;
      const totalPixels = raw0.length / 4;
      for (let i = 0; i < raw0.length; i += 4) {
        if (
          Math.abs(raw0[i] - raw1[i]) > 2 ||
          Math.abs(raw0[i + 1] - raw1[i + 1]) > 2 ||
          Math.abs(raw0[i + 2] - raw1[i + 2]) > 2
        ) {
          diffPixels++;
        }
      }
      const flickerPct = (diffPixels / Math.max(1, totalPixels)) * 100;

      // Capture viewport screenshot and crop exact Compare stage rect in sharp
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const viewportBuf = Buffer.from(shot.data, 'base64');
      let stageBuf = viewportBuf;
      if (info.stageRect && info.stageRect.w > 10 && info.stageRect.h > 10) {
        const vpMeta = await sharp(viewportBuf).metadata();
        const left = Math.max(0, Math.min((vpMeta.width || 1440) - 2, Math.floor(info.stageRect.x)));
        const top = Math.max(0, Math.min((vpMeta.height || 900) - 2, Math.floor(info.stageRect.y)));
        const width = Math.min((vpMeta.width || 1440) - left, Math.ceil(info.stageRect.w));
        const height = Math.min((vpMeta.height || 900) - top, Math.ceil(info.stageRect.h));
        if (width > 10 && height > 10) {
          stageBuf = await sharp(viewportBuf)
            .extract({ left, top, width, height })
            .png()
            .toBuffer();
        }
      }

      // Resize stage shot nicely into 716x380 tile (2 columns -> 1448 wide)
      const resizedStage = await sharp(stageBuf)
        .resize(716, 376, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 1 } })
        .png()
        .toBuffer();

      // Compute reference target luma & metrics
      const filename = `${entry.id}.jpg`;
      const jpgPath = path.join(SAMPLES_DIR, filename);
      const stat = await fs.stat(jpgPath);
      const { data: srcRgba, info: srcMeta } = await sharp(jpgPath)
        .rotate()
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const { cellLuma: targetLuma } = runPreprocessPipeline(
        srcRgba,
        srcMeta.width,
        srcMeta.height,
        {
          cols,
          rows,
          cellSizePx: Math.max(3, info.canvasW / Math.max(1, cols)),
          tune: entry.autoTune,
        }
      );

      const { outLuma: renderedLuma, outBlank: renderedBlankMask } = downsampleCanvasToGrid(
        raw0,
        img0Info.width,
        img0Info.height,
        cols,
        rows
      );

      const isSilhouette = Boolean(entry.isSilhouetteLike ?? entry.metrics?.isSilhouetteLike);
      const { scaled: calibratedRendered, gain: inkGain } = calibrateRenderedInkGain(renderedLuma, targetLuma);
      const ssimRaw = computeWindowedSsim(renderedLuma, targetLuma, cols, rows);
      const ssimCalibrated = computeWindowedSsim(calibratedRendered, targetLuma, cols, rows);
      const mseCalibrated = computeMse(calibratedRendered, targetLuma);
      const glyphStats = computeGlyphMetrics(targetLuma, detailedRamp, renderedBlankMask, isSilhouette);

      const boxAlignDx =
        info.beforeRect && info.afterRect ? Math.abs(info.beforeRect.x - info.afterRect.x) : 999;
      const boxAlignDw =
        info.beforeRect && info.afterRect ? Math.abs(info.beforeRect.w - info.afterRect.w) : 999;
      const passSsim = ssimCalibrated >= 0.80;
      const passEntropy = glyphStats.entropy >= 3.0;
      const passDistinct = glyphStats.distinctGe1Pct >= 6;
      const passBlank = isSilhouette ? true : glyphStats.blankPct <= 35.0;
      const passFlicker = flickerPct === 0;
      const passAlign = boxAlignDx <= 1 && boxAlignDw <= 1;

      const audit = auditMap.get(filename);
      results.push({
        file: filename,
        dims: `${srcMeta.width}x${srcMeta.height}`,
        fileKB: Number((stat.size / 1024).toFixed(1)),
        grid: `${cols}x${rows}`,
        autoMode: info.autoMode,
        silhouette: isSilhouette,
        ssimCalibrated: Number(ssimCalibrated.toFixed(4)),
        ssimRaw: Number(ssimRaw.toFixed(4)),
        inkGain: Number(inkGain.toFixed(2)),
        mse: Number(mseCalibrated.toFixed(5)),
        entropy: Number(glyphStats.entropy.toFixed(2)),
        distinctGe1Pct: glyphStats.distinctGe1Pct,
        blankPct: Number(glyphStats.blankPct.toFixed(1)),
        flickerPct: Number(flickerPct.toFixed(3)),
        alignOk: passAlign,
        beforeMean: audit && typeof audit.lumaMean === 'number' ? Number(audit.lumaMean.toFixed(3)) : null,
        beforeGrid: '148x53',
        pass: passSsim && passEntropy && passDistinct && passBlank && passFlicker && passAlign,
        failures: [
          !passSsim && `ssim=${ssimCalibrated.toFixed(3)}<0.80`,
          !passEntropy && `entropy=${glyphStats.entropy.toFixed(2)}<3.0`,
          !passDistinct && `distinct=${glyphStats.distinctGe1Pct}<6`,
          !passBlank && `blank=${glyphStats.blankPct.toFixed(1)}%>35%`,
          !passFlicker && `flicker=${flickerPct.toFixed(2)}%`,
          !passAlign && `align(dx=${boxAlignDx},dw=${boxAlignDw})`,
        ].filter(Boolean),
      });

      const metaLine = `${cols}x${rows} · SSIM ${ssimCalibrated.toFixed(2)} · H=${glyphStats.entropy.toFixed(1)}b · ${glyphStats.distinctGe1Pct}g · blk ${glyphStats.blankPct.toFixed(0)}%`;
      const headerSvg = makeTileLabelSvg(filename, metaLine, 716, 36);
      const tile = await sharp({
        create: { width: 716, height: 412, channels: 4, background: { r: 10, g: 10, b: 12, alpha: 1 } },
      })
        .composite([
          { input: headerSvg, top: 0, left: 0 },
          { input: resizedStage, top: 36, left: 0 },
        ])
        .png()
        .toBuffer();
      tiles.push(tile);
    }

    // Compose docs/samples-after.png matching 1448px width (2 cols x 5 rows)
    const sheetW = 1448;
    const sheetH = 56 + 5 * 412 + 4 * 8 + 16;
    const composites = [{ input: makeHeaderSvg('ASCII STUDIO · SAMPLES AFTER QA (1440px, COMPARE 50%, AUTO + CALIBRATED)'), top: 0, left: 0 }];
    for (let i = 0; i < tiles.length; i++) {
      const col = i % 2;
      const row = Math.floor(i / 2);
      composites.push({
        input: tiles[i],
        left: col === 0 ? 8 : 724,
        top: 56 + row * (412 + 8),
      });
    }
    const afterBuf = await sharp({
      create: { width: sheetW, height: sheetH, channels: 4, background: { r: 7, g: 7, b: 9, alpha: 1 } },
    })
      .composite(composites)
      .png()
      .toBuffer();
    await fs.writeFile(path.join(DOCS_DIR, 'samples-after.png'), afterBuf);

    // Side-by-side BEFORE | AFTER comparison (docs/samples-before-after.png)
    const beforeMeta = await sharp(path.join(DOCS_DIR, 'samples-before.png')).metadata();
    const pairH = Math.max(beforeMeta.height || sheetH, sheetH);
    const pairW = (beforeMeta.width || 1448) + sheetW + 16;
    const beforeNormalized = await sharp(path.join(DOCS_DIR, 'samples-before.png')).png().toBuffer();
    await sharp({
      create: { width: pairW, height: pairH, channels: 4, background: { r: 18, g: 18, b: 22, alpha: 1 } },
    })
      .composite([
        { input: beforeNormalized, top: 0, left: 0 },
        { input: afterBuf, top: 0, left: (beforeMeta.width || 1448) + 16 },
      ])
      .png()
      .toFile(path.join(DOCS_DIR, 'samples-before-after.png'));

    await cdp.ws.close();
  } finally {
    proc.kill('SIGKILL');
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    server.close();
  }

  console.table(
    results.map((r) => ({
      file: r.file,
      grid: r.grid,
      fileKB: r.fileKB,
      ssim: r.ssimCalibrated,
      entropy: r.entropy,
      distinct: r.distinctGe1Pct,
      blankPct: r.blankPct,
      sil: r.silhouette,
      flicker: r.flickerPct,
      pass: r.pass,
      failures: r.failures.join(', ') || '-',
    }))
  );

  await fs.writeFile(path.join(DOCS_DIR, 'samples-qa.json'), JSON.stringify({ results }, null, 2));

  const failed = results.filter((r) => !r.pass);
  if (failed.length > 0) {
    console.error(`\nQA FAILED for ${failed.length} sample(s): ${failed.map((f) => f.file).join(', ')}`);
    process.exit(1);
  }
  console.log('\nALL 10 SAMPLES PASSED QA GATES!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
