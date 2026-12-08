'use client';

/**
 * React 18/19 Hook bridging imperative `AsciiEngine` to declarative Studio UI
 * via `useSyncExternalStore`, `ResizeObserver`, and pointer-to-grid mapping.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import type {
  AudioAnalyzer,
  AudioAnalyzerState,
} from '../engine/audio/AudioAnalyzer';
import { AsciiEngine } from '../engine/core/AsciiEngine';
import {
  REALTIME_STYLE_SAMPLE_IDS,
  REALTIME_STYLE_SAMPLE_PATHS,
  createProceduralSampleCanvas,
  getCuratedSampleById,
  loadSampleImageByUrl,
  loadSampleVideoByUrl,
  loadStyleSampleImage,
  type SamplePresetId,
} from '../engine/realtime/samplePresets';
import type {
  AsciiEngineSnapshot,
  AtlasFilterMode,
  MediaGradingParams,
  PaletteConfig,
  PostFxUniforms,
} from '../engine/core/types';
import { exportPng, exportVideo, type VideoExportResult } from '../engine/export/MediaCaptureExporter';
import { exportSvg } from '../engine/export/SvgVectorExporter';
import { exportAnsiTrueColor, exportPlainText } from '../engine/export/TextAnsiExporter';
import { DEFAULT_MEDIA_GRADING } from '../engine/realtime/MediaPipeline';
import {
  autoTune,
  smoothAutoTuneEstimate,
  type AutoTuneReport,
} from '../engine/realtime/autoTune';
import type { AutoTuneResult } from '../engine/realtime/preprocessPipeline';
import { getStyleById } from '../registry';
import type { UniformValue } from '../registry/types';

export type { SamplePresetId };

export type ExportArtifactRequest =
  | { readonly format: 'txt' }
  | { readonly format: 'ans' }
  | { readonly format: 'svg' }
  | { readonly format: 'png'; readonly scaleFactor?: number }
  | {
      readonly format: 'video';
      readonly durationMs: number;
      readonly fps?: number;
      readonly onProgress?: (progress01: number) => void;
      readonly signal?: AbortSignal;
    };

export type ExportArtifactResult =
  | { readonly format: 'txt'; readonly content: string }
  | { readonly format: 'ans'; readonly content: string }
  | { readonly format: 'svg'; readonly content: string }
  | { readonly format: 'png'; readonly blob: Blob }
  | ({ readonly format: 'video' } & VideoExportResult);

const DEFAULT_AUDIO_STATE: AudioAnalyzerState = {
  active: false,
  source: 'none',
  label: null,
  rms: 0,
};

const MAX_MEDIA_FILE_BYTES = 64 * 1024 * 1024; // 64 MB upload ceiling
const MAX_MEDIA_DIM_PX = 8192; // 8K per-side decode ceiling (main-thread DoS guard)

function formatDevicePermissionError(
  err: unknown,
  kind: 'camera' | 'microphone'
): Error {
  const label = kind === 'camera' ? 'Camera' : 'Microphone';
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return new Error(
      `${label} permission was denied. Enable ${kind} access in browser site settings and retry.`
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new Error(`No ${kind} device was detected on this system.`);
  }
  if (name === 'NotReadableError') {
    return new Error(`${label} is currently busy or locked by another application.`);
  }
  return err instanceof Error
    ? err
    : new Error(`Unable to access ${kind}.`);
}

const SERVER_SNAPSHOT: AsciiEngineSnapshot = {
  sourceKind: 'media',
  activeStyleId: 'classic-density',
  activeGenerativeId: null,
  backendTier: 'webgl2-instanced',
  isPlaying: false,
  isWebcamActive: false,
  isVideoOrWebcam: false,
  hasMediaInput: false,
  activeSampleId: 'natya-portrait',
  isContextLost: false,
  mediaRevision: 0,
  fps: 0,
  cols: 80,
  rows: 40,
  mediaWidth: 0,
  mediaHeight: 0,
  aspectRatio: 0.6,
  fontSize: 7,
  ramp: ' .:-=+*#%@',
  sortedDenseRamp:
    " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  filterMode: 'linear',
  grading: DEFAULT_MEDIA_GRADING,
  palette: {
    colorMode: 'source',
    fgRgba: [240, 245, 240, 255],
    bgRgba: [0, 0, 0, 255],
  },
  postFx: {
    crtScanlineIntensity: 0,
    crtScanlineDensity: 1.5,
    bloomIntensity: 0,
    bloomThreshold: 0.55,
    backdropOpacity: 0,
  },
  realtimeParams: {},
  generativeParams: {},
  autoMode: true,
  autoStatus: 'auto',
  autoTune: null,
  autoParams: null,
};

export function useAsciiEngine(initialStyleId = 'classic-density') {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AsciiEngine | null>(null);
  const pendingStyleIdRef = useRef<string | null>(null);
  const activeStyleIdRef = useRef<string | null>(null);
  const lastRealtimeStyleIdRef = useRef<string>(initialStyleId);
  const hasCustomMediaRef = useRef(false);
  const sampleRequestSeqRef = useRef(0);
  const audioAnalyzerRef = useRef<AudioAnalyzer | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const ownedBitmapRef = useRef<ImageBitmap | null>(null);
  const ownedVideoElRef = useRef<HTMLVideoElement | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const webcamAutoTimerRef = useRef<number | null>(null);
  const webcamEstimateRef = useRef<AutoTuneReport | null>(null);
  const activeAutoMediaRef = useRef<HTMLImageElement | ImageBitmap | HTMLCanvasElement | HTMLVideoElement | null>(null);
  const pointerDownRef = useRef(false);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const [audioState, setAudioState] = useState<AudioAnalyzerState>(DEFAULT_AUDIO_STATE);

  const revokeObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const closeOwnedBitmap = useCallback(() => {
    if (ownedBitmapRef.current) {
      ownedBitmapRef.current.close();
      ownedBitmapRef.current = null;
    }
  }, []);

  const disposeOwnedVideo = useCallback(() => {
    if (ownedVideoElRef.current) {
      const v = ownedVideoElRef.current;
      v.pause();
      v.removeAttribute('src');
      v.load();
      ownedVideoElRef.current = null;
    }
  }, []);

  const stopWebcamStream = useCallback(() => {
    if (webcamAutoTimerRef.current !== null) {
      window.clearInterval(webcamAutoTimerRef.current);
      webcamAutoTimerRef.current = null;
    }
    webcamEstimateRef.current = null;
    if (webcamStreamRef.current) {
      for (const track of webcamStreamRef.current.getTracks()) {
        track.stop();
      }
      webcamStreamRef.current = null;
    }
  }, []);

  const applySampleOrLiveAutoTune = useCallback(
    (
      engine: AsciiEngine,
      sampleId: string | null,
      mediaSource: HTMLImageElement | ImageBitmap | HTMLCanvasElement | HTMLVideoElement | null,
      reqSeq: number
    ) => {
      activeAutoMediaRef.current = mediaSource;
      const asset = sampleId ? getCuratedSampleById(sampleId) : undefined;
      if (asset?.autoTune && asset.recommendedParams) {
        engine.applyAutoTuneReport({
          tune: asset.autoTune,
          params: asset.recommendedParams,
        });
        return;
      }
      if (!mediaSource) {
        engine.clearAutoTuneReport();
        return;
      }
      void autoTune(mediaSource)
        .then((report) => {
          if (sampleRequestSeqRef.current === reqSeq && engineRef.current === engine) {
            engine.applyAutoTuneReport(report);
          }
        })
        .catch(() => {});
    },
    []
  );

  // Initialize AsciiEngine + ResizeObserver
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const engine = new AsciiEngine(canvas, {
      fontSizeCssPx: 7,
      dpr,
      fitToMediaAspect: true,
    });
    engineRef.current = engine;
    engine.setRerunAutoHandler(() => {
      const snap = engine.getSnapshot();
      const seq = ++sampleRequestSeqRef.current;
      applySampleOrLiveAutoTune(engine, snap.activeSampleId, activeAutoMediaRef.current, seq);
    });

    const targetStyleId = pendingStyleIdRef.current ?? initialStyleId;
    pendingStyleIdRef.current = null;
    const initialPlugin = getStyleById(targetStyleId) ?? getStyleById(initialStyleId);
    engine.setMediaInput(createProceduralSampleCanvas('calibration'), 'calibration');
    if (initialPlugin) {
      activeStyleIdRef.current = initialPlugin.id;
      if (initialPlugin.mode === 'realtime') {
        lastRealtimeStyleIdRef.current = initialPlugin.id;
      }
      engine.setStylePlugin(initialPlugin);
      if (
        initialPlugin.mode === 'realtime' &&
        REALTIME_STYLE_SAMPLE_PATHS[initialPlugin.id]
      ) {
        const reqSeq = ++sampleRequestSeqRef.current;
        const mappedSampleId = REALTIME_STYLE_SAMPLE_IDS[initialPlugin.id] ?? null;
        void loadStyleSampleImage(initialPlugin.id).then((img) => {
          if (
            !cancelled &&
            img &&
            !hasCustomMediaRef.current &&
            sampleRequestSeqRef.current === reqSeq &&
            engineRef.current === engine
          ) {
            engine.setMediaInput(img, mappedSampleId);
            applySampleOrLiveAutoTune(engine, mappedSampleId, img, reqSeq);
          }
        });
      }
    }

    const syncSize = (): void => {
      const rect = container.getBoundingClientRect();
      const nextDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      if (rect.width > 0 && rect.height > 0) {
        engine.resize(rect.width, rect.height, nextDpr);
      }
    };

    syncSize();
    const observer = new ResizeObserver(() => {
      syncSize();
    });
    observer.observe(container);

    let cancelled = false;
    void engine.refreshFonts().then((rebuilt) => {
      if (!cancelled && rebuilt) {
        syncSize();
      }
    });

    return () => {
      cancelled = true;
      observer.disconnect();
      engine.setRerunAutoHandler(null);
      audioAnalyzerRef.current?.dispose();
      audioAnalyzerRef.current = null;
      stopWebcamStream();
      revokeObjectUrl();
      engine.dispose();
      disposeOwnedVideo();
      closeOwnedBitmap();
      engineRef.current = null;
    };
  }, [
    applySampleOrLiveAutoTune,
    closeOwnedBitmap,
    disposeOwnedVideo,
    initialStyleId,
    revokeObjectUrl,
    stopWebcamStream,
  ]);

  const subscribe = useCallback((listener: () => void) => {
    const engine = engineRef.current;
    if (!engine) return () => {};
    return engine.subscribe(listener);
  }, []);

  const getSnapshot = useCallback((): AsciiEngineSnapshot => {
    return engineRef.current?.getSnapshot() ?? SERVER_SNAPSHOT;
  }, []);

  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => SERVER_SNAPSHOT
  );

  // --- Action Handlers ---

  const ensureRealtimeTarget = useCallback((engine: AsciiEngine) => {
    const snap = engine.getSnapshot();
    if (snap.sourceKind === 'media' && snap.activeStyleId) return;
    const target =
      getStyleById(lastRealtimeStyleIdRef.current) ?? getStyleById('classic-density');
    if (target && target.mode === 'realtime') {
      activeStyleIdRef.current = target.id;
      engine.setStylePlugin(target);
      if (typeof window !== 'undefined' && window.location.pathname === '/') {
        window.history.replaceState(null, '', `/?style=${encodeURIComponent(target.id)}`);
      }
    }
  }, []);

  const setStyle = useCallback(
    (styleId: string, options?: { readonly fromUrl?: boolean; readonly syncUrl?: boolean }) => {
      const plugin = getStyleById(styleId);
      if (!plugin) return;

      if (options?.fromUrl && activeStyleIdRef.current === plugin.id) {
        return;
      }

      if (plugin.mode === 'realtime') {
        lastRealtimeStyleIdRef.current = plugin.id;
      }

      const engine = engineRef.current;
      if (!engine) {
        pendingStyleIdRef.current = plugin.id;
        activeStyleIdRef.current = plugin.id;
        return;
      }

      activeStyleIdRef.current = plugin.id;

      if (
        options?.syncUrl !== false &&
        !options?.fromUrl &&
        typeof window !== 'undefined' &&
        window.location.pathname === '/'
      ) {
        const nextUrl = `/?style=${encodeURIComponent(plugin.id)}`;
        if (window.location.search !== `?style=${encodeURIComponent(plugin.id)}`) {
          window.history.replaceState(null, '', nextUrl);
        }
      }

      if (plugin.mode === 'realtime' && !engine.getSnapshot().hasMediaInput) {
        engine.setMediaInput(createProceduralSampleCanvas('calibration'), 'calibration');
      }
      engine.setStylePlugin(plugin);

      if (
        plugin.mode === 'realtime' &&
        !hasCustomMediaRef.current &&
        REALTIME_STYLE_SAMPLE_PATHS[plugin.id]
      ) {
        const reqSeq = ++sampleRequestSeqRef.current;
        const mappedSampleId = REALTIME_STYLE_SAMPLE_IDS[plugin.id] ?? null;
        void loadStyleSampleImage(plugin.id).then((img) => {
          if (
            img &&
            !hasCustomMediaRef.current &&
            sampleRequestSeqRef.current === reqSeq &&
            engineRef.current === engine &&
            engine.getSnapshot().activeStyleId === plugin.id
          ) {
            engine.setMediaInput(img, mappedSampleId);
            applySampleOrLiveAutoTune(engine, mappedSampleId, img, reqSeq);
          }
        });
      }
    },
    [applySampleOrLiveAutoTune]
  );

  const updateUniform = useCallback((id: string, value: UniformValue) => {
    engineRef.current?.updateUniform(id, value);
  }, []);

  const loadSamplePreset = useCallback(
    (presetId: SamplePresetId) => {
      const engine = engineRef.current;
      if (!engine) return;
      const reqSeq = ++sampleRequestSeqRef.current;
      hasCustomMediaRef.current = true;
      stopWebcamStream();
      revokeObjectUrl();
      ensureRealtimeTarget(engine);
      const canvas = createProceduralSampleCanvas(presetId);
      engine.setMediaInput(canvas, presetId);
      applySampleOrLiveAutoTune(engine, null, canvas, reqSeq);
      disposeOwnedVideo();
      closeOwnedBitmap();
    },
    [
      applySampleOrLiveAutoTune,
      closeOwnedBitmap,
      disposeOwnedVideo,
      ensureRealtimeTarget,
      revokeObjectUrl,
      stopWebcamStream,
    ]
  );

  const loadCuratedSample = useCallback(
    async (sampleId: string): Promise<void> => {
      const engine = engineRef.current;
      if (!engine) return;
      const asset = getCuratedSampleById(sampleId);
      if (!asset) {
        throw new Error(`Unknown sample preset: "${sampleId}"`);
      }

      if (asset.category === 'procedural') {
        loadSamplePreset(asset.id as SamplePresetId);
        return;
      }

      const reqSeq = ++sampleRequestSeqRef.current;

      if (asset.category === 'image') {
        const img = await loadSampleImageByUrl(asset.src);
        if (!img) {
          throw new Error(`Failed to load sample image: ${asset.label}`);
        }
        if (sampleRequestSeqRef.current !== reqSeq || engineRef.current !== engine) {
          return;
        }
        hasCustomMediaRef.current = true;
        stopWebcamStream();
        revokeObjectUrl();
        ensureRealtimeTarget(engine);
        engine.setMediaInput(img, asset.id);
        applySampleOrLiveAutoTune(engine, asset.id, img, reqSeq);
        disposeOwnedVideo();
        closeOwnedBitmap();
        return;
      }

      const video = await loadSampleVideoByUrl(asset.src);
      if (sampleRequestSeqRef.current !== reqSeq || engineRef.current !== engine) {
        video.pause();
        video.removeAttribute('src');
        video.load();
        return;
      }
      hasCustomMediaRef.current = true;
      stopWebcamStream();
      revokeObjectUrl();
      ensureRealtimeTarget(engine);

      if (asset.defaultStyleId) {
        const presetPlugin = getStyleById(asset.defaultStyleId);
        if (presetPlugin) {
          activeStyleIdRef.current = presetPlugin.id;
          lastRealtimeStyleIdRef.current = presetPlugin.id;
          engine.setStylePlugin(presetPlugin, asset.defaultStyleParams);
          if (presetPlugin.id === 'poster-glyph') {
            engine.setPalette({
              colorMode: 'source',
              fgRgba: [255, 255, 255, 255],
              bgRgba: [0, 0, 0, 255],
            });
          }
        }
      }
      engine.clearAutoTuneReport();
      activeAutoMediaRef.current = video;
      engine.setMediaInput(video, asset.id);
      disposeOwnedVideo();
      ownedVideoElRef.current = video;
      closeOwnedBitmap();
    },
    [
      applySampleOrLiveAutoTune,
      closeOwnedBitmap,
      disposeOwnedVideo,
      ensureRealtimeTarget,
      loadSamplePreset,
      revokeObjectUrl,
      stopWebcamStream,
    ]
  );

  const loadMediaFile = useCallback(
    async (file: File): Promise<void> => {
      const engine = engineRef.current;
      if (!engine) return;

      if (file.size > MAX_MEDIA_FILE_BYTES) {
        throw new Error(
          `File too large (${(file.size / 1048576).toFixed(1)} MB). Maximum allowed size is 64 MB.`
        );
      }

      if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
        throw new Error(
          `Unsupported file type (${file.type || 'unknown'}). Upload or drop an image or video file.`
        );
      }

      const url = URL.createObjectURL(file);

      try {
        if (file.type.startsWith('video/')) {
          const video = document.createElement('video');
          video.src = url;
          video.loop = true;
          video.muted = true;
          video.playsInline = true;
          video.preload = 'auto';

          await new Promise<void>((resolve, reject) => {
            video.onloadeddata = () => {
              if (video.videoWidth > MAX_MEDIA_DIM_PX || video.videoHeight > MAX_MEDIA_DIM_PX) {
                reject(
                  new Error(
                    `Video resolution ${video.videoWidth}×${video.videoHeight} exceeds the ${MAX_MEDIA_DIM_PX}px per-side limit.`
                  )
                );
                return;
              }
              resolve();
            };
            video.onerror = () => reject(new Error(`Failed to decode video: ${file.name}`));
          });

          await video.play().catch(() => {});
          const reqSeq = ++sampleRequestSeqRef.current;
          hasCustomMediaRef.current = true;
          stopWebcamStream();
          revokeObjectUrl();
          objectUrlRef.current = url;
          ensureRealtimeTarget(engine);
          engine.setMediaInput(video, null);
          applySampleOrLiveAutoTune(engine, null, video, reqSeq);
          disposeOwnedVideo();
          ownedVideoElRef.current = video;
          closeOwnedBitmap();
          return;
        }

        const img = new Image();
        img.src = url;
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error(`Failed to decode image: ${file.name}`));
        });

        // Bounded decode: cap oversized rasters to the 8K per-side ceiling. SVGs
        // and sources without intrinsic dimensions must skip the resize path —
        // naturalWidth === 0 would otherwise force an 8192² decode target.
        const isVector = file.type === 'image/svg+xml';
        const hasDims = img.naturalWidth > 0 && img.naturalHeight > 0;
        const oversized =
          hasDims && (img.naturalWidth > MAX_MEDIA_DIM_PX || img.naturalHeight > MAX_MEDIA_DIM_PX);
        const bitmap =
          !isVector && oversized && hasDims
            ? await createImageBitmap(file, {
                resizeWidth: Math.min(img.naturalWidth, MAX_MEDIA_DIM_PX),
                resizeHeight: Math.min(img.naturalHeight, MAX_MEDIA_DIM_PX),
                resizeQuality: 'medium',
                imageOrientation: 'from-image',
              }).catch(() =>
                createImageBitmap(img, {
                  resizeWidth: Math.min(img.naturalWidth, MAX_MEDIA_DIM_PX),
                  resizeHeight: Math.min(img.naturalHeight, MAX_MEDIA_DIM_PX),
                  resizeQuality: 'medium',
                })
              )
            : !isVector
              ? await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() =>
                  createImageBitmap(img)
                )
              : await createImageBitmap(img);

        const reqSeq = ++sampleRequestSeqRef.current;
        hasCustomMediaRef.current = true;
        stopWebcamStream();
        revokeObjectUrl();
        objectUrlRef.current = url;
        ensureRealtimeTarget(engine);
        engine.setMediaInput(bitmap, null);
        applySampleOrLiveAutoTune(engine, null, bitmap, reqSeq);
        disposeOwnedVideo();
        closeOwnedBitmap();
        ownedBitmapRef.current = bitmap;
      } catch (err) {
        URL.revokeObjectURL(url);
        throw err;
      }
    },
    [
      applySampleOrLiveAutoTune,
      closeOwnedBitmap,
      disposeOwnedVideo,
      ensureRealtimeTarget,
      revokeObjectUrl,
      stopWebcamStream,
    ]
  );

  const toggleWebcam = useCallback(async (): Promise<void> => {
    const engine = engineRef.current;
    if (!engine) return;

    if (webcamStreamRef.current) {
      stopWebcamStream();
      hasCustomMediaRef.current = false;
      const activeId = engine.getSnapshot().activeStyleId ?? 'classic-density';
      if (REALTIME_STYLE_SAMPLE_PATHS[activeId]) {
        const reqSeq = ++sampleRequestSeqRef.current;
        const mappedSampleId = REALTIME_STYLE_SAMPLE_IDS[activeId] ?? null;
        void loadStyleSampleImage(activeId).then((img) => {
          if (
            img &&
            !hasCustomMediaRef.current &&
            sampleRequestSeqRef.current === reqSeq &&
            engineRef.current === engine
          ) {
            engine.setMediaInput(img, mappedSampleId);
            applySampleOrLiveAutoTune(engine, mappedSampleId, img, reqSeq);
          } else if (engineRef.current === engine && !engine.getSnapshot().hasMediaInput) {
            const fallback = createProceduralSampleCanvas('calibration');
            engine.setMediaInput(fallback, 'calibration');
            applySampleOrLiveAutoTune(engine, null, fallback, reqSeq);
          }
        });
      } else {
        const fallback = createProceduralSampleCanvas('calibration');
        engine.setMediaInput(fallback, 'calibration');
        applySampleOrLiveAutoTune(engine, null, fallback, sampleRequestSeqRef.current);
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Webcam access is unavailable in this browser context.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: false,
      });
    } catch (err) {
      throw formatDevicePermissionError(err, 'camera');
    }
    const camSeq = ++sampleRequestSeqRef.current;
    hasCustomMediaRef.current = true;
    revokeObjectUrl();
    webcamStreamRef.current = stream;
    ensureRealtimeTarget(engine);
    engine.setMediaInput(stream, null);
    disposeOwnedVideo();
    closeOwnedBitmap();

    // Running webcam Auto-Tune estimate capped at <= 2x/sec (every 550ms) to prevent luminance pumping
    let inFlight = false;
    webcamAutoTimerRef.current = window.setInterval(() => {
      const activeEngine = engineRef.current;
      if (!activeEngine || inFlight || sampleRequestSeqRef.current !== camSeq) return;
      const snap = activeEngine.getSnapshot();
      if (!snap.isWebcamActive || !snap.autoMode) return;
      const vEl = activeEngine.getMediaVideoElement();
      if (!vEl || vEl.readyState < 2 || vEl.videoWidth <= 0) return;

      activeAutoMediaRef.current = vEl;
      inFlight = true;
      void autoTune(vEl)
        .then((report) => {
          if (sampleRequestSeqRef.current !== camSeq || engineRef.current !== activeEngine) return;
          const smoothed = smoothAutoTuneEstimate(webcamEstimateRef.current, report, 0.35);
          webcamEstimateRef.current = smoothed;
          activeEngine.applyAutoTuneReport(smoothed, {
            preserveMode: true,
            isLiveUpdate: true,
          });
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, 550);
  }, [
    applySampleOrLiveAutoTune,
    closeOwnedBitmap,
    disposeOwnedVideo,
    ensureRealtimeTarget,
    revokeObjectUrl,
    stopWebcamStream,
  ]);

  const getAudioAnalyzer = useCallback(async (): Promise<AudioAnalyzer> => {
    if (!audioAnalyzerRef.current) {
      const { AudioAnalyzer: AnalyzerCtor } = await import('../engine/audio/AudioAnalyzer');
      if (!audioAnalyzerRef.current) {
        audioAnalyzerRef.current = new AnalyzerCtor();
      }
    }
    return audioAnalyzerRef.current;
  }, []);

  const stopAudio = useCallback(() => {
    const analyzer = audioAnalyzerRef.current;
    const next = analyzer ? analyzer.stop() : DEFAULT_AUDIO_STATE;
    setAudioState(next);
    engineRef.current?.setAudioBands(0, 0, 0, 0);
  }, []);

  const ensureAudioGenerativeTarget = useCallback((engine: AsciiEngine) => {
    const snap = engine.getSnapshot();
    const active = snap.activeStyleId ? getStyleById(snap.activeStyleId) : undefined;
    const isAudioCapable =
      snap.sourceKind === 'generative' &&
      active !== undefined &&
      active.mode !== 'realtime' &&
      Boolean(active.supportsAudio);

    if (!isAudioCapable) {
      const spectral = getStyleById('audio-spectral');
      if (spectral) {
        activeStyleIdRef.current = spectral.id;
        engine.setStylePlugin(spectral);
        if (typeof window !== 'undefined' && window.location.pathname === '/') {
          window.history.replaceState(null, '', `/?style=${encodeURIComponent(spectral.id)}`);
        }
      }
    }
    engine.setPlaying(true);
  }, []);

  const toggleAudioMic = useCallback(async (): Promise<void> => {
    const engine = engineRef.current;
    if (!engine) return;
    const analyzer = await getAudioAnalyzer();

    if (analyzer.getState().source === 'mic' && analyzer.getState().active) {
      stopAudio();
      return;
    }

    try {
      const next = await analyzer.startMicrophone((bands) => {
        engineRef.current?.setAudioBands(bands[0], bands[1], bands[2], bands[3]);
      });
      setAudioState(next);
      ensureAudioGenerativeTarget(engine);
    } catch (err) {
      throw formatDevicePermissionError(err, 'microphone');
    }
  }, [ensureAudioGenerativeTarget, getAudioAnalyzer, stopAudio]);

  const loadAudioFile = useCallback(
    async (file: File): Promise<void> => {
      const engine = engineRef.current;
      if (!engine) return;
      const analyzer = await getAudioAnalyzer();

      const next = await analyzer.startAudioFile(file, (bands) => {
        engineRef.current?.setAudioBands(bands[0], bands[1], bands[2], bands[3]);
      });
      setAudioState(next);
      ensureAudioGenerativeTarget(engine);
    },
    [ensureAudioGenerativeTarget, getAudioAnalyzer]
  );

  const setGridResolution = useCallback((cols: number) => {
    engineRef.current?.setGridResolution(cols);
  }, []);

  const setFontSize = useCallback((fontSizePx: number) => {
    engineRef.current?.setFontSize(fontSizePx);
  }, []);

  const setRamp = useCallback((ramp: string, sortByDensity = false) => {
    engineRef.current?.setRamp(ramp, sortByDensity);
  }, []);

  const sortRampByVisualDensity = useCallback((): string => {
    return engineRef.current?.sortActiveRampByVisualDensity() ?? '';
  }, []);

  const setGrading = useCallback((partial: Partial<MediaGradingParams>) => {
    engineRef.current?.setGrading(partial);
  }, []);

  const setPalette = useCallback((partial: Partial<PaletteConfig>) => {
    engineRef.current?.setPalette(partial);
  }, []);

  const setPostFx = useCallback((partial: Partial<PostFxUniforms>) => {
    engineRef.current?.setPostFx(partial);
  }, []);

  const setFilterMode = useCallback((mode: AtlasFilterMode) => {
    engineRef.current?.setFilterMode(mode);
  }, []);

  const setAutoMode = useCallback((enabled: boolean) => {
    engineRef.current?.setAutoMode(enabled);
  }, []);

  const setAutoTuneOverride = useCallback((partial: Partial<AutoTuneResult>) => {
    engineRef.current?.setAutoTuneOverride(partial);
  }, []);

  const rerunAutoTune = useCallback(() => {
    engineRef.current?.rerunAutoTune();
  }, []);

  const togglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setPlaying(!engine.getSnapshot().isPlaying);
  }, []);

  const resetSimulation = useCallback(() => {
    engineRef.current?.resetSeed();
  }, []);

  const resetStyle = useCallback(() => {
    engineRef.current?.resetActiveStyle();
  }, []);

  const renderCompareSource = useCallback((targetCanvas: HTMLCanvasElement): boolean => {
    return engineRef.current?.renderCompareSource(targetCanvas) ?? false;
  }, []);

  const exportArtifact = useCallback(
    async (request: ExportArtifactRequest): Promise<ExportArtifactResult> => {
      const engine = engineRef.current;
      if (!engine) {
        throw new Error('ASCII Engine is not initialized.');
      }

      switch (request.format) {
        case 'txt': {
          const cellBuffer = engine.captureCellBuffer();
          return { format: 'txt', content: exportPlainText(cellBuffer) };
        }
        case 'ans': {
          const cellBuffer = engine.captureCellBuffer();
          return { format: 'ans', content: exportAnsiTrueColor(cellBuffer) };
        }
        case 'svg': {
          const cellBuffer = engine.captureCellBuffer();
          const metrics = engine.getAtlasMetrics();
          const snap = engine.getSnapshot();
          return {
            format: 'svg',
            content: exportSvg(cellBuffer, metrics, snap.palette),
          };
        }
        case 'png': {
          const blob = await exportPng(engine, request.scaleFactor ?? 2);
          return { format: 'png', blob };
        }
        case 'video': {
          const result = await exportVideo(
            engine,
            request.durationMs,
            request.fps ?? 30,
            request.onProgress,
            request.signal
          );
          return { format: 'video', ...result };
        }
      }
    },
    []
  );

  // --- Pointer Forwarding to Grid Coordinates ---

  const forwardPointer = useCallback(
    (event: ReactPointerEvent<HTMLElement>, isDownEvent: boolean) => {
      const engine = engineRef.current;
      const canvas = canvasRef.current;
      if (!engine || !canvas) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const normX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      const normY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));

      const prev = lastPointerPosRef.current;
      const speed = prev
        ? Math.hypot(normX - prev.x, normY - prev.y)
        : 0;
      lastPointerPosRef.current = { x: normX, y: normY };

      const isActive = pointerDownRef.current || isDownEvent;
      engine.setPointer(normX, normY, isActive, speed);
      engine.setPointerHover(true, normX, normY);

      if (isActive) {
        const snap = engine.getSnapshot();
        const gridX = Math.floor(normX * snap.cols);
        const gridY = Math.floor(normY * snap.rows);
        engine.injectPointerDrop(gridX, gridY, 3);
      }
    },
    []
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      pointerDownRef.current = true;
      forwardPointer(event, true);
    },
    [forwardPointer]
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      forwardPointer(event, false);
    },
    [forwardPointer]
  );

  const onPointerUp = useCallback(() => {
    pointerDownRef.current = false;
    const last = lastPointerPosRef.current;
    if (last && engineRef.current) {
      engineRef.current.setPointer(last.x, last.y, false, 0);
    }
  }, []);

  return {
    containerRef,
    canvasRef,
    snapshot,
    audioState,
    setStyle,
    updateUniform,
    loadMediaFile,
    loadSamplePreset,
    loadCuratedSample,
    toggleWebcam,
    toggleAudioMic,
    loadAudioFile,
    stopAudio,
    setGridResolution,
    setFontSize,
    setRamp,
    sortRampByVisualDensity,
    setGrading,
    setPalette,
    setPostFx,
    setFilterMode,
    setAutoMode,
    setAutoTuneOverride,
    rerunAutoTune,
    togglePlay,
    resetSimulation,
    resetStyle,
    renderCompareSource,
    exportArtifact,
    onPointerDown,
    onPointerMove,
    onPointerUp,
  };
}
