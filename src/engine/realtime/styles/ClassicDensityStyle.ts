/**
 * Classic Density Real-Time ASCII Style.
 * High-contrast linearized Rec. 709 luminance mapping with selectable character
 * ramps, gamma/contrast grading, and percentile auto-levels stretch.
 */

import type { RealtimeStylePlugin } from '../../../registry/types';
import {
  REALTIME_RAMP_PRESETS,
  RealtimeBufferPool,
  applyPreprocessedLumaAndRgbInto,
  clamp01,
  extractGradedLuminanceFieldInto,
  gradeSourceRgbaInto,
  readBooleanParam,
  readNumberParam,
  readStringParam,
  type RealtimeRampKey,
} from './shared';

const classicPool = new RealtimeBufferPool();

export const ClassicDensityStyle: RealtimeStylePlugin = {
  mode: 'realtime',
  executionMode: 'realtime-kernel',
  id: 'classic-density',
  name: 'Classic Density',
  category: 'density',
  description:
    'Perceptual Rec. 709 luminance mapping with gamma/contrast grading, auto-levels stretch, and ink-coverage calibrated ASCII/block ramps.',
  defaultRamp: 'detailed',
  uniformSchema: [
    {
      id: 'rampPreset',
      uniformName: 'u_rampPreset',
      label: 'Character Ramp',
      kind: 'select',
      group: 'shape',
      options: [
        { value: 'detailed', label: 'Detailed (~70)' },
        { value: 'classic', label: 'Classic (10)' },
        { value: 'blocks', label: 'Blocks' },
        { value: 'minimal', label: 'Minimal (7)' },
      ],
      default: 'detailed',
    },
    {
      id: 'contrast',
      uniformName: 'u_contrast',
      label: 'Contrast',
      kind: 'slider',
      group: 'grading',
      min: -0.9,
      max: 0.9,
      step: 0.02,
      default: 0.16,
    },
    {
      id: 'autoLevels',
      uniformName: 'u_autoLevels',
      label: 'Auto-Levels Stretch',
      kind: 'toggle',
      group: 'grading',
      default: false,
    },
    {
      id: 'invert',
      uniformName: 'u_invert',
      label: 'Invert Polarity',
      kind: 'toggle',
      group: 'grading',
      default: false,
    },
  ] as const,

  process({ cols, rows, rgba, params, calibratedRamp, preprocessedLuma, edgeBoost, bgKey }) {
    const cellCount = cols * rows;
    const rampKey = readStringParam(params, 'rampPreset', 'detailed') as RealtimeRampKey;
    const resolvedRamp =
      calibratedRamp && rampKey !== 'minimal'
        ? calibratedRamp
        : (REALTIME_RAMP_PRESETS[rampKey] ?? REALTIME_RAMP_PRESETS.detailed);
    const rampChars = classicPool.getRampChars(resolvedRamp);

    const contrast = readNumberParam(params, 'contrast', 0.16);
    const autoLevels = readBooleanParam(params, 'autoLevels', false);
    const invert = readBooleanParam(params, 'invert', false);

    const { luma, gradedRgb, field, glyphs } = classicPool.acquire(cols, rows, cellCount);
    const hasPreprocessed = Boolean(preprocessedLuma && preprocessedLuma.length >= cellCount);

    if (hasPreprocessed && preprocessedLuma) {
      applyPreprocessedLumaAndRgbInto(
        preprocessedLuma,
        rgba,
        cellCount,
        { contrast, invert, bgKey },
        luma,
        gradedRgb
      );
    } else {
      extractGradedLuminanceFieldInto(
        rgba,
        cellCount,
        {
          brightness: 0,
          contrast,
          gamma: 1.0,
          invert,
          autoLevels,
          lowPct: 0.02,
          highPct: 0.98,
        },
        luma,
        classicPool.hist
      );
      gradeSourceRgbaInto(rgba, cellCount, 0, contrast, invert, gradedRgb);
    }

    const boost = hasPreprocessed ? (edgeBoost ?? 0) : 0;
    const rampMax = Math.max(0, rampChars.length - 1);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const i = r * cols + c;
        let y = luma[i] ?? 0;

        if (boost > 0.001 && y > 0.015) {
          const xm = c > 0 ? c - 1 : 0;
          const xp = c + 1 < cols ? c + 1 : cols - 1;
          const ym = r > 0 ? r - 1 : 0;
          const yp = r + 1 < rows ? r + 1 : rows - 1;
          const gx =
            -(luma[ym * cols + xm] ?? 0) -
            2 * (luma[r * cols + xm] ?? 0) -
            (luma[yp * cols + xm] ?? 0) +
            (luma[ym * cols + xp] ?? 0) +
            2 * (luma[r * cols + xp] ?? 0) +
            (luma[yp * cols + xp] ?? 0);
          const gy =
            -(luma[ym * cols + xm] ?? 0) -
            2 * (luma[ym * cols + c] ?? 0) -
            (luma[ym * cols + xp] ?? 0) +
            (luma[yp * cols + xm] ?? 0) +
            2 * (luma[yp * cols + c] ?? 0) +
            (luma[yp * cols + xp] ?? 0);
          const edgeMag = Math.min(1, Math.hypot(gx, gy) * 0.35);
          y = clamp01(y + edgeMag * boost * 0.25);
        }

        const alpha = (rgba[i * 4 + 3] ?? 255) / 255;
        const b = i * 4;
        field[b] = y;
        field[b + 1] = 0;
        field[b + 2] = y;
        field[b + 3] = alpha;

        const rIdx = hasPreprocessed
          ? Math.min(rampMax, Math.max(0, Math.round(y * rampMax)))
          : Math.min(rampMax, Math.max(0, Math.floor(y * rampChars.length)));
        glyphs[i] = y <= 0.004 && hasPreprocessed ? (rampChars[0] ?? ' ') : (rampChars[rIdx] ?? ' ');
      }
    }

    return {
      cols,
      rows,
      field,
      rgb: gradedRgb,
      glyphs,
      resolvedRamp,
    };
  },
};
