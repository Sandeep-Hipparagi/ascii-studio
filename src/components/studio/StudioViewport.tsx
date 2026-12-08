'use client';

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  Play,
  Pause,
  Camera,
  CameraOff,
  Mic,
  MicOff,
  Music,
  VolumeX,
  RotateCcw,
  Upload,
  Download,
  Image as ImageIcon,
  SplitSquareHorizontal,
} from 'lucide-react';

import type { AudioAnalyzerState } from '../../engine/audio/AudioAnalyzer';
import { computeContainRect } from '../../engine/core/gridSizing';
import type { AsciiEngineSnapshot } from '../../engine/core/types';
import {
  CURATED_SAMPLE_ASSETS,
  type CuratedSampleAsset,
  type CuratedSampleCategory,
} from '../../engine/realtime/samplePresets';
import type { SamplePresetId } from '../../hooks/useAsciiEngine';

const SAMPLE_MENU_SECTIONS: readonly {
  readonly category: CuratedSampleCategory;
  readonly heading: string;
}[] = [
  { category: 'image', heading: 'Curated Images' },
  { category: 'video', heading: 'Motion Loops' },
  { category: 'procedural', heading: 'Procedural Generators' },
] as const;

const SAMPLES_BY_CATEGORY: Readonly<Record<CuratedSampleCategory, readonly CuratedSampleAsset[]>> = {
  image: CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'image'),
  video: CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'video'),
  procedural: CURATED_SAMPLE_ASSETS.filter((a) => a.category === 'procedural'),
};

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;

export interface StudioViewportProps {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly snapshot: AsciiEngineSnapshot;
  readonly audioState: AudioAnalyzerState;
  readonly onTogglePlay: () => void;
  readonly onToggleWebcam: () => Promise<void>;
  readonly onToggleAudioMic: () => Promise<void>;
  readonly onLoadAudioFile: (file: File) => Promise<void>;
  readonly onStopAudio: () => void;
  readonly onLoadFile: (file: File) => Promise<void>;
  readonly onLoadSamplePreset: (presetId: SamplePresetId) => void;
  readonly onLoadCuratedSample: (sampleId: string) => Promise<void>;
  readonly onRenderCompareSource: (targetCanvas: HTMLCanvasElement) => boolean;
  readonly onResetSimulation: () => void;
  readonly onOpenExport: () => void;
  readonly onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: () => void;
}

export function StudioViewport({
  containerRef,
  canvasRef,
  snapshot,
  audioState,
  onTogglePlay,
  onToggleWebcam,
  onToggleAudioMic,
  onLoadAudioFile,
  onStopAudio,
  onLoadFile,
  onLoadSamplePreset,
  onLoadCuratedSample,
  onRenderCompareSource,
  onResetSimulation,
  onOpenExport,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: StudioViewportProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const samplesMenuRef = useRef<HTMLDivElement | null>(null);
  const samplesButtonRef = useRef<HTMLButtonElement | null>(null);
  const samplesPopoverRef = useRef<HTMLDivElement | null>(null);
  const compareCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const splitDragRef = useRef<number | null>(null);
  const viewRef = useRef<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });

  const [isDragging, setIsDragging] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 360,
  });

  // Paste-from-clipboard image / video / audio support
  useEffect(() => {
    const handlePaste = async (e: globalThis.ClipboardEvent): Promise<void> => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      const data = e.clipboardData;
      if (!data) return;

      let file: File | null = data.files?.[0] ?? null;
      if (!file && data.items) {
        for (let i = 0; i < data.items.length; i += 1) {
          const item = data.items[i];
          if (item && item.kind === 'file') {
            file = item.getAsFile();
            if (file) break;
          }
        }
      }
      if (!file) return;

      e.preventDefault();
      setMediaError(null);
      setMediaNotice(null);

      try {
        if (file.type.startsWith('audio/')) {
          await onLoadAudioFile(file);
          setMediaNotice(`Loaded pasted audio: ${file.name || 'clipboard audio'}`);
        } else {
          await onLoadFile(file);
          setMediaRevision((r) => r + 1);
          setMediaNotice(`Loaded pasted ${file.type.startsWith('video/') ? 'video' : 'image'} from clipboard`);
        }
        window.setTimeout(() => setMediaNotice(null), 2600);
      } catch (err) {
        setMediaError(err instanceof Error ? err.message : 'Failed to load pasted media.');
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [onLoadAudioFile, onLoadFile]);

  useEffect(() => {
    if (!samplesOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (samplesMenuRef.current && !samplesMenuRef.current.contains(e.target as Node)) {
        setSamplesOpen(false);
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSamplesOpen(false);
        samplesButtonRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [samplesOpen]);

  const handleSamplesMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const popover = samplesPopoverRef.current;
    if (!popover) return;
    const items = Array.from(
      popover.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')
    );
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = items[(currentIndex + 1) % items.length];
      next?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = items[(currentIndex - 1 + items.length) % items.length];
      prev?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const handleSelectCuratedSample = async (asset: CuratedSampleAsset) => {
    setMediaError(null);
    setSamplesOpen(false);
    try {
      if (asset.category === 'procedural') {
        onLoadSamplePreset(asset.id as SamplePresetId);
      } else {
        await onLoadCuratedSample(asset.id);
      }
      setMediaRevision((r) => r + 1);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Failed to load sample.');
    }
  };

  const isCompareAvailable = snapshot.sourceKind === 'media' && snapshot.hasMediaInput;
  const isCompareActive = compareEnabled && isCompareAvailable;
  const isInteractiveSeeding = snapshot.activeStyleId === 'reaction-diffusion';
  const isZoomModified = Math.abs(zoom - 1) > 0.005 || Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;

  const resetZoomAndPan = useCallback(() => {
    viewRef.current = { zoom: 1, panX: 0, panY: 0 };
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const stepZoom = useCallback((factor: number) => {
    const cur = viewRef.current;
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cur.zoom * factor));
    viewRef.current = { ...cur, zoom: nextZoom };
    setZoom(nextZoom);
  }, []);

  // Native wheel listener: zoom on Ctrl/Cmd+Wheel or trackpad pinch; allow normal page scroll otherwise
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleWheel = (e: globalThis.WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const cur = viewRef.current;
      const factor = Math.exp(-e.deltaY * 0.0025);
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cur.zoom * factor));
      if (Math.abs(nextZoom - cur.zoom) < 1e-4) return;

      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const mx = e.clientX - cx;
      const my = e.clientY - cy;

      const localX = (mx - cur.panX) / cur.zoom;
      const localY = (my - cur.panY) / cur.zoom;

      const maxPanX = rect.width * nextZoom * 0.85;
      const maxPanY = rect.height * nextZoom * 0.85;
      const nextPanX = Math.max(-maxPanX, Math.min(maxPanX, mx - localX * nextZoom));
      const nextPanY = Math.max(-maxPanY, Math.min(maxPanY, my - localY * nextZoom));

      viewRef.current = { zoom: nextZoom, panX: nextPanX, panY: nextPanY };
      setZoom(nextZoom);
      setPan({ x: nextPanX, y: nextPanY });
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [containerRef]);

  // Track stage CSS dimensions so Original and ASCII Compare layers align to the identical contain box
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const syncStage = (): void => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setStageSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    syncStage();
    const observer = new ResizeObserver(syncStage);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef]);

  // Keep Before/After raw source canvas synchronized with Real-Time media frames & viewport size
  useEffect(() => {
    if (!isCompareActive) return;

    const drawCompare = (): void => {
      const target = compareCanvasRef.current;
      if (target) {
        onRenderCompareSource(target);
      }
    };

    drawCompare();

    const container = containerRef.current;
    const observer = container ? new ResizeObserver(drawCompare) : null;
    if (container && observer) {
      observer.observe(container);
    }

    let rafId = 0;
    const shouldAnimateCompare = snapshot.isPlaying && snapshot.isVideoOrWebcam;
    if (shouldAnimateCompare) {
      const loop = (): void => {
        drawCompare();
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    }

    return () => {
      observer?.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    containerRef,
    isCompareActive,
    mediaRevision,
    onRenderCompareSource,
    snapshot.activeStyleId,
    snapshot.cols,
    snapshot.grading.fitMode,
    snapshot.isPlaying,
    snapshot.isVideoOrWebcam,
    snapshot.isWebcamActive,
    snapshot.mediaHeight,
    snapshot.mediaRevision,
    snapshot.mediaWidth,
    snapshot.rows,
  ]);

  const handleStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' && !isInteractiveSeeding && viewRef.current.zoom <= 1.01) {
      return;
    }
    const wantsPan = !isInteractiveSeeding || e.button === 1 || e.shiftKey;
    if (wantsPan && (e.button === 0 || e.button === 1)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: viewRef.current.panX,
        originY: viewRef.current.panY,
      };
      setIsPanning(true);
      return;
    }
    onPointerDown(e);
  };

  const handleStagePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      const rect = containerRef.current?.getBoundingClientRect();
      const maxPanX = rect ? rect.width * viewRef.current.zoom * 0.85 : 1200;
      const maxPanY = rect ? rect.height * viewRef.current.zoom * 0.85 : 1200;
      const nextPanX = Math.max(
        -maxPanX,
        Math.min(maxPanX, drag.originX + (e.clientX - drag.startX))
      );
      const nextPanY = Math.max(
        -maxPanY,
        Math.min(maxPanY, drag.originY + (e.clientY - drag.startY))
      );
      viewRef.current = { ...viewRef.current, panX: nextPanX, panY: nextPanY };
      setPan({ x: nextPanX, y: nextPanY });
      return;
    }
    onPointerMove(e);
  };

  const handleStagePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current?.pointerId === e.pointerId) {
      panDragRef.current = null;
      setIsPanning(false);
    }
    onPointerUp();
  };

  const updateSplitFromClientX = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const next = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setSplitPos(next);
  };

  const handleSplitPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    splitDragRef.current = e.pointerId;
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (splitDragRef.current !== e.pointerId) return;
    e.stopPropagation();
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (splitDragRef.current !== e.pointerId) return;
    e.stopPropagation();
    splitDragRef.current = null;
  };

  const handleSplitKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSplitPos((p) => Math.max(0, p - 0.02));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSplitPos((p) => Math.min(1, p + 0.02));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSplitPos(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSplitPos(1);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    setMediaError(null);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (file.type.startsWith('audio/')) {
      try {
        await onLoadAudioFile(file);
      } catch (err) {
        setMediaError(err instanceof Error ? err.message : 'Failed to load audio file.');
      }
      return;
    }
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      setMediaError('Unsupported file type. Drop an image, video, or audio file.');
      return;
    }
    try {
      await onLoadFile(file);
      setMediaRevision((r) => r + 1);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Failed to load media file.');
    }
  };

  const handleWebcamClick = async () => {
    setMediaError(null);
    try {
      await onToggleWebcam();
      setMediaRevision((r) => r + 1);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Unable to access webcam.');
    }
  };

  const handleAudioMicClick = async () => {
    setMediaError(null);
    try {
      await onToggleAudioMic();
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Unable to access microphone.');
    }
  };

  const backendLabel =
    snapshot.backendTier === 'webgl2-instanced' ? 'WebGL2 Instanced' : 'Canvas2D Fallback';
  const zoomPercent = Math.round(zoom * 100);
  const stageTransformStyle = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: 'center center',
  };
  const fittedBox =
    snapshot.sourceKind === 'media' && snapshot.mediaWidth > 0 && snapshot.mediaHeight > 0
      ? computeContainRect(
          stageSize.width,
          stageSize.height,
          snapshot.mediaWidth,
          snapshot.mediaHeight,
          snapshot.grading.fitMode
        )
      : { left: 0, top: 0, width: stageSize.width, height: stageSize.height };
  const fittedBoxStyle = {
    left: `${fittedBox.left}px`,
    top: `${fittedBox.top}px`,
    width: `${fittedBox.width}px`,
    height: `${fittedBox.height}px`,
  };

  return (
    <div
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-full w-full flex-1 items-center justify-center overflow-hidden bg-black"
    >
      {/* Interactive Pan/Zoom/Pointer Stage Surface */}
      <div
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        className={`relative h-full w-full bg-black ${
          isInteractiveSeeding || zoom > 1.01 ? 'touch-none' : 'touch-pan-y'
        } ${
          isInteractiveSeeding
            ? 'cursor-crosshair'
            : isPanning
              ? 'cursor-grabbing'
              : 'cursor-grab'
        }`}
      >
        {/* Bottom Before Layer: Un-stylized Source Media (Real-Time Compare Mode) */}
        {isCompareActive && (
          <div
            data-compare-layer="before"
            className="pointer-events-none absolute inset-0 overflow-hidden bg-black"
          >
            <div className="relative h-full w-full" style={stageTransformStyle}>
              <canvas
                ref={compareCanvasRef}
                aria-hidden="true"
                style={fittedBoxStyle}
                className="pointer-events-none absolute block bg-black"
              />
            </div>
          </div>
        )}

        {/* Top After Layer: ASCII Canvas clipped at split handle when Compare is active */}
        <div
          data-compare-layer="after"
          className="pointer-events-none absolute inset-0 bg-black"
          style={
            isCompareActive
              ? { clipPath: `inset(0 0 0 ${(splitPos * 100).toFixed(3)}%)` }
              : undefined
          }
        >
          <div className="relative h-full w-full" style={stageTransformStyle}>
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={`ASCII Studio live ${snapshot.activeStyleId ?? 'ascii'} canvas rendering ${snapshot.cols} by ${snapshot.rows} characters`}
              style={fittedBoxStyle}
              className="pointer-events-none absolute block bg-black"
            />
          </div>
        </div>
      </div>

      {/* Screen-reader status announcement for mode, grid resolution, and errors */}
      <p role="status" aria-live="polite" className="sr-only">
        {mediaError
          ? `Alert: ${mediaError}`
          : snapshot.isContextLost
            ? 'WebGL2 context lost, awaiting recovery.'
            : `${snapshot.isPlaying ? 'Playing' : 'Idle'}, style ${snapshot.activeStyleId ?? 'custom'}, grid ${snapshot.cols} by ${snapshot.rows}`}
      </p>

      {/* Draggable Vertical Before / After Split Handle */}
      {isCompareActive && (
        <div
          role="slider"
          tabIndex={0}
          aria-label="Before and after split comparison"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(splitPos * 100)}
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerUp}
          onPointerCancel={handleSplitPointerUp}
          onDoubleClick={() => setSplitPos(0.5)}
          onKeyDown={handleSplitKeyDown}
          style={{ left: `${(splitPos * 100).toFixed(3)}%` }}
          className="group absolute inset-y-0 z-10 w-6 -translate-x-1/2 touch-none cursor-ew-resize focus:outline-none"
        >
          <div
            data-compare-divider="true"
            className="mx-auto h-full w-px bg-zinc-100/90 shadow-[0_0_8px_rgba(255,255,255,0.45)]"
          />
          <div className="pointer-events-none absolute top-14 right-4 rounded bg-zinc-950/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200 border border-zinc-800/90 backdrop-blur">
            Original
          </div>
          <div className="pointer-events-none absolute top-14 left-4 rounded bg-zinc-950/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300 border border-emerald-500/30 backdrop-blur">
            ASCII
          </div>
          <div className="absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-emerald-400/80 bg-zinc-950/90 text-emerald-300 shadow-xl backdrop-blur transition group-hover:scale-110 group-focus-visible:ring-2 group-focus-visible:ring-emerald-400">
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
          </div>
        </div>
      )}

      {/* Top-Left Telemetry & Zoom Reset Pills */}
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-2">
        <div className="pointer-events-none flex flex-wrap items-center gap-2 rounded-full border border-zinc-800/90 bg-zinc-900/80 px-3 py-1.5 text-[11px] font-mono text-zinc-200 backdrop-blur-md shadow-lg">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${
                snapshot.isContextLost
                  ? 'bg-red-500'
                  : snapshot.isPlaying
                    ? 'bg-emerald-400 motion-safe:animate-pulse'
                    : 'bg-zinc-400'
              }`}
            />
            {snapshot.isPlaying
              ? snapshot.fps > 0
                ? `${snapshot.fps} FPS`
                : 'LIVE'
              : snapshot.sourceKind === 'generative' || snapshot.isVideoOrWebcam
                ? 'PAUSED'
                : 'IDLE'}
          </span>
          <span className="text-zinc-600">|</span>
          <span>
            {snapshot.cols} × {snapshot.rows}
          </span>
          <span className="text-zinc-600">|</span>
          <span className="text-emerald-300">{backendLabel}</span>
        </div>

        <div className="inline-flex items-center rounded-full border border-zinc-800/90 bg-zinc-900/80 font-mono text-[11px] backdrop-blur-md shadow-lg">
          <button
            type="button"
            onClick={() => stepZoom(0.8)}
            aria-label="Zoom out"
            className="inline-flex min-h-7 min-w-7 max-md:min-h-11 max-md:min-w-11 items-center justify-center rounded-l-full px-2 py-1 text-zinc-300 transition hover:bg-zinc-800/90 hover:text-white"
          >
            −
          </button>
          <button
            type="button"
            onClick={resetZoomAndPan}
            title="Ctrl/Cmd + Scroll or Pinch to zoom · Click to reset to 100%"
            aria-label={isZoomModified ? `Reset zoom from ${zoomPercent}% to 100%` : 'Zoom level 100%'}
            className={`inline-flex min-h-7 max-md:min-h-11 items-center gap-1.5 px-2 py-1 tabular-nums transition ${
              isZoomModified
                ? 'bg-emerald-950/80 text-emerald-200 hover:bg-emerald-900/80'
                : 'text-zinc-300 hover:bg-zinc-800/90'
            }`}
          >
            <span>{zoomPercent}%</span>
            {isZoomModified && <span className="text-emerald-300">Reset</span>}
          </button>
          <button
            type="button"
            onClick={() => stepZoom(1.25)}
            aria-label="Zoom in"
            className="inline-flex min-h-7 min-w-7 max-md:min-h-11 max-md:min-w-11 items-center justify-center rounded-r-full px-2 py-1 text-zinc-300 transition hover:bg-zinc-800/90 hover:text-white"
          >
            +
          </button>
        </div>
      </div>

      {/* WebGL2 Context Lost Recovery Overlay */}
      {snapshot.isContextLost && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950/90 p-6 text-center backdrop-blur-sm"
        >
          <p className="font-mono text-xs uppercase tracking-[0.12em] text-red-300">
            WebGL2 Context Lost
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-zinc-300">
            The browser reclaimed the GPU graphics context. Waiting for automatic WebGL2 restoration.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-500 hover:bg-zinc-800"
          >
            Reload Studio
          </button>
        </div>
      )}

      {/* Media / Context Warning Toast */}
      {mediaError && (
        <div
          role="alert"
          className="absolute top-14 left-3 z-20 flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-950/90 px-3 py-2 text-xs text-red-200 shadow-lg backdrop-blur-md"
        >
          <span>{mediaError}</span>
          <button
            type="button"
            onClick={() => setMediaError(null)}
            className="rounded px-1.5 py-0.5 text-[10px] hover:bg-red-900/80"
          >
            Dismiss
          </button>
        </div>
      )}

      {mediaNotice && !mediaError && (
        <div
          role="status"
          aria-live="polite"
          className="absolute top-14 left-3 z-20 rounded-lg border border-emerald-500/40 bg-emerald-950/90 px-3 py-2 font-mono text-[11px] text-emerald-200 shadow-lg backdrop-blur-md"
        >
          {mediaNotice}
        </div>
      )}

      {/* Drag-and-Drop Overlay */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-emerald-400 bg-zinc-950/80 backdrop-blur-sm">
          <Upload className="h-8 w-8 text-emerald-400" />
          <p className="mt-2 text-sm font-medium text-white">
            Drop image, video, or audio to render in ASCII
          </p>
        </div>
      )}

      {/* Floating Bottom Playback & Input Dock */}
      <div className="absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap md:flex-nowrap items-center justify-center gap-1 rounded-2xl sm:rounded-full border border-zinc-800/90 bg-zinc-900/90 px-2 py-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-md">
        <button
          type="button"
          onClick={onTogglePlay}
          title="Play / Pause (Space)"
          aria-label={snapshot.isPlaying ? 'Pause' : 'Play'}
          className="inline-flex h-8 w-8 max-md:h-11 max-md:w-11 items-center justify-center rounded-full bg-zinc-800 text-white hover:bg-zinc-700 transition"
        >
          {snapshot.isPlaying ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
          )}
        </button>

        <button
          type="button"
          onClick={handleWebcamClick}
          title="Toggle Webcam"
          aria-label={snapshot.isWebcamActive ? 'Disable webcam' : 'Webcam input'}
          className={`inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1.5 font-medium transition ${
            snapshot.isWebcamActive
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
              : 'hover:bg-zinc-800 text-zinc-300'
          }`}
        >
          {snapshot.isWebcamActive ? (
            <CameraOff className="h-3.5 w-3.5" />
          ) : (
            <Camera className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">Webcam</span>
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setMediaError(null);
            try {
              await onLoadFile(file);
              setMediaRevision((r) => r + 1);
            } catch (err) {
              setMediaError(err instanceof Error ? err.message : 'Failed to load media.');
            }
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Upload Image or Video"
          aria-label="Upload image or video"
          className="inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1.5 font-medium text-zinc-300 hover:bg-zinc-800 transition"
        >
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Upload</span>
        </button>

        <div ref={samplesMenuRef} className="relative">
          <button
            ref={samplesButtonRef}
            type="button"
            onClick={() => setSamplesOpen((o) => !o)}
            title="Choose Sample Preset"
            aria-label="Samples — choose preset"
            aria-expanded={samplesOpen}
            aria-haspopup="menu"
            className={`inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1.5 font-medium transition ${
              samplesOpen
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Samples</span>
          </button>
          {samplesOpen && (
            <div
              ref={samplesPopoverRef}
              role="menu"
              aria-label="Curated and procedural samples"
              onKeyDown={handleSamplesMenuKeyDown}
              className="absolute bottom-11 -left-20 sm:left-0 z-30 max-h-[60vh] w-64 sm:w-72 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900/95 p-1.5 shadow-2xl backdrop-blur-md"
            >
              {SAMPLE_MENU_SECTIONS.map((section, sectionIdx) => (
                <div
                  key={section.category}
                  className={sectionIdx > 0 ? 'mt-1.5 border-t border-zinc-800/80 pt-1.5' : ''}
                >
                  <div className="px-2 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    {section.heading}
                  </div>
                  <div className="space-y-0.5">
                    {SAMPLES_BY_CATEGORY[section.category].map((asset) => {
                      const isActive = snapshot.activeSampleId === asset.id;
                      return (
                        <button
                          key={asset.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActive}
                          onClick={() => void handleSelectCuratedSample(asset)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                            isActive
                              ? 'border-[#FF5500]/70 bg-[#FF5500]/10 text-white'
                              : 'border-transparent text-zinc-200 hover:bg-zinc-800/90'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                isActive ? 'bg-[#FF5500]' : 'bg-zinc-600'
                              }`}
                            />
                            <span className="truncate font-medium">{asset.label}</span>
                          </span>
                          {asset.category === 'video' && (
                            <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-amber-300">
                              LOOP
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onResetSimulation}
          title="Reset Simulation / Seed"
          aria-label="Reset simulation"
          className="inline-flex h-8 w-8 max-md:h-11 max-md:w-11 items-center justify-center rounded-full text-zinc-300 hover:bg-zinc-800 transition"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>

        {isCompareAvailable && (
          <button
            type="button"
            onClick={() => setCompareEnabled((v) => !v)}
            aria-pressed={isCompareActive}
            aria-label="Compare before and after split"
            title="Before / After Split Comparison"
            className={`inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 font-medium transition ${
              isCompareActive
                ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Compare</span>
          </button>
        )}

        {snapshot.sourceKind === 'generative' && (
          <>
            <div className="h-4 w-px bg-zinc-800" />
            <button
              type="button"
              onClick={handleAudioMicClick}
              title={
                audioState.active && audioState.source === 'mic'
                  ? 'Stop Audio Microphone'
                  : 'Drive Shader with Live Microphone'
              }
              aria-label={
                audioState.active && audioState.source === 'mic'
                  ? 'Disable Audio Mic'
                  : 'Audio Mic input'
              }
              className={`inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 font-medium transition ${
                audioState.active && audioState.source === 'mic'
                  ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                  : 'text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {audioState.active && audioState.source === 'mic' ? (
                <MicOff className="h-3.5 w-3.5" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">Audio Mic</span>
            </button>

            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setMediaError(null);
                try {
                  await onLoadAudioFile(file);
                } catch (err) {
                  setMediaError(err instanceof Error ? err.message : 'Failed to load audio.');
                }
              }}
            />
            {audioState.active && audioState.source === 'file' ? (
              <button
                type="button"
                onClick={onStopAudio}
                title={`Stop Audio: ${audioState.label ?? 'Track'}`}
                aria-label="Stop audio playback"
                className="inline-flex min-h-8 max-md:min-h-11 items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/20 px-2.5 py-1.5 font-medium text-sky-200 hover:bg-sky-500/30 transition"
              >
                <VolumeX className="h-3.5 w-3.5" />
                <span className="hidden max-w-[90px] truncate sm:inline">
                  {audioState.label ?? 'Stop Audio'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                title="Load or Drop Audio Track (.mp3, .wav, .ogg)"
                aria-label="Drop Audio file"
                className="inline-flex min-h-8 max-md:min-h-11 max-md:min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 font-medium text-zinc-300 hover:bg-zinc-800 transition"
              >
                <Music className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Drop Audio</span>
              </button>
            )}
          </>
        )}

        <div className="h-4 w-px bg-zinc-800" />

        <button
          type="button"
          onClick={onOpenExport}
          title="Export ASCII (Cmd/Ctrl+E)"
          aria-label="Export ASCII artwork"
          className="inline-flex min-h-8 max-md:min-h-11 items-center gap-1.5 rounded-full bg-emerald-500 px-3.5 py-1.5 font-semibold text-zinc-950 hover:bg-emerald-400 transition"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Export</span>
        </button>
      </div>
    </div>
  );
}
