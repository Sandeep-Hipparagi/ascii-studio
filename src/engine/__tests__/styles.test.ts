import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CURATED_POSTER_PRESETS,
  buildShareableStudioUrl,
  decodeStudioPermalinkHash,
  encodeStudioPermalinkHash,
} from '../../lib/studioPresets';
import {
  COLOR_PALETTE_PRESETS,
  formatStyleShortcutHint,
  getDefaultParams,
  getStyleById,
  listStylesByMode,
  resolveQuickStyleId,
  styleRegistry,
} from '../../registry';
import { AsciiEngine } from '../core/AsciiEngine';
import {
  acquireLiveCanvasLease,
  getActiveLiveCanvasCount,
  getMaxSitewideLiveCanvases,
  releaseLiveCanvasLease,
} from '../core/runtimeProfile';
import {
  CELL_FLAG_INVERT_GLYPH,
  CELL_FLAG_SHAPE_CROSS,
  CELL_FLAG_SHAPE_GUTTER_SQUARE,
  CELL_FLAG_SHAPE_ROUND_DOT,
  type CellBuffer,
  type GlyphAtlasMetrics,
  type PaletteConfig,
} from '../core/types';
import { exportPng } from '../export/MediaCaptureExporter';
import { exportSvg } from '../export/SvgVectorExporter';
import { exportAnsiTrueColor, exportPlainText, safeGlyph } from '../export/TextAnsiExporter';
import { ReactionDiffusionStyle } from '../generative/ReactionDiffusionStyle';
import { GLSL_PRELUDE } from '../glsl/prelude.glsl';
import {
  CURATED_SAMPLE_ASSETS,
  DOT_MATRIX_HORSE_PRESET,
  REALTIME_STYLE_SAMPLE_IDS,
  REALTIME_STYLE_SAMPLE_PATHS,
  getCuratedSampleById,
} from '../realtime/samplePresets';
import { BayerDitherStyle } from '../realtime/styles/BayerDitherStyle';
import { BrailleHighResStyle } from '../realtime/styles/BrailleHighResStyle';
import { ClassicDensityStyle } from '../realtime/styles/ClassicDensityStyle';
import { PosterGlyphStyle } from '../realtime/styles/PosterGlyphStyle';
import { SobelEdgeStyle } from '../realtime/styles/SobelEdgeStyle';

describe('StyleRegistry & Plugin Schema Validation', () => {
  it('registers expected realtime and generative plugins with valid schemas', () => {
    const realtime = listStylesByMode('realtime');
    const generative = listStylesByMode('generative');
    const all = styleRegistry.listAllStyles();

    expect(realtime.length).toBeGreaterThanOrEqual(5);
    expect(generative.length).toBeGreaterThanOrEqual(5);
    expect(getStyleById('poster-glyph')).toBeDefined();
    expect(getStyleById('audio-spectral')).toBeDefined();
    expect(all.length).toBe(realtime.length + generative.length);
    expect(all.length).toBeGreaterThanOrEqual(10);
    expect(COLOR_PALETTE_PRESETS.length).toBeGreaterThanOrEqual(6);

    for (const plugin of all) {
      expect(plugin.id.trim().length).toBeGreaterThan(0);
      expect(plugin.name.trim().length).toBeGreaterThan(0);
      expect(plugin.defaultRamp.length).toBeGreaterThan(0);

      if (plugin.mode === 'realtime') {
        expect(plugin.executionMode).toBe('realtime-kernel');
        expect(typeof plugin.process).toBe('function');
      } else {
        expect(['glsl-fragment', 'worker-grid']).toContain(plugin.executionMode);
        if (plugin.executionMode === 'glsl-fragment') {
          expect(plugin.fragmentBody).toContain('evaluateCell');
        } else {
          expect(typeof plugin.createSimulation).toBe('function');
        }
      }

      const defaults = getDefaultParams(plugin);
      for (const control of plugin.uniformSchema) {
        const def = defaults[control.id];
        expect(def).toBeDefined();

        if (control.kind === 'slider') {
          expect(typeof def).toBe('number');
          expect(control.min).toBeLessThanOrEqual(control.max);
          expect(control.step).toBeGreaterThan(0);
          expect(def as number).toBeGreaterThanOrEqual(control.min);
          expect(def as number).toBeLessThanOrEqual(control.max);
        } else if (control.kind === 'vec2') {
          expect(Array.isArray(def)).toBe(true);
          const v = def as readonly [number, number];
          expect(v[0]).toBeGreaterThanOrEqual(control.min[0]);
          expect(v[0]).toBeLessThanOrEqual(control.max[0]);
          expect(v[1]).toBeGreaterThanOrEqual(control.min[1]);
          expect(v[1]).toBeLessThanOrEqual(control.max[1]);
        } else if (control.kind === 'select') {
          expect(control.options.length).toBeGreaterThan(0);
          expect(control.options.some((opt) => opt.value === def)).toBe(true);
        } else if (control.kind === 'toggle') {
          expect(typeof def).toBe('boolean');
        } else if (control.kind === 'color') {
          expect(typeof def).toBe('string');
          expect(def as string).toMatch(/^#[0-9a-fA-F]{6}$/);
        } else if (control.kind === 'text') {
          expect(typeof def).toBe('string');
        }
      }
    }
  });
});

describe('SobelEdgeStyle Directional Quantization', () => {
  it('outputs "|" along a synthetic vertical step-edge', () => {
    const cols = 9;
    const rows = 9;
    const rgba = new Uint8ClampedArray(cols * rows * 4);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const val = c < 4 ? 0 : 255;
        const p = (r * cols + c) * 4;
        rgba[p] = val;
        rgba[p + 1] = val;
        rgba[p + 2] = val;
        rgba[p + 3] = 255;
      }
    }

    const result = SobelEdgeStyle.process({
      cols,
      rows,
      rgba,
      params: { ...getDefaultParams(SobelEdgeStyle), interiorFill: 0 },
    });

    // Edge boundary at c = 3 and c = 4 should register vertical strokes "|"
    const centerIdx = 4 * cols + 4;
    expect(result.glyphs?.[centerIdx]).toBe('|');
    expect(result.edgeStrength?.[centerIdx]).toBeGreaterThan(0.5);
    // Flat interior far from boundary is suppressed
    expect(result.glyphs?.[4 * cols + 0]).toBe(' ');
  });

  it('outputs "-" along a synthetic horizontal step-edge', () => {
    const cols = 9;
    const rows = 9;
    const rgba = new Uint8ClampedArray(cols * rows * 4);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const val = r < 4 ? 0 : 255;
        const p = (r * cols + c) * 4;
        rgba[p] = val;
        rgba[p + 1] = val;
        rgba[p + 2] = val;
        rgba[p + 3] = 255;
      }
    }

    const result = SobelEdgeStyle.process({
      cols,
      rows,
      rgba,
      params: { ...getDefaultParams(SobelEdgeStyle), interiorFill: 0 },
    });

    // Edge boundary at r = 3 and r = 4 should register horizontal strokes "-"
    const centerIdx = 4 * cols + 4;
    expect(result.glyphs?.[centerIdx]).toBe('-');
    expect(result.edgeStrength?.[centerIdx]).toBeGreaterThan(0.5);
    expect(result.glyphs?.[0 * cols + 4]).toBe(' ');
  });
});

describe('BrailleHighResStyle 2x4 Sub-Cell Packing', () => {
  it('maps an all-white 2x4 block to U+28FF (⣿) and an all-black block to U+2800 (⠀)', () => {
    const cols = 2;
    const rows = 1;
    const subW = cols * 2;
    const subH = rows * 4;
    const rgba = new Uint8ClampedArray(subW * subH * 4);

    // Cell (0, 0) [x in 0..1, y in 0..3]: all white (255)
    // Cell (1, 0) [x in 2..3, y in 0..3]: all black (0)
    for (let sy = 0; sy < subH; sy += 1) {
      for (let sx = 0; sx < subW; sx += 1) {
        const val = sx < 2 ? 255 : 0;
        const p = (sy * subW + sx) * 4;
        rgba[p] = val;
        rgba[p + 1] = val;
        rgba[p + 2] = val;
        rgba[p + 3] = 255;
      }
    }

    const result = BrailleHighResStyle.process({
      cols,
      rows,
      rgba,
      subSampleWidth: subW,
      subSampleHeight: subH,
      params: getDefaultParams(BrailleHighResStyle),
    });

    expect(result.brailleMasks?.[0]).toBe(0xff);
    expect(result.glyphs?.[0]).toBe('\u28FF'); // ⣿
    expect(result.brailleMasks?.[1]).toBe(0x00);
    expect(result.glyphs?.[1]).toBe('\u2800'); // ⠀
  });
});

describe('ReactionDiffusionStyle Gray-Scott Simulation', () => {
  it('advances deterministically without NaN divergence over 100 simulation steps', () => {
    const cols = 32;
    const rows = 24;
    const params = getDefaultParams(ReactionDiffusionStyle);

    const simA = ReactionDiffusionStyle.createSimulation(cols, rows, 4242);
    const simB = ReactionDiffusionStyle.createSimulation(cols, rows, 4242);

    const outA = new Float32Array(cols * rows * 4);
    const outB = new Float32Array(cols * rows * 4);

    for (let step = 0; step < 100; step += 1) {
      simA.step(1 / 60, params);
      simB.step(1 / 60, params);
    }

    simA.writeCellField(outA);
    simB.writeCellField(outB);

    let nonZeroLumCount = 0;
    for (let i = 0; i < outA.length; i += 1) {
      const valA = outA[i] ?? Number.NaN;
      const valB = outB[i] ?? Number.NaN;
      expect(Number.isFinite(valA)).toBe(true);
      expect(valA).toBe(valB);
      if (i % 4 === 0 && valA > 0.01) {
        nonZeroLumCount += 1;
      }
    }

    expect(nonZeroLumCount).toBeGreaterThan(0);

    // Interactive pointer drop perturbs chemical concentrations locally
    simA.injectDrop?.(4, 4, 3);
    simA.step(1 / 60, params);
    const outAfterDrop = new Float32Array(cols * rows * 4);
    simA.writeCellField(outAfterDrop);
    expect(Number.isFinite(outAfterDrop[4 * cols * 4 + 4 * 4])).toBe(true);
  });

  it('produces active warmed-up Turing patterns immediately on creation', () => {
    const cols = 48;
    const rows = 32;
    const sim = ReactionDiffusionStyle.createSimulation(cols, rows, 1337);
    const initialOut = new Float32Array(cols * rows * 4);
    sim.writeCellField(initialOut);

    let activeCells = 0;
    for (let i = 0; i < cols * rows; i += 1) {
      if ((initialOut[i * 4] ?? 0) > 0.15) activeCells += 1;
    }
    expect(activeCells).toBeGreaterThan(20);
  });
});

describe('BayerDitherStyle Shadow Cutoff Gate', () => {
  it('keeps near-black background pixels empty spaces rather than checker noise', () => {
    const cols = 8;
    const rows = 8;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    for (let i = 0; i < cols * rows; i += 1) {
      const p = i * 4;
      rgba[p] = 12;
      rgba[p + 1] = 15;
      rgba[p + 2] = 22;
      rgba[p + 3] = 255;
    }

    const result = BayerDitherStyle.process({
      cols,
      rows,
      rgba,
      params: getDefaultParams(BayerDitherStyle),
    });

    expect(result.glyphs?.every((g) => g === ' ')).toBe(true);
  });
});

describe('Export Parity, Vector Braille & Invert Flag Consistency', () => {
  it('sanitizes C0/C1/DEL control chars and emits Truecolor ANSI SGR runs', () => {
    expect(safeGlyph('\x1b')).toBe(' ');
    expect(safeGlyph('\x9b')).toBe(' ');
    expect(safeGlyph('\x7f')).toBe(' ');
    expect(safeGlyph('⣿')).toBe('⣿');

    const buf: CellBuffer = {
      cols: 3,
      rows: 1,
      glyphs: ['@', '\x1b', '#'],
      fgRgba: new Uint8ClampedArray([
        255, 100, 0, 255,
        255, 100, 0, 255,
        10, 200, 255, 255,
      ]),
      bgRgba: new Uint8ClampedArray([
        10, 12, 14, 255,
        10, 12, 14, 255,
        10, 12, 14, 255,
      ]),
    };

    expect(exportPlainText(buf)).toBe('@ #');
    const ans = exportAnsiTrueColor(buf);
    expect(ans).toContain('\x1b[48;2;10;12;14m');
    expect(ans).toContain('\x1b[38;2;255;100;0m@');
    expect(ans).toContain('\x1b[38;2;10;200;255m#');
    expect(ans.endsWith('\x1b[0m')).toBe(true);
  });

  it('exports portable font-family and geometric 2x4 <circle> dots for Braille in SVG', () => {
    const metrics: GlyphAtlasMetrics = {
      fontFamily: "var(--font-geist-mono), __Geist_Mono_abc123, 'Geist Mono', monospace",
      fontSizeCssPx: 12,
      dpr: 2,
      cellWidthPx: 16,
      cellHeightPx: 32,
      ascentPx: 26,
      aspectRatio: 0.5,
      slotWidthPx: 20,
      slotHeightPx: 36,
      atlasWidth: 2048,
      atlasHeight: 2048,
    };
    const palette: PaletteConfig = {
      colorMode: 'source',
      fgRgba: [240, 245, 240, 255],
      bgRgba: [10, 12, 14, 255],
    };
    const buf: CellBuffer = {
      cols: 3,
      rows: 1,
      glyphs: ['\u28FF', 'A', 'B'],
      fgRgba: new Uint8ClampedArray([
        100, 220, 180, 255,
        240, 245, 240, 255,
        240, 245, 240, 255,
      ]),
      bgRgba: new Uint8ClampedArray([
        10, 12, 14, 255,
        10, 12, 14, 255,
        10, 12, 14, 255,
      ]),
    };

    const svg = exportSvg(buf, metrics, palette);
    expect(svg).not.toContain('__Geist_Mono_abc123');
    expect(svg).not.toContain('var(--font-geist-mono)');
    expect(svg).toContain('font-family="&apos;Geist Mono&apos;, monospace"');

    // U+28FF has all 8 Braille dots active -> 8 <circle> elements; 'AB' -> merged <text>
    const circleCount = (svg.match(/<circle\b/g) ?? []).length;
    expect(circleCount).toBe(8);
    expect(svg).toContain('>AB</text>');
  });

  it('preserves elapsedGenSec in exportPng and eliminates CELL_FLAG_INVERT_GLYPH double-inversion', async () => {
    const createMockCtx2d = () => ({
      fillStyle: '#000',
      font: '12px monospace',
      textBaseline: 'top',
      textAlign: 'left',
      filter: 'none',
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'medium',
      clearRect: () => {},
      fillRect: () => {},
      fillText: () => {},
      drawImage: () => {},
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      save: () => {},
      restore: () => {},
      measureText: () => ({
        width: 8,
        fontBoundingBoxAscent: 11,
        fontBoundingBoxDescent: 3,
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
      }),
    });

    const createMockCanvas = () => {
      const ctx2d = createMockCtx2d();
      const canvas = {
        width: 160,
        height: 96,
        clientWidth: 160,
        clientHeight: 96,
        addEventListener: () => {},
        removeEventListener: () => {},
        getContext: (kind: string) => (kind === '2d' ? ctx2d : null),
        toBlob: (cb: (b: Blob | null) => void, type?: string) => {
          cb(new Blob(['png'], { type: type ?? 'image/png' }));
        },
      };
      return canvas;
    };

    const origDoc = (globalThis as { document?: unknown }).document;
    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;

    (globalThis as { document: unknown }).document = {
      createElement: () => createMockCanvas(),
    };
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};

    try {
      const mainCanvas = createMockCanvas() as unknown as HTMLCanvasElement;
      const engine = new AsciiEngine(mainCanvas, { fontSizeCssPx: 12, dpr: 1 });
      const harmonic = getStyleById('harmonic-interference');
      expect(harmonic).toBeDefined();
      engine.setStylePlugin(harmonic!);

      engine.renderPreviewFrame(4.25, 1 / 60);
      const blob = await exportPng(engine, 2);
      expect(blob.size).toBeGreaterThan(0);

      // Access elapsedGenSec via internal check: renderPreviewFrame set 4.25s; exportPng must not jump to performance.now()
      const elapsedAfter = (engine as unknown as { elapsedGenSec: number }).elapsedGenSec;
      expect(elapsedAfter).toBeCloseTo(4.25, 4);

      // Verify ClassicDensity + invert produces inverted field/glyphs and clean captureCellBuffer
      const srcCols = 4;
      const srcRows = 1;
      const rgba = new Uint8ClampedArray(srcCols * srcRows * 4);
      for (let i = 0; i < srcCols; i += 1) {
        const v = i === 0 ? 0 : 255;
        rgba[i * 4] = v;
        rgba[i * 4 + 1] = v;
        rgba[i * 4 + 2] = v;
        rgba[i * 4 + 3] = 255;
      }
      const normalOut = ClassicDensityStyle.process({
        cols: srcCols,
        rows: srcRows,
        rgba,
        params: { ...getDefaultParams(ClassicDensityStyle), invert: false },
      });
      const normalGlyph0 = normalOut.glyphs?.[0];
      const normalGlyph1 = normalOut.glyphs?.[1];
      expect(normalGlyph0).toBe(' ');
      expect(normalGlyph1).toBeTruthy();
      expect(normalGlyph1).not.toBe(' ');

      const invertedOut = ClassicDensityStyle.process({
        cols: srcCols,
        rows: srcRows,
        rgba,
        params: { ...getDefaultParams(ClassicDensityStyle), invert: true },
      });
      expect(invertedOut.glyphs?.[0]).toBe(normalGlyph1);
      expect(invertedOut.glyphs?.[1]).toBe(' ');

      // Verify GLSL prelude reads u_grading.w for invert parity
      expect(GLSL_PRELUDE).toContain('if (u_grading.w > 0.5)');

      // Verify captureCellBuffer handles explicit CELL_FLAG_INVERT_GLYPH cleanly if passed
      (engine as unknown as { lastCellOutput: unknown }).lastCellOutput = {
        cols: 2,
        rows: 1,
        field: new Float32Array([0.8, 0, 0.8, 1, 0.8, 0, 0.8, 1]),
        glyphs: ['@', '#'],
      };
      engine.setGrading({ invert: true });
      const cellBuf = engine.captureCellBuffer();
      expect(cellBuf.glyphs).toEqual(['@', '#']);
      expect(CELL_FLAG_INVERT_GLYPH).toBe(1 << 17);

      engine.dispose();
    } finally {
      (globalThis as { document?: unknown }).document = origDoc;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancelRaf;
    }
  });
});

describe('Curated Sample Assets & Real-Time Style Mappings', () => {
  it('validates CURATED_SAMPLE_ASSETS integrity, kebab-case paths, and public/samples files', () => {
    const ids = new Set<string>();
    const images = CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'image');
    const videos = CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'video');
    const procedural = CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'procedural');

    expect(images).toHaveLength(10);
    expect(videos).toHaveLength(6);
    expect(procedural).toHaveLength(3);

    for (const asset of CURATED_SAMPLE_ASSETS) {
      expect(asset.id).toMatch(/^[a-z0-9-]+$/);
      expect(ids.has(asset.id)).toBe(false);
      ids.add(asset.id);
      expect(asset.label.trim().length).toBeGreaterThan(0);
      expect(asset.description.trim().length).toBeGreaterThan(0);
      expect(getCuratedSampleById(asset.id)).toEqual(asset);

      if (asset.category === 'image' || asset.category === 'video') {
        expect(asset.src).toMatch(/^\/(samples|motion)\/[a-z0-9-]+\.(jpg|mp4)$/);
        const diskPath = path.resolve(process.cwd(), 'public', asset.src.replace(/^\//, ''));
        expect(existsSync(diskPath)).toBe(true);
      } else {
        expect(asset.src).toBe(`procedural://${asset.id}`);
      }
    }
  });

  it('maps every Real-Time style to a curated dance study JPG', () => {
    expect(REALTIME_STYLE_SAMPLE_PATHS).toEqual({
      'classic-density': '/samples/natya-portrait.jpg',
      'sobel-edge': '/samples/hasta-mudra-silver.jpg',
      'bayer-dither': '/samples/odissi-trio.jpg',
      'braille-highres': '/samples/classical-gaze.jpg',
      'poster-glyph': '/samples/classical-gaze.jpg',
    });

    for (const plugin of listStylesByMode('realtime')) {
      const samplePath = REALTIME_STYLE_SAMPLE_PATHS[plugin.id];
      const sampleId = REALTIME_STYLE_SAMPLE_IDS[plugin.id];
      expect(samplePath).toBeDefined();
      expect(sampleId).toBeDefined();
      const asset = getCuratedSampleById(sampleId!);
      expect(asset?.src).toBe(samplePath);
      expect(asset?.category).toBe('image');
    }
  });
});

describe('PosterGlyphStyle 5-Band Posterisation, Hysteresis & Reveal', () => {
  it('maps 5 luminance bands to . K | ▫ ■ with strict square cells and monochrome white RGB', () => {
    const cols = 5;
    const rows = 1;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    const levels = [0, 75, 128, 172, 255];
    for (let c = 0; c < cols; c += 1) {
      const v = levels[c] ?? 0;
      rgba[c * 4] = v;
      rgba[c * 4 + 1] = v;
      rgba[c * 4 + 2] = v;
      rgba[c * 4 + 3] = 255;
    }

    const stateMap = new Map<string, unknown>();
    const out = PosterGlyphStyle.process({
      cols,
      rows,
      rgba,
      params: {
        ...getDefaultParams(PosterGlyphStyle),
        bgKey: 0,
        reveal: 'none',
        breathing: false,
        pointerFx: false,
      },
      stateMap,
    });

    expect(PosterGlyphStyle.squareCells).toBe(true);
    expect(out.glyphs).toEqual(['.', 'K', '|', '▫', '■']);
    expect(out.rgb?.[0]).toBe(255);
    expect(out.rgb?.[1]).toBe(255);
    expect(out.rgb?.[2]).toBe(255);
  });

  it('prevents band chatter near thresholds via hysteresis and EMA smoothing', () => {
    const cols = 2;
    const rows = 1;
    const makeRgba = (v0: number, v1: number) =>
      new Uint8ClampedArray([
        v0, v0, v0, 255,
        v1, v1, v1, 255,
      ]);
    const stateMap = new Map<string, unknown>();
    const baseParams = {
      ...getDefaultParams(PosterGlyphStyle),
      contrast: 1.0,
      gamma: 1.0,
      bgKey: 0,
      hysteresis: 0.04,
      smoothing: 0.35,
      reveal: 'none',
      breathing: false,
      pointerFx: false,
    };

    // Anchor cell 0 at 0 (band 0 = '.') and cell 1 at 255 (band 4 = '■')
    // Then test cell 0 oscillating slightly around 0.20 boundary (51 +/- 4)
    const first = PosterGlyphStyle.process({
      cols,
      rows,
      rgba: makeRgba(45, 255),
      params: baseParams,
      stateMap,
    });
    expect(first.glyphs?.[0]).toBe('.');

    // Small bump just over 0.20 (54/255 = 0.212) must remain '.' due to EMA + hysteresis
    const second = PosterGlyphStyle.process({
      cols,
      rows,
      rgba: makeRgba(54, 255),
      params: baseParams,
      stateMap,
    });
    expect(second.glyphs?.[0]).toBe('.');
  });

  it('resolves wipe-up reveal from "." at t=0 to final tone at t=revealDuration and steps up near pointer', () => {
    const cols = 3;
    const rows = 3;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    for (let i = 0; i < cols * rows; i += 1) {
      const v = i === 0 ? 0 : 255;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }

    const stateMap = new Map<string, unknown>();
    const params = {
      ...getDefaultParams(PosterGlyphStyle),
      bgKey: 0,
      breathing: false,
      pointerFx: true,
      reveal: 'wipe-up',
      revealDuration: 1.2,
    };

    const atStart = PosterGlyphStyle.process({
      cols,
      rows,
      rgba,
      params,
      revealTimeSec: 0,
      stateMap,
    });
    expect(atStart.glyphs?.every((g) => g === '.')).toBe(true);

    const settled = PosterGlyphStyle.process({
      cols,
      rows,
      rgba,
      params,
      revealTimeSec: 1.5,
      stateMap,
    });
    expect(settled.glyphs?.[0]).toBe('.');
    expect(settled.glyphs?.[4]).toBe('■');

    // Pointer hovering right over cell (0,0) steps band 0 ('.') up to band 1 ('K')
    const hovered = PosterGlyphStyle.process({
      cols,
      rows,
      rgba,
      params,
      revealTimeSec: 1.5,
      pointer: [0.05, 0.05, 1, 0],
      viewportCssWidth: 33,
      viewportCssHeight: 33,
      stateMap,
    });
    expect(hovered.glyphs?.[0]).toBe('K');
  });

  it('maps dot-matrix 4-band ramp to [EMPTY, CROSS, DOT, FILL] with neutral R=G=B palette and bgKey cutoff', () => {
    const cols = 4;
    const rows = 2;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    // Row 0: below bgKey (20/255 = 0.078), CROSS (~95), DOT (~165), FILL (245)
    // Row 1: mid-gradient edge band values to exercise Bayer dithering
    const lums = [20, 95, 165, 245, 48, 110, 175, 240];
    for (let i = 0; i < lums.length; i += 1) {
      const v = lums[i]!;
      // Feed lime-tinted pixels to prove PosterGlyphStyle outputs strictly neutral R=G=B
      rgba[i * 4] = Math.round(v * 0.6);
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = Math.round(v * 0.2);
      rgba[i * 4 + 3] = 255;
    }

    const params = {
      ...getDefaultParams(PosterGlyphStyle),
      cellSize: 3,
      bands: 4,
      ramp: 'dot-matrix',
      bgKey: 0.18,
      contrast: 1.35,
      gamma: 0.9,
      hysteresis: 0.03,
      smoothing: 1.0,
      ditherEdge: false,
      gutterPx: 1,
      tone: 'mono',
      reveal: 'none',
      breathing: 0,
      pointerFx: false,
    };

    const out = PosterGlyphStyle.process({
      cols,
      rows,
      rgba,
      params,
      stateMap: new Map(),
    });

    // Cell 0 (rawY < bgKey=0.18) MUST be forced to EMPTY
    expect(out.glyphs?.[0]).toBe(' ');
    expect(out.shapeFlags?.[0]).toBe(0);
    expect(out.rgb?.[3]).toBe(0);

    // Non-empty dot-matrix cells map strictly to CROSS, DOT, FILL shapes & neutral R=G=B colors
    expect(out.shapeFlags?.[1]).toBe(CELL_FLAG_SHAPE_CROSS);
    expect(out.shapeFlags?.[2]).toBe(CELL_FLAG_SHAPE_ROUND_DOT);
    expect(out.shapeFlags?.[3]).toBe(CELL_FLAG_SHAPE_GUTTER_SQUARE);

    expect(out.rgb?.[1 * 4]).toBe(90); // #5a5a5a
    expect(out.rgb?.[2 * 4]).toBe(176); // #b0b0b0
    expect(out.rgb?.[3 * 4]).toBe(255); // #ffffff

    for (let i = 0; i < cols * rows; i += 1) {
      const r = out.rgb?.[i * 4] ?? 0;
      const g = out.rgb?.[i * 4 + 1] ?? 0;
      const b = out.rgb?.[i * 4 + 2] ?? 0;
      expect(r).toBe(g);
      expect(g).toBe(b);
    }

    // Exported SVG includes crisp dot-matrix vector primitives for cross, dot, and gutter square
    const svg = exportSvg(
      {
        cols,
        rows,
        glyphs: Array.from(out.glyphs ?? []),
        fgRgba: out.rgb ?? new Uint8ClampedArray(cols * rows * 4),
        bgRgba: new Uint8ClampedArray(cols * rows * 4),
      },
      {
        fontFamily: 'monospace',
        fontSizeCssPx: 3,
        dpr: 1,
        cellWidthPx: 3,
        cellHeightPx: 3,
        aspectRatio: 1,
        slotWidthPx: 7,
        slotHeightPx: 7,
        atlasWidth: 512,
        atlasHeight: 512,
      },
      {
        colorMode: 'source',
        fgRgba: [255, 255, 255, 255],
        bgRgba: [0, 0, 0, 255],
      }
    );
    expect(svg).toContain('<path ');
    expect(svg).toContain('<circle ');
    expect(svg).toContain('<rect ');
  });

  it('keeps Bayer 4x4 edge dithering temporally stable across identical frames', () => {
    const cols = 8;
    const rows = 8;
    const rgba = new Uint8ClampedArray(cols * rows * 4);
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const v = c < 2 ? 20 : c < 6 ? Math.round(70 + ((c - 2) / 3) * 100) : 235;
        rgba[idx * 4] = v;
        rgba[idx * 4 + 1] = v;
        rgba[idx * 4 + 2] = v;
        rgba[idx * 4 + 3] = 255;
      }
    }

    const params = {
      ...getDefaultParams(PosterGlyphStyle),
      cellSize: 3,
      bands: 4,
      ramp: 'dot-matrix',
      bgKey: 0.18,
      contrast: 1.35,
      gamma: 0.9,
      smoothing: 0.35,
      ditherEdge: true,
      ditherSize: '4',
      reveal: 'none',
      breathing: false,
      pointerFx: false,
    };

    const stateMap = new Map<string, unknown>();
    const frame1 = PosterGlyphStyle.process({ cols, rows, rgba, params, stateMap });
    const g1 = [...(frame1.glyphs ?? [])];
    const frame2 = PosterGlyphStyle.process({ cols, rows, rgba, params, stateMap });
    const g2 = [...(frame2.glyphs ?? [])];
    const frame3 = PosterGlyphStyle.process({ cols, rows, rgba, params, stateMap });
    const g3 = [...(frame3.glyphs ?? [])];

    expect(g2).toEqual(g1);
    expect(g3).toEqual(g1);
    // Edge transition columns must contain mixed quantized symbols rather than flat uniform band
    expect(new Set(g1).size).toBeGreaterThanOrEqual(3);
  });
});

describe('Keyboard Shortcut Resolution for 10+ Styles', () => {
  it('maps keys 1..9 to styles 0..8, key 0 to the 10th style, and derives hint from registry count', () => {
    const allIds = styleRegistry.listAllStyles().map((s) => s.id);
    expect(allIds).toHaveLength(10);
    expect(resolveQuickStyleId('1', allIds)).toBe(allIds[0]);
    expect(resolveQuickStyleId('5', allIds)).toBe('poster-glyph');
    expect(resolveQuickStyleId('9', allIds)).toBe(allIds[8]);
    expect(resolveQuickStyleId('0', allIds)).toBe(allIds[9]);
    expect(resolveQuickStyleId('a', allIds)).toBeUndefined();
    expect(formatStyleShortcutHint(allIds.length)).toBe('1–9, 0');
    expect(formatStyleShortcutHint(9)).toBe('1–9');
  });
});

describe('Site-Wide Live Canvas Lease Pool & Soak Cleanup', () => {
  it('caps active live canvases via LRU eviction and leaves zero leaks after soak cycles', () => {
    const cap = getMaxSitewideLiveCanvases();
    const evicted: string[] = [];

    for (let i = 0; i < cap + 3; i += 1) {
      const id = `canvas-${i}`;
      acquireLiveCanvasLease(id, () => evicted.push(id));
    }

    expect(getActiveLiveCanvasCount()).toBe(cap);
    expect(evicted).toHaveLength(3);
    expect(evicted[0]).toBe('canvas-0');

    // Clean up and simulate 200 rapid mount/unmount cycles with zero leak growth
    for (let cycle = 0; cycle < 200; cycle += 1) {
      const cid = `soak-${cycle % 5}`;
      acquireLiveCanvasLease(cid, () => {});
      releaseLiveCanvasLease(cid);
    }

    for (let i = 0; i < cap + 3; i += 1) {
      releaseLiveCanvasLease(`canvas-${i}`);
    }
    expect(getActiveLiveCanvasCount()).toBe(0);
  });
});

describe('Shareable Studio Permalinks & Curated Poster-Glyph Presets', () => {
  it('round-trips Unicode Poster-Glyph parameters cleanly and rejects malformed hashes', () => {
    const payload = {
      style: 'poster-glyph',
      ramp: '.K|▫■',
      fontSize: 10,
      params: {
        cellSize: 10,
        bands: 5,
        contrast: 1.35,
        reveal: 'wipe-up',
        invert: true,
      },
    };
    const hash = encodeStudioPermalinkHash(payload);
    expect(hash.startsWith('#s=')).toBe(true);

    const decoded = decodeStudioPermalinkHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.style).toBe('poster-glyph');
    expect(decoded?.ramp).toBe('.K|▫■');
    expect(decoded?.fontSize).toBe(10);
    expect(decoded?.params.cellSize).toBe(10);
    expect(decoded?.params.invert).toBe(true);

    const url = buildShareableStudioUrl('https://ascii-studio-brown.vercel.app/', payload);
    expect(url).toContain('?style=poster-glyph#s=');

    expect(decodeStudioPermalinkHash('')).toBeNull();
    expect(decodeStudioPermalinkHash('#s=not-valid-base64!!!')).toBeNull();
  });

  it('ships 6 curated poster-glyph presets targeting registered styles', () => {
    expect(CURATED_POSTER_PRESETS).toHaveLength(6);
    for (const preset of CURATED_POSTER_PRESETS) {
      expect(preset.payload.style).toBe('poster-glyph');
      expect(getStyleById(preset.payload.style)).toBeDefined();
      expect(preset.payload.ramp).toBeTruthy();
    }
  });

  it('registers Dot Matrix Horse curated sample and preset cleanly', () => {
    const horseAsset = getCuratedSampleById('horse-gallop');
    expect(horseAsset).toBeDefined();
    expect(horseAsset?.label).toBe('Horse Gallop (Dot Matrix Loop)');
    expect(horseAsset?.src).toBe('/motion/horse-gallop.mp4');
    expect(horseAsset?.defaultStyleId).toBe('poster-glyph');
    expect(horseAsset?.defaultStyleParams).toEqual(DOT_MATRIX_HORSE_PRESET);
    expect(DOT_MATRIX_HORSE_PRESET.cellSize).toBe(3);
    expect(DOT_MATRIX_HORSE_PRESET.bands).toBe(4);
    expect(DOT_MATRIX_HORSE_PRESET.ramp).toBe('dot-matrix');
    expect(DOT_MATRIX_HORSE_PRESET.bgKey).toBe(0.18);
  });
});
