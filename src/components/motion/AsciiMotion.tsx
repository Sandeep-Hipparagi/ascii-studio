'use client';

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { AsciiEngine } from '../../engine/core/AsciiEngine';
import {
  acquireLiveCanvasLease,
  isDataSaverEnabled,
  isLowPowerDevice,
  releaseLiveCanvasLease,
} from '../../engine/core/runtimeProfile';
import { PosterGlyphStyle } from '../../engine/realtime/styles/PosterGlyphStyle';
import type { UniformValue } from '../../registry/types';

export interface AsciiMotionProps {
  /** Video (.mp4 / .webm) or image (.webp / .jpg / .png) source URL. */
  readonly src: string;
  /** Optional WebM twin URL (auto-inferred for `/motion/*.mp4` if omitted). */
  readonly webmSrc?: string | null;
  /** Lightweight poster image shown immediately for LCP before video loads. */
  readonly poster?: string;
  /** Registered style ID (defaults to `'poster-glyph'`). */
  readonly style?: string;
  /** Parameter overrides passed to the active style plugin. */
  readonly params?: Readonly<Record<string, UniformValue>>;
  /** Extra classes on the outer frame wrapper. */
  readonly className?: string;
  /** CSS aspect-ratio (defaults to `'4 / 5'`). */
  readonly aspectRatio?: string;
  /** Intrinsic poster dimensions for zero-CLS aspect sizing. */
  readonly posterWidth?: number;
  readonly posterHeight?: number;
  /** Accessible description for the rendered canvas (`role="img"`). */
  readonly ariaLabel?: string;
  /** Elevate poster priority when this component is the page LCP element. */
  readonly priority?: boolean;
  /** Allows callers (e.g. card grid budgets) to pause/resume live playback. */
  readonly animate?: boolean;
  /** Replays the clip from frame 0 and restarts reveal when hovered with a fine pointer. */
  readonly replayOnHover?: boolean;
  /** Replays the clip from frame 0 on tap/click. */
  readonly replayOnTap?: boolean;
  /** Enables keyboard Space/Enter play-pause toggle on the tile container. */
  readonly interactivePlayback?: boolean;
  /** Optional scroll-scrubbed playback flag (off by default). */
  readonly scrollScrub?: boolean;
  /** Incrementing counter that programmatically replays the animation from frame 0. */
  readonly replayKey?: number;
  /** Optional static ASCII fallback rendered if both WebGL2 and Canvas2D fail. */
  readonly fallbackAscii?: string;
  /** Omit opaque bg-black so underlying thumbnail stays visible until canvasReady. */
  readonly transparentBg?: boolean;
  /** Optional callback invoked when responsive grid dimensions or cell size change. */
  readonly onGridChange?: (cols: number, rows: number, effectiveCellSize?: number) => void;
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?.*)?$/i;

function isVideoSource(src: string): boolean {
  return VIDEO_EXT_RE.test(src);
}

function inferWebmTwin(src: string, webmSrc?: string | null): string | null {
  if (webmSrc === null) return null;
  if (typeof webmSrc === 'string' && webmSrc.length > 0) return webmSrc;
  if (/\.mp4(\?.*)?$/i.test(src) && src.startsWith('/motion/')) {
    return src.replace(/\.mp4(\?.*)?$/i, '.webm$1');
  }
  return null;
}

function scheduleAfterIdle(fn: () => void, timeoutMs = 2200): () => void {
  if (typeof window === 'undefined') return () => {};
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let cancelled = false;
  let cancelInner: (() => void) | null = null;

  const queueIdle = () => {
    if (cancelled) return;
    if (typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(fn, { timeout: timeoutMs });
      cancelInner = () => w.cancelIdleCallback?.(idleId);
      return;
    }
    const timer = window.setTimeout(fn, 150);
    cancelInner = () => window.clearTimeout(timer);
  };

  if (typeof document !== 'undefined' && document.readyState !== 'complete') {
    const onLoad = () => {
      window.removeEventListener('load', onLoad);
      queueIdle();
    };
    window.addEventListener('load', onLoad, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', onLoad);
      cancelInner?.();
    };
  }

  queueIdle();
  return () => {
    cancelled = true;
    cancelInner?.();
  };
}

/**
 * Reusable responsive ASCII motion canvas component powered by ASCII Studio's
 * single-draw-call WebGL2 instanced glyph renderer (with Canvas2D and poster/pre
 * fallbacks). Automatically pauses off-screen and on hidden tabs, respects
 * `prefers-reduced-motion`, and caps `devicePixelRatio` at 2.
 */
export function AsciiMotion({
  src,
  webmSrc,
  poster,
  style = 'poster-glyph',
  params,
  className = '',
  aspectRatio = '4 / 5',
  posterWidth = 720,
  posterHeight = 900,
  ariaLabel,
  priority = false,
  animate = true,
  replayOnHover = false,
  replayOnTap = false,
  interactivePlayback = false,
  scrollScrub = false,
  replayKey = 0,
  fallbackAscii,
  transparentBg = false,
  onGridChange,
}: AsciiMotionProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AsciiEngine | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onGridChangeRef = useRef(onGridChange);
  const paramsKey = JSON.stringify(params ?? {});
  const paramsRef = useRef(params);

  useEffect(() => {
    onGridChangeRef.current = onGridChange;
  }, [onGridChange]);

  useEffect(() => {
    paramsRef.current = params;
  }, [params, paramsKey]);

  const leaseId = useId();
  const [isVisible, setIsVisible] = useState(false);
  const [hasBeenVisible, setHasBeenVisible] = useState(false);
  const [isTabVisible, setIsTabVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [dataSaver, setDataSaver] = useState(false);
  const [manualVideoLoad, setManualVideoLoad] = useState(false);
  const [leaseActive, setLeaseActive] = useState(true);
  const [userPaused, setUserPaused] = useState(false);
  const [isContextLost, setIsContextLost] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const [renderFailed, setRenderFailed] = useState(false);
  const [engineReadyTick, setEngineReadyTick] = useState(0);
  const videoCreatedKeyRef = useRef<string | null>(null);
  const immediateImgElRef = useRef<HTMLImageElement | null>(null);

  // Sync `prefers-reduced-motion` and Data-Saver connection preference
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReducedMotion(mq.matches);
    setDataSaver(isDataSaverEnabled());
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Sync document tab visibility
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVisibility = () => setIsTabVisible(document.visibilityState === 'visible');
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);

  // Pause when scrolled off-screen
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      setHasBeenVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === el) {
            setIsVisible(entry.isIntersecting);
            if (entry.isIntersecting) {
              setHasBeenVisible(true);
            }
          }
        }
      },
      { rootMargin: '120px', threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Acquire/release site-wide live canvas budget lease while animating video
  useEffect(() => {
    const wantsMotion =
      isVisible && isTabVisible && animate && !reducedMotion && (!dataSaver || manualVideoLoad);

    if (wantsMotion && isVideoSource(src)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLeaseActive(true);
      acquireLiveCanvasLease(leaseId, () => {
        setLeaseActive(false);
      });
    } else {
      releaseLiveCanvasLease(leaseId);
    }
    return () => {
      releaseLiveCanvasLease(leaseId);
    };
  }, [animate, dataSaver, isTabVisible, isVisible, leaseId, manualVideoLoad, reducedMotion, src]);

  // Lazily initialize AsciiEngine after idle ONLY once visible so LCP poster paints first
  useEffect(() => {
    if (!hasBeenVisible) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let cancelled = false;
    let engine: AsciiEngine | null = null;
    let unsubscribeEngine: (() => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;

    let yieldTimer: number | null = null;
    const cancelIdle = scheduleAfterIdle(() => {
      if (cancelled) return;
      const lowPower = isLowPowerDevice();
      const rawCellParam =
        typeof paramsRef.current?.cellSize === 'number' ? paramsRef.current.cellSize : 11.25;
      const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth < 768;
      const resolveResponsiveCellSize = (): number => {
        const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
        if (isMobile && rawCellParam < 4) return 4;
        if (lowPower && rawCellParam >= 6 && rawCellParam < 10) return 10;
        return Math.max(3, rawCellParam);
      };
      try {
        const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
        const cellParam = resolveResponsiveCellSize();
        const smallAtlasStyle = style === 'poster-glyph' || style === 'classic-density';
        const frameBudgetFps = isNarrowViewport ? 20 : rawCellParam <= 4 ? 30 : 25;
        engine = new AsciiEngine(canvas, {
          fontSizeCssPx: cellParam,
          dpr,
          defaultRamp: style === 'poster-glyph' ? '.K|' : undefined,
          maxAtlasSize: smallAtlasStyle ? 512 : 1024,
          lowPowerMode: lowPower,
          targetFps: frameBudgetFps,
        });
      } catch {
        setRenderFailed(true);
        return;
      }

      if (!engine.getSnapshot() || engine.getSnapshot().isContextLost) {
        engine.dispose();
        engine = null;
        setRenderFailed(true);
        return;
      }

      engineRef.current = engine;
      setRenderFailed(false);
      setIsContextLost(false);

      unsubscribeEngine = engine.subscribe(() => {
        if (engine) {
          setIsContextLost(engine.getSnapshot().isContextLost);
        }
      });

      const activeEngine = engine;
      yieldTimer = window.setTimeout(() => {
        if (cancelled || engineRef.current !== activeEngine) return;

        if (style === 'poster-glyph') {
          activeEngine.setPalette({
            colorMode: 'source',
            fgRgba: [255, 255, 255, 255],
            bgRgba: [0, 0, 0, 255],
          });
        } else {
          activeEngine.setPalette({
            colorMode: 'monochrome',
            fgRgba: [244, 244, 245, 255],
            bgRgba: [0, 0, 0, 255],
          });
        }

        const applyStyle = async () => {
          if (style === 'poster-glyph') {
            activeEngine.setStylePlugin(PosterGlyphStyle, paramsRef.current);
          } else {
            const { getStyleById } = await import('../../registry');
            if (cancelled || engineRef.current !== activeEngine) return;
            const plugin = getStyleById(style) ?? PosterGlyphStyle;
            activeEngine.setStylePlugin(plugin, paramsRef.current);
          }

          if (immediateImgElRef.current) {
            activeEngine.setMediaInput(immediateImgElRef.current);
            setCanvasReady(true);
          }
          setEngineReadyTick((t) => t + 1);
        };

        void applyStyle();

        let lastCols = -1;
        let lastRows = -1;
        let lastCellSize = -1;
        const syncSize = () => {
          const rect = container.getBoundingClientRect();
          const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
          const effCell = resolveResponsiveCellSize();
          if (Math.abs(effCell - lastCellSize) > 1e-3) {
            activeEngine.updateUniform('cellSize', effCell);
          }
          if (rect.width > 0 && rect.height > 0) {
            activeEngine.resize(rect.width, rect.height, dpr);
            const snap = activeEngine.getSnapshot();
            if (snap.cols !== lastCols || snap.rows !== lastRows || effCell !== lastCellSize) {
              lastCols = snap.cols;
              lastRows = snap.rows;
              lastCellSize = effCell;
              onGridChangeRef.current?.(snap.cols, snap.rows, effCell);
            }
          }
        };

        syncSize();
        resizeObserver = new ResizeObserver(syncSize);
        resizeObserver.observe(container);

        void activeEngine.refreshFonts().then((rebuilt) => {
          if (!cancelled && rebuilt) {
            syncSize();
          }
        });
      }, 0);
    }, 2400);

    return () => {
      cancelled = true;
      cancelIdle();
      if (yieldTimer !== null) {
        window.clearTimeout(yieldTimer);
      }
      unsubscribeEngine?.();
      resizeObserver?.disconnect();
      if (engine) {
        engine.dispose();
      }
      engineRef.current = null;
      setCanvasReady(false);
    };
  }, [hasBeenVisible, style]);

  // Apply runtime parameter updates & reduced-motion state
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setReducedMotion(reducedMotion);
    const currentParams = paramsRef.current;
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    let effectiveCell = typeof currentParams?.cellSize === 'number' ? currentParams.cellSize : undefined;
    if (effectiveCell !== undefined && isMobile && effectiveCell < 4) {
      effectiveCell = 4;
    }
    if (currentParams) {
      for (const [key, val] of Object.entries(currentParams)) {
        if (val !== undefined) {
          engine.updateUniform(key, key === 'cellSize' && effectiveCell !== undefined ? effectiveCell : val);
        }
      }
    }
    const snap = engine.getSnapshot();
    onGridChangeRef.current?.(snap.cols, snap.rows, effectiveCell);
  }, [engineReadyTick, paramsKey, reducedMotion, style]);

  const replayFromStart = useCallback(() => {
    if (reducedMotion) return;
    setUserPaused(false);
    setLeaseActive(true);
    if (isVideoSource(src)) {
      acquireLiveCanvasLease(leaseId, () => {
        setLeaseActive(false);
      });
    }
    const video = videoRef.current;
    if (video && video.readyState >= 1) {
      try {
        video.currentTime = 0;
      } catch {
        // Ignore seek errors while metadata loads
      }
      if (!scrollScrub) {
        void video.play().catch(() => {});
      }
    }
    const engine = engineRef.current;
    if (engine) {
      engine.setPlaying(!scrollScrub);
      engine.replayReveal();
    }
  }, [leaseId, reducedMotion, scrollScrub, src]);

  // Trigger replay from frame 0 on explicit replayKey increment
  useEffect(() => {
    if (replayKey <= 0 || reducedMotion) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    replayFromStart();
  }, [replayFromStart, replayKey, reducedMotion]);

  // Load poster/image immediately on mount (even before engine initializes lazily)
  useEffect(() => {
    let cancelled = false;
    const videoSrc = isVideoSource(src);
    const immediateImgUrl = videoSrc ? poster : src;
    let posterImg: HTMLImageElement | null = null;
    videoCreatedKeyRef.current = null;
    immediateImgElRef.current = null;

    const cleanupVideo = () => {
      const v = videoRef.current;
      if (!v) return;
      v.onloadeddata = null;
      v.onerror = null;
      v.pause();
      while (v.firstChild) {
        v.removeChild(v.firstChild);
      }
      v.removeAttribute('src');
      v.load();
      videoRef.current = null;
    };

    cleanupVideo();

    if (immediateImgUrl) {
      posterImg = new Image();
      posterImg.crossOrigin = 'anonymous';
      posterImg.decoding = 'async';
      posterImg.onload = () => {
        if (cancelled) return;
        immediateImgElRef.current = posterImg;
        const activeEngine = engineRef.current;
        if (activeEngine && !videoRef.current) {
          activeEngine.setMediaInput(posterImg);
          setCanvasReady(true);
        }
      };
      posterImg.onerror = () => {
        if (!cancelled && !videoSrc) {
          setRenderFailed(true);
        }
      };
      posterImg.src = immediateImgUrl;
    }

    return () => {
      cancelled = true;
      if (posterImg) {
        posterImg.onload = null;
        posterImg.onerror = null;
      }
      cleanupVideo();
      videoCreatedKeyRef.current = null;
    };
  }, [poster, src, style, engineReadyTick]);

  // Lazily create & load <video> after idle ONLY once visible, animated, lease active, & !dataSaver
  useEffect(() => {
    const engine = engineRef.current;
    const allowVideoFetch = !dataSaver || manualVideoLoad;
    if (
      !engine ||
      !isVisible ||
      !animate ||
      !leaseActive ||
      reducedMotion ||
      !allowVideoFetch ||
      !isVideoSource(src)
    ) {
      return;
    }

    const sourceKey = `${src}|${webmSrc ?? ''}|${style}`;
    if (videoCreatedKeyRef.current === sourceKey && videoRef.current) {
      return;
    }

    let cancelled = false;
    const cancelIdle = scheduleAfterIdle(() => {
      if (cancelled || engineRef.current !== engine) return;
      if (videoCreatedKeyRef.current === sourceKey && videoRef.current) return;

      videoCreatedKeyRef.current = sourceKey;
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.preload = 'metadata';
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');

      const webm = inferWebmTwin(src, webmSrc);
      if (webm) {
        const sWebm = document.createElement('source');
        sWebm.src = webm;
        sWebm.type = 'video/webm';
        video.appendChild(sWebm);
      }
      const sMp4 = document.createElement('source');
      sMp4.src = src;
      sMp4.type = src.endsWith('.webm') ? 'video/webm' : 'video/mp4';
      video.appendChild(sMp4);

      videoRef.current = video;

      video.onloadeddata = () => {
        if (cancelled || engineRef.current !== engine || videoRef.current !== video) return;
        engine.setMediaInput(video);
        setCanvasReady(true);
        if (isVisible && isTabVisible && animate && !reducedMotion) {
          void video.play().catch(() => {});
          engine.setPlaying(true);
        } else {
          video.pause();
          engine.setPlaying(false);
        }
      };
      video.onerror = () => {
        if (cancelled || videoRef.current !== video) return;
        video.pause();
        video.removeAttribute('src');
        video.load();
        videoRef.current = null;
        if (!poster) {
          setRenderFailed(true);
        }
      };

      video.load();
    });

    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [animate, dataSaver, engineReadyTick, isTabVisible, isVisible, leaseActive, manualVideoLoad, poster, reducedMotion, src, style, webmSrc]);

  // Pause/resume playback cleanly on visibility, scroll-scrub & intersection changes
  useEffect(() => {
    const engine = engineRef.current;
    const video = videoRef.current;
    const shouldRun =
      animate &&
      !userPaused &&
      !scrollScrub &&
      isVisible &&
      isTabVisible &&
      leaseActive &&
      !reducedMotion &&
      (!dataSaver || manualVideoLoad);

    if (video) {
      if (shouldRun) {
        if (video.readyState >= 2) {
          void video.play().catch(() => {});
        }
      } else {
        video.pause();
      }
    }

    if (engine) {
      engine.setPlaying(shouldRun);
    }
  }, [animate, dataSaver, isTabVisible, isVisible, leaseActive, manualVideoLoad, reducedMotion, scrollScrub, userPaused]);

  // Optional scroll-scrubbed playback (disabled unless scrollScrub=true)
  useEffect(() => {
    if (!scrollScrub || reducedMotion) return;
    const el = containerRef.current;
    if (!el || typeof window === 'undefined') return;

    const syncScrollTime = () => {
      const video = videoRef.current;
      const engine = engineRef.current;
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const rect = el.getBoundingClientRect();
      const total = window.innerHeight + rect.height;
      const progress = Math.max(0, Math.min(1, (window.innerHeight - rect.top) / Math.max(1, total)));
      video.pause();
      try {
        video.currentTime = progress * Math.max(0.01, video.duration - 0.04);
      } catch {
        // Ignore seek failures
      }
      engine?.markDirty();
    };

    syncScrollTime();
    window.addEventListener('scroll', syncScrollTime, { passive: true });
    return () => window.removeEventListener('scroll', syncScrollTime);
  }, [engineReadyTick, reducedMotion, scrollScrub]);

  const handlePointerEnter = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch' && replayOnHover && !reducedMotion) {
      replayFromStart();
    }
  };

  const handleClick = () => {
    if (replayOnTap && !reducedMotion) {
      replayFromStart();
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!interactivePlayback || reducedMotion) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      setUserPaused((p) => !p);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (reducedMotion || e.pointerType === 'touch') return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    engineRef.current?.setPointerHover(true, normX, normY);
  };

  const handlePointerLeave = () => {
    engineRef.current?.setPointerHover(false);
  };

  const containerStyle: CSSProperties = { aspectRatio };
  const resolvedLabel = ariaLabel ?? `Animated ASCII motion artwork (${style})`;

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      tabIndex={interactivePlayback ? 0 : undefined}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`relative w-full overflow-hidden ${transparentBg ? 'bg-transparent' : 'bg-black'} ${
        interactivePlayback ? 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400' : ''
      } ${className}`}
    >
      {/* Poster image rendered immediately for zero-CLS & instant LCP */}
      {poster && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={poster}
          alt={renderFailed || isContextLost ? resolvedLabel : ''}
          aria-hidden={renderFailed || isContextLost ? undefined : true}
          width={posterWidth}
          height={posterHeight}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'low'}
          decoding="async"
          className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
            canvasReady && !renderFailed && !isContextLost ? 'opacity-0' : 'opacity-100'
          }`}
        />
      )}

      {!renderFailed && (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={resolvedLabel}
          className={`block h-full w-full transition-opacity duration-150 ${
            canvasReady && !isContextLost ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {dataSaver && !manualVideoLoad && isVideoSource(src) && !reducedMotion && (
        <button
          type="button"
          onClick={() => setManualVideoLoad(true)}
          className="absolute right-2 bottom-2 z-20 inline-flex min-h-7 items-center rounded border border-zinc-600 bg-black/85 px-2.5 py-1 font-mono text-[10px] font-medium text-zinc-100 backdrop-blur transition hover:border-zinc-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          Data Saver · Load video
        </button>
      )}

      {renderFailed && !poster && (
        <pre
          role="img"
          aria-label={resolvedLabel}
          className="flex h-full w-full items-center justify-center overflow-hidden bg-black p-4 font-mono text-[10px] leading-none text-zinc-200 select-none"
        >
          {fallbackAscii ??
            [
              '........KKKKKKKK........',
              '.....KK||||||||||KK.....',
              '...KK||▫▫▫▫■■▫▫▫▫||KK...',
              '...KK||▫▫■■■■■■▫▫||KK...',
              '.....KK||||||||||KK.....',
              '........KKKKKKKK........',
            ].join('\n')}
        </pre>
      )}
    </div>
  );
}
