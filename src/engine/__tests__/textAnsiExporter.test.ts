import { describe, expect, it } from 'vitest';

import {
  exportAnsiTrueColor,
  exportPlainText,
  safeGlyph,
} from '../export/TextAnsiExporter';
import type { CellBuffer } from '../core/types';

function makeCellBuffer(
  cols: number,
  rows: number,
  glyphs: readonly string[],
  fg?: Uint8ClampedArray,
  bg?: Uint8ClampedArray,
): CellBuffer {
  const size = cols * rows;
  return {
    cols,
    rows,
    glyphs,
    fgRgba: fg ?? new Uint8ClampedArray(size * 4).fill(240),
    bgRgba: bg ?? new Uint8ClampedArray(size * 4).fill(0),
  };
}

describe('safeGlyph', () => {
  it('returns a space for empty strings', () => {
    expect(safeGlyph('')).toBe(' ');
  });

  it('neutralizes C0 control characters to spaces', () => {
    for (let code = 0x00; code < 0x20; code += 1) {
      expect(safeGlyph(String.fromCharCode(code))).toBe(' ');
    }
  });

  it('neutralizes DEL and C1 control characters to spaces', () => {
    expect(safeGlyph('\x7f')).toBe(' ');
    for (let code = 0x80; code <= 0x9f; code += 1) {
      expect(safeGlyph(String.fromCharCode(code))).toBe(' ');
    }
  });

  it('neutralizes ESC so SGR/OSC sequences cannot be smuggled into output', () => {
    expect(safeGlyph('\x1b')).toBe(' ');
    expect(safeGlyph('\x1b[31m')).toBe(' ');
    expect(safeGlyph('\x9b')).toBe(' ');
  });

  it('preserves printable ASCII untouched', () => {
    for (let code = 0x20; code < 0x7f; code += 1) {
      const ch = String.fromCharCode(code);
      expect(safeGlyph(ch)).toBe(ch);
    }
  });

  it('preserves Unicode glyphs above the C1 range', () => {
    const unicode = ['█', '▓', '·', '─', 'λ', '日', '😀'];
    for (const ch of unicode) {
      expect(safeGlyph(ch)).toBe(ch);
    }
  });
});

describe('exportPlainText', () => {
  it('preserves exact cols x rows grid dimensions', () => {
    const buffer = makeCellBuffer(4, 3, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']);
    const out = exportPlainText(buffer);
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toHaveLength(4);
    }
  });

  it('preserves trailing spaces instead of trimming them', () => {
    const buffer = makeCellBuffer(5, 1, ['a', 'b', ' ', ' ', ' ']);
    expect(exportPlainText(buffer)).toBe('ab   ');
  });

  it('emits an empty line for an all-space row', () => {
    const buffer = makeCellBuffer(3, 2, [' ', ' ', ' ', 'x', ' ', ' ']);
    expect(exportPlainText(buffer)).toBe('   \nx  ');
  });

  it('neutralizes control characters embedded in the grid', () => {
    const buffer = makeCellBuffer(3, 1, ['a', '\x1b', 'b']);
    expect(exportPlainText(buffer)).toBe('a b');
  });

  it('defaults missing glyphs to spaces', () => {
    const buffer = makeCellBuffer(3, 2, ['x']);
    expect(exportPlainText(buffer)).toBe('x  \n   ');
  });
});

describe('exportAnsiTrueColor', () => {
  it('emits 24-bit FG and BG SGR codes with an EOL reset per row', () => {
    const cols = 1;
    const rows = 1;
    const glyphs = ['A'];
    const fg = new Uint8ClampedArray([10, 20, 30, 255]);
    const bg = new Uint8ClampedArray([200, 100, 50, 255]);
    const out = exportAnsiTrueColor(makeCellBuffer(cols, rows, glyphs, fg, bg));
    expect(out).toBe('\x1b[48;2;200;100;50m\x1b[38;2;10;20;30mA\x1b[0m');
  });

  it('deduplicates unchanged BG colors via run-length grouping', () => {
    const cols = 3;
    const rows = 1;
    const glyphs = ['a', 'b', 'c'];
    const fg = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    const bg = new Uint8ClampedArray(4 * 3).fill(0);
    const out = exportAnsiTrueColor(makeCellBuffer(cols, rows, glyphs, fg, bg));
    expect(out).toBe('\x1b[48;2;0;0;0m\x1b[38;2;255;0;0mabc\x1b[0m');
  });

  it('re-emits codes only when colors change between cells', () => {
    const cols = 2;
    const rows = 1;
    const glyphs = ['x', 'y'];
    const fg = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
    const bg = new Uint8ClampedArray(4 * 2).fill(7);
    const out = exportAnsiTrueColor(makeCellBuffer(cols, rows, glyphs, fg, bg));
    expect(out).toBe('\x1b[48;2;7;7;7m\x1b[38;2;1;2;3mx\x1b[38;2;4;5;6my\x1b[0m');
  });

  it('skips FG emission for space glyphs but always resets at EOL', () => {
    const cols = 2;
    const rows = 1;
    const glyphs = [' ', ' '];
    const fg = new Uint8ClampedArray([9, 9, 9, 255, 9, 9, 9, 255]);
    const bg = new Uint8ClampedArray([1, 1, 1, 255, 2, 2, 2, 255]);
    const out = exportAnsiTrueColor(makeCellBuffer(cols, rows, glyphs, fg, bg));
    expect(out).toBe('\x1b[48;2;1;1;1m \x1b[48;2;2;2;2m \x1b[0m');
  });

  it('resets at every row end and restarts color state per row', () => {
    const cols = 2;
    const rows = 2;
    const glyphs = ['p', 'q', 'r', 's'];
    const fg = new Uint8ClampedArray([1, 1, 1, 255, 1, 1, 1, 255, 1, 1, 1, 255, 1, 1, 1, 255]);
    const bg = new Uint8ClampedArray([5, 5, 5, 255, 5, 5, 5, 255, 5, 5, 5, 255, 5, 5, 5, 255]);
    const out = exportAnsiTrueColor(makeCellBuffer(cols, rows, glyphs, fg, bg));
    const lines = out.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('\x1b[48;2;5;5;5m\x1b[38;2;1;1;1mpq\x1b[0m');
    expect(lines[1]).toBe('\x1b[48;2;5;5;5m\x1b[38;2;1;1;1mrs\x1b[0m');
  });

  it('applies fallback colors when RGBA arrays are too short for the grid', () => {
    const out = exportAnsiTrueColor(makeCellBuffer(1, 1, ['Z'], new Uint8ClampedArray(), new Uint8ClampedArray()));
    expect(out).toBe('\x1b[48;2;10;12;14m\x1b[38;2;240;245;240mZ\x1b[0m');
  });
});
