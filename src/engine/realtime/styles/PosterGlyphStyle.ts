/**
 * Poster Glyph Real-Time ASCII Style.
 * High-contrast posterised monochrome glyph grid on pure #000 with strict
 * square cells, percentile auto-levels, EMA temporal smoothing, Schmitt-trigger
 * band hysteresis, calm wipe reveal, optional slow breathing, cursor proximity,
 * and shader-drawn 4-state dot-matrix mode (`[EMPTY, CROSS, DOT, FILL]`).
 */

import type { RealtimeStylePlugin } from '../../../registry/types';
import {
  CELL_FLAG_SHAPE_CROSS,
  CELL_FLAG_SHAPE_GUTTER_SQUARE,
  CELL_FLAG_SHAPE_HOLLOW_SQUARE,
  CELL_FLAG_SHAPE_ROUND_DOT,
  CELL_FLAG_SHAPE_SOLID_BLOCK,
} from '../../core/types';
import {
  BAYER_MATRIX_4,
  BAYER_MATRIX_8,
  RealtimeBufferPool,
  clamp01,
  readBooleanParam,
  readNumberParam,
  readStringParam,
} from './shared';

export const POSTER_GLYPH_RAMP_PRESETS = {
  poster: '.K|▫■',
  'dot-matrix': ' ×●▪',
  minimal: '.+▫■',
  blocks: '·░▒▓█',
  classic: '.:=+*#',
} as const;

export type PosterRampPresetKey = keyof typeof POSTER_GLYPH_RAMP_PRESETS;
export type PosterRevealMode = 'wipe-up' | 'wipe-down' | 'bloom-center' | 'none';
export type PosterToneMode = 'mono' | 'invert';

// Strictly neutral monochrome palette for dot-matrix states:
// EMPTY (0), CROSS (#5a5a5a), DOT (#b0b0b0), FILL (#ffffff)
const DOT_MATRIX_SHADE_BY_BAND = [0, 90, 176, 255] as const;
const DOT_MATRIX_FLAG_BY_BAND = [
  0,
  CELL_FLAG_SHAPE_CROSS,
  CELL_FLAG_SHAPE_ROUND_DOT,
  CELL_FLAG_SHAPE_GUTTER_SQUARE,
] as const;

interface PosterTemporalState {
  cols: number;
  rows: number;
  initialized: boolean;
  ema: Float32Array;
  prevBand: Int16Array;
  colJitter: Float32Array;
  shapeFlags: Uint32Array;
}

const posterPool = new RealtimeBufferPool();
const fallbackStateMap = new Map<string, unknown>();
const STATE_KEY = 'poster-glyph:temporal';

function acquirePosterState(
  stateMap: Map<string, unknown> | undefined,
  cols: number,
  rows: number
): PosterTemporalState {
  const store = stateMap ?? fallbackStateMap;
  const cellCount = Math.max(1, cols * rows);
  let state = store.get(STATE_KEY) as PosterTemporalState | undefined;

  if (!state || state.cols !== cols || state.rows !== rows || state.ema.length < cellCount) {
    const colJitter = new Float32Array(cols);
    for (let c = 0; c < cols; c += 1) {
      // Deterministic hash in [0, 1] -> ±2 frames jitter at 25 fps (±0.08s, spread 0.16s)
      const h = ((Math.imul(c + 1, 2654435761) >>> 0) % 1000) / 999;
      colJitter[c] = h;
    }

    const prevBand = new Int16Array(cellCount);
    prevBand.fill(-1);

    state = {
      cols,
      rows,
      initialized: false,
      ema: new Float32Array(cellCount),
      prevBand,
      colJitter,
      shapeFlags: new Uint32Array(cellCount),
    };
    store.set(STATE_KEY, state);
  }

  return state;
}

export function resolvePosterRamp(
  rampParam: string,
  customRampParam: string
): string {
  if (rampParam === 'custom') {
    const cleaned = customRampParam.trim();
    return cleaned.length > 0 ? cleaned : POSTER_GLYPH_RAMP_PRESETS.poster;
  }
  if (rampParam in POSTER_GLYPH_RAMP_PRESETS) {
    return POSTER_GLYPH_RAMP_PRESETS[rampParam as PosterRampPresetKey];
  }
  return rampParam.length > 0 ? rampParam : POSTER_GLYPH_RAMP_PRESETS.poster;
}

function readBreathingFlag(params: Readonly<Record<string, unknown>>): boolean {
  const val = params.breathing;
  if (typeof val === 'number') return val > 0;
  return readBooleanParam(params, 'breathing', true);
}

export const PosterGlyphStyle: RealtimeStylePlugin = {
  mode: 'realtime',
  executionMode: 'realtime-kernel',
  id: 'poster-glyph',
  name: 'Poster Glyph',
  category: 'density',
  squareCells: true,
  description:
    'Posterised monochrome square-cell glyph & 4-state dot-matrix engine with background keying, Bayer edge dithering, EMA smoothing, and pixel-crisp shader shapes.',
  defaultRamp: POSTER_GLYPH_RAMP_PRESETS.poster,
  uniformSchema: [
    {
      id: 'cellSize',
      uniformName: 'u_cellSize',
      label: 'Cell Size',
      kind: 'slider',
      group: 'shape',
      min: 3,
      max: 24,
      step: 0.25,
      default: 11.25,
      unit: 'px',
    },
    {
      id: 'bands',
      uniformName: 'u_bands',
      label: 'Tone Bands',
      kind: 'slider',
      group: 'shape',
      min: 3,
      max: 8,
      step: 1,
      default: 5,
    },
    {
      id: 'ramp',
      uniformName: 'u_ramp',
      label: 'Glyph Ramp',
      kind: 'select',
      group: 'shape',
      options: [
        { value: 'poster', label: 'Poster (.K|▫■)' },
        { value: 'dot-matrix', label: 'Dot Matrix ( ×●▪)' },
        { value: 'minimal', label: 'Minimal (.+▫■)' },
        { value: 'blocks', label: 'Blocks (·░▒▓█)' },
        { value: 'classic', label: 'Classic (.:=+*#)' },
        { value: 'custom', label: 'Custom String' },
      ],
      default: 'poster',
    },
    {
      id: 'customRamp',
      uniformName: 'u_customRamp',
      label: 'Custom Ramp String',
      kind: 'text',
      group: 'shape',
      default: '.K|▫■',
      placeholder: '.K|▫■',
    },
    {
      id: 'gutterPx',
      uniformName: 'u_gutterPx',
      label: 'Mesh Gutter',
      kind: 'slider',
      group: 'shape',
      min: 0,
      max: 3,
      step: 0.5,
      default: 1,
      unit: 'px',
    },
    {
      id: 'bgKey',
      uniformName: 'u_bgKey',
      label: 'Background Key',
      kind: 'slider',
      group: 'grading',
      min: 0,
      max: 1,
      step: 0.01,
      default: 0.18,
    },
    {
      id: 'contrast',
      uniformName: 'u_contrast',
      label: 'Contrast',
      kind: 'slider',
      group: 'grading',
      min: 0.5,
      max: 2.5,
      step: 0.05,
      default: 1.3,
    },
    {
      id: 'gamma',
      uniformName: 'u_gamma',
      label: 'Gamma',
      kind: 'slider',
      group: 'grading',
      min: 0.4,
      max: 2.0,
      step: 0.05,
      default: 0.9,
    },
    {
      id: 'hysteresis',
      uniformName: 'u_hysteresis',
      label: 'Band Hysteresis',
      kind: 'slider',
      group: 'grading',
      min: 0,
      max: 0.12,
      step: 0.005,
      default: 0.03,
    },
    {
      id: 'ditherEdge',
      uniformName: 'u_ditherEdge',
      label: 'Bayer Edge Dither',
      kind: 'toggle',
      group: 'grading',
      default: false,
    },
    {
      id: 'ditherSize',
      uniformName: 'u_ditherSize',
      label: 'Bayer Matrix',
      kind: 'select',
      group: 'grading',
      options: [
        { value: '4', label: 'Bayer 4×4' },
        { value: '8', label: 'Bayer 8×8' },
      ],
      default: '4',
    },
    {
      id: 'tone',
      uniformName: 'u_tone',
      label: 'Tone Mode',
      kind: 'select',
      group: 'grading',
      options: [
        { value: 'mono', label: 'Monochrome' },
        { value: 'invert', label: 'Inverted Mono' },
      ],
      default: 'mono',
    },
    {
      id: 'invert',
      uniformName: 'u_invert',
      label: 'Invert Polarity',
      kind: 'toggle',
      group: 'grading',
      default: false,
    },
    {
      id: 'smoothing',
      uniformName: 'u_smoothing',
      label: 'Temporal EMA',
      kind: 'slider',
      group: 'motion',
      min: 0.05,
      max: 1.0,
      step: 0.05,
      default: 0.35,
    },
    {
      id: 'reveal',
      uniformName: 'u_reveal',
      label: 'Reveal Wipe',
      kind: 'select',
      group: 'motion',
      options: [
        { value: 'wipe-up', label: 'Wipe Up' },
        { value: 'wipe-down', label: 'Wipe Down' },
        { value: 'bloom-center', label: 'Bloom Center' },
        { value: 'none', label: 'None' },
      ],
      default: 'wipe-up',
    },
    {
      id: 'revealDuration',
      uniformName: 'u_revealDuration',
      label: 'Reveal Duration',
      kind: 'slider',
      group: 'motion',
      min: 0.2,
      max: 3.0,
      step: 0.1,
      default: 1.2,
      unit: 's',
    },
    {
      id: 'breathing',
      uniformName: 'u_breathing',
      label: 'Slow Breathing',
      kind: 'toggle',
      group: 'motion',
      default: true,
    },
    {
      id: 'pointerFx',
      uniformName: 'u_pointerFx',
      label: 'Pointer Proximity',
      kind: 'toggle',
      group: 'motion',
      default: true,
    },
  ] as const,

  process({
    cols,
    rows,
    rgba,
    params,
    timeSec = 0,
    revealTimeSec = Number.POSITIVE_INFINITY,
    pointer,
    viewportCssWidth,
    viewportCssHeight,
    reducedMotion = false,
    stateMap,
  }) {
    const cellCount = Math.max(1, cols * rows);
    const cellSize = Math.max(3, readNumberParam(params, 'cellSize', 11.25));
    const bands = Math.max(3, Math.min(8, Math.round(readNumberParam(params, 'bands', 5))));
    const rampParam = readStringParam(params, 'ramp', 'poster');
    const customRampParam = readStringParam(params, 'customRamp', POSTER_GLYPH_RAMP_PRESETS.poster);
    const resolvedRamp = resolvePosterRamp(rampParam, customRampParam);
    const isDotMatrix = rampParam === 'dot-matrix' || resolvedRamp === POSTER_GLYPH_RAMP_PRESETS['dot-matrix'];
    const rampChars = posterPool.getRampChars(resolvedRamp);

    const bgKey = clamp01(readNumberParam(params, 'bgKey', 0.18));
    const contrast = readNumberParam(params, 'contrast', 1.3);
    const gamma = Math.max(0.1, readNumberParam(params, 'gamma', 0.9));
    const hysteresis = Math.max(0, Math.min(0.2, readNumberParam(params, 'hysteresis', 0.03)));
    const ditherEdge = readBooleanParam(params, 'ditherEdge', false);
    const rawDitherSize = params.ditherSize;
    const ditherDim = Number(rawDitherSize) === 8 ? 8 : 4;
    const bayerMatrix = ditherDim === 8 ? BAYER_MATRIX_8 : BAYER_MATRIX_4;

    const tone = readStringParam(params, 'tone', 'mono') as PosterToneMode;
    const invertFlag = readBooleanParam(params, 'invert', false);
    const invertPolarity = invertFlag !== (tone === 'invert');

    const smoothing = Math.max(0.01, Math.min(1, readNumberParam(params, 'smoothing', 0.35)));
    const reveal = readStringParam(params, 'reveal', 'wipe-up') as PosterRevealMode;
    const revealDuration = Math.max(0.1, readNumberParam(params, 'revealDuration', 1.2));
    const breathing = readBreathingFlag(params);
    const pointerFx = readBooleanParam(params, 'pointerFx', true);

    const { luma, cellRgb, field, glyphs } = posterPool.acquire(cols, rows, cellCount);
    const state = acquirePosterState(stateMap, cols, rows);
    const { shapeFlags } = state;
    const hist = posterPool.hist;
    hist.fill(0);

    // Pass 1: Rec.709 perceptual luminance + histogram for auto-levels
    for (let i = 0; i < cellCount; i += 1) {
      const p4 = i * 4;
      const r = (rgba[p4] ?? 0) / 255;
      const g = (rgba[p4 + 1] ?? 0) / 255;
      const b = (rgba[p4 + 2] ?? 0) / 255;
      const y = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
      luma[i] = y;
      const bin = Math.min(255, Math.max(0, (y * 255) | 0));
      hist[bin] = (hist[bin] ?? 0) + 1;
    }

    // Percentile auto-levels (2%..98%) guarded against flat black frames
    let qLo = 0;
    let qHi = 1;
    const targetLo = cellCount * 0.02;
    const targetHi = cellCount * 0.98;
    let running = 0;
    let foundLo = false;
    for (let i = 0; i < 256; i += 1) {
      running += hist[i] ?? 0;
      if (!foundLo && running >= targetLo) {
        qLo = i / 255;
        foundLo = true;
      }
      if (running >= targetHi) {
        qHi = i / 255;
        break;
      }
    }
    if (qHi - qLo < 0.08) {
      qLo = 0;
      qHi = 1;
    }
    const invSpan = 1 / Math.max(1e-4, qHi - qLo);

    const breathOffset =
      breathing && !reducedMotion
        ? 0.02 * Math.sin((Math.PI * 2 * timeSec) / 6)
        : 0;

    const viewW = viewportCssWidth ?? cols * cellSize;
    const viewH = viewportCssHeight ?? rows * cellSize;
    const hasPointer =
      pointerFx &&
      !reducedMotion &&
      pointer !== undefined &&
      pointer[2] > 0.5 &&
      pointer[0] >= 0 &&
      pointer[0] <= 1 &&
      pointer[1] >= 0 &&
      pointer[1] <= 1;
    const ptrX = hasPointer ? pointer[0] * viewW : -1e6;
    const ptrY = hasPointer ? pointer[1] * viewH : -1e6;
    const proximityRadiusSq = 120 * 120;

    const useReveal =
      !reducedMotion &&
      reveal !== 'none' &&
      Number.isFinite(revealTimeSec) &&
      revealTimeSec >= 0 &&
      revealTimeSec < revealDuration + 0.25;

    const invRowSpan = 1 / Math.max(1, rows - 1);
    const invColSpan = 1 / Math.max(1, cols - 1);

    for (let r = 0; r < rows; r += 1) {
      const rowCenterY = (r + 0.5) * cellSize;
      const bayerRowOff = (r % ditherDim) * ditherDim;

      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const p4 = idx * 4;
        const alpha = (rgba[p4 + 3] ?? 255) / 255;
        const rawY = luma[idx] ?? 0;

        // Hard background key: luminance below bgKey is forced to EMPTY
        if (bgKey > 0 && rawY < bgKey) {
          state.ema[idx] = 0;
          state.prevBand[idx] = 0;
          glyphs[idx] = ' ';
          shapeFlags[idx] = 0;
          field[p4] = 0;
          field[p4 + 1] = 0;
          field[p4 + 2] = 0;
          field[p4 + 3] = 0;
          cellRgb[p4] = 0;
          cellRgb[p4 + 1] = 0;
          cellRgb[p4 + 2] = 0;
          cellRgb[p4 + 3] = 0;
          continue;
        }

        // Pre-grade: auto-levels -> contrast -> gamma -> mono polarity -> breathing
        let y = clamp01((rawY - qLo) * invSpan);
        y = clamp01((y - 0.5) * contrast + 0.5);
        y = Math.pow(y, gamma);
        if (invertPolarity) {
          y = 1 - y;
        }
        y = clamp01(y + breathOffset);

        // Temporal EMA smoothing
        const smoothed =
          !state.initialized || reducedMotion || smoothing >= 0.99
            ? y
            : state.ema[idx]! + smoothing * (y - state.ema[idx]!);
        state.ema[idx] = smoothed;

        // Temporally stable spatial Bayer dithering along transition edges
        let quantInput = smoothed;
        if (ditherEdge) {
          const threshold = (bayerMatrix[bayerRowOff + (c % ditherDim)] ?? 0.5) - 0.5;
          quantInput = clamp01(smoothed + threshold * (0.9 / bands));
        }

        // Quantise to B flat bands with Schmitt-trigger hysteresis
        const rawBand = Math.min(bands - 1, Math.max(0, Math.floor(quantInput * bands)));
        const prevBand = state.prevBand[idx] ?? -1;
        let band = rawBand;

        if (!ditherEdge && prevBand >= 0 && prevBand < bands && prevBand !== rawBand) {
          band = prevBand;
          if (rawBand > prevBand) {
            while (band < rawBand && quantInput >= (band + 1) / bands + hysteresis) {
              band += 1;
            }
          } else {
            while (band > rawBand && quantInput <= band / bands - hysteresis) {
              band -= 1;
            }
          }
        }
        state.prevBand[idx] = band;

        // Optional desktop cursor proximity step-up (~120 px radius)
        if (hasPointer) {
          const dx = (c + 0.5) * cellSize - ptrX;
          const dy = rowCenterY - ptrY;
          if (dx * dx + dy * dy <= proximityRadiusSq) {
            band = Math.min(bands - 1, band + 1);
          }
        }

        // Optional reveal wipe (ease-out-cubic with ±2f col jitter)
        if (useReveal) {
          const jitterDelay = (state.colJitter[c] ?? 0.5) * 0.16;
          const activeDur = Math.max(0.1, revealDuration - 0.16);
          const tLocal = clamp01((revealTimeSec - jitterDelay) / activeDur);
          const eased = 1 - Math.pow(1 - tLocal, 3);

          let pos = 0;
          if (reveal === 'wipe-up') {
            pos = (rows - 1 - r) * invRowSpan;
          } else if (reveal === 'wipe-down') {
            pos = r * invRowSpan;
          } else {
            const nx = c * invColSpan - 0.5;
            const ny = r * invRowSpan - 0.5;
            pos = Math.min(1, Math.hypot(nx, ny) / 0.7071);
          }

          const cellProgress = clamp01((eased * 1.18 - pos) / 0.18);
          band = Math.round(band * cellProgress);
        }

        const bandNorm = bands > 1 ? band / (bands - 1) : 1;

        if (isDotMatrix) {
          const stateIdx =
            bands > 1 ? Math.min(3, Math.max(0, Math.round((band / (bands - 1)) * 3))) : 3;
          const ch = rampChars[stateIdx] ?? ' ';
          const shade = DOT_MATRIX_SHADE_BY_BAND[stateIdx] ?? 255;
          glyphs[idx] = ch;
          shapeFlags[idx] = DOT_MATRIX_FLAG_BY_BAND[stateIdx] ?? 0;

          field[p4] = bandNorm;
          field[p4 + 1] = 0;
          field[p4 + 2] = bandNorm;
          field[p4 + 3] = stateIdx === 0 ? 0 : alpha;

          // Neutral R = G = B grayscale only
          cellRgb[p4] = shade;
          cellRgb[p4 + 1] = shade;
          cellRgb[p4 + 2] = shade;
          cellRgb[p4 + 3] = stateIdx === 0 ? 0 : 255;
        } else {
          const rampIdx =
            bands > 1
              ? Math.min(
                  rampChars.length - 1,
                  Math.max(0, Math.round((band / (bands - 1)) * (rampChars.length - 1)))
                )
              : 0;
          const ch = rampChars[rampIdx] ?? '.';
          glyphs[idx] = ch;
          shapeFlags[idx] =
            ch === '▫' || ch === '□'
              ? CELL_FLAG_SHAPE_HOLLOW_SQUARE
              : ch === '■' || ch === '█'
                ? CELL_FLAG_SHAPE_SOLID_BLOCK
                : ch === '×'
                  ? CELL_FLAG_SHAPE_CROSS
                  : ch === '●'
                    ? CELL_FLAG_SHAPE_ROUND_DOT
                    : ch === '▪'
                      ? CELL_FLAG_SHAPE_GUTTER_SQUARE
                      : 0;

          field[p4] = bandNorm;
          field[p4 + 1] = 0;
          field[p4 + 2] = bandNorm;
          field[p4 + 3] = ch === ' ' ? 0 : alpha;

          // Pure monochrome white glyphs on pure #000 background (R = G = B)
          cellRgb[p4] = 255;
          cellRgb[p4 + 1] = 255;
          cellRgb[p4 + 2] = 255;
          cellRgb[p4 + 3] = ch === ' ' ? 0 : 255;
        }
      }
    }

    state.initialized = true;

    return {
      cols,
      rows,
      field,
      rgb: cellRgb,
      glyphs,
      resolvedRamp,
      shapeFlags,
    };
  },
};
