/**
 * Zero-dependency registry metadata for client entry shells (HeaderBar / Hero)
 * so routes can inspect style counts and keyboard shortcuts without importing
 * shader programs or CPU kernel modules upfront.
 */

export const REGISTERED_STYLE_IDS: readonly string[] = [
  'classic-density',
  'sobel-edge',
  'bayer-dither',
  'braille-highres',
  'poster-glyph',
  'simplex-flow-field',
  'harmonic-interference',
  'domain-warped-plasma',
  'reaction-diffusion',
  'audio-spectral',
] as const;

export const REGISTERED_STYLE_COUNT = REGISTERED_STYLE_IDS.length;

/**
 * Maps numeric quick-switch keys ('1'..'9' -> 0..8, '0' -> 9) to registered style IDs.
 */
export function resolveQuickStyleId(
  key: string,
  styleIds: readonly string[] = REGISTERED_STYLE_IDS
): string | undefined {
  if (key >= '1' && key <= '9') {
    return styleIds[Number(key) - 1];
  }
  if (key === '0') {
    return styleIds[9];
  }
  return undefined;
}

/**
 * Derives the studio keyboard legend string dynamically from the number of registered styles.
 */
export function formatStyleShortcutHint(totalStyles: number): string {
  if (totalStyles >= 10) return '1–9, 0';
  if (totalStyles <= 1) return '1';
  return `1–${totalStyles}`;
}
