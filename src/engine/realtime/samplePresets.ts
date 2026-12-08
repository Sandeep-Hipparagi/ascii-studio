/**
 * Curated & Procedural Studio Sample Catalog and Media Loaders.
 * Shared across `useAsciiEngine` and `/styles` thumbnail previews so cards
 * and workspace render identical clean-room and curated reference artwork.
 */

import samplesManifest from '../../../public/samples/manifest.json';
import type { AutoRecommendedStyleParams } from './autoTune';
import type { AutoTuneResult } from './preprocessPipeline';

export type SamplePresetId = 'calibration' | 'rings' | 'prism';
export type CuratedSampleCategory = 'image' | 'video' | 'procedural';

export interface CuratedSampleAsset {
  readonly id: string;
  readonly label: string;
  readonly category: CuratedSampleCategory;
  readonly src: string;
  readonly description: string;
  readonly durationLabel?: string;
  readonly defaultStyleId?: string;
  readonly defaultStyleParams?: Readonly<Record<string, number | string | boolean>>;
  readonly autoTune?: AutoTuneResult;
  readonly recommendedParams?: AutoRecommendedStyleParams;
}

interface ManifestSampleRecord {
  readonly id: string;
  readonly file: string;
  readonly src: string;
  readonly label: string;
  readonly description: string;
  readonly width: number;
  readonly height: number;
  readonly autoTune: AutoTuneResult;
  readonly recommendedParams: AutoRecommendedStyleParams;
  readonly overrides?: Partial<AutoRecommendedStyleParams> & {
    readonly autoTune?: Partial<AutoTuneResult>;
  };
}

const MANIFEST_SAMPLES = (samplesManifest as { samples?: Record<string, ManifestSampleRecord> })
  .samples ?? {};

function buildManifestImageAssets(): readonly CuratedSampleAsset[] {
  const orderedIds = [
    'odissi-trio',
    'classical-gaze',
    'bharatanatyam-offering',
    'natya-portrait',
    'hasta-mudra-silver',
    'hasta-mudra-sketch',
    'cosmic-bloom',
    'golden-lotus',
    'luminous-butterfly',
    'prism-flower',
  ];
  const extras = Object.keys(MANIFEST_SAMPLES).filter((id) => !orderedIds.includes(id)).sort();
  return [...orderedIds, ...extras]
    .map((id) => MANIFEST_SAMPLES[id])
    .filter((entry): entry is ManifestSampleRecord => Boolean(entry))
    .map((entry) => {
      const ov = entry.overrides ?? {};
      const mergedTune: AutoTuneResult = {
        ...entry.autoTune,
        ...(ov.autoTune ?? {}),
      };
      const mergedParams: AutoRecommendedStyleParams = {
        ...entry.recommendedParams,
        ...(ov.ramp !== undefined ? { ramp: ov.ramp } : {}),
        ...(ov.contrast !== undefined ? { contrast: ov.contrast } : {}),
        ...(ov.gamma !== undefined ? { gamma: ov.gamma } : {}),
        ...(ov.edgeBoost !== undefined ? { edgeBoost: ov.edgeBoost } : {}),
        ...(ov.invert !== undefined ? { invert: ov.invert } : {}),
        ...(ov.bgKey !== undefined ? { bgKey: ov.bgKey } : {}),
      };
      return {
        id: entry.id,
        label: entry.label,
        category: 'image' as const,
        src: entry.src,
        description: entry.description,
        autoTune: mergedTune,
        recommendedParams: mergedParams,
      };
    });
}

export const DOT_MATRIX_HORSE_PRESET = {
  cellSize: 3,
  bands: 4,
  ramp: 'dot-matrix',
  bgKey: 0.18,
  contrast: 1.35,
  gamma: 0.9,
  hysteresis: 0.03,
  smoothing: 0.35,
  reveal: 'none',
  breathing: false,
  pointerFx: false,
  ditherEdge: true,
  ditherSize: '4',
  gutterPx: 1,
  tone: 'mono',
} as const;

export const CURATED_SAMPLE_ASSETS: readonly CuratedSampleAsset[] = [
  // Curated Sample Images (Tuned via public/samples/manifest.json)
  ...buildManifestImageAssets(),

  // Poster-Glyph 4:5 Motion Loops (Procedural Chiaroscuro Originals)
  {
    id: 'eye',
    label: 'Eye (Motion Loop)',
    category: 'video',
    src: '/motion/eye.mp4',
    description: '10.6s 4:5 monochrome grayscale eye blink loop tuned for Poster Glyph.',
    durationLabel: '10.6s',
  },
  {
    id: 'eye-alt',
    label: 'Eye Alt 3×3 (Loop)',
    category: 'video',
    src: '/motion/eye-alt.mp4',
    description: '8.6s 3×3 tiled eye motion matrix with phase-staggered blinks and dividers.',
    durationLabel: '8.6s',
  },
  {
    id: 'flower-bloom',
    label: 'Flower Bloom (Loop)',
    category: 'video',
    src: '/motion/flower-bloom.mp4',
    description: '7.2s procedural chiaroscuro lotus bloom loop on pure black.',
    durationLabel: '7.2s',
  },
  {
    id: 'horse-gallop',
    label: 'Horse Gallop (Dot Matrix Loop)',
    category: 'video',
    src: '/motion/horse-gallop.mp4',
    description: '9.7s 720×400 monochrome 4-state dot-matrix galloping horse loop.',
    durationLabel: '9.7s',
    defaultStyleId: 'poster-glyph',
    defaultStyleParams: DOT_MATRIX_HORSE_PRESET,
  },

  // Golden Mandala Motion Loops (15s)
  {
    id: 'golden-mandala-bloom',
    label: 'Golden Mandala Bloom',
    category: 'video',
    src: '/samples/golden-mandala-bloom.mp4',
    description: '15s radial golden sacred-geometry mandala expansion loop.',
    durationLabel: '15s',
  },
  {
    id: 'golden-kaleidoscope-loom',
    label: 'Golden Kaleidoscope Loom',
    category: 'video',
    src: '/samples/golden-kaleidoscope-loom.mp4',
    description: '15s symmetrical golden filigree kaleidoscope motion loop.',
    durationLabel: '15s',
  },

  // Procedural Generators
  {
    id: 'calibration',
    label: 'Calibration Grid',
    category: 'procedural',
    src: 'procedural://calibration',
    description: 'Procedural nebula sphere and elliptical ring tonal calibration card.',
  },
  {
    id: 'rings',
    label: 'Concentric Rings',
    category: 'procedural',
    src: 'procedural://rings',
    description: 'Procedural concentric chromatic rings for Sobel edge testing.',
  },
  {
    id: 'prism',
    label: 'Chromatic Prism',
    category: 'procedural',
    src: 'procedural://prism',
    description: 'Procedural triangular prism gradient for dithering and ramp calibration.',
  },
] as const;

export const REALTIME_STYLE_SAMPLE_PATHS: Readonly<Record<string, string>> = {
  'classic-density': '/samples/natya-portrait.jpg',
  'sobel-edge': '/samples/hasta-mudra-silver.jpg',
  'bayer-dither': '/samples/odissi-trio.jpg',
  'braille-highres': '/samples/classical-gaze.jpg',
  'poster-glyph': '/samples/classical-gaze.jpg',
};

export const REALTIME_STYLE_SAMPLE_IDS: Readonly<Record<string, string>> = {
  'classic-density': 'natya-portrait',
  'sobel-edge': 'hasta-mudra-silver',
  'bayer-dither': 'odissi-trio',
  'braille-highres': 'classical-gaze',
  'poster-glyph': 'classical-gaze',
};

export function getCuratedSampleById(id: string): CuratedSampleAsset | undefined {
  return CURATED_SAMPLE_ASSETS.find((asset) => asset.id === id);
}

const sampleImageCache = new Map<string, Promise<HTMLImageElement | null>>();

/**
 * Asynchronously loads and caches an image URL with `crossOrigin = 'anonymous'`
 * and `img.decode()` so `getImageData()` never taints the canvas.
 */
export function loadSampleImageByUrl(url: string): Promise<HTMLImageElement | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!url) return Promise.resolve(null);

  const cached = sampleImageCache.get(url);
  if (cached) return cached;

  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        void img.decode().catch(() => {}).finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      sampleImageCache.delete(url);
      resolve(null);
    };
    img.src = url;
  });

  sampleImageCache.set(url, promise);
  return promise;
}

/**
 * Loads the curated reference JPG mapped to a Real-Time style ID.
 */
export function loadStyleSampleImage(styleId: string): Promise<HTMLImageElement | null> {
  const src = REALTIME_STYLE_SAMPLE_PATHS[styleId];
  if (!src) return Promise.resolve(null);
  return loadSampleImageByUrl(src);
}

/**
 * Creates and preloads a muted looping `<video>` element for curated MP4 motion
 * sample URLs without leaking object URLs.
 */
export function loadSampleVideoByUrl(url: string): Promise<HTMLVideoElement> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Video playback requires a browser environment.'));
  }

  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  return new Promise<HTMLVideoElement>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      video.onloadeddata = null;
      video.onerror = null;
    };
    video.onloadeddata = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void video.play().catch(() => {});
      resolve(video);
    };
    video.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      video.removeAttribute('src');
      video.load();
      reject(new Error(`Failed to decode sample video: ${url}`));
    };
  });
}

export function createProceduralSampleCanvas(
  presetId: SamplePresetId,
  width = 640,
  height = 480
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const scaleX = width / 640;
  const scaleY = height / 480;
  ctx.save();
  ctx.scale(scaleX, scaleY);

  const w = 640;
  const h = 480;

  ctx.fillStyle = '#07090d';
  ctx.fillRect(0, 0, w, h);

  if (presetId === 'rings') {
    for (let r = 240; r >= 24; r -= 22) {
      const t = 1 - r / 240;
      const hue = Math.round(180 + t * 140);
      ctx.strokeStyle = `hsl(${hue}, 85%, ${35 + t * 40}%)`;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    const rad = ctx.createRadialGradient(w * 0.42, h * 0.38, 8, w * 0.5, h * 0.5, 130);
    rad.addColorStop(0, '#ffffff');
    rad.addColorStop(0.5, '#38bdf8');
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, 130, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return canvas;
  }

  if (presetId === 'prism') {
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0f172a');
    bg.addColorStop(0.5, '#1e1b4b');
    bg.addColorStop(1, '#09090b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.14);
    ctx.lineTo(w * 0.78, h * 0.78);
    ctx.lineTo(w * 0.22, h * 0.78);
    ctx.closePath();
    ctx.stroke();

    const grad = ctx.createLinearGradient(w * 0.5, h * 0.14, w * 0.5, h * 0.78);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.35, '#22d3ee');
    grad.addColorStop(0.7, '#a855f7');
    grad.addColorStop(1, '#f43f5e');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
    return canvas;
  }

  // Default: Rich borderless Nebula Sculpture studio showcase (zero outer frame)
  const bg = ctx.createRadialGradient(w * 0.52, h * 0.48, 24, w * 0.5, h * 0.5, w * 0.68);
  bg.addColorStop(0, '#0f172a');
  bg.addColorStop(0.55, '#070b18');
  bg.addColorStop(1, '#020308');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const plumeCyan = ctx.createRadialGradient(w * 0.28, h * 0.34, 10, w * 0.3, h * 0.36, 250);
  plumeCyan.addColorStop(0, 'rgba(56, 189, 248, 0.72)');
  plumeCyan.addColorStop(0.45, 'rgba(37, 99, 235, 0.34)');
  plumeCyan.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = plumeCyan;
  ctx.fillRect(0, 0, w, h);

  const plumeMagenta = ctx.createRadialGradient(w * 0.72, h * 0.64, 12, w * 0.7, h * 0.62, 240);
  plumeMagenta.addColorStop(0, 'rgba(244, 63, 94, 0.65)');
  plumeMagenta.addColorStop(0.45, 'rgba(168, 85, 247, 0.3)');
  plumeMagenta.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = plumeMagenta;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate(-0.34);
  const ringGrad = ctx.createLinearGradient(-230, 0, 230, 0);
  ringGrad.addColorStop(0, 'rgba(56, 189, 248, 0.15)');
  ringGrad.addColorStop(0.35, 'rgba(125, 211, 252, 0.92)');
  ringGrad.addColorStop(0.65, 'rgba(251, 191, 36, 0.88)');
  ringGrad.addColorStop(1, 'rgba(244, 63, 94, 0.18)');
  ctx.strokeStyle = ringGrad;
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.ellipse(0, 0, 225, 58, 0, Math.PI, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  const sphere = ctx.createRadialGradient(w * 0.42, h * 0.39, 10, w * 0.5, h * 0.5, 146);
  sphere.addColorStop(0, '#ffffff');
  sphere.addColorStop(0.24, '#bae6fd');
  sphere.addColorStop(0.55, '#3b82f6');
  sphere.addColorStop(0.84, '#4c1d95');
  sphere.addColorStop(1, '#090d1a');
  ctx.fillStyle = sphere;
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, 144, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(251, 146, 60, 0.85)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, 142, 0.12, 1.35);
  ctx.stroke();

  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate(-0.34);
  ctx.strokeStyle = ringGrad;
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.ellipse(0, 0, 225, 58, 0, 0, Math.PI);
  ctx.stroke();
  ctx.restore();

  ctx.restore();
  return canvas;
}
