import type { UniformValue } from '../../registry/types';
import type {
  ReactionDiffusionWorkerInMessage,
  ReactionDiffusionWorkerOutMessage,
} from './workers/reactionDiffusion.worker';

/**
 * Asynchronous zero-copy Transferable bridge around `reactionDiffusion.worker.ts`.
 * Split into its own module so initial studio/page chunks only load Worker code
 * when the `reaction-diffusion` style is activated.
 */
export class ReactionDiffusionWorkerBridge {
  private worker: Worker | null = null;
  private latestFrame: Float32Array | null = null;
  private latestCols = 0;
  private latestRows = 0;
  private recycledBuffer: ArrayBuffer | null = null;
  private pendingStep = false;

  public constructor(cols: number, rows: number, seed = 1337) {
    if (typeof Worker !== 'undefined') {
      this.worker = new Worker(
        new URL('./workers/reactionDiffusion.worker.ts', import.meta.url),
        { type: 'module' }
      );
      this.worker.onmessage = (
        event: MessageEvent<ReactionDiffusionWorkerOutMessage>
      ): void => {
        this.pendingStep = false;
        const msg = event.data;
        if (msg.type === 'frame') {
          if (this.latestFrame && this.latestFrame.buffer !== msg.buffer) {
            this.recycledBuffer = this.latestFrame.buffer as ArrayBuffer;
          }
          this.latestCols = msg.cols;
          this.latestRows = msg.rows;
          this.latestFrame = new Float32Array(msg.buffer, 0, msg.cols * msg.rows * 4);
        }
      };
      this.post({ type: 'init', cols, rows, seed });
    }
  }

  public resize(cols: number, rows: number): void {
    this.post({ type: 'resize', cols, rows });
  }

  public reset(seed: number): void {
    this.post({ type: 'reset', seed });
  }

  public injectDrop(gridX: number, gridY: number, radius = 3): void {
    this.post({ type: 'drop', gridX, gridY, radius });
  }

  public requestStep(dt: number, params: Readonly<Record<string, UniformValue>>): void {
    if (!this.worker || this.pendingStep) return;
    this.pendingStep = true;
    const recycled = this.recycledBuffer ?? undefined;
    this.recycledBuffer = null;

    const msg: ReactionDiffusionWorkerInMessage = {
      type: 'step',
      dt,
      params,
      recycledBuffer: recycled,
    };
    if (recycled) {
      this.worker.postMessage(msg, [recycled]);
    } else {
      this.worker.postMessage(msg);
    }
  }

  public getLatestField(): Float32Array | null {
    return this.latestFrame;
  }

  public getLatestFrameMeta(): {
    readonly field: Float32Array;
    readonly cols: number;
    readonly rows: number;
  } | null {
    if (!this.latestFrame || this.latestCols <= 0 || this.latestRows <= 0) return null;
    return {
      field: this.latestFrame,
      cols: this.latestCols,
      rows: this.latestRows,
    };
  }

  public dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.latestFrame = null;
    this.latestCols = 0;
    this.latestRows = 0;
    this.recycledBuffer = null;
  }

  private post(message: ReactionDiffusionWorkerInMessage): void {
    this.worker?.postMessage(message);
  }
}
