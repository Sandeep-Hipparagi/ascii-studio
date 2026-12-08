import type { MediaFitMode } from './types';

export interface ContainRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface MediaGridSizingInput {
  readonly containerCssW: number;
  readonly containerCssH: number;
  readonly mediaWidth: number;
  readonly mediaHeight: number;
  /** Measured glyph `cellWidthPx / cellHeightPx` from GlyphAtlas (not hard-coded 0.5). */
  readonly cellAspect: number;
  /** Desired glyph cell width in CSS pixels (typically `fontSizeCss * cellAspect`). */
  readonly cellWidthCss: number;
  /** Viewport-enforced minimum cell size in CSS px (3 desktop, 4 mobile). */
  readonly minCellWidthCss: number;
  readonly fitMode?: MediaFitMode;
  readonly maxCells?: number;
}

export interface MediaGridSizingResult {
  readonly cols: number;
  readonly rows: number;
  readonly effectiveCellWidthCss: number;
  readonly effectiveCellHeightCss: number;
  readonly fitRect: ContainRect;
}

export const MAX_STUDIO_GRID_CELLS = 24_000;

/**
 * Computes the exact CSS-pixel box inside `(containerW, containerH)` matching
 * `object-fit: contain` (or full viewport for `cover`) so Original and ASCII
 * Compare layers share pixel-identical bounding boxes.
 */
export function computeContainRect(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number,
  fitMode: MediaFitMode = 'contain'
): ContainRect {
  const cw = Math.max(1, containerW);
  const ch = Math.max(1, containerH);
  if (fitMode === 'cover' || mediaW <= 0 || mediaH <= 0) {
    return { left: 0, top: 0, width: cw, height: ch };
  }

  const scale = Math.min(cw / mediaW, ch / mediaH);
  const width = Math.max(1, Math.round(mediaW * scale));
  const height = Math.max(1, Math.round(mediaH * scale));
  const left = Math.round((cw - width) * 0.5);
  const top = Math.round((ch - height) * 0.5);
  return { left, top, width, height };
}

/**
 * Derives grid `(cols, rows)` from the active image aspect ratio and measured
 * glyph cell aspect ratio (`rows = round(cols * imageAspect * cellAspect)`),
 * honoring minimum cell size (`3px` desktop / `4px` mobile) and `<= 24,000` cells.
 */
export function computeMediaGridDims(input: MediaGridSizingInput): MediaGridSizingResult {
  const fitMode = input.fitMode ?? 'contain';
  const maxCells = Math.max(16, input.maxCells ?? MAX_STUDIO_GRID_CELLS);
  const cellAspect = Math.max(0.25, Math.min(2.0, input.cellAspect || 0.5));
  const fitRect = computeContainRect(
    input.containerCssW,
    input.containerCssH,
    input.mediaWidth,
    input.mediaHeight,
    fitMode
  );

  const mediaW = input.mediaWidth > 0 ? input.mediaWidth : fitRect.width;
  const mediaH = input.mediaHeight > 0 ? input.mediaHeight : fitRect.height;
  const imageAspectHPerW = fitMode === 'cover' ? fitRect.height / fitRect.width : mediaH / mediaW;

  const effCellW = Math.max(input.minCellWidthCss, input.cellWidthCss);
  let cols = Math.max(8, Math.floor(fitRect.width / Math.max(1, effCellW)));
  let rows = Math.max(4, Math.round(cols * imageAspectHPerW * cellAspect));

  // Keep rows within vertical bounds of fitRect if tall rounding exceeds container height
  const estCellH = effCellW / cellAspect;
  const maxRowsForHeight = Math.max(4, Math.floor(fitRect.height / Math.max(1, estCellH)));
  if (rows > maxRowsForHeight && fitMode === 'contain') {
    cols = Math.max(8, Math.floor(maxRowsForHeight / Math.max(1e-4, imageAspectHPerW * cellAspect)));
    rows = Math.max(4, Math.round(cols * imageAspectHPerW * cellAspect));
  }

  // Clamp total cells to <= 24,000 while preserving imageAspect * cellAspect
  if (cols * rows > maxCells) {
    const scale = Math.sqrt(maxCells / (cols * rows));
    cols = Math.max(8, Math.floor(cols * scale));
    rows = Math.max(4, Math.round(cols * imageAspectHPerW * cellAspect));
    while (cols > 8 && cols * rows > maxCells) {
      cols -= 1;
      rows = Math.max(4, Math.round(cols * imageAspectHPerW * cellAspect));
    }
  }

  return {
    cols,
    rows,
    effectiveCellWidthCss: fitRect.width / cols,
    effectiveCellHeightCss: fitRect.height / rows,
    fitRect,
  };
}
