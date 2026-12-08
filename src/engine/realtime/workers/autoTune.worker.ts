/// <reference lib="webworker" />

import { computeAutoTuneFromRgba } from '../preprocessPipeline';

interface AutoTuneWorkerRequest {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly rgbaBuffer: ArrayBuffer;
}

self.onmessage = (event: MessageEvent<AutoTuneWorkerRequest>) => {
  const { id, width, height, rgbaBuffer } = event.data;
  try {
    const rgba = new Uint8ClampedArray(rgbaBuffer);
    const report = computeAutoTuneFromRgba(rgba, width, height);
    self.postMessage({ id, report });
  } catch (err) {
    self.postMessage({
      id,
      error: err instanceof Error ? err.message : 'Auto-tune worker failed.',
    });
  }
};
