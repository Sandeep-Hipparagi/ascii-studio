/**
 * Browser Worker-backed Auto-Tune analyzer.
 * Downscales any source image/video/canvas to <= 256px on the long edge, runs
 * luminance & artifact diagnostics inside a Web Worker (`autoTune.worker.ts`),
 * and returns `AutoTuneResult` plus recommended style parameters.
 */

import type { MediaInput } from '../core/types';
import {
  buildAutoRecommendedParams,
  computeAutoTuneFromRgba,
  smoothAutoTuneEstimate,
  type AutoRecommendedStyleParams,
  type AutoTuneReport,
} from './preprocessPipeline';

export {
  buildAutoRecommendedParams,
  computeAutoTuneFromRgba,
  smoothAutoTuneEstimate,
  type AutoRecommendedStyleParams,
  type AutoTuneReport,
};

// --- Lazy Singleton Worker Host ---

interface PendingWorkerJob {
  readonly resolve: (report: AutoTuneReport) => void;
  readonly reject: (err: Error) => void;
}

let sharedWorker: Worker | null = null;
let workerJobSeq = 0;
const pendingJobs = new Map<number, PendingWorkerJob>();

function getAutoTuneWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (sharedWorker) return sharedWorker;

  try {
    const worker = new Worker(
      new URL('./workers/autoTune.worker.ts', import.meta.url),
      { type: 'module', name: 'ascii-auto-tune' }
    );
    worker.onmessage = (ev: MessageEvent<{ id: number; report?: AutoTuneReport; error?: string }>) => {
      const { id, report, error } = ev.data ?? {};
      const job = pendingJobs.get(id);
      if (!job) return;
      pendingJobs.delete(id);
      if (report) {
        job.resolve(report);
      } else {
        job.reject(new Error(error ?? 'Auto-tune worker failed.'));
      }
    };
    worker.onerror = () => {
      for (const [, job] of pendingJobs) {
        job.reject(new Error('Auto-tune worker error.'));
      }
      pendingJobs.clear();
      sharedWorker = null;
    };
    sharedWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

function resolveInputDims(input: MediaInput | ImageData): { width: number; height: number } {
  if (typeof ImageData !== 'undefined' && input instanceof ImageData) {
    return { width: input.width, height: input.height };
  }
  if (typeof HTMLVideoElement !== 'undefined' && input instanceof HTMLVideoElement) {
    return { width: input.videoWidth, height: input.videoHeight };
  }
  if (typeof HTMLImageElement !== 'undefined' && input instanceof HTMLImageElement) {
    return {
      width: input.naturalWidth || input.width,
      height: input.naturalHeight || input.height,
    };
  }
  if (typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) {
    return { width: input.width, height: input.height };
  }
  if (typeof HTMLCanvasElement !== 'undefined' && input instanceof HTMLCanvasElement) {
    return { width: input.width, height: input.height };
  }
  if (typeof OffscreenCanvas !== 'undefined' && input instanceof OffscreenCanvas) {
    return { width: input.width, height: input.height };
  }
  return { width: 0, height: 0 };
}

function extractDownscaledRgba256(
  input: MediaInput | ImageData
): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  if (typeof ImageData !== 'undefined' && input instanceof ImageData) {
    return { rgba: new Uint8ClampedArray(input.data), width: input.width, height: input.height };
  }
  if (typeof MediaStream !== 'undefined' && input instanceof MediaStream) {
    return null;
  }

  const { width: srcW, height: srcH } = resolveInputDims(input);
  if (srcW <= 0 || srcH <= 0) return null;

  const scale = Math.max(srcW, srcH) > 256 ? 256 / Math.max(srcW, srcH) : 1;
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(input as CanvasImageSource, 0, 0, w, h);
    return { rgba: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
  }

  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(input as CanvasImageSource, 0, 0, w, h);
  return { rgba: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
}

/**
 * Downscales `image` to max 256px and computes `AutoTuneResult` + recommended
 * style params inside a dedicated Web Worker (main-thread fallback when
 * `Worker` is unavailable).
 */
export async function autoTune(image: MediaInput | ImageData): Promise<AutoTuneReport> {
  const downscaled = extractDownscaledRgba256(image);
  if (!downscaled) {
    throw new Error('Unable to extract pixels for autoTune.');
  }

  const worker = getAutoTuneWorker();
  if (!worker) {
    return computeAutoTuneFromRgba(downscaled.rgba, downscaled.width, downscaled.height);
  }

  const transferCopy = new Uint8ClampedArray(downscaled.rgba);
  const id = ++workerJobSeq;

  return new Promise<AutoTuneReport>((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject });
    try {
      worker.postMessage(
        {
          id,
          width: downscaled.width,
          height: downscaled.height,
          rgbaBuffer: transferCopy.buffer,
        },
        [transferCopy.buffer]
      );
    } catch {
      pendingJobs.delete(id);
      resolve(computeAutoTuneFromRgba(downscaled.rgba, downscaled.width, downscaled.height));
    }
  });
}
