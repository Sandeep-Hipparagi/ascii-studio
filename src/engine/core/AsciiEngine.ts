/**
 * Unified Orchestrator for ASCII Studio.
 * Coordinates GlyphAtlas, WebGLInstancedRenderer, MediaPipeline, and
 * GenerativeStylePlugin sources while decoupling the 60 FPS rAF loop from
 * React via a `useSyncExternalStore`-compatible external store.
 */

import type {
  GenerativeStylePlugin,
  RealtimeStyleOutput,
  RealtimeStylePlugin,
  StylePlugin,
  UniformValue,
  WorkerGridSimulation,
} from '../../registry/types';
import type { ReactionDiffusionWorkerBridge } from '../generative/ReactionDiffusionWorkerBridge';
import { GLSL_PRELUDE } from '../glsl/prelude.glsl';
import { MediaPipeline, DEFAULT_MEDIA_GRADING, quantizeAngleToGlyph } from '../realtime/MediaPipeline';
import type { AutoRecommendedStyleParams } from '../realtime/autoTune';
import type { AutoTuneResult } from '../realtime/preprocessPipeline';
import { isLowPowerDevice } from './runtimeProfile';
import { computeContainRect, computeMediaGridDims } from './gridSizing';
import {
  RAMP_CANDIDATE_POOLS,
  RAMP_TARGET_COUNTS,
  calibrateRampByCoverage,
  fallbackMeasureGlyphCoverage,
} from './rampCalibration';
import { GlyphAtlas } from './GlyphAtlas';
import { WebGLInstancedRenderer } from './WebGLInstancedRenderer';
import {
  CELL_FLAG_EDGE_EMPHASIS,
  CELL_FLAG_INVERT_GLYPH,
  CELL_FLAG_SHAPE_CROSS,
  CELL_FLAG_SHAPE_GUTTER_SQUARE,
  CELL_FLAG_SHAPE_HOLLOW_SQUARE,
  CELL_FLAG_SHAPE_ROUND_DOT,
  CELL_FLAG_SHAPE_SOLID_BLOCK,
  type AsciiEngineSnapshot,
  type AtlasFilterMode,
  type CellBuffer,
  type CellFieldOutput,
  type EngineSourceKind,
  type ExportRenderOptions,
  type GlyphAtlasMetrics,
  type MediaGradingParams,
  type MediaInput,
  type PaletteConfig,
  type PostFxUniforms,
} from './types';

export interface AsciiEngineOptions {
  readonly fontFamily?: string;
  readonly fontSizeCssPx?: number;
  readonly dpr?: number;
  readonly defaultRamp?: string;
  readonly maxAtlasSize?: number;
  readonly lowPowerMode?: boolean;
  readonly targetFps?: number;
  readonly fitToMediaAspect?: boolean;
}

const DEFAULT_DETAILED_RAMP = calibrateRampByCoverage(
  RAMP_CANDIDATE_POOLS.detailed,
  fallbackMeasureGlyphCoverage,
  { targetCount: RAMP_TARGET_COUNTS.detailed }
).ramp;

const DEFAULT_CLASSIC_RAMP = calibrateRampByCoverage(
  RAMP_CANDIDATE_POOLS.classic,
  fallbackMeasureGlyphCoverage,
  { targetCount: RAMP_TARGET_COUNTS.classic }
).ramp;

const DEFAULT_RAMP = DEFAULT_DETAILED_RAMP;

const BUILTIN_RAMPS: Readonly<Record<string, string>> = {
  classic: DEFAULT_CLASSIC_RAMP,
  standard: DEFAULT_CLASSIC_RAMP,
  detailed: DEFAULT_DETAILED_RAMP,
  dense: DEFAULT_DETAILED_RAMP,
  minimal: ' .:+*#@',
  blocks: ' ░▒▓█',
  'box-drawing': ' ·─│┌┐└┘├┤┬┴┼╬',
  directional: ' .-|/\\+*',
  binary: ' 01',
};

function resolveRampChars(rampOrId: string): string {
  return BUILTIN_RAMPS[rampOrId] ?? (rampOrId.length > 0 ? rampOrId : DEFAULT_RAMP);
}

const DIRECTIONAL_MIN_LUMINANCE = 0.14;

const GENERATIVE_VERT_GLSL = `#version 300 es
layout(location = 0) in vec2 a_corner;
out vec2 v_uv;
void main() {
  v_uv = a_corner;
  gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

interface GlslPluginRunner {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ubo: WebGLBuffer;
  fboA: WebGLFramebuffer;
  texA: WebGLTexture;
  texColorA: WebGLTexture;
  fboB: WebGLFramebuffer;
  texB: WebGLTexture;
  texColorB: WebGLTexture;
  pingIndex: 0 | 1;
  hasRenderedPass: boolean;
  cols: number;
  rows: number;
  readbackBuf: Uint8Array;
  colorReadbackBuf: Uint8Array;
  colorOutBuf: Uint8ClampedArray;
  uboData: ArrayBuffer;
  uboF32: Float32Array;
  uboU32: Uint32Array;
}

export class AsciiEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly atlas: GlyphAtlas;
  private readonly renderer: WebGLInstancedRenderer;
  private readonly media: MediaPipeline;

  private containerCssW = 640;
  private containerCssH = 360;
  private viewportCssW = 640;
  private viewportCssH = 360;
  private readonly fitToMediaAspect: boolean;
  private dpr: number;

  private sourceKind: EngineSourceKind = 'media';
  private activeRealtimePlugin: RealtimeStylePlugin | null = null;
  private activePlugin: GenerativeStylePlugin | null = null;
  private workerSim: WorkerGridSimulation | null = null;
  private rdWorkerBridge: ReactionDiffusionWorkerBridge | null = null;
  private workerFieldBuf = new Float32Array(0);
  private gradedWorkerFieldBuf = new Float32Array(0);
  private gradedRgbaScratch = new Uint8ClampedArray(0);
  private glslRunner: GlslPluginRunner | null = null;
  private lastCellOutput: (CellFieldOutput & Partial<RealtimeStyleOutput>) | null = null;

  private realtimeParams: Record<string, UniformValue> = {};
  private generativeParams: Record<string, UniformValue> = {};
  private readonly pluginStateMap = new Map<string, unknown>();
  private cachedRealtimeSample: {
    cols: number;
    rows: number;
    sampleW: number;
    sampleH: number;
    rgba: Uint8ClampedArray;
  } | null = null;
  private prevNonSquareFontSize = 12;
  private realtimeElapsedSec = 0;
  private revealElapsedSec = 0;
  private reducedMotion = false;
  private pointerHover = false;
  private simSeed = 1337;
  private simAccumulatorSec = 0;
  private elapsedGenSec = 0;
  private frameCounter = 0;
  private audioBands: readonly [number, number, number, number] = [0, 0, 0, 0];
  private pointerState: readonly [number, number, number, number] = [0.5, 0.5, 0, 0];

  private rampChars: string[];
  private rampString: string;
  private sortedDenseRamp: string | null = null;
  private activeRampIsDensePreset = false;
  private filterMode: AtlasFilterMode = 'linear';
  private grading: MediaGradingParams = { ...DEFAULT_MEDIA_GRADING };
  private palette: PaletteConfig = {
    colorMode: 'source',
    fgRgba: [240, 245, 240, 255],
    bgRgba: [0, 0, 0, 255],
  };
  private postFx: PostFxUniforms = {
    crtScanlineIntensity: 0,
    crtScanlineDensity: 1.5,
    bloomIntensity: 0,
    bloomThreshold: 0.55,
    backdropOpacity: 0,
  };
  private autoMode = true;
  private autoStatus: 'auto' | 'custom' = 'auto';
  private autoTune: AutoTuneResult | null = null;
  private autoParams: AutoRecommendedStyleParams | null = null;
  private baseAutoTune: AutoTuneResult | null = null;
  private baseAutoParams: AutoRecommendedStyleParams | null = null;
  private applyingAutoTune = false;
  private rerunAutoHandler: (() => void) | null = null;

  // Scheduling & Loop Decoupling
  private isPlaying = true;
  private dirty = true;
  private exportHold = false;
  private disposed = false;
  private loopGeneration = 0;
  private continuousRafId: number | null = null;
  private dirtyRafId: number | null = null;
  private lastTickMs = 0;
  private lastRenderMs = 0;
  private targetFps: number;
  private slowFrameStreak = 0;
  private fpsWindowStartMs = 0;
  private fpsFrameCount = 0;
  private currentFps = 0;
  private lastCols = 0;
  private lastRows = 0;
  private mediaRevision = 0;
  private activeSampleId: string | null = null;
  private pausedVideoOnModeSwitch = false;

  // External Store Subscription (React useSyncExternalStore)
  private readonly listeners = new Set<() => void>();
  private uiNotifyRafId: number | null = null;
  private snapshot: AsciiEngineSnapshot;

  public constructor(canvas: HTMLCanvasElement, options: AsciiEngineOptions = {}) {
    this.canvas = canvas;
    this.fitToMediaAspect = Boolean(options.fitToMediaAspect);
    this.dpr = Math.max(
      1,
      options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
    );
    const lowPower = options.lowPowerMode ?? isLowPowerDevice();
    this.targetFps = options.targetFps ?? (lowPower ? 30 : 0);

    this.rampString = resolveRampChars(options.defaultRamp ?? DEFAULT_RAMP);
    this.rampChars = Array.from(this.rampString);

    this.atlas = new GlyphAtlas({
      fontFamily: options.fontFamily,
      fontSizeCssPx: options.fontSizeCssPx ?? 12,
      dpr: this.dpr,
      maxAtlasSize: options.maxAtlasSize,
      filterMode: this.filterMode,
    });
    this.atlas.ensureGlyphs(this.rampString + '-|/\\');
    const initialRampInput = options.defaultRamp ?? DEFAULT_RAMP;
    if (initialRampInput === 'dense' || initialRampInput === resolveRampChars('dense')) {
      this.activeRampIsDensePreset = true;
      const sorted = this.getOrComputeSortedDenseRamp();
      this.rampString = sorted;
      this.rampChars = Array.from(sorted);
      this.atlas.ensureGlyphs(sorted);
    }

    this.renderer = new WebGLInstancedRenderer(canvas, {
      onContextLost: () => {
        this.disposeGlslRunner();
        this.scheduleUiNotify();
      },
      onContextRestored: () => {
        if (this.activePlugin?.executionMode === 'glsl-fragment') {
          this.rebuildGlslRunner(this.activePlugin);
        }
        this.markDirty();
        this.scheduleUiNotify();
      },
    });

    this.media = new MediaPipeline();
    this.snapshot = this.buildSnapshot();
    this.resize(canvas.clientWidth || 640, canvas.clientHeight || 360, this.dpr);
  }

  // --- React 18/19 `useSyncExternalStore` API ---

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): AsciiEngineSnapshot => this.snapshot;

  // --- Configuration & Input Control ---

  public resize(cssWidth: number, cssHeight: number, dpr: number = this.dpr): void {
    const nextW = Math.max(1, Math.round(cssWidth));
    const nextH = Math.max(1, Math.round(cssHeight));
    const nextDpr = Math.max(1, dpr);

    const dprChanged = nextDpr !== this.dpr;
    this.containerCssW = nextW;
    this.containerCssH = nextH;
    this.dpr = nextDpr;

    if (dprChanged) {
      this.atlas.updateTypography(this.atlas.getMetrics().fontSizeCssPx, nextDpr);
    }

    this.syncFittedCanvasSize();
    this.media.markDirty();
    this.markDirty();
    this.scheduleUiNotify();
  }

  private syncFittedCanvasSize(): void {
    const mediaDims = this.fitToMediaAspect && this.sourceKind === 'media' ? this.media.getSourceDimensions() : null;
    if (mediaDims) {
      const m = this.atlas.getMetrics();
      const { cols, rows, fitRect } = computeMediaGridDims({
        containerCssW: this.containerCssW,
        containerCssH: this.containerCssH,
        mediaWidth: mediaDims.width,
        mediaHeight: mediaDims.height,
        cellAspect: m.aspectRatio,
        cellWidthCss: m.cellWidthPx / Math.max(1, this.dpr),
        minCellWidthCss: this.containerCssW < 768 ? 4 : 3,
        fitMode: this.grading.fitMode,
      });
      this.viewportCssW = fitRect.width;
      this.viewportCssH = fitRect.height;
      this.renderer.resize(
        Math.max(1, cols * m.cellWidthPx),
        Math.max(1, rows * m.cellHeightPx)
      );
      return;
    }

    this.viewportCssW = this.containerCssW;
    this.viewportCssH = this.containerCssH;
    this.renderer.resize(this.containerCssW * this.dpr, this.containerCssH * this.dpr);
  }

  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  public getAtlasMetrics(): GlyphAtlasMetrics {
    return this.atlas.getMetrics();
  }

  public getMediaVideoElement(): HTMLVideoElement | null {
    return this.media.getVideoElement();
  }

  /**
   * Renders the fitted un-stylized active source media onto an overlay/underlay
   * canvas for Before/After split-wipe comparison.
   */
  public renderCompareSource(targetCanvas: HTMLCanvasElement): boolean {
    if (this.sourceKind !== 'media') return false;
    return this.media.drawRawFittedToCanvas(
      targetCanvas,
      this.viewportCssW,
      this.viewportCssH,
      this.dpr,
      this.grading.fitMode
    );
  }

  /**
   * Restores the currently active plugin's uniform schema parameters and
   * default character ramp to factory defaults.
   */
  public resetActiveStyle(): void {
    if (this.sourceKind === 'media' && this.activeRealtimePlugin) {
      const defaults: Record<string, UniformValue> = {};
      for (const control of this.activeRealtimePlugin.uniformSchema) {
        defaults[control.id] = control.default;
      }
      this.realtimeParams = defaults;
      this.setRamp(this.activeRealtimePlugin.defaultRamp, false);
      if (this.activeRealtimePlugin.squareCells && typeof defaults.cellSize === 'number') {
        this.atlas.updateTypography(defaults.cellSize, this.dpr);
      }
      this.revealElapsedSec = 0;
      this.pluginStateMap.clear();
      this.cachedRealtimeSample = null;
      this.media.markDirty();
      this.markDirty();
      this.syncScheduler();
      this.scheduleUiNotify();
      return;
    }

    if (this.sourceKind === 'generative' && this.activePlugin) {
      const defaults: Record<string, UniformValue> = {};
      for (const control of this.activePlugin.uniformSchema) {
        defaults[control.id] = control.default;
      }
      this.generativeParams = defaults;
      this.setRamp(this.activePlugin.defaultRamp, false);
      this.workerSim?.reset(this.simSeed);
      this.rdWorkerBridge?.reset(this.simSeed);
      this.markDirty();
      this.scheduleUiNotify();
    }
  }

  public setMediaInput(input: MediaInput | null, sampleId: string | null = null): void {
    this.sourceKind = 'media';
    this.activePlugin = null;
    this.disposeGlslRunner();
    this.rdWorkerBridge?.dispose();
    this.rdWorkerBridge = null;
    this.workerSim = null;
    this.cachedRealtimeSample = null;
    this.pluginStateMap.clear();
    this.revealElapsedSec = 0;

    this.media.setInput(input);
    this.activeSampleId = sampleId;
    this.pausedVideoOnModeSwitch = false;
    this.mediaRevision += 1;
    this.syncFittedCanvasSize();
    this.isPlaying = this.media.isContinuousMedia() || this.shouldAnimatePosterEffects();
    this.markDirty();
    this.syncScheduler();
    this.scheduleUiNotify();
  }

  public setStylePlugin(
    plugin: StylePlugin,
    initialParams?: Readonly<Record<string, UniformValue>>
  ): void {
    if (plugin.mode === 'realtime') {
      this.setRealtimeStyle(plugin, initialParams);
    } else {
      this.setGenerativePlugin(plugin, initialParams);
    }
  }

  public setRealtimeStyle(
    plugin: RealtimeStylePlugin,
    initialParams?: Readonly<Record<string, UniformValue>>
  ): void {
    const wasSquare = this.atlas.isSquareCells();
    if (!wasSquare) {
      this.prevNonSquareFontSize = this.atlas.getMetrics().fontSizeCssPx;
    }

    this.sourceKind = 'media';
    this.activePlugin = null;
    this.activeRealtimePlugin = plugin;
    this.disposeGlslRunner();
    this.rdWorkerBridge?.dispose();
    this.rdWorkerBridge = null;
    this.workerSim = null;
    this.pluginStateMap.clear();
    this.cachedRealtimeSample = null;
    this.realtimeElapsedSec = 0;
    this.revealElapsedSec = 0;

    const defaults: Record<string, UniformValue> = {};
    for (const control of plugin.uniformSchema) {
      defaults[control.id] = initialParams?.[control.id] ?? control.default;
    }
    this.realtimeParams = defaults;
    this.setRamp(plugin.defaultRamp, false);

    const wantsSquare = Boolean(plugin.squareCells);
    this.atlas.setSquareCells(wantsSquare);
    if (wantsSquare && typeof defaults.cellSize === 'number') {
      this.atlas.updateTypography(defaults.cellSize, this.dpr);
    } else if (!wantsSquare && wasSquare) {
      this.atlas.updateTypography(this.prevNonSquareFontSize, this.dpr);
    }

    if (plugin.subSampleFactor?.[0] === 2 && plugin.subSampleFactor?.[1] === 4) {
      this.atlas.ensureBrailleRange();
    }

    const video = this.media.getVideoElement();
    if (video && this.pausedVideoOnModeSwitch) {
      this.pausedVideoOnModeSwitch = false;
      void video.play().catch(() => {});
      this.isPlaying = true;
    } else {
      this.isPlaying = this.media.isContinuousMedia() || this.shouldAnimatePosterEffects();
    }
    this.media.markDirty();
    this.syncFittedCanvasSize();
    this.markDirty();
    this.syncScheduler();
    this.scheduleUiNotify();
  }

  public setGenerativePlugin(
    plugin: GenerativeStylePlugin,
    initialParams?: Readonly<Record<string, UniformValue>>
  ): void {
    const activeVideo = this.media.getVideoElement();
    if (activeVideo && !activeVideo.paused && !activeVideo.ended) {
      activeVideo.pause();
      this.pausedVideoOnModeSwitch = true;
    }

    if (this.atlas.isSquareCells()) {
      this.atlas.setSquareCells(false);
      this.atlas.updateTypography(this.prevNonSquareFontSize, this.dpr);
    }

    this.sourceKind = 'generative';
    this.activeRealtimePlugin = null;
    this.activePlugin = plugin;
    this.syncFittedCanvasSize();
    this.pluginStateMap.clear();
    this.cachedRealtimeSample = null;
    this.disposeGlslRunner();
    this.rdWorkerBridge?.dispose();
    this.rdWorkerBridge = null;
    this.workerSim = null;
    this.simAccumulatorSec = 0;
    this.elapsedGenSec = 0;
    this.frameCounter = 0;

    const defaults: Record<string, UniformValue> = {};
    for (const control of plugin.uniformSchema) {
      defaults[control.id] = initialParams?.[control.id] ?? control.default;
    }
    this.generativeParams = defaults;
    this.setRamp(plugin.defaultRamp, false);

    if (plugin.executionMode === 'glsl-fragment') {
      this.rebuildGlslRunner(plugin);
    } else {
      const { cols, rows } = this.computeGridDims();
      this.workerSim = plugin.createSimulation(cols, rows, this.simSeed);
      if (plugin.id === 'reaction-diffusion' && typeof Worker !== 'undefined') {
        void import('../generative/ReactionDiffusionWorkerBridge').then(
          ({ ReactionDiffusionWorkerBridge: WorkerBridge }) => {
            if (this.disposed || this.activePlugin?.id !== 'reaction-diffusion') return;
            const latest = this.computeGridDims();
            this.rdWorkerBridge = new WorkerBridge(latest.cols, latest.rows, this.simSeed);
          }
        );
      }
    }

    this.isPlaying = true;
    this.markDirty();
    this.syncScheduler();
    this.scheduleUiNotify();
  }

  public updateUniform(id: string, value: UniformValue): void {
    if (this.sourceKind === 'media' && this.activeRealtimePlugin) {
      this.realtimeParams = { ...this.realtimeParams, [id]: value };
      if (!this.applyingAutoTune && this.autoTune) {
        this.autoStatus = 'custom';
      }
      if (id === 'cellSize' && typeof value === 'number') {
        this.atlas.updateTypography(value, this.dpr);
        this.cachedRealtimeSample = null;
        this.syncFittedCanvasSize();
      }
      if (id === 'reveal') {
        this.revealElapsedSec = 0;
      }
      this.media.markDirty();
      this.markDirty();
      this.syncScheduler();
      this.scheduleUiNotify();
      return;
    }
    this.setGenerativeParam(id, value);
  }

  public setRerunAutoHandler(handler: (() => void) | null): void {
    this.rerunAutoHandler = handler;
  }

  public applyAutoTuneReport(
    report: {
      readonly tune: AutoTuneResult;
      readonly params: AutoRecommendedStyleParams;
    },
    options: { readonly preserveMode?: boolean; readonly isLiveUpdate?: boolean } = {}
  ): void {
    this.baseAutoTune = report.tune;
    this.baseAutoParams = report.params;
    if (!options.preserveMode) {
      this.autoMode = true;
      this.autoStatus = 'auto';
    }
    if (!this.autoMode) {
      this.scheduleUiNotify();
      return;
    }

    this.autoTune = report.tune;
    this.autoParams = report.params;
    this.applyingAutoTune = true;
    try {
      if (this.activeRealtimePlugin && this.activeRealtimePlugin.id !== 'poster-glyph') {
        const nextParams: Record<string, UniformValue> = { ...this.realtimeParams };
        if ('rampPreset' in nextParams) {
          nextParams.rampPreset = report.params.ramp;
        }
        if ('contrast' in nextParams) {
          nextParams.contrast = report.params.contrast;
        }
        if ('invert' in nextParams && !options.isLiveUpdate) {
          nextParams.invert = report.params.invert;
        }
        this.realtimeParams = nextParams;
        this.setRamp(report.params.ramp, false);
      }
      this.media.markDirty();
      this.markDirty();
      this.scheduleUiNotify();
    } finally {
      this.applyingAutoTune = false;
    }
  }

  public clearAutoTuneReport(): void {
    this.autoTune = null;
    this.autoParams = null;
    this.baseAutoTune = null;
    this.baseAutoParams = null;
    this.media.markDirty();
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setAutoMode(enabled: boolean): void {
    this.autoMode = enabled;
    this.autoStatus = enabled ? 'auto' : 'custom';
    if (enabled && this.baseAutoTune && this.baseAutoParams) {
      this.applyAutoTuneReport({ tune: this.baseAutoTune, params: this.baseAutoParams });
      return;
    }
    this.media.markDirty();
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setAutoTuneOverride(partial: Partial<AutoTuneResult>): void {
    const fallback: AutoTuneResult = this.autoTune ?? {
      denoise: 'none',
      deblock: false,
      levels: { enabled: true, lo: 0, hi: 1 },
      clahe: false,
      gamma: 1,
      sharpen: true,
      sharpenAmount: 0.6,
      equalise: true,
      equaliseStrength: 0.6,
    };
    this.autoTune = {
      ...fallback,
      ...partial,
      levels: partial.levels ? { ...fallback.levels, ...partial.levels } : fallback.levels,
    };
    this.autoMode = true;
    this.autoStatus = 'custom';
    this.media.markDirty();
    this.markDirty();
    this.scheduleUiNotify();
  }

  public rerunAutoTune(): void {
    this.autoMode = true;
    this.autoStatus = 'auto';
    if (this.rerunAutoHandler) {
      this.rerunAutoHandler();
    } else if (this.baseAutoTune && this.baseAutoParams) {
      this.applyAutoTuneReport({ tune: this.baseAutoTune, params: this.baseAutoParams });
    }
  }

  public replayReveal(): void {
    this.revealElapsedSec = 0;
    this.media.markDirty();
    this.markDirty();
    this.syncScheduler();
  }

  public setReducedMotion(enabled: boolean): void {
    if (this.reducedMotion === enabled) return;
    this.reducedMotion = enabled;
    this.media.markDirty();
    this.markDirty();
    this.syncScheduler();
  }

  public setPointerHover(hovering: boolean, normX?: number, normY?: number): void {
    this.pointerHover = hovering;
    if (normX !== undefined && normY !== undefined) {
      this.pointerState = [normX, normY, this.pointerState[2], this.pointerState[3]];
    }
    if (this.activeRealtimePlugin?.id === 'poster-glyph' && !this.reducedMotion) {
      this.markDirty();
    }
  }

  public setGenerativeParam(id: string, value: UniformValue): void {
    this.generativeParams = { ...this.generativeParams, [id]: value };
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setGridResolution(targetCols: number): void {
    const clampedCols = Math.max(16, Math.min(320, Math.round(targetCols)));
    const ratio = this.atlas.getMetrics().aspectRatio;
    const nextFontCssPx = Math.max(
      3,
      Math.min(32, this.viewportCssW / (clampedCols * Math.max(0.35, ratio)))
    );
    this.setFontSize(Math.round(nextFontCssPx * 10) / 10);
  }

  public sortActiveRampByVisualDensity(): string {
    const sorted = this.atlas.sortRampByVisualDensity(this.rampString);
    this.setRamp(sorted, false);
    return sorted;
  }

  public injectPointerDrop(gridX: number, gridY: number, radius = 3): void {
    this.workerSim?.injectDrop?.(gridX, gridY, radius);
    this.rdWorkerBridge?.injectDrop(gridX, gridY, radius);
    this.markDirty();
  }

  /**
   * Captures the active frame's resolved grid glyphs and RGBA8 colors into a
   * portable CellBuffer for plain-text, ANSI, and SVG exporters.
   */
  public captureCellBuffer(): CellBuffer {
    const metrics = this.atlas.getMetrics();
    const { cols: fallbackCols, rows: fallbackRows } = this.computeGridDims();
    const output =
      this.sourceKind === 'generative' &&
      this.activePlugin?.executionMode === 'glsl-fragment'
        ? this.readbackGlslRunnerForExport() ?? this.lastCellOutput
        : this.lastCellOutput;

    if (!output) {
      const count = fallbackCols * fallbackRows;
      return {
        cols: fallbackCols,
        rows: fallbackRows,
        glyphs: new Array<string>(count).fill(' '),
        fgRgba: new Uint8ClampedArray(count * 4),
        bgRgba: new Uint8ClampedArray(count * 4),
      };
    }

    const { cols, rows } = output;
    const count = cols * rows;
    const glyphs = new Array<string>(count).fill(' ');
    const fgRgba = new Uint8ClampedArray(count * 4);
    const bgRgba = new Uint8ClampedArray(count * 4);
    const [bgR, bgG, bgB, bgA] = this.palette.bgRgba;

    for (let i = 0; i < count; i += 1) {
      const resolved = this.resolveCellAppearance(output, i, metrics);
      const b = i * 4;
      bgRgba[b] = bgR;
      bgRgba[b + 1] = bgG;
      bgRgba[b + 2] = bgB;
      bgRgba[b + 3] = bgA;

      if (!resolved) continue;
      glyphs[i] = resolved.ch;
      if ((resolved.flags & CELL_FLAG_INVERT_GLYPH) !== 0) {
        fgRgba[b] = bgR;
        fgRgba[b + 1] = bgG;
        fgRgba[b + 2] = bgB;
        fgRgba[b + 3] = 255;
        bgRgba[b] = resolved.fgR;
        bgRgba[b + 1] = resolved.fgG;
        bgRgba[b + 2] = resolved.fgB;
        bgRgba[b + 3] = resolved.fgA;
      } else {
        fgRgba[b] = resolved.fgR;
        fgRgba[b + 1] = resolved.fgG;
        fgRgba[b + 2] = resolved.fgB;
        fgRgba[b + 3] = resolved.fgA;
      }
    }

    return { cols, rows, glyphs, fgRgba, bgRgba };
  }

  public setPaused(paused: boolean): void {
    this.setPlaying(!paused);
  }

  public setPlaying(playing: boolean): void {
    if (this.isPlaying === playing) return;
    this.isPlaying = playing;
    if (!playing) {
      this.currentFps = 0;
      this.fpsFrameCount = 0;
    }

    const video = this.media.getVideoElement();
    if (this.sourceKind === 'media' && video) {
      if (playing) {
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    }

    this.syncScheduler();
    if (playing) {
      this.markDirty();
    }
    this.scheduleUiNotify();
  }

  public setFontSize(fontSizeCssPx: number): void {
    if (this.atlas.updateTypography(fontSizeCssPx, this.dpr)) {
      if (!this.applyingAutoTune && this.autoTune) {
        this.autoStatus = 'custom';
      }
      this.syncFittedCanvasSize();
      this.media.markDirty();
      this.markDirty();
      this.scheduleUiNotify();
    }
  }

  public setFilterMode(mode: AtlasFilterMode): void {
    this.filterMode = mode;
    this.atlas.setFilterMode(mode);
    this.markDirty();
    this.scheduleUiNotify();
  }

  private getOrComputeSortedDenseRamp(): string {
    if (!this.sortedDenseRamp) {
      this.sortedDenseRamp = this.atlas.getCalibratedPresetRamp('detailed');
    }
    return this.sortedDenseRamp;
  }

  public setRamp(ramp: string, sortByDensity = false): void {
    const resolved = resolveRampChars(ramp);
    const isDensePreset =
      ramp === 'detailed' ||
      ramp === 'dense' ||
      ramp === BUILTIN_RAMPS.dense ||
      (this.sortedDenseRamp !== null && ramp === this.sortedDenseRamp);
    const isCalibratedShortPreset =
      ramp === 'classic' || ramp === 'standard' || ramp === 'blocks';
    this.activeRampIsDensePreset = isDensePreset;
    this.rampString = isDensePreset
      ? this.getOrComputeSortedDenseRamp()
      : isCalibratedShortPreset
        ? this.atlas.getCalibratedPresetRamp(ramp)
        : sortByDensity
          ? this.atlas.sortRampByVisualDensity(resolved)
          : resolved;
    this.rampChars = Array.from(this.rampString);
    this.atlas.ensureGlyphs(this.rampString);
    if (!this.applyingAutoTune && this.autoTune) {
      this.autoStatus = 'custom';
    }
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setGrading(partial: Partial<MediaGradingParams>): void {
    this.grading = { ...this.grading, ...partial };
    if (!this.applyingAutoTune && this.autoTune) {
      this.autoStatus = 'custom';
    }
    if (this.grading.brailleMode) {
      this.atlas.ensureBrailleRange();
    }
    this.syncFittedCanvasSize();
    this.media.markDirty();
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setPalette(partial: Partial<PaletteConfig>): void {
    this.palette = { ...this.palette, ...partial };
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setPostFx(partial: Partial<PostFxUniforms>): void {
    this.postFx = { ...this.postFx, ...partial };
    this.markDirty();
    this.scheduleUiNotify();
  }

  public setAudioBands(subBass: number, bass: number, mid: number, treble: number): void {
    this.audioBands = [subBass, bass, mid, treble];
    if (this.sourceKind === 'generative' && !this.isPlaying) {
      this.markDirty();
    }
  }

  public setPointer(normX: number, normY: number, isDown: boolean, speed: number): void {
    this.pointerState = [normX, normY, isDown ? 1 : 0, speed];
  }

  public resetSeed(seed = (Date.now() >>> 0)): void {
    this.simSeed = seed >>> 0;
    this.workerSim?.reset(this.simSeed);
    this.rdWorkerBridge?.reset(this.simSeed);
    this.markDirty();
  }

  public markDirty(): void {
    this.dirty = true;
    if (this.exportHold) return;
    if (!this.shouldRunContinuousLoop() && this.dirtyRafId === null) {
      this.dirtyRafId = requestAnimationFrame((ts) => {
        this.dirtyRafId = null;
        if (!this.exportHold && this.dirty) {
          this.dirty = false;
          this.renderStep(ts, 0, true);
        }
      });
    }
  }

  /**
   * Synchronously renders one frame onto the backing canvas at a specific
   * timestamp without starting a continuous `requestAnimationFrame` loop.
   * Used by the shared thumbnail preview pool on `/styles`.
   */
  public renderPreviewFrame(elapsedSec: number, dtSec = 1 / 60): boolean {
    if (this.disposed) return false;
    this.isPlaying = false;
    this.cancelLoops();
    this.elapsedGenSec = elapsedSec;
    this.realtimeElapsedSec = elapsedSec;
    this.revealElapsedSec = elapsedSec;
    this.frameCounter += 1;
    this.dirty = false;
    return this.renderStep(performance.now(), dtSec, true);
  }

  // --- Deterministic Offline / High-DPI Export ---

  /**
   * Pauses live playback, renders an exact deterministic frame at `timestampMs`
   * and optional export scale (e.g., 2x / 4x), extracts an ImageBitmap or Blob,
   * and restores live state cleanly.
   */
  public async renderFrameAtTime(
    timestampMs?: number,
    options: ExportRenderOptions = {}
  ): Promise<ImageBitmap | Blob> {
    const scale = Math.max(1, options.scale ?? 1);
    const outputKind = options.output ?? 'blob';
    const mimeType = options.mimeType ?? 'image/png';
    const quality = options.quality ?? 0.95;

    const wasPlaying = this.isPlaying;
    const prevCssW = this.viewportCssW;
    const prevCssH = this.viewportCssH;
    const prevDpr = this.dpr;
    const prevFontPx = this.atlas.getMetrics().fontSizeCssPx;

    this.exportHold = true;
    this.cancelLoops();

    const video = this.media.getVideoElement();
    const prevVideoTime = video ? video.currentTime : 0;
    const wasVideoPlaying = video ? !video.paused && !video.ended : false;
    let exportDpr = prevDpr;

    try {
      if (video && wasVideoPlaying) {
        video.pause();
      }

      if (this.sourceKind === 'media' && video && timestampMs !== undefined) {
        await this.seekVideoDeterministically(video, timestampMs / 1000);
      }

      if (scale !== 1) {
        const [maxRenderW, maxRenderH] = this.renderer.getMaxRenderTargetDims();
        const maxViewportDpr = Math.min(
          maxRenderW / Math.max(1, prevCssW),
          maxRenderH / Math.max(1, prevCssH)
        );
        const maxAtlasDpr = this.atlas.getMaxSafeDpr(prevFontPx);
        exportDpr = Math.max(
          prevDpr,
          Math.min(prevDpr * scale, maxViewportDpr, maxAtlasDpr)
        );

        if (exportDpr !== prevDpr) {
          this.dpr = exportDpr;
          this.atlas.updateTypography(prevFontPx, exportDpr);
          this.renderer.resize(prevCssW * exportDpr, prevCssH * exportDpr);
        }
      }

      const prevElapsed = this.elapsedGenSec;
      if (timestampMs !== undefined) {
        this.elapsedGenSec = Math.max(0, timestampMs / 1000);
      }
      this.renderStep(timestampMs ?? performance.now(), 0, true);
      this.elapsedGenSec = prevElapsed;

      if (outputKind === 'imageBitmap') {
        return await createImageBitmap(this.canvas);
      }

      return await new Promise<Blob>((resolve, reject) => {
        this.canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Canvas export produced null Blob.'));
          },
          mimeType,
          quality
        );
      });
    } finally {
      if (exportDpr !== prevDpr) {
        this.dpr = prevDpr;
        this.atlas.updateTypography(prevFontPx, prevDpr);
        this.renderer.resize(prevCssW * prevDpr, prevCssH * prevDpr);
      }

      if (video && this.sourceKind === 'media' && timestampMs !== undefined) {
        await this.seekVideoDeterministically(video, prevVideoTime);
        if (wasVideoPlaying) {
          void video.play().catch(() => {});
        }
      }

      this.exportHold = false;
      this.isPlaying = wasPlaying;
      this.markDirty();
      this.syncScheduler();
    }
  }

  public async refreshFonts(): Promise<boolean> {
    if (this.disposed) return false;
    const rebuilt = await this.atlas.refreshAfterFontsReady();
    if (this.disposed || !rebuilt) return false;

    this.sortedDenseRamp = null;
    if (this.activeRampIsDensePreset) {
      this.rampString = this.getOrComputeSortedDenseRamp();
      this.rampChars = Array.from(this.rampString);
      this.atlas.ensureGlyphs(this.rampString);
    }

    this.media.markDirty();
    this.syncFittedCanvasSize();
    this.markDirty();
    this.scheduleUiNotify();
    return true;
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelLoops();
    if (this.uiNotifyRafId !== null) {
      cancelAnimationFrame(this.uiNotifyRafId);
      this.uiNotifyRafId = null;
    }
    this.disposeGlslRunner();
    this.rdWorkerBridge?.dispose();
    this.rdWorkerBridge = null;
    this.pluginStateMap.clear();
    this.cachedRealtimeSample = null;
    this.media.dispose();
    this.atlas.dispose();
    this.renderer.dispose();
    this.listeners.clear();
  }

  // --- Internal Frame Loop & Pipeline Execution ---

  private shouldAnimatePosterEffects(): boolean {
    if (this.reducedMotion || this.activeRealtimePlugin?.id !== 'poster-glyph') {
      return false;
    }
    const reveal = this.realtimeParams.reveal;
    const revealDur =
      typeof this.realtimeParams.revealDuration === 'number'
        ? this.realtimeParams.revealDuration
        : 1.2;
    const revealActive =
      reveal !== 'none' && this.revealElapsedSec < revealDur + 0.25;
    const breathing = this.realtimeParams.breathing !== false;
    return revealActive || breathing;
  }

  private shouldRunContinuousLoop(): boolean {
    if (!this.isPlaying) return false;
    if (this.sourceKind === 'generative') return this.activePlugin !== null;
    if (this.media.isContinuousMedia()) return true;
    return this.shouldAnimatePosterEffects();
  }

  private syncScheduler(): void {
    if (this.exportHold) return;

    if (!this.shouldRunContinuousLoop()) {
      if (this.continuousRafId !== null) {
        cancelAnimationFrame(this.continuousRafId);
        this.continuousRafId = null;
        this.loopGeneration += 1;
      }
      return;
    }

    if (this.continuousRafId !== null) return;

    const generation = ++this.loopGeneration;
    this.lastTickMs = performance.now();
    this.fpsWindowStartMs = this.lastTickMs;
    this.fpsFrameCount = 0;

    const tick = (nowMs: number): void => {
      if (generation !== this.loopGeneration || this.exportHold) return;

      const minIntervalMs = this.targetFps > 0 ? 1000 / this.targetFps - 2 : 0;
      if (minIntervalMs > 0 && !this.dirty && nowMs - this.lastRenderMs < minIntervalMs) {
        if (generation === this.loopGeneration && this.shouldRunContinuousLoop()) {
          this.continuousRafId = requestAnimationFrame(tick);
        } else {
          this.continuousRafId = null;
        }
        return;
      }

      const dtSec = Math.min(0.1, Math.max(0, (nowMs - this.lastTickMs) / 1000));
      this.lastTickMs = nowMs;
      this.lastRenderMs = nowMs;

      const workStartMs = performance.now();
      const rendered = this.renderStep(nowMs, dtSec, this.dirty);
      const workElapsedMs = performance.now() - workStartMs;
      this.dirty = false;

      if (workElapsedMs > 22) {
        this.slowFrameStreak += 1;
        if (this.slowFrameStreak >= 2 && (this.targetFps === 0 || this.targetFps > 25)) {
          // Adaptive low-power cap when device frame budget stays slow
          this.targetFps = 25;
        }
      } else {
        this.slowFrameStreak = 0;
      }

      if (rendered) {
        this.fpsFrameCount += 1;
      }

      if (nowMs - this.fpsWindowStartMs >= 1000) {
        const nextFps = Math.round(
          (this.fpsFrameCount * 1000) / Math.max(1, nowMs - this.fpsWindowStartMs)
        );
        this.fpsWindowStartMs = nowMs;
        this.fpsFrameCount = 0;
        if (nextFps !== this.currentFps) {
          this.currentFps = nextFps;
          this.scheduleUiNotify();
        }
      }

      if (generation === this.loopGeneration && this.shouldRunContinuousLoop()) {
        this.continuousRafId = requestAnimationFrame(tick);
      } else {
        this.continuousRafId = null;
      }
    };

    this.continuousRafId = requestAnimationFrame(tick);
  }

  private cancelLoops(): void {
    this.loopGeneration += 1;
    if (this.continuousRafId !== null) {
      cancelAnimationFrame(this.continuousRafId);
      this.continuousRafId = null;
    }
    if (this.dirtyRafId !== null) {
      cancelAnimationFrame(this.dirtyRafId);
      this.dirtyRafId = null;
    }
  }

  private renderStep(_nowMs: number, dtSec: number, force: boolean): boolean {
    if (!this.renderer.canRender()) return false;

    const metrics = this.atlas.getMetrics();
    const viewW = this.canvas.width;
    const viewH = this.canvas.height;
    const { cols, rows } = this.computeGridDims();

    if (!this.exportHold && (cols !== this.lastCols || rows !== this.lastRows)) {
      this.lastCols = cols;
      this.lastRows = rows;
      this.workerSim?.resize(cols, rows);
      this.rdWorkerBridge?.resize(cols, rows);
      this.scheduleUiNotify();
    }

    let cellField: (CellFieldOutput & Partial<RealtimeStyleOutput>) | null = null;

    if (this.sourceKind === 'media') {
      if (this.isPlaying && dtSec > 0) {
        this.realtimeElapsedSec += dtSec;
        this.revealElapsedSec += dtSec;
      }

      if (this.activeRealtimePlugin) {
        const subX = this.activeRealtimePlugin.subSampleFactor?.[0] ?? 1;
        const subY = this.activeRealtimePlugin.subSampleFactor?.[1] ?? 1;
        const usePreprocessed =
          this.fitToMediaAspect &&
          this.autoMode &&
          this.autoTune !== null &&
          this.activeRealtimePlugin.id !== 'poster-glyph';

        let preprocessedLuma: Float32Array | undefined;
        let sample: {
          cols: number;
          rows: number;
          sampleW: number;
          sampleH: number;
          rgba: Uint8ClampedArray;
        } | null = null;

        if (usePreprocessed && this.autoTune) {
          const pre = this.media.samplePreprocessedFrame(
            viewW,
            viewH,
            cols,
            rows,
            this.grading.fitMode,
            metrics.fontSizeCssPx,
            this.autoTune,
            false,
            subX,
            subY,
            force
          );
          if (pre) {
            sample = pre;
            preprocessedLuma = pre.cellLuma;
          }
        } else {
          sample = this.media.sampleDownsampledRgba(
            viewW,
            viewH,
            metrics,
            this.grading.fitMode,
            subX,
            subY,
            force,
            cols,
            rows
          );
        }

        const isPoster = this.activeRealtimePlugin.id === 'poster-glyph';
        if (sample && isPoster) {
          // Copy sample pixels so static-image reveal/breathing passes reuse cached buffer
          if (
            !this.cachedRealtimeSample ||
            this.cachedRealtimeSample.rgba.length !== sample.rgba.length
          ) {
            this.cachedRealtimeSample = {
              cols: sample.cols,
              rows: sample.rows,
              sampleW: sample.sampleW,
              sampleH: sample.sampleH,
              rgba: new Uint8ClampedArray(sample.rgba),
            };
          } else {
            this.cachedRealtimeSample.cols = sample.cols;
            this.cachedRealtimeSample.rows = sample.rows;
            this.cachedRealtimeSample.sampleW = sample.sampleW;
            this.cachedRealtimeSample.sampleH = sample.sampleH;
            this.cachedRealtimeSample.rgba.set(sample.rgba);
          }
        } else if (
          !sample &&
          isPoster &&
          this.cachedRealtimeSample &&
          this.cachedRealtimeSample.cols === cols &&
          this.cachedRealtimeSample.rows === rows &&
          (force || this.shouldAnimatePosterEffects() || this.pointerHover)
        ) {
          sample = this.cachedRealtimeSample;
        }

        if (!sample) return false;
        const { rgba: gradedRgba, params: effectiveParams } = this.prepareRealtimePassInput(
          this.activeRealtimePlugin,
          sample.rgba
        );
        const rampPresetParam =
          typeof effectiveParams.rampPreset === 'string'
            ? effectiveParams.rampPreset
            : undefined;
        const calibratedRamp =
          rampPresetParam && rampPresetParam !== 'minimal'
            ? this.atlas.getCalibratedPresetRamp(rampPresetParam)
            : undefined;
        cellField = this.activeRealtimePlugin.process({
          cols: sample.cols,
          rows: sample.rows,
          rgba: gradedRgba,
          subSampleWidth: sample.sampleW,
          subSampleHeight: sample.sampleH,
          params: effectiveParams,
          grading: this.grading,
          timeSec: this.realtimeElapsedSec,
          revealTimeSec: this.revealElapsedSec,
          pointer: [
            this.pointerState[0],
            this.pointerState[1],
            this.pointerHover || this.pointerState[2] > 0.5 ? 1 : 0,
            this.pointerState[3],
          ],
          viewportCssWidth: this.viewportCssW,
          viewportCssHeight: this.viewportCssH,
          reducedMotion: this.reducedMotion,
          stateMap: this.pluginStateMap,
          calibratedRamp,
          preprocessedLuma,
          edgeBoost: usePreprocessed ? this.autoParams?.edgeBoost : undefined,
          bgKey: usePreprocessed ? this.autoParams?.bgKey : undefined,
        });
      } else {
        cellField = this.media.processFrame(
          viewW,
          viewH,
          metrics,
          this.grading,
          force,
          cols,
          rows
        );
        if (!cellField) return false;
      }
    } else if (this.activePlugin) {
      if (this.isPlaying && dtSec > 0) {
        this.elapsedGenSec += dtSec;
      }

      if (this.activePlugin.executionMode === 'glsl-fragment') {
        if (!this.renderer.isUsingFallback2d()) {
          const gpuPass = this.executeGlslRunnerPass(this.activePlugin, cols, rows, dtSec);
          this.frameCounter += 1;
          if (!gpuPass) return false;

          this.lastCellOutput = null;
          this.renderer.flushGenerativeGrid({
            atlas: this.atlas,
            fieldTex: gpuPass.fieldTex,
            colorTex: gpuPass.colorTex,
            cols,
            rows,
            rampChars: this.rampChars,
            allowDirectional: Boolean(this.activePlugin.supportsDirectionalGlyphs),
            directionalMinLum: DIRECTIONAL_MIN_LUMINANCE,
            invertGlyph: false,
            colorMode: this.palette.colorMode,
            fgRgba: this.palette.fgRgba,
            bgRgba: this.palette.bgRgba,
            postFx: this.postFx,
          });
          return true;
        }
      }

      cellField = this.evaluateGenerativeField(this.activePlugin, cols, rows, dtSec);
      this.frameCounter += 1;
    }

    if (!cellField) return false;

    this.lastCellOutput = cellField;
    this.submitCellsToBatcher(cellField, metrics);
    const bg =
      this.sourceKind === 'media' &&
      this.activeRealtimePlugin?.id === 'poster-glyph' &&
      this.palette.colorMode === 'source'
        ? ([0, 0, 0, 255] as const)
        : this.palette.bgRgba;
    const backdropSurface =
      this.sourceKind === 'media' && (this.postFx.backdropOpacity ?? 0) > 0.001
        ? this.media.getBlurredBackdropSurface(viewW, viewH, this.grading.fitMode)
        : null;

    const gutterPx =
      this.sourceKind === 'media' &&
      this.activeRealtimePlugin?.id === 'poster-glyph' &&
      typeof this.realtimeParams.gutterPx === 'number'
        ? this.realtimeParams.gutterPx
        : 1;

    this.renderer.flush(
      this.atlas,
      metrics.cellWidthPx,
      metrics.cellHeightPx,
      [bg[0] / 255, bg[1] / 255, bg[2] / 255, bg[3] / 255],
      this.postFx,
      backdropSurface,
      gutterPx
    );

    return true;
  }

  private resolveCellAppearance(
    output: CellFieldOutput & Partial<RealtimeStyleOutput>,
    idx: number,
    _metrics: GlyphAtlasMetrics
  ): {
    ch: string;
    fgR: number;
    fgG: number;
    fgB: number;
    fgA: number;
    flags: number;
  } | null {
    const { field, rgb, edgeStrength, brailleMasks, glyphs, resolvedRamp } = output;
    const fBase = idx * 4;
    const lum = field[fBase] ?? 0;
    const angle = field[fBase + 1] ?? 0;
    const paletteIdx = field[fBase + 2] ?? 0;
    const alpha = field[fBase + 3] ?? 1;

    if (alpha <= 0.005) return null;

    const activeRampChars = resolvedRamp ? Array.from(resolvedRamp) : this.rampChars;
    const rampLen = activeRampChars.length;
    const allowDirectional =
      (this.sourceKind === 'media' &&
        (this.grading.edgeEmphasis > 0.001 || !!this.activeRealtimePlugin?.supportsDirectionalGlyphs)) ||
      (this.sourceKind === 'generative' && !!this.activePlugin?.supportsDirectionalGlyphs);
    const edgeThresh = this.grading.edgeThreshold;

    let ch: string;
    let flags = 0;

    if (glyphs && glyphs[idx] !== undefined) {
      ch = glyphs[idx] ?? ' ';
    } else if (brailleMasks) {
      const mask = brailleMasks[idx] ?? 0;
      if (mask === 0) return null;
      ch = String.fromCharCode(0x2800 + mask);
    } else {
      const edgeVal = edgeStrength
        ? (edgeStrength[idx] ?? 0)
        : Math.abs(angle) > 1e-3 && lum >= DIRECTIONAL_MIN_LUMINANCE
          ? 1
          : 0;
      if (allowDirectional && edgeVal >= edgeThresh && (edgeStrength || (Math.abs(angle) > 1e-3 && lum >= DIRECTIONAL_MIN_LUMINANCE))) {
        ch = quantizeAngleToGlyph(angle);
        flags |= CELL_FLAG_EDGE_EMPHASIS;
      } else {
        const rIdx = Math.min(rampLen - 1, Math.max(0, Math.floor(lum * rampLen)));
        ch = activeRampChars[rIdx] ?? ' ';
      }
    }

    if (ch === ' ') return null;

    if (output.shapeFlags && (output.shapeFlags[idx] ?? 0) !== 0) {
      flags |= output.shapeFlags[idx] ?? 0;
    } else if (ch === '▫' || ch === '□') {
      flags |= CELL_FLAG_SHAPE_HOLLOW_SQUARE;
    } else if (ch === '■' || ch === '█') {
      flags |= CELL_FLAG_SHAPE_SOLID_BLOCK;
    } else if (ch === '×') {
      flags |= CELL_FLAG_SHAPE_CROSS;
    } else if (ch === '●') {
      flags |= CELL_FLAG_SHAPE_ROUND_DOT;
    } else if (ch === '▪') {
      flags |= CELL_FLAG_SHAPE_GUTTER_SQUARE;
    }

    const [fgDefR, fgDefG, fgDefB, fgDefA] = this.palette.fgRgba;
    const [bgR, bgG, bgB] = this.palette.bgRgba;
    const colorMode = this.palette.colorMode;

    let fgR = fgDefR;
    let fgG = fgDefG;
    let fgB = fgDefB;
    const fgA = Math.round(fgDefA * alpha);

    if (colorMode === 'source') {
      if (rgb) {
        fgR = rgb[fBase] ?? fgDefR;
        fgG = rgb[fBase + 1] ?? fgDefG;
        fgB = rgb[fBase + 2] ?? fgDefB;
      } else if (this.sourceKind === 'generative' && paletteIdx > 0.001) {
        const twoPi = Math.PI * 2;
        fgR = Math.round((0.5 + 0.5 * Math.cos(twoPi * paletteIdx)) * 255);
        fgG = Math.round((0.5 + 0.5 * Math.cos(twoPi * (paletteIdx + 0.33))) * 255);
        fgB = Math.round((0.5 + 0.5 * Math.cos(twoPi * (paletteIdx + 0.67))) * 255);
      }
    } else if (colorMode === 'duotone') {
      const t = this.sourceKind === 'generative' ? paletteIdx : rgb ? lum : paletteIdx;
      fgR = Math.round(bgR + (fgDefR - bgR) * t);
      fgG = Math.round(bgG + (fgDefG - bgG) * t);
      fgB = Math.round(bgB + (fgDefB - bgB) * t);
    }

    return { ch, fgR, fgG, fgB, fgA, flags };
  }

  private submitCellsToBatcher(
    output: CellFieldOutput & Partial<RealtimeStyleOutput>,
    metrics: GlyphAtlasMetrics
  ): void {
    const { cols, rows } = output;
    const cellW = metrics.cellWidthPx;
    const cellH = metrics.cellHeightPx;
    const [bgR, bgG, bgB] = this.palette.bgRgba;

    this.renderer.beginFrame();
    this.renderer.ensureCapacity(cols * rows);

    for (let r = 0; r < rows; r += 1) {
      const yPx = r * cellH;
      for (let c = 0; c < cols; c += 1) {
        const idx = r * cols + c;
        const resolved = this.resolveCellAppearance(output, idx, metrics);
        if (!resolved) continue;

        const slot = this.atlas.getOrInsertGlyph(resolved.ch);
        if (!slot) continue;

        // Canvas clear provides the uniform background; pass bgA = 0 to avoid double-blend.
        this.renderer.pushCell(
          c * cellW,
          yPx,
          slot,
          resolved.fgR,
          resolved.fgG,
          resolved.fgB,
          resolved.fgA,
          bgR,
          bgG,
          bgB,
          0,
          0,
          1,
          resolved.flags
        );
      }
    }
  }

  private evaluateGenerativeField(
    plugin: GenerativeStylePlugin,
    cols: number,
    rows: number,
    dtSec: number
  ): CellFieldOutput | null {
    const cellCount = cols * rows;
    if (this.workerFieldBuf.length < cellCount * 4) {
      this.workerFieldBuf = new Float32Array(cellCount * 4);
    }

    if (plugin.executionMode === 'worker-grid') {
      if (this.rdWorkerBridge) {
        if (!this.exportHold) {
          const stepDt = 1 / Math.max(1, plugin.fixedTimestepHz ?? 60);
          this.rdWorkerBridge.requestStep(stepDt, this.generativeParams);
        }
        const workerMeta = this.rdWorkerBridge.getLatestFrameMeta();
        if (workerMeta) {
          const workerCellCount = workerMeta.cols * workerMeta.rows;
          if (
            workerMeta.field.length >= workerCellCount * 4 &&
            (this.exportHold || (workerMeta.cols === cols && workerMeta.rows === rows))
          ) {
            return {
              cols: workerMeta.cols,
              rows: workerMeta.rows,
              field: this.applyGlobalGradingToField(
                workerMeta.field.subarray(0, workerCellCount * 4),
                workerCellCount
              ),
            };
          }
        }
      }
      if (!this.workerSim) {
        this.workerSim = plugin.createSimulation(cols, rows, this.simSeed);
      }
      if (!this.exportHold) {
        const stepDt = 1 / Math.max(1, plugin.fixedTimestepHz ?? 60);
        this.simAccumulatorSec += dtSec;
        let subSteps = 0;
        while (this.simAccumulatorSec >= stepDt && subSteps < 4) {
          this.workerSim.step(stepDt, this.generativeParams);
          this.simAccumulatorSec -= stepDt;
          subSteps += 1;
        }
      }
      this.workerSim.writeCellField(this.workerFieldBuf.subarray(0, cellCount * 4));
      return {
        cols,
        rows,
        field: this.applyGlobalGradingToField(this.workerFieldBuf.subarray(0, cellCount * 4), cellCount),
      };
    }

    if (this.renderer.isUsingFallback2d() || !this.renderer.getContext() || !this.glslRunner) {
      return this.evaluateGenerativeCpuFallback(plugin, cols, rows);
    }

    const gpuPass = this.executeGlslRunnerPass(plugin, cols, rows, dtSec);
    if (!gpuPass) return null;
    return this.readbackGlslRunnerForExport();
  }

  /**
   * Lightweight CPU procedural fallback when WebGL2 is unavailable so Canvas2D
   * fallback mode still animates `glsl-fragment` generative presets smoothly.
   */
  private evaluateGenerativeCpuFallback(
    plugin: Extract<GenerativeStylePlugin, { executionMode: 'glsl-fragment' }>,
    cols: number,
    rows: number
  ): CellFieldOutput {
    const cellCount = cols * rows;
    if (this.workerFieldBuf.length < cellCount * 4) {
      this.workerFieldBuf = new Float32Array(cellCount * 4);
    }
    const out = this.workerFieldBuf.subarray(0, cellCount * 4);
    const t = this.elapsedGenSec;
    const isFlow = plugin.id === 'simplex-flow-field';
    const isHarmonic = plugin.id === 'harmonic-interference';
    const isAudio = plugin.id === 'audio-spectral';

    for (let r = 0; r < rows; r += 1) {
      const ny = (r + 0.5) / Math.max(1, rows) - 0.5;
      for (let c = 0; c < cols; c += 1) {
        const nx = (c + 0.5) / Math.max(1, cols) - 0.5;
        const b = (r * cols + c) * 4;
        let lum = 0.5;
        let angle = 0;
        let pal = 0;

        if (isAudio) {
          const symX = Math.abs(nx * 2);
          const bandIdx = Math.min(3, Math.floor(symX * 4));
          const liveBand = this.audioBands[bandIdx] ?? 0;
          const synth = 0.35 + 0.25 * Math.sin(t * (2.2 + bandIdx) + symX * 5);
          const level = Math.min(1, liveBand > 0.01 ? liveBand * 1.4 : synth);
          const distFromBottom = 1 - (r + 0.5) / Math.max(1, rows);
          lum = distFromBottom <= level ? 0.9 : 0.08 * Math.max(0, 1 - Math.hypot(nx, ny));
          pal = (symX * 0.55 + t * 0.08) % 1;
        } else if (isHarmonic) {
          const d1 = Math.hypot(nx - 0.2 * Math.sin(t * 0.6), ny - 0.2 * Math.cos(t * 0.5));
          const d2 = Math.hypot(nx + 0.2 * Math.cos(t * 0.4), ny + 0.2 * Math.sin(t * 0.7));
          const wave = 0.5 * (Math.sin(d1 * 18 - t * 2.4) + Math.sin(d2 * 18 - t * 2.1));
          lum = Math.max(0, Math.min(1, 0.5 + 0.5 * wave));
          pal = (lum * 0.85 + t * 0.05) % 1;
        } else {
          const vx = Math.sin(nx * 5.5 + t * 0.8) * Math.cos(ny * 4.5 - t * 0.5);
          const vy = Math.cos(nx * 4.5 - t * 0.6) * Math.sin(ny * 5.5 + t * 0.7);
          const mag = Math.hypot(vx, vy);
          lum = Math.max(0, Math.min(1, isFlow ? (mag - 0.2) * 1.1 : 0.5 + 0.5 * vx));
          angle = isFlow ? Math.atan2(vy, vx) : 0;
          pal = ((0.5 + 0.5 * Math.sin(nx * 3 + ny * 3 + t * 0.35)) % 1 + 1) % 1;
        }

        out[b] = lum;
        out[b + 1] = angle;
        out[b + 2] = pal;
        out[b + 3] = 1;
      }
    }

    return {
      cols,
      rows,
      field: this.applyGlobalGradingToField(out, cellCount),
    };
  }

  /**
   * Executes the GPU generative fragment shader pass into offscreen MRT FBO
   * attachments (`COLOR_ATTACHMENT0` field + `COLOR_ATTACHMENT1` RGB) without
   * issuing a blocking `gl.readPixels` stall.
   */
  private executeGlslRunnerPass(
    plugin: Extract<GenerativeStylePlugin, { executionMode: 'glsl-fragment' }>,
    cols: number,
    rows: number,
    dtSec: number
  ): { readonly fieldTex: WebGLTexture; readonly colorTex: WebGLTexture } | null {
    const gl = this.renderer.getContext();
    if (!gl || !this.glslRunner) return null;

    this.resizeGlslRunnerTargets(gl, this.glslRunner, cols, rows);
    const runner = this.glslRunner;
    const prevTex = runner.pingIndex === 0 ? runner.texA : runner.texB;
    const dstFbo = runner.pingIndex === 0 ? runner.fboB : runner.fboA;
    const dstFieldTex = runner.pingIndex === 0 ? runner.texB : runner.texA;
    const dstColorTex = runner.pingIndex === 0 ? runner.texColorB : runner.texColorA;

    // Update StudioFrame UBO
    const metrics = this.atlas.getMetrics();
    runner.uboF32[0] = cols;
    runner.uboF32[1] = rows;
    runner.uboF32[2] = metrics.cellWidthPx;
    runner.uboF32[3] = metrics.cellHeightPx;
    runner.uboF32[4] = this.canvas.width;
    runner.uboF32[5] = this.canvas.height;
    runner.uboF32[6] = this.elapsedGenSec;
    runner.uboF32[7] = dtSec;
    runner.uboU32[8] = this.simSeed;
    runner.uboU32[9] = this.frameCounter;
    runner.uboF32[12] = this.audioBands[0];
    runner.uboF32[13] = this.audioBands[1];
    runner.uboF32[14] = this.audioBands[2];
    runner.uboF32[15] = this.audioBands[3];
    runner.uboF32[16] = this.pointerState[0];
    runner.uboF32[17] = this.pointerState[1];
    runner.uboF32[18] = this.pointerState[2];
    runner.uboF32[19] = this.pointerState[3];
    runner.uboF32[20] = this.grading.brightness;
    runner.uboF32[21] = this.grading.contrast;
    runner.uboF32[22] = this.grading.gamma;
    runner.uboF32[23] = this.grading.invert ? 1 : 0;

    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.viewport(0, 0, cols, rows);
    gl.useProgram(runner.program);

    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, runner.ubo);
    gl.bindBuffer(gl.UNIFORM_BUFFER, runner.ubo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, runner.uboF32);

    this.uploadPluginUniforms(gl, runner.program, plugin);

    if (plugin.usesPingPong) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      const loc = gl.getUniformLocation(runner.program, 'u_prevField');
      if (loc) gl.uniform1i(loc, 1);
    }

    gl.bindVertexArray(runner.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    runner.pingIndex = runner.pingIndex === 0 ? 1 : 0;
    runner.hasRenderedPass = true;
    return { fieldTex: dstFieldTex, colorTex: dstColorTex };
  }

  /**
   * Lazy export-only CPU readback of the latest generative FBO textures for
   * plain-text, ANSI, and SVG exporters.
   */
  private readbackGlslRunnerForExport(): CellFieldOutput | null {
    const gl = this.renderer.getContext();
    const runner = this.glslRunner;
    if (!gl || !runner || !runner.hasRenderedPass || runner.cols <= 0 || runner.rows <= 0) return null;

    const { cols, rows } = runner;
    const cellCount = cols * rows;
    if (this.workerFieldBuf.length < cellCount * 4) {
      this.workerFieldBuf = new Float32Array(cellCount * 4);
    }
    if (runner.readbackBuf.length < cellCount * 4) {
      runner.readbackBuf = new Uint8Array(cellCount * 4);
    }
    if (runner.colorReadbackBuf.length < cellCount * 4) {
      runner.colorReadbackBuf = new Uint8Array(cellCount * 4);
    }
    if (runner.colorOutBuf.length < cellCount * 4) {
      runner.colorOutBuf = new Uint8ClampedArray(cellCount * 4);
    }

    const activeFbo = runner.pingIndex === 1 ? runner.fboB : runner.fboA;
    gl.bindFramebuffer(gl.FRAMEBUFFER, activeFbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, runner.readbackBuf);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, runner.colorReadbackBuf);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const out = this.workerFieldBuf;
    const rgbOut = runner.colorOutBuf;
    let hasCustomRgb = false;
    for (let i = 0; i < cellCount; i += 1) {
      const b = i * 4;
      out[b] = (runner.readbackBuf[b] ?? 0) / 255;
      out[b + 1] = (((runner.readbackBuf[b + 1] ?? 128) - 128) / 127) * Math.PI;
      out[b + 2] = (runner.readbackBuf[b + 2] ?? 0) / 255;
      out[b + 3] = (runner.readbackBuf[b + 3] ?? 255) / 255;

      const cA = runner.colorReadbackBuf[b + 3] ?? 0;
      if (cA >= 128) {
        hasCustomRgb = true;
        rgbOut[b] = runner.colorReadbackBuf[b] ?? 0;
        rgbOut[b + 1] = runner.colorReadbackBuf[b + 1] ?? 0;
        rgbOut[b + 2] = runner.colorReadbackBuf[b + 2] ?? 0;
        rgbOut[b + 3] = 255;
      } else {
        rgbOut[b] = 0;
        rgbOut[b + 1] = 0;
        rgbOut[b + 2] = 0;
        rgbOut[b + 3] = 0;
      }
    }

    return {
      cols,
      rows,
      field: out.subarray(0, cellCount * 4),
      rgb: hasCustomRgb ? rgbOut.subarray(0, cellCount * 4) : undefined,
    };
  }

  private rebuildGlslRunner(
    plugin: Extract<GenerativeStylePlugin, { executionMode: 'glsl-fragment' }>
  ): void {
    const gl = this.renderer.getContext();
    if (!gl) return;

    const fragSrc = `${GLSL_PRELUDE}
${plugin.fragmentBody}
void main() {
  _cellRgbOverride = vec4(0.0);
  vec2 cellCoord = floor(v_uv * u_gridDims);
  vec4 cell = evaluateCell(cellCoord, u_gridDims, u_time);
  float gradedLum = applyGlobalGrading(cell.r);
  float encodedAngle = clamp(cell.g / 6.2831853, -0.5, 0.5) * (254.0 / 255.0) + (128.0 / 255.0);
  outCellField = vec4(gradedLum, encodedAngle, clamp(cell.b, 0.0, 1.0), clamp(cell.a, 0.0, 1.0));
  outCellColor = _cellRgbOverride;
}
`;

    const vs = this.compileGlShader(gl, gl.VERTEX_SHADER, GENERATIVE_VERT_GLSL);
    const fs = this.compileGlShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const blockIdx = gl.getUniformBlockIndex(program, 'StudioFrame');
    if (blockIdx !== gl.INVALID_INDEX) {
      gl.uniformBlockBinding(program, blockIdx, 0);
    }

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ubo = gl.createBuffer();
    const fboA = gl.createFramebuffer();
    const fboB = gl.createFramebuffer();
    const texA = gl.createTexture();
    const texB = gl.createTexture();
    const texColorA = gl.createTexture();
    const texColorB = gl.createTexture();

    if (!vao || !vbo || !ubo || !fboA || !fboB || !texA || !texB || !texColorA || !texColorB) {
      const partial: (WebGLBuffer | WebGLTexture | WebGLFramebuffer | WebGLVertexArrayObject)[] = [
        vao,
        vbo,
        ubo,
        fboA,
        fboB,
        texA,
        texB,
        texColorA,
        texColorB,
      ];
      for (const obj of partial) {
        if (!obj) continue;
        if (obj instanceof WebGLBuffer) gl.deleteBuffer(obj);
        else if (obj instanceof WebGLTexture) gl.deleteTexture(obj);
        else if (obj instanceof WebGLFramebuffer) gl.deleteFramebuffer(obj);
        else gl.deleteVertexArray(obj);
      }
      gl.deleteProgram(program);
      return;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const uboData = new ArrayBuffer(96);
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, uboData, gl.DYNAMIC_DRAW);

    const runner: GlslPluginRunner = {
      program,
      vao,
      vbo,
      ubo,
      fboA,
      texA,
      texColorA,
      fboB,
      texB,
      texColorB,
      pingIndex: 0,
      hasRenderedPass: false,
      cols: 0,
      rows: 0,
      readbackBuf: new Uint8Array(0),
      colorReadbackBuf: new Uint8Array(0),
      colorOutBuf: new Uint8ClampedArray(0),
      uboData,
      uboF32: new Float32Array(uboData),
      uboU32: new Uint32Array(uboData),
    };

    const { cols, rows } = this.computeGridDims();
    this.resizeGlslRunnerTargets(gl, runner, cols, rows);
    this.glslRunner = runner;
  }

  private resizeGlslRunnerTargets(
    gl: WebGL2RenderingContext,
    runner: GlslPluginRunner,
    cols: number,
    rows: number
  ): void {
    if (runner.cols === cols && runner.rows === rows) return;
    runner.cols = cols;
    runner.rows = rows;

    const pairs: readonly [WebGLFramebuffer, WebGLTexture, WebGLTexture][] = [
      [runner.fboA, runner.texA, runner.texColorA],
      [runner.fboB, runner.texB, runner.texColorB],
    ];

    for (const [fbo, texField, texColor] of pairs) {
      for (const tex of [texField, texColor]) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texField, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texColor, 0);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private uploadPluginUniforms(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    plugin: GenerativeStylePlugin
  ): void {
    for (const control of plugin.uniformSchema) {
      const loc = gl.getUniformLocation(program, control.uniformName);
      if (!loc) continue;

      const value = this.generativeParams[control.id] ?? control.default;
      if (control.kind === 'slider' && typeof value === 'number') {
        gl.uniform1f(loc, value);
      } else if (control.kind === 'toggle' && typeof value === 'boolean') {
        gl.uniform1f(loc, value ? 1 : 0);
      } else if (control.kind === 'vec2' && Array.isArray(value)) {
        gl.uniform2f(loc, Number(value[0] ?? 0), Number(value[1] ?? 0));
      } else if (control.kind === 'color' && typeof value === 'string') {
        const clean = value.replace('#', '');
        const hex = Number.parseInt(
          /^[0-9a-fA-F]{6}$/.test(clean) ? clean : 'ffffff',
          16
        );
        gl.uniform3f(
          loc,
          ((hex >> 16) & 0xff) / 255,
          ((hex >> 8) & 0xff) / 255,
          (hex & 0xff) / 255
        );
      } else if (control.kind === 'select' && typeof value === 'string') {
        const optionIdx = control.options.findIndex((o) => o.value === value);
        gl.uniform1i(loc, Math.max(0, optionIdx));
      }
    }
  }

  private compileGlShader(
    gl: WebGL2RenderingContext,
    type: number,
    src: string
  ): WebGLShader {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Failed to create WebGLShader.');
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
      gl.deleteShader(shader);
      throw new Error(`Generative shader compile failed: ${log}`);
    }
    return shader;
  }

  private disposeGlslRunner(): void {
    const gl = this.renderer.getContext();
    const runner = this.glslRunner;
    this.glslRunner = null;
    if (!runner || !gl || gl.isContextLost()) return;

    gl.deleteProgram(runner.program);
    gl.deleteVertexArray(runner.vao);
    gl.deleteBuffer(runner.vbo);
    gl.deleteBuffer(runner.ubo);
    gl.deleteFramebuffer(runner.fboA);
    gl.deleteFramebuffer(runner.fboB);
    gl.deleteTexture(runner.texA);
    gl.deleteTexture(runner.texB);
    gl.deleteTexture(runner.texColorA);
    gl.deleteTexture(runner.texColorB);
  }

  private prepareRealtimePassInput(
    plugin: RealtimeStylePlugin,
    srcRgba: Uint8ClampedArray
  ): {
    readonly rgba: Uint8ClampedArray;
    readonly params: Readonly<Record<string, UniformValue>>;
  } {
    let hasContrast = false;
    let hasGamma = false;
    let hasAutoLevels = false;
    let hasInvert = false;
    for (const control of plugin.uniformSchema) {
      if (control.id === 'contrast') hasContrast = true;
      else if (control.id === 'gamma') hasGamma = true;
      else if (control.id === 'autoLevels') hasAutoLevels = true;
      else if (control.id === 'invert') hasInvert = true;
    }

    const rgba = this.applyGlobalGradingToRgba(srcRgba, {
      skipContrast: hasContrast,
      skipGamma: hasGamma,
      skipAutoLevels: hasAutoLevels,
      skipInvert: hasInvert,
    });

    if (!hasContrast && !hasAutoLevels && !hasInvert) {
      return { rgba, params: this.realtimeParams };
    }

    const effectiveParams: Record<string, UniformValue> = { ...this.realtimeParams };
    if (hasContrast && Math.abs(this.grading.contrast) > 1e-4) {
      const base =
        typeof effectiveParams.contrast === 'number' ? effectiveParams.contrast : 0;
      if (plugin.id === 'poster-glyph') {
        effectiveParams.contrast = Math.max(0.5, Math.min(2.5, base + this.grading.contrast));
      } else {
        effectiveParams.contrast = Math.max(-0.95, Math.min(0.95, base + this.grading.contrast));
      }
    }
    if (hasAutoLevels && this.grading.autoLevels) {
      effectiveParams.autoLevels = true;
    }
    if (hasInvert && this.grading.invert) {
      effectiveParams.invert = !Boolean(effectiveParams.invert);
    }

    return { rgba, params: effectiveParams };
  }

  private applyGlobalGradingToRgba(
    src: Uint8ClampedArray,
    options: {
      readonly skipContrast?: boolean;
      readonly skipGamma?: boolean;
      readonly skipAutoLevels?: boolean;
      readonly skipInvert?: boolean;
    } = {}
  ): Uint8ClampedArray {
    const brightness = this.grading.brightness;
    const contrast = options.skipContrast ? 0 : this.grading.contrast;
    const gamma = options.skipGamma ? 1 : this.grading.gamma;
    const autoLevels = options.skipAutoLevels ? false : this.grading.autoLevels;
    const invert = options.skipInvert ? false : this.grading.invert;
    const { autoLevelsLowPct, autoLevelsHighPct } = this.grading;

    const hasGrade =
      Math.abs(brightness) > 1e-4 ||
      Math.abs(contrast) > 1e-4 ||
      Math.abs(gamma - 1) > 1e-4 ||
      autoLevels ||
      invert;
    if (!hasGrade) return src;

    if (this.gradedRgbaScratch.length < src.length) {
      this.gradedRgbaScratch = new Uint8ClampedArray(src.length);
    }
    const dst = this.gradedRgbaScratch.subarray(0, src.length);

    const c = Math.max(-0.99, Math.min(1, contrast)) * 255;
    const contrastFactor = (259 * (c + 255)) / (255 * (259 - c));
    const bOffset = brightness * 255;
    const invGamma = 1 / Math.max(0.05, gamma);
    const applyGamma = Math.abs(invGamma - 1) > 1e-4;
    const pixelCount = src.length >> 2;
    const hist = autoLevels ? new Uint32Array(256) : null;

    for (let i = 0; i < pixelCount; i += 1) {
      const p4 = i * 4;
      let r = ((src[p4] ?? 0) - 128) * contrastFactor + 128 + bOffset;
      let g = ((src[p4 + 1] ?? 0) - 128) * contrastFactor + 128 + bOffset;
      let b = ((src[p4 + 2] ?? 0) - 128) * contrastFactor + 128 + bOffset;

      r = r < 0 ? 0 : r > 255 ? 255 : r;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      b = b < 0 ? 0 : b > 255 ? 255 : b;

      if (applyGamma) {
        r = Math.pow(r / 255, invGamma) * 255;
        g = Math.pow(g / 255, invGamma) * 255;
        b = Math.pow(b / 255, invGamma) * 255;
      }

      let rByte = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
      let gByte = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
      let bByte = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);

      if (invert) {
        rByte = 255 - rByte;
        gByte = 255 - gByte;
        bByte = 255 - bByte;
      }

      dst[p4] = rByte;
      dst[p4 + 1] = gByte;
      dst[p4 + 2] = bByte;
      dst[p4 + 3] = src[p4 + 3] ?? 255;

      if (hist) {
        const yBin = Math.min(255, Math.max(0, Math.round(0.2126 * rByte + 0.7152 * gByte + 0.0722 * bByte)));
        hist[yBin] = (hist[yBin] ?? 0) + 1;
      }
    }

    if (hist && pixelCount > 0) {
      const findQuantile = (pct: number): number => {
        const target = pixelCount * Math.max(0, Math.min(1, pct));
        let acc = 0;
        for (let i = 0; i < 256; i += 1) {
          acc += hist[i] ?? 0;
          if (acc >= target) return i;
        }
        return 255;
      };
      const lo = findQuantile(autoLevelsLowPct);
      const hi = findQuantile(autoLevelsHighPct);
      const span = hi - lo;
      if (span >= 1) {
        const scale = 255 / span;
        for (let i = 0; i < pixelCount; i += 1) {
          const p4 = i * 4;
          dst[p4] = Math.min(255, Math.max(0, Math.round(((dst[p4] ?? 0) - lo) * scale)));
          dst[p4 + 1] = Math.min(255, Math.max(0, Math.round(((dst[p4 + 1] ?? 0) - lo) * scale)));
          dst[p4 + 2] = Math.min(255, Math.max(0, Math.round(((dst[p4 + 2] ?? 0) - lo) * scale)));
        }
      }
    }

    return dst;
  }

  private applyGlobalGradingToField(src: Float32Array, cellCount: number): Float32Array {
    const { brightness, contrast, gamma, invert } = this.grading;
    const hasGrade =
      Math.abs(brightness) > 1e-4 ||
      Math.abs(contrast) > 1e-4 ||
      Math.abs(gamma - 1) > 1e-4 ||
      invert;
    if (!hasGrade) return src;

    const needed = cellCount * 4;
    if (this.gradedWorkerFieldBuf.length < needed) {
      this.gradedWorkerFieldBuf = new Float32Array(needed);
    }
    const dst = this.gradedWorkerFieldBuf.subarray(0, needed);
    dst.set(src.subarray(0, needed));

    const c = Math.max(-0.99, Math.min(1, contrast)) * 255;
    const contrastFactor = (259 * (c + 255)) / (255 * (259 - c));
    const invGamma = 1 / Math.max(0.05, gamma);
    const applyGamma = Math.abs(invGamma - 1) > 1e-4;

    for (let i = 0; i < cellCount; i += 1) {
      const base = i * 4;
      let y = ((dst[base] ?? 0) - 0.5) * contrastFactor + 0.5 + brightness;
      y = y < 0 ? 0 : y > 1 ? 1 : y;
      if (applyGamma) {
        y = Math.pow(y, invGamma);
      }
      y = y < 0 ? 0 : y > 1 ? 1 : y;
      if (invert) {
        y = 1 - y;
      }
      dst[base] = y;
    }

    return dst;
  }

  private computeGridDims(): { cols: number; rows: number } {
    const m = this.atlas.getMetrics();
    const mediaDims =
      this.fitToMediaAspect && this.sourceKind === 'media'
        ? this.media.getSourceDimensions()
        : null;
    if (mediaDims) {
      const { cols, rows } = computeMediaGridDims({
        containerCssW: this.containerCssW,
        containerCssH: this.containerCssH,
        mediaWidth: mediaDims.width,
        mediaHeight: mediaDims.height,
        cellAspect: m.aspectRatio,
        cellWidthCss: m.cellWidthPx / Math.max(1, this.dpr),
        minCellWidthCss: this.containerCssW < 768 ? 4 : 3,
        fitMode: this.grading.fitMode,
      });
      return { cols, rows };
    }
    return {
      cols: Math.max(1, Math.floor(this.canvas.width / Math.max(1, m.cellWidthPx))),
      rows: Math.max(1, Math.floor(this.canvas.height / Math.max(1, m.cellHeightPx))),
    };
  }

  private seekVideoDeterministically(
    video: HTMLVideoElement,
    targetSec: number
  ): Promise<void> {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSec;
    const clamped = Math.max(0, Math.min(duration, targetSec));
    if (Math.abs(video.currentTime - clamped) <= 0.001) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        video.removeEventListener('seeked', finish);
        resolve();
      };
      video.addEventListener('seeked', finish, { once: true });
      video.currentTime = clamped;
      setTimeout(finish, 2000);
    });
  }

  private scheduleUiNotify(): void {
    if (this.uiNotifyRafId !== null) return;
    this.uiNotifyRafId = requestAnimationFrame(() => {
      this.uiNotifyRafId = null;
      this.snapshot = this.buildSnapshot();
      for (const listener of this.listeners) {
        listener();
      }
    });
  }

  private buildSnapshot(): AsciiEngineSnapshot {
    const metrics = this.atlas.getMetrics();
    const { cols, rows } = this.computeGridDims();
    const mediaDims = this.sourceKind === 'media' ? this.media.getSourceDimensions() : null;
    const activeStyleId =
      this.sourceKind === 'generative'
        ? this.activePlugin?.id ?? null
        : this.activeRealtimePlugin?.id ?? null;

    return {
      sourceKind: this.sourceKind,
      activeStyleId,
      activeGenerativeId: this.activePlugin?.id ?? null,
      backendTier: this.renderer.isUsingFallback2d()
        ? 'canvas2d-fallback'
        : 'webgl2-instanced',
      isPlaying: this.isPlaying,
      isWebcamActive: this.media.isWebcamActive(),
      isVideoOrWebcam: this.media.isVideoOrWebcam(),
      hasMediaInput: this.media.hasInput(),
      activeSampleId: this.activeSampleId,
      isContextLost: !this.renderer.canRender(),
      mediaRevision: this.mediaRevision,
      fps: this.currentFps,
      cols,
      rows,
      mediaWidth: mediaDims?.width ?? 0,
      mediaHeight: mediaDims?.height ?? 0,
      aspectRatio: metrics.aspectRatio,
      fontSize: metrics.fontSizeCssPx,
      ramp: this.rampString,
      sortedDenseRamp: this.sortedDenseRamp ?? resolveRampChars('dense'),
      filterMode: this.filterMode,
      grading: this.grading,
      palette: this.palette,
      postFx: this.postFx,
      realtimeParams: this.realtimeParams,
      generativeParams: this.generativeParams,
      autoMode: this.autoMode,
      autoStatus: this.autoStatus,
      autoTune: this.autoTune,
      autoParams: this.autoParams,
    };
  }
}
