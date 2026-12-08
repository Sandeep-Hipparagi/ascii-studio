'use client';

import React, { useEffect, useRef, useState } from 'react';

import { AsciiEngine } from '../../engine/core/AsciiEngine';
import {
  createProceduralSampleCanvas,
  loadSampleImageByUrl,
} from '../../engine/realtime/samplePresets';
import { getStyleById } from '../../registry';
import type { StylePlugin } from '../../registry/types';
import { AsciiMotion } from '../motion/AsciiMotion';

const PREVIEW_W = 480;
const PREVIEW_H = 300;
const PREVIEW_FONT_SIZE = 10;
const SHARED_CLIP_MP4 = '/motion/eye.mp4';
const SHARED_CLIP_POSTER = '/motion/eye.webp';
const MAX_LIVE_CARD_CANVASES = 2;

interface CardPreviewMedia {
  readonly poster: string;
  readonly video: string;
}

const PREVIEW_MEDIA_BY_STYLE: Readonly<Record<string, CardPreviewMedia>> = {
  'poster-glyph': {
    poster: '/motion/eye.webp',
    video: '/motion/eye.mp4',
  },
  'classic-density': {
    poster: '/samples/natya-portrait.jpg',
    video: '/motion/flower-bloom.mp4',
  },
  'sobel-edge': {
    poster: '/samples/hasta-mudra-silver.jpg',
    video: '/motion/eye-alt.mp4',
  },
  'bayer-dither': {
    poster: '/samples/odissi-trio.jpg',
    video: '/samples/golden-kaleidoscope-loom.mp4',
  },
  'braille-highres': {
    poster: '/samples/classical-gaze.jpg',
    video: '/samples/golden-mandala-bloom.mp4',
  },
};

function getCardPreviewMedia(styleId: string): CardPreviewMedia {
  return (
    PREVIEW_MEDIA_BY_STYLE[styleId] ?? {
      poster: SHARED_CLIP_POSTER,
      video: SHARED_CLIP_MP4,
    }
  );
}

// --- Shared Module-Level Singleton Offscreen Renderer Pool (1 WebGL2 Context Max for Static Frames) ---

interface SharedPreviewHost {
  engine: AsciiEngine;
  offscreenCanvas: HTMLCanvasElement;
  fallbackCanvas: HTMLCanvasElement;
  eyePosterImage: HTMLImageElement | null;
  loadedPluginId: string | null;
  loadedMediaSource: HTMLImageElement | HTMLCanvasElement | null;
  fontsReady: Promise<boolean>;
}

let previewHost: SharedPreviewHost | null = null;
let previewDisposeTimer: ReturnType<typeof setTimeout> | null = null;
let eyePosterPromise: Promise<HTMLImageElement | null> | null = null;

const cardImagePromises = new Map<string, Promise<HTMLImageElement | null>>();

function getCardPreviewImage(url: string): Promise<HTMLImageElement | null> {
  const existing = cardImagePromises.get(url);
  if (existing) return existing;
  const promise = loadSampleImageByUrl(url).then((img) => {
    if (img && previewHost && url === SHARED_CLIP_POSTER) {
      previewHost.eyePosterImage = img;
    }
    return img;
  });
  cardImagePromises.set(url, promise);
  return promise;
}

function cancelPreviewDisposeTimer(): void {
  if (previewDisposeTimer !== null) {
    clearTimeout(previewDisposeTimer);
    previewDisposeTimer = null;
  }
}

function schedulePreviewDisposeIfIdle(): void {
  cancelPreviewDisposeTimer();
  previewDisposeTimer = setTimeout(() => {
    previewDisposeTimer = null;
    if (observedElements.size === 0 && previewHost) {
      previewHost.engine.dispose();
      previewHost = null;
    }
  }, 500);
}

function getSharedPreviewHost(): SharedPreviewHost | null {
  if (typeof document === 'undefined') return null;
  cancelPreviewDisposeTimer();
  if (previewHost) return previewHost;

  const offscreenCanvas = document.createElement('canvas');
  offscreenCanvas.width = PREVIEW_W;
  offscreenCanvas.height = PREVIEW_H;

  const fallbackCanvas = createProceduralSampleCanvas('calibration', PREVIEW_W, PREVIEW_H);
  const engine = new AsciiEngine(offscreenCanvas, {
    fontSizeCssPx: PREVIEW_FONT_SIZE,
    dpr: 1,
    maxAtlasSize: 1024,
  });
  engine.resize(PREVIEW_W, PREVIEW_H, 1);
  engine.setMediaInput(fallbackCanvas);
  engine.setPlaying(false);

  const fontsReady = engine.refreshFonts().catch(() => false);
  previewHost = {
    engine,
    offscreenCanvas,
    fallbackCanvas,
    eyePosterImage: null,
    loadedPluginId: null,
    loadedMediaSource: fallbackCanvas,
    fontsReady,
  };
  return previewHost;
}

function renderStaticPluginToCanvas(
  plugin: StylePlugin,
  target: HTMLCanvasElement,
  elapsedSec: number,
  mediaInput?: HTMLImageElement | HTMLCanvasElement | null
): boolean {
  const host = getSharedPreviewHost();
  if (!host) return false;

  if (target.width !== PREVIEW_W || target.height !== PREVIEW_H) {
    target.width = PREVIEW_W;
    target.height = PREVIEW_H;
  }

  const desiredMedia =
    plugin.mode === 'realtime'
      ? (mediaInput ?? host.eyePosterImage ?? host.fallbackCanvas)
      : null;
  if (plugin.mode === 'realtime' && desiredMedia && host.loadedMediaSource !== desiredMedia) {
    host.engine.setMediaInput(desiredMedia);
    host.loadedMediaSource = desiredMedia;
  }

  if (host.loadedPluginId !== plugin.id) {
    host.engine.setStylePlugin(plugin);
    host.loadedPluginId = plugin.id;
  }

  const ok = host.engine.renderPreviewFrame(elapsedSec, 1 / 30);
  if (!ok) return false;

  const ctx = target.getContext('2d');
  if (!ctx) return false;
  ctx.clearRect(0, 0, PREVIEW_W, PREVIEW_H);
  ctx.drawImage(host.offscreenCanvas, 0, 0, PREVIEW_W, PREVIEW_H);
  return true;
}

// --- Serialized Static Thumbnail Queue ---

interface StaticRenderTask {
  readonly plugin: StylePlugin;
  readonly canvas: HTMLCanvasElement;
  readonly elapsedSec: number;
  readonly mediaInput?: HTMLImageElement | HTMLCanvasElement | null;
}

const staticQueue: StaticRenderTask[] = [];
let staticQueueScheduled = false;

function scheduleStaticQueueFlush(): void {
  if (staticQueueScheduled || staticQueue.length === 0) return;
  staticQueueScheduled = true;

  requestAnimationFrame(() => {
    staticQueueScheduled = false;
    const batchSize = 2;
    let processed = 0;
    while (staticQueue.length > 0 && processed < batchSize) {
      const task = staticQueue.shift();
      if (!task) break;
      renderStaticPluginToCanvas(task.plugin, task.canvas, task.elapsedSec, task.mediaInput);
      processed += 1;
    }

    if (staticQueue.length > 0) {
      scheduleStaticQueueFlush();
    } else if (previewHost?.loadedPluginId === 'reaction-diffusion') {
      const classic = getStyleById('classic-density');
      if (classic) {
        previewHost.engine.setMediaInput(previewHost.eyePosterImage ?? previewHost.fallbackCanvas);
        previewHost.engine.setStylePlugin(classic);
        previewHost.engine.setPlaying(false);
        previewHost.loadedPluginId = classic.id;
        previewHost.loadedMediaSource = previewHost.eyePosterImage ?? previewHost.fallbackCanvas;
      }
    }
  });
}

function enqueueStaticPreview(task: StaticRenderTask): void {
  const existingIdx = staticQueue.findIndex((t) => t.canvas === task.canvas);
  if (existingIdx >= 0) {
    staticQueue[existingIdx] = task;
  } else {
    staticQueue.push(task);
  }
  scheduleStaticQueueFlush();
}

// --- Shared IntersectionObserver Across Gallery Cards ---

type VisibilityCallback = (visible: boolean) => void;
const observedElements = new Map<Element, VisibilityCallback>();
let sharedObserver: IntersectionObserver | null = null;

function observeVisibility(el: Element, cb: VisibilityCallback): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    cb(true);
    return () => {};
  }

  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const handler = observedElements.get(entry.target);
          handler?.(entry.isIntersecting);
        }
      },
      { rootMargin: '120px', threshold: 0.05 }
    );
  }

  cancelPreviewDisposeTimer();
  observedElements.set(el, cb);
  sharedObserver.observe(el);

  return () => {
    observedElements.delete(el);
    sharedObserver?.unobserve(el);
    if (observedElements.size === 0 && sharedObserver) {
      sharedObserver.disconnect();
      sharedObserver = null;
      schedulePreviewDisposeIfIdle();
    }
  };
}

// --- Live Card Canvas Budget Coordinator (Max 2 Live <AsciiMotion> Canvases at Once) ---

interface CardSlotEntry {
  readonly id: string;
  isVisible: boolean;
  isHovered: boolean;
  lastTouched: number;
}

const cardSlotEntries = new Map<string, CardSlotEntry>();
const liveSlotOrder: string[] = [];
const slotListeners = new Set<() => void>();
let slotTouchCounter = 0;

function recomputeLiveSlots(): void {
  // Remove invisible cards from live slots
  for (let i = liveSlotOrder.length - 1; i >= 0; i -= 1) {
    const id = liveSlotOrder[i]!;
    const entry = cardSlotEntries.get(id);
    if (!entry || !entry.isVisible) {
      liveSlotOrder.splice(i, 1);
    }
  }

  // Ensure hovered & visible cards hold live slots (evicting non-hovered oldest if full)
  const hoveredVisible = Array.from(cardSlotEntries.values())
    .filter((e) => e.isVisible && e.isHovered)
    .sort((a, b) => b.lastTouched - a.lastTouched);

  for (const entry of hoveredVisible) {
    if (liveSlotOrder.includes(entry.id)) continue;
    if (liveSlotOrder.length >= MAX_LIVE_CARD_CANVASES) {
      // Evict the oldest non-hovered slot first, else oldest slot
      const nonHoveredIdx = liveSlotOrder.findIndex((id) => !cardSlotEntries.get(id)?.isHovered);
      liveSlotOrder.splice(nonHoveredIdx >= 0 ? nonHoveredIdx : 0, 1);
    }
    liveSlotOrder.push(entry.id);
  }

  // Fill remaining capacity (up to 2) with visible cards in view
  if (liveSlotOrder.length < MAX_LIVE_CARD_CANVASES) {
    const visibleCandidates = Array.from(cardSlotEntries.values())
      .filter((e) => e.isVisible && !liveSlotOrder.includes(e.id))
      .sort((a, b) => a.lastTouched - b.lastTouched);
    for (const candidate of visibleCandidates) {
      if (liveSlotOrder.length >= MAX_LIVE_CARD_CANVASES) break;
      liveSlotOrder.push(candidate.id);
    }
  }

  for (const listener of slotListeners) {
    listener();
  }
}

export function useGalleryLiveSlot(
  cardId: string,
  isVisible: boolean,
  isHovered: boolean,
  reducedMotion: boolean
): boolean {
  const [isLive, setIsLive] = useState(false);

  useEffect(() => {
    const sync = () => {
      setIsLive(!reducedMotion && liveSlotOrder.includes(cardId));
    };
    slotListeners.add(sync);

    if (reducedMotion) {
      cardSlotEntries.delete(cardId);
      recomputeLiveSlots();
      return () => {
        slotListeners.delete(sync);
      };
    }

    const prev = cardSlotEntries.get(cardId);
    slotTouchCounter += 1;
    cardSlotEntries.set(cardId, {
      id: cardId,
      isVisible,
      isHovered,
      lastTouched: isHovered || !prev ? slotTouchCounter : prev.lastTouched,
    });
    recomputeLiveSlots();

    return () => {
      slotListeners.delete(sync);
      cardSlotEntries.delete(cardId);
      recomputeLiveSlots();
    };
  }, [cardId, isHovered, isVisible, reducedMotion]);

  return isLive;
}

// --- Component ---

export interface StylePreviewCanvasProps {
  readonly plugin: StylePlugin;
  readonly active: boolean;
}

export function StylePreviewCanvas({ plugin, active }: StylePreviewCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    return observeVisibility(el, setIsVisible);
  }, []);

  const isLiveSlot = useGalleryLiveSlot(plugin.id, isVisible, active, reducedMotion);
  const previewMedia = getCardPreviewMedia(plugin.id);

  // Render crisp static ASCII snapshot of the style using per-card preview media
  useEffect(() => {
    if (!isVisible) return;
    const canvas = staticCanvasRef.current;
    const host = getSharedPreviewHost();
    if (!canvas || !host) return;

    let cancelled = false;
    let resolvedCardImg: HTMLImageElement | null = null;
    enqueueStaticPreview({
      plugin,
      canvas,
      elapsedSec: 1.8,
      mediaInput: host.eyePosterImage ?? host.fallbackCanvas,
    });

    if (plugin.mode === 'realtime') {
      void getCardPreviewImage(previewMedia.poster).then((img) => {
        if (!cancelled && img) {
          resolvedCardImg = img;
          enqueueStaticPreview({ plugin, canvas, elapsedSec: 1.8, mediaInput: img });
        }
      });
    }

    void host.fontsReady.then((rebuilt) => {
      if (!cancelled && rebuilt) {
        enqueueStaticPreview({
          plugin,
          canvas,
          elapsedSec: 1.8,
          mediaInput: resolvedCardImg ?? host.eyePosterImage ?? host.fallbackCanvas,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [isVisible, plugin, previewMedia.poster]);

  return (
    <div
      ref={hostRef}
      className="relative aspect-[16/10] w-full overflow-hidden border-b border-[var(--border-subtle)] bg-black"
    >
      {/* Lightweight 2D static ASCII thumbnail (rendered via shared 1-context pool) */}
      <canvas
        ref={staticCanvasRef}
        aria-hidden="true"
        className="h-full w-full object-cover"
      />

      {/* Lazy-mounted live <AsciiMotion> preview (strictly max 2 live canvases at once) */}
      {isLiveSlot && (
        <div className="pointer-events-none absolute inset-0">
          <AsciiMotion
            src={previewMedia.video}
            poster={previewMedia.poster}
            style={plugin.id}
            params={plugin.id === 'poster-glyph' ? { cellSize: 9.5 } : undefined}
            aspectRatio="16 / 10"
            animate={true}
            transparentBg={true}
            replayOnHover={false}
            ariaLabel={`${plugin.name} live motion preview`}
            className="h-full w-full"
          />
        </div>
      )}
    </div>
  );
}
