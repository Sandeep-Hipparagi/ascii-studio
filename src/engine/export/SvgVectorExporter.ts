/**
 * Scalable Vector Graphics (.svg) Exporter.
 * Emits horizontally run-length merged background <rect> runs and exact
 * monospace-grid positioned <text> glyphs.
 */

import type {
  CellBuffer,
  GlyphAtlasMetrics,
  PaletteConfig,
} from '../core/types';
import { safeGlyph } from './TextAnsiExporter';

const BRAILLE_DOT_BITS = [
  0x01, 0x02, 0x04, 0x40,
  0x08, 0x10, 0x20, 0x80,
] as const;

const PORTABLE_MONO_FONT_STACK =
  "'Geist Mono', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

/**
 * Strips Next.js internal hashed font-face tokens (e.g. `__Geist_Mono_...`) or
 * `var(--...)` references so downloaded SVGs render cleanly in external viewers.
 */
function resolvePortableMonoFontFamily(rawFamily: string): string {
  const cleaned = rawFamily
    .split(',')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const unquoted = part.replace(/^['"]|['"]$/g, '');
      if (unquoted.startsWith('__') || unquoted.startsWith('var(')) return false;
      return true;
    });

  if (cleaned.length === 0) return PORTABLE_MONO_FONT_STACK;
  const joined = cleaned.join(', ');
  return joined.includes('monospace') ? joined : `${joined}, monospace`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rgbaToCss(r: number, g: number, b: number, a: number): string {
  if (a >= 255) {
    const hex = ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
    return `#${hex}`;
  }
  const alpha = Math.round((a / 255) * 1000) / 1000;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function exportSvg(
  cellBuffer: CellBuffer,
  atlasMetrics: GlyphAtlasMetrics,
  palette: PaletteConfig
): string {
  const { cols, rows, glyphs, fgRgba, bgRgba } = cellBuffer;
  const cellW = atlasMetrics.cellWidthPx / Math.max(1, atlasMetrics.dpr);
  const cellH = atlasMetrics.cellHeightPx / Math.max(1, atlasMetrics.dpr);
  const fontSize = atlasMetrics.fontSizeCssPx;

  const width = Math.max(1, Math.round(cols * cellW * 100) / 100);
  const height = Math.max(1, Math.round(rows * cellH * 100) / 100);

  const [rootBgR, rootBgG, rootBgB, rootBgA] = palette.bgRgba;
  const rootBgCss = rgbaToCss(rootBgR, rootBgG, rootBgB, rootBgA);

  const rects: string[] = [];
  if (rootBgA > 0) {
    rects.push(`<rect width="${width}" height="${height}" fill="${rootBgCss}"/>`);
  }

  // Merge consecutive cells with identical non-root background colors horizontally
  for (let r = 0; r < rows; r += 1) {
    let c = 0;
    const y = (r * cellH).toFixed(2);
    const h = cellH.toFixed(2);

    while (c < cols) {
      const p4 = (r * cols + c) * 4;
      const bR = bgRgba[p4] ?? rootBgR;
      const bG = bgRgba[p4 + 1] ?? rootBgG;
      const bB = bgRgba[p4 + 2] ?? rootBgB;
      const bA = bgRgba[p4 + 3] ?? rootBgA;

      if (
        bA === 0 ||
        (bR === rootBgR && bG === rootBgG && bB === rootBgB && bA === rootBgA)
      ) {
        c += 1;
        continue;
      }

      let runEnd = c + 1;
      while (runEnd < cols) {
        const n4 = (r * cols + runEnd) * 4;
        if (
          (bgRgba[n4] ?? rootBgR) === bR &&
          (bgRgba[n4 + 1] ?? rootBgG) === bG &&
          (bgRgba[n4 + 2] ?? rootBgB) === bB &&
          (bgRgba[n4 + 3] ?? rootBgA) === bA
        ) {
          runEnd += 1;
        } else {
          break;
        }
      }

      const x = (c * cellW).toFixed(2);
      const w = ((runEnd - c) * cellW).toFixed(2);
      rects.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${rgbaToCss(bR, bG, bB, bA)}"/>`
      );
      c = runEnd;
    }
  }

  const textNodes: string[] = [];
  const brailleDots: string[] = [];
  const dprScale = Math.max(1, atlasMetrics.dpr);
  const baselineOffset =
    atlasMetrics.ascentPx !== undefined && atlasMetrics.ascentPx > 0
      ? atlasMetrics.ascentPx / dprScale
      : fontSize * 0.85;

  const pitchX = cellW / 2;
  const pitchY = cellH / 4;
  const dotRadius = Math.max(0.5, Math.min(pitchX, pitchY) * 0.36).toFixed(2);

  for (let r = 0; r < rows; r += 1) {
    const yTop = r * cellH;
    const y = (yTop + baselineOffset).toFixed(2);
    const rowBase = r * cols;
    let c = 0;

    while (c < cols) {
      const idx = rowBase + c;
      const p4 = idx * 4;
      const fgR = fgRgba[p4] ?? 240;
      const fgG = fgRgba[p4 + 1] ?? 245;
      const fgB = fgRgba[p4 + 2] ?? 240;
      const fgA = fgRgba[p4 + 3] ?? 255;

      const rawCh = glyphs[idx] ?? ' ';
      if (rawCh === ' ' || fgA <= 0) {
        c += 1;
        continue;
      }

      const code = rawCh.length === 1 ? rawCh.charCodeAt(0) : -1;
      if (rawCh === '■' || rawCh === '█') {
        const insetX = cellW * 0.09;
        const insetY = cellH * 0.09;
        const x = (c * cellW + insetX).toFixed(2);
        const yRect = (yTop + insetY).toFixed(2);
        const wRect = Math.max(0.5, cellW - insetX * 2).toFixed(2);
        const hRect = Math.max(0.5, cellH - insetY * 2).toFixed(2);
        rects.push(
          `<rect x="${x}" y="${yRect}" width="${wRect}" height="${hRect}" fill="${rgbaToCss(fgR, fgG, fgB, fgA)}"/>`
        );
        c += 1;
        continue;
      }

      if (rawCh === '▫' || rawCh === '□') {
        const insetX = cellW * 0.09;
        const insetY = cellH * 0.09;
        const outerW = Math.max(1, cellW - insetX * 2);
        const outerH = Math.max(1, cellH - insetY * 2);
        const stroke = Math.max(0.5, Math.min(outerW, outerH) * 0.28);
        const fillCss = rgbaToCss(fgR, fgG, fgB, fgA);
        const x = (c * cellW + insetX + stroke * 0.5).toFixed(2);
        const yRect = (yTop + insetY + stroke * 0.5).toFixed(2);
        const wRect = Math.max(0.5, outerW - stroke).toFixed(2);
        const hRect = Math.max(0.5, outerH - stroke).toFixed(2);
        rects.push(
          `<rect x="${x}" y="${yRect}" width="${wRect}" height="${hRect}" fill="none" stroke="${fillCss}" stroke-width="${stroke.toFixed(2)}"/>`
        );
        c += 1;
        continue;
      }

      if (rawCh === '▪') {
        const gutter = Math.min(cellW * 0.4, cellH * 0.4, 1);
        const x = (c * cellW).toFixed(2);
        const yRect = yTop.toFixed(2);
        const wRect = Math.max(0.5, cellW - gutter).toFixed(2);
        const hRect = Math.max(0.5, cellH - gutter).toFixed(2);
        rects.push(
          `<rect x="${x}" y="${yRect}" width="${wRect}" height="${hRect}" fill="${rgbaToCss(fgR, fgG, fgB, fgA)}"/>`
        );
        c += 1;
        continue;
      }

      if (rawCh === '●') {
        const cx = (c * cellW + cellW * 0.5).toFixed(2);
        const cy = (yTop + cellH * 0.5).toFixed(2);
        const rDot = (Math.min(cellW, cellH) * 0.275).toFixed(2);
        brailleDots.push(
          `<circle cx="${cx}" cy="${cy}" r="${rDot}" fill="${rgbaToCss(fgR, fgG, fgB, fgA)}"/>`
        );
        c += 1;
        continue;
      }

      if (rawCh === '×') {
        const half = Math.min(cellW, cellH) * 0.22;
        const cx = c * cellW + cellW * 0.5;
        const cy = yTop + cellH * 0.5;
        const strokeW = Math.max(0.45, Math.min(cellW, cellH) * 0.16).toFixed(2);
        const strokeCss = rgbaToCss(fgR, fgG, fgB, fgA);
        const x1 = (cx - half).toFixed(2);
        const y1 = (cy - half).toFixed(2);
        const x2 = (cx + half).toFixed(2);
        const y2 = (cy + half).toFixed(2);
        brailleDots.push(
          `<path d="M${x1} ${y1}L${x2} ${y2}M${x2} ${y1}L${x1} ${y2}" stroke="${strokeCss}" stroke-width="${strokeW}" stroke-linecap="square" fill="none"/>`
        );
        c += 1;
        continue;
      }

      if (code >= 0x2800 && code <= 0x28ff) {
        const mask = code - 0x2800;
        if (mask !== 0) {
          const fillCss = rgbaToCss(fgR, fgG, fgB, fgA);
          const xLeft = c * cellW;
          for (let dx = 0; dx < 2; dx += 1) {
            const cx = (xLeft + (dx + 0.5) * pitchX).toFixed(2);
            for (let dy = 0; dy < 4; dy += 1) {
              const bit = BRAILLE_DOT_BITS[dx * 4 + dy] ?? 0;
              if ((mask & bit) === 0) continue;
              const cy = (yTop + (dy + 0.5) * pitchY).toFixed(2);
              brailleDots.push(
                `<circle cx="${cx}" cy="${cy}" r="${dotRadius}" fill="${fillCss}"/>`
              );
            }
          }
        }
        c += 1;
        continue;
      }

      // Run-length merge contiguous same-color glyphs into one <text> node.
      // `textLength` pins the run to its exact monospace grid span so merged
      // output stays pixel-identical to the per-glyph layout.
      let runEnd = c + 1;
      let runText = safeGlyph(rawCh);
      while (runEnd < cols) {
        const nIdx = rowBase + runEnd;
        const n4 = nIdx * 4;
        const nCh = glyphs[nIdx] ?? ' ';
        const nCode = nCh.length === 1 ? nCh.charCodeAt(0) : -1;
        if (
          nCh === ' ' ||
          nCh === '■' ||
          nCh === '█' ||
          nCh === '▫' ||
          nCh === '□' ||
          nCh === '▪' ||
          nCh === '●' ||
          nCh === '×' ||
          (nCode >= 0x2800 && nCode <= 0x28ff) ||
          (fgRgba[n4 + 3] ?? 255) <= 0 ||
          (fgRgba[n4] ?? 240) !== fgR ||
          (fgRgba[n4 + 1] ?? 245) !== fgG ||
          (fgRgba[n4 + 2] ?? 240) !== fgB ||
          (fgRgba[n4 + 3] ?? 255) !== fgA
        ) {
          break;
        }
        runText += safeGlyph(nCh);
        runEnd += 1;
      }

      const x = (c * cellW).toFixed(2);
      const textLength = ((runEnd - c) * cellW).toFixed(2);
      textNodes.push(
        `<text x="${x}" y="${y}" textLength="${textLength}" lengthAdjust="spacing" fill="${rgbaToCss(fgR, fgG, fgB, fgA)}" xml:space="preserve">${escapeXml(runText)}</text>`
      );
      c = runEnd;
    }
  }

  const fontAttr = escapeXml(resolvePortableMonoFontFamily(atlasMetrics.fontFamily));
  const layers: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    ...rects,
  ];
  if (brailleDots.length > 0) {
    layers.push(`<g>`, ...brailleDots, `</g>`);
  }
  if (textNodes.length > 0) {
    layers.push(
      `<g font-family="${fontAttr}" font-size="${fontSize}px" xml:space="preserve">`,
      ...textNodes,
      `</g>`
    );
  }
  layers.push(`</svg>`);
  return layers.join('\n');
}
