/**
 * Poster Glyph Real-Time ASCII Style.
 * High-contrast 5-band posterised monochrome glyph grid on pure #000 with
 * strict square cells, percentile auto-levels, EMA temporal smoothing,
 * Schmitt-trigger band hysteresis, calm wipe reveal, optional slow breathing,
 * and desktop cursor proximity step-up.
 */

import type { RealtimeStylePlugin } from '../../../registry/types';
import {
  RealtimeBufferPool,
  clamp01,
  readBooleanParam,
  readNumberParam,
  readStringParam,
} from './shared';

export const POSTER_GLYPH_RAMP_PRESETS = {
  poster: '.K|▫■',
  minimal: '.+▫■',
  blocks: '·░▒▓█',
  classic: '.:=+*#',
} as const;

export type PosterRampPresetKey = keyof typeof POSTER_GLYPH_RAMP_PRESETS;
export type PosterRevealMode = 'wipe-up' | 'wipe-down' | 'bloom-center' | 'none';

interface PosterTemporalState {
  cols: number;
  rows: number;
  initialized: boolean;
  ema: Float32Array;
  prevBand: Int16Array;
  colJitter: Float32Array;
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

export const PosterGlyphStyle: RealtimeStylePlugin = {
  mode: 'realtime',
  executionMode: 'realtime-kernel',
  id: 'poster-glyph',
  name: 'Poster Glyph',
  category: 'density',
  squareCells: true,
  description:
    '5-band posterised monochrome square-cell glyph grid with EMA temporal smoothing, band hysteresis, shader-crisp blocks, and ease-out wipe reveal.',
  defaultRamp: POSTER_GLYPH_RAMP_PRESETS.poster,
  uniformSchema: [
    {
      id: 'cellSize',
      uniformName: 'u_cellSize',
      label: 'Cell Size',
      kind: 'slider',
      group: 'shape',
      min: 6,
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
      id: 'invert',
      uniformName: 'u_invert',
      label: 'Invert Polarity',
      kind: 'toggle',
      group: 'grading',
      default: false,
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
    const cellSize = Math.max(4, readNumberParam(params, 'cellSize', 11.25));
    const bands = Math.max(3, Math.min(8, Math.round(readNumberParam(params, 'bands', 5))));
    const rampParam = readStringParam(params, 'ramp', 'poster');
    const customRampParam = readStringParam(params, 'customRamp', POSTER_GLYPH_RAMP_PRESETS.poster);
    const resolvedRamp = resolvePosterRamp(rampParam, customRampParam);
    const rampChars = posterPool.getRampChars(resolvedRamp);

    const contrast = readNumberParam(params, 'contrast', 1.3);
    const gamma = Math.max(0.1, readNumberParam(params, 'gamma', 0.9));
    const hysteresis = Math.max(0, Math.min(0.2, readNumberParam(params, 'hysteresis', 0.03)));
    const smoothing = Math.max(0.01, Math.min(1, readNumberParam(params, 'smoothing', 0.35)));
    const reveal = readStringParam(params, 'reveal', 'wipe-up') as PosterRevealMode;
    const revealDuration = Math.max(0.1, readNumberParam(params, 'revealDuration', 1.2));
    const breathing = readBooleanParam(params, 'breathing', true);
    const invert = readBooleanParam(params, 'invert', false);
    const pointerFx = readBooleanParam(params, 'pointerFx', true);

    const { luma, cellRgb, field, glyphs } = posterPool.acquire(cols, rows, cellCount);
    const state = acquirePosterState(stateMap, cols, rows);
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
      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const p4 = idx * 4;
        const alpha = (rgba[p4 + 3] ?? 255) / 255;

        // Pre-grade: auto-levels -> contrast (1.3) -> gamma (0.9) -> invert -> breathing
        let y = clamp01(((luma[idx] ?? 0) - qLo) * invSpan);
        y = clamp01((y - 0.5) * contrast + 0.5);
        y = Math.pow(y, gamma);
        if (invert) {
          y = 1 - y;
        }
        y = clamp01(y + breathOffset);

        // Temporal EMA smoothing
        const smoothed =
          !state.initialized || reducedMotion || smoothing >= 0.99
            ? y
            : state.ema[idx]! + smoothing * (y - state.ema[idx]!);
        state.ema[idx] = smoothed;

        // Quantise to B flat bands with hysteresis
        const rawBand = Math.min(bands - 1, Math.max(0, Math.floor(smoothed * bands)));
        const prevBand = state.prevBand[idx] ?? -1;
        let band = rawBand;

        if (prevBand >= 0 && prevBand < bands && prevBand !== rawBand) {
          band = prevBand;
          if (rawBand > prevBand) {
            while (band < rawBand && smoothed >= (band + 1) / bands + hysteresis) {
              band += 1;
            }
          } else {
            while (band > rawBand && smoothed <= band / bands - hysteresis) {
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

        // Optional reveal wipe (bottom-to-top default over 1.2s ease-out-cubic with ±2f col jitter)
        if (useReveal) {
          const jitterDelay = (state.colJitter[c] ?? 0.5) * 0.16; // 0..4 frames at 25fps (±2f around mean)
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
        const rampIdx =
          bands > 1
            ? Math.min(
                rampChars.length - 1,
                Math.max(0, Math.round((band / (bands - 1)) * (rampChars.length - 1)))
              )
            : 0;
        const ch = rampChars[rampIdx] ?? '.';
        glyphs[idx] = ch;

        field[p4] = bandNorm;
        field[p4 + 1] = 0;
        field[p4 + 2] = bandNorm;
        field[p4 + 3] = alpha;

        // Pure monochrome white glyphs on pure #000 background
        cellRgb[p4] = 255;
        cellRgb[p4 + 1] = 255;
        cellRgb[p4 + 2] = 255;
        cellRgb[p4 + 3] = 255;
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
    };
  },
};
