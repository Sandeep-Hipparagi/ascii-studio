#!/usr/bin/env node

/**
 * Header-faithful static export & hydration smoke test for ASCII Studio.
 * Serves `out/` with the exact security headers declared in `vercel.json`,
 * verifies static routes/assets, and drives headless Chromium/Edge via CDP
 * to assert `<canvas>` mount and zero console, page, or CSP errors.
 */

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT_DIR, 'out');
const VERCEL_JSON_PATH = path.join(ROOT_DIR, 'vercel.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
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

async function loadVercelHeaders() {
  const raw = await fs.readFile(VERCEL_JSON_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  const rules = Array.isArray(parsed.headers) ? parsed.headers : [];
  const globalRule = rules.find((r) => r.source === '/(.*)');
  const staticRule = rules.find((r) => r.source === '/_next/static/(.*)');
  return {
    globalHeaders: globalRule?.headers ?? [],
    staticHeaders: staticRule?.headers ?? [],
  };
}

async function resolveStaticFile(urlPathname) {
  const safePath = decodeURIComponent(urlPathname.split('?')[0] ?? '/');
  const normalized = path.posix.normalize(safePath);
  if (normalized.includes('..')) return null;

  const rel = normalized === '/' ? 'index.html' : normalized.replace(/^\/+/, '');
  const rscSegmentMatch = rel.match(/^(.*\/__next\.[^/]+)\.(__PAGE__\.txt)$/);
  const candidates = [
    path.join(OUT_DIR, rel),
    path.join(OUT_DIR, `${rel}.html`),
    path.join(OUT_DIR, rel, 'index.html'),
    ...(rscSegmentMatch
      ? [path.join(OUT_DIR, `${rscSegmentMatch[1]}/${rscSegmentMatch[2]}`)]
      : []),
  ];

  for (const candidate of candidates) {
    if (!candidate.startsWith(OUT_DIR)) continue;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function findBrowserExecutable() {
  const envBin = process.env.CHROME_BIN || process.env.CHROMIUM_BIN;
  const candidates = [
    envBin,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);

  return candidates;
}

async function resolveExistingBrowser() {
  for (const bin of findBrowserExecutable()) {
    try {
      await fs.access(bin);
      return bin;
    } catch {
      // Try next binary
    }
  }
  return null;
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const eventHandlers = new Map();

    ws.onopen = () => {
      resolve({
        send(method, params = {}) {
          const id = ++seq;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
          });
        },
        on(method, handler) {
          const list = eventHandlers.get(method) ?? [];
          list.push(handler);
          eventHandlers.set(method, list);
        },
        close() {
          ws.close();
        },
      });
    };

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg.id === 'number') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          if (msg.error) entry.rej(new Error(msg.error.message));
          else entry.res(msg.result);
        }
      } else if (msg.method) {
        const list = eventHandlers.get(msg.method) ?? [];
        for (const fn of list) fn(msg.params);
      }
    };

    ws.onerror = (err) => reject(err);
  });
}

async function launchBrowserAndWaitWs(browserBin, userDataDir) {
  const args = [
    '--headless=new',
    '--disable-gpu-sandbox',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(browserBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const devToolsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = '';
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for headless browser DevTools endpoint.\n${stderrBuf}`));
    }, 15_000);

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });

    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Headless browser exited prematurely with code ${code}.\n${stderrBuf}`));
    });
  });

  const browserWs = await createCdpClient(devToolsUrl);
  const targets = await browserWs.send('Target.getTargets');
  const pageTarget = targets.targetInfos.find((t) => t.type === 'page') ?? targets.targetInfos[0];
  if (!pageTarget) {
    throw new Error('No page target available in headless browser.');
  }
  const baseHttp = devToolsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const listRes = await fetch(`${baseHttp}/json/list`);
  const pages = await listRes.json();
  const pageWsUrl = pages.find((p) => p.type === 'page')?.webSocketDebuggerUrl;
  if (!pageWsUrl) {
    throw new Error('Failed to locate page WebSocket debugger URL.');
  }

  const pageCdp = await createCdpClient(pageWsUrl);
  return {
    proc,
    closeAll() {
      pageCdp.close();
      browserWs.close();
      proc.kill();
    },
    pageCdp,
  };
}

async function runBrowserChecks(browserBin, baseUrl) {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ascii-studio-smoke-'));
  let session = null;

  try {
    session = await launchBrowserAndWaitWs(browserBin, userDataDir);
    const { pageCdp } = session;

    const consoleErrors = [];
    const pageExceptions = [];

    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Page.enable');
    await pageCdp.send('Log.enable');

    pageCdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });

    pageCdp.on('Runtime.exceptionThrown', (params) => {
      pageExceptions.push(params.exceptionDetails?.text ?? 'Uncaught exception');
    });

    pageCdp.on('Log.entryAdded', (params) => {
      const entry = params.entry;
      if (entry?.level === 'error') {
        consoleErrors.push(`[${entry.source}] ${entry.text}${entry.url ? ` (${entry.url})` : ''}`);
      }
    });

    await pageCdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__cspViolations = [];
        window.addEventListener('securitypolicyviolation', (e) => {
          window.__cspViolations.push({
            directive: e.violatedDirective,
            blockedURI: e.blockedURI,
          });
        });
      `,
    });

    for (const route of ['/', '/?style=sobel-edge', '/?style=poster-glyph', '/styles']) {
      consoleErrors.length = 0;
      pageExceptions.length = 0;

      await pageCdp.send('Page.navigate', { url: `${baseUrl}${route}` });

      const deadline = Date.now() + 10_000;
      let probe = null;
      while (Date.now() < deadline) {
        const evalRes = await pageCdp.send('Runtime.evaluate', {
          expression: `(() => {
            const canvas = document.querySelector('canvas');
            const rect = canvas ? canvas.getBoundingClientRect() : null;
            return {
              readyState: document.readyState,
              hasCanvas: Boolean(canvas),
              canvasW: rect ? Math.round(rect.width) : 0,
              canvasH: rect ? Math.round(rect.height) : 0,
              cspViolations: window.__cspViolations || [],
              bodyTextLen: (document.body?.innerText || '').trim().length,
            };
          })()`,
          returnByValue: true,
        });
        probe = evalRes.result?.value;
        if (probe?.readyState === 'complete' && probe.hasCanvas && probe.canvasW > 0 && probe.canvasH > 0) {
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      if (!probe?.hasCanvas || probe.canvasW <= 0 || probe.canvasH <= 0) {
        throw new Error(`Route ${route} failed to mount visible <canvas>: ${JSON.stringify(probe)}`);
      }
      if ((probe.cspViolations ?? []).length > 0) {
        throw new Error(`Route ${route} triggered CSP violations: ${JSON.stringify(probe.cspViolations)}`);
      }
      if (pageExceptions.length > 0) {
        throw new Error(`Route ${route} threw page exceptions: ${pageExceptions.join('; ')}`);
      }
      if (consoleErrors.length > 0) {
        throw new Error(`Route ${route} logged console errors: ${consoleErrors.join('; ')}`);
      }

      console.log(
        `  [browser] ${route} -> canvas ${probe.canvasW}x${probe.canvasH}, 0 console errors, 0 CSP violations`
      );

      if (route === '/styles') {
        const galleryProbeRes = await pageCdp.send('Runtime.evaluate', {
          expression: `(() => ({
            cardCount: document.querySelectorAll('article').length,
            showcaseCount: document.querySelectorAll('[data-showcase-clip]').length,
            hasFeaturedHorse: Boolean(document.querySelector('[data-featured-motion="horse-gallop"]')),
          }))()`,
          returnByValue: true,
        });
        const gp = galleryProbeRes.result?.value;
        if (gp?.cardCount !== 10 || gp?.showcaseCount !== 4 || !gp?.hasFeaturedHorse) {
          throw new Error(`/styles structure check failed: ${JSON.stringify(gp)}`);
        }
        console.log(
          `  [browser] /styles verified ${gp.cardCount} cards, ${gp.showcaseCount} showcase clips, featured horse=${gp.hasFeaturedHorse}`
        );
      }
    }

    // Verify Samples popover: scroll below-the-fold Studio into view, then switch curated image & golden mandala MP4
    await pageCdp.send('Page.navigate', { url: `${baseUrl}/` });
    await new Promise((r) => setTimeout(r, 350));
    await pageCdp.send('Runtime.evaluate', {
      expression: `document.getElementById('studio')?.scrollIntoView({ behavior: 'instant' });`,
    });

    const sampleWaitDeadline = Date.now() + 8000;
    while (Date.now() < sampleWaitDeadline) {
      const btnProbe = await pageCdp.send('Runtime.evaluate', {
        expression: `Boolean(document.querySelector('button[aria-label*="Samples"], button[aria-label="Choose sample preset"]'))`,
        returnByValue: true,
      });
      if (btnProbe.result?.value) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const testSampleSelection = async (labelText, expectPlaying) => {
      const openRes = await pageCdp.send('Runtime.evaluate', {
        expression: `(() => {
          const btn = document.querySelector('button[aria-label*="Samples"], button[aria-label="Choose sample preset"]');
          if (!btn) return { ok: false, reason: 'missing Samples button' };
          btn.click();
          return { ok: true };
        })()`,
        returnByValue: true,
      });
      if (!openRes.result?.value?.ok) {
        throw new Error(`Samples menu open failed: ${JSON.stringify(openRes.result?.value)}`);
      }
      await new Promise((r) => setTimeout(r, 100));

      const pickRes = await pageCdp.send('Runtime.evaluate', {
        expression: `(() => {
          const items = Array.from(document.querySelectorAll('[role="menuitemradio"]'));
          const match = items.find((el) => el.textContent && el.textContent.includes(${JSON.stringify(labelText)}));
          if (!match) return { ok: false, count: items.length };
          match.click();
          return { ok: true };
        })()`,
        returnByValue: true,
      });
      if (!pickRes.result?.value?.ok) {
        throw new Error(`Sample item "${labelText}" not found: ${JSON.stringify(pickRes.result?.value)}`);
      }

      const deadline = Date.now() + 8000;
      let sampleState = null;
      while (Date.now() < deadline) {
        const evalState = await pageCdp.send('Runtime.evaluate', {
          expression: `(() => {
            const pauseBtn = document.querySelector('button[aria-label="Pause"], button[aria-label="Play"]');
            return {
              playbackLabel: pauseBtn ? pauseBtn.getAttribute('aria-label') : null,
              cspViolations: window.__cspViolations || [],
            };
          })()`,
          returnByValue: true,
        });
        sampleState = evalState.result?.value;
        if (!expectPlaying || sampleState?.playbackLabel === 'Pause') break;
        await new Promise((r) => setTimeout(r, 150));
      }

      if (expectPlaying && sampleState?.playbackLabel !== 'Pause') {
        throw new Error(`Expected video sample "${labelText}" to enter playing state, got ${JSON.stringify(sampleState)}`);
      }
      if ((sampleState?.cspViolations ?? []).length > 0) {
        throw new Error(`Sample "${labelText}" triggered CSP violations: ${JSON.stringify(sampleState.cspViolations)}`);
      }
      if (pageExceptions.length > 0 || consoleErrors.length > 0) {
        throw new Error(`Sample "${labelText}" logged errors: ${[...pageExceptions, ...consoleErrors].join('; ')}`);
      }
      console.log(`  [browser] Sample "${labelText}" mounted (playback=${sampleState?.playbackLabel}), 0 errors`);
    };

    await testSampleSelection('Odissi Trio', false);

    // Step 3 Compare layer registration & #000 parity check across 375 / 768 / 1440 px
    await pageCdp.send('Runtime.evaluate', {
      expression: `(() => {
        const cmp = document.querySelector('button[aria-label="Compare before and after split"]');
        if (cmp && cmp.getAttribute('aria-pressed') !== 'true') cmp.click();
      })()`,
      returnByValue: true,
    });
    for (const vpWidth of [375, 768, 1440]) {
      const vpHeight = vpWidth === 375 ? 812 : vpWidth === 768 ? 1024 : 900;
      await pageCdp.send('Emulation.setDeviceMetricsOverride', {
        width: vpWidth,
        height: vpHeight,
        deviceScaleFactor: vpWidth === 375 ? 2 : 1,
        mobile: vpWidth < 768,
        screenWidth: vpWidth,
        screenHeight: vpHeight,
      });
      await pageCdp.send('Runtime.evaluate', {
        expression: `document.getElementById('studio')?.scrollIntoView({ behavior: 'instant', block: 'start' })`,
        returnByValue: true,
      });
      await new Promise((r) => setTimeout(r, 600));
      const boxRes = await pageCdp.send('Runtime.evaluate', {
        expression: `(() => {
          const studio = document.getElementById('studio');
          const bLayer = document.querySelector('[data-compare-layer="before"]');
          const aLayer = document.querySelector('[data-compare-layer="after"]');
          const bCanvas = bLayer?.querySelector('canvas');
          const aCanvas = aLayer?.querySelector('canvas');
          const divider = document.querySelector('[data-compare-divider="true"]');
          const gridText = Array.from(studio?.querySelectorAll('span') ?? [])
            .map((s) => s.textContent?.trim() ?? '')
            .find((t) => /^\\d+\\s*×\\s*\\d+$/.test(t)) ?? '';
          if (!bCanvas || !aCanvas) return { ok: false, reason: 'missing compare canvases' };
          const br = bCanvas.getBoundingClientRect();
          const ar = aCanvas.getBoundingClientRect();
          const dr = divider ? divider.getBoundingClientRect() : null;
          return {
            ok: true,
            gridText,
            beforeBg: getComputedStyle(bLayer).backgroundColor,
            afterBg: getComputedStyle(aLayer).backgroundColor,
            dividerW: dr ? Math.round(dr.width) : 0,
            before: { left: br.left, top: br.top, width: br.width, height: br.height },
            after: { left: ar.left, top: ar.top, width: ar.width, height: ar.height },
          };
        })()`,
        returnByValue: true,
      });
      const v = boxRes.result?.value;
      if (!v?.ok) {
        throw new Error(`Compare check failed at ${vpWidth}px: ${JSON.stringify(v)}`);
      }
      const dMax = Math.max(
        Math.abs(v.before.left - v.after.left),
        Math.abs(v.before.top - v.after.top),
        Math.abs(v.before.width - v.after.width),
        Math.abs(v.before.height - v.after.height)
      );
      if (dMax > 1 || v.before.width <= 0 || v.beforeBg !== 'rgb(0, 0, 0)' || v.afterBg !== 'rgb(0, 0, 0)' || v.dividerW !== 1) {
        throw new Error(`Compare registration mismatch at ${vpWidth}px: ${JSON.stringify(v)}`);
      }
      console.log(`  [browser] Compare ${vpWidth}px aligned (${Math.round(v.before.width)}x${Math.round(v.before.height)}, grid=${v.gridText}, divider=${v.dividerW}px)`);
    }
    await pageCdp.send('Emulation.clearDeviceMetricsOverride');

    await testSampleSelection('Golden Mandala Bloom', true);
  } finally {
    session?.closeAll();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function run() {
  try {
    await fs.access(OUT_DIR);
  } catch {
    console.error('Missing `out/` directory. Run `npm run build` before `npm run smoke`.');
    process.exit(1);
  }

  const { globalHeaders, staticHeaders } = await loadVercelHeaders();

  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    const filePath = await resolveStaticFile(urlPath);
    if (!filePath) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    for (const h of globalHeaders) {
      res.setHeader(h.key, h.value);
    }
    if (urlPath.startsWith('/_next/static/')) {
      for (const h of staticHeaders) {
        res.setHeader(h.key, h.value);
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
    const data = await fs.readFile(filePath);
    res.statusCode = 200;
    res.end(data);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const requiredRoutes = [
      '/',
      '/styles',
      '/icon.svg',
      '/samples/odissi-trio.jpg',
      '/samples/classical-gaze.jpg',
      '/samples/bharatanatyam-offering.jpg',
      '/samples/natya-portrait.jpg',
      '/samples/hasta-mudra-silver.jpg',
      '/samples/hasta-mudra-sketch.jpg',
      '/samples/golden-mandala-bloom.mp4',
      '/samples/golden-kaleidoscope-loom.mp4',
      '/motion/eye.mp4',
      '/motion/eye.webm',
      '/motion/eye.webp',
      '/motion/eye-alt.mp4',
      '/motion/eye-alt.webm',
      '/motion/eye-alt.webp',
      '/motion/flower-bloom.mp4',
      '/motion/flower-bloom.webm',
      '/motion/flower-bloom.webp',
      '/motion/horse-gallop.mp4',
      '/motion/horse-gallop.webm',
      '/motion/horse-gallop.webp',
    ];

    for (const route of requiredRoutes) {
      const resp = await fetch(`${baseUrl}${route}`);
      if (resp.status !== 200) {
        throw new Error(`Expected 200 for ${route}, received ${resp.status}`);
      }
      const csp = resp.headers.get('content-security-policy');
      const coop = resp.headers.get('cross-origin-opener-policy');
      const coep = resp.headers.get('cross-origin-embedder-policy');
      if (!csp || !coop || !coep) {
        throw new Error(`Missing vercel.json security headers on ${route}`);
      }
    }
    console.log(`  [http] Verified ${requiredRoutes.length} routes/assets with vercel.json security headers`);

    const browserBin = await resolveExistingBrowser();
    if (browserBin) {
      await runBrowserChecks(browserBin, baseUrl);
    } else if (process.env.CI) {
      throw new Error('No headless Chromium/Chrome binary found in CI environment.');
    } else {
      console.log('  [browser] Skipped headless browser launch (no local Chrome/Edge binary found)');
    }
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('Hydration smoke check failed:', err);
  process.exit(1);
});
