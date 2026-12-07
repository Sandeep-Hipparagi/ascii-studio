'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowRight, Terminal } from 'lucide-react';

import { AsciiMotion } from '../motion/AsciiMotion';
import { TypewriterCopy } from '../motion/TypewriterCopy';
import { HeaderBar } from './HeaderBar';
import { SiteFooter } from './SiteFooter';
import type { StudioWorkspaceRequest } from './StudioWorkspaceSection';
import { getStyleById, resolveQuickStyleId, styleRegistry } from '../../registry';

const LazyStudioWorkspace = dynamic(
  () => import('./StudioWorkspaceSection').then((m) => m.StudioWorkspaceSection),
  { ssr: false }
);

const HERO_PARAGRAPH =
  'ASCII motion transforms images into dynamic grids of text characters, blending retro aesthetics with real-time WebGL2 shaders.';

function StyleQuerySync({
  onDeepLinkStyle,
}: {
  readonly onDeepLinkStyle: (styleId: string) => void;
}) {
  const searchParams = useSearchParams();
  const styleParam = searchParams.get('style');

  useEffect(() => {
    if (!styleParam) return;
    const plugin = getStyleById(styleParam);
    if (!plugin) return;
    onDeepLinkStyle(plugin.id);
  }, [onDeepLinkStyle, styleParam]);

  return null;
}

export function HomeClient() {
  const [studioActivated, setStudioActivated] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [initialStyleId, setInitialStyleId] = useState('classic-density');
  const [workspaceRequest, setWorkspaceRequest] = useState<StudioWorkspaceRequest | null>(null);
  const [heroGrid, setHeroGrid] = useState<{ cols: number; rows: number }>({
    cols: 64,
    rows: 80,
  });

  const studioRef = useRef<HTMLDivElement | null>(null);
  const requestNonceRef = useRef(0);
  const quickStyleIds = useMemo(
    () => styleRegistry.listAllStyles().map((s) => s.id),
    []
  );

  const scrollToStudio = useCallback((behavior: ScrollBehavior = 'smooth') => {
    studioRef.current?.scrollIntoView({ behavior, block: 'start' });
  }, []);

  const activateAndRequest = useCallback(
    (styleId?: string, sampleId?: 'eye' | 'eye-alt' | 'flower-bloom') => {
      if (styleId) {
        setInitialStyleId(styleId);
      }
      requestNonceRef.current += 1;
      setWorkspaceRequest({
        nonce: requestNonceRef.current,
        styleId,
        sampleId,
      });
      setStudioActivated(true);
    },
    []
  );

  const handleDeepLinkStyle = useCallback(
    (styleId: string) => {
      activateAndRequest(styleId);
      scrollToStudio('auto');
    },
    [activateAndRequest, scrollToStudio]
  );

  const handleTryPosterGlyph = useCallback(() => {
    activateAndRequest('poster-glyph', 'eye');
    scrollToStudio('smooth');
  }, [activateAndRequest, scrollToStudio]);

  const handleToggleSidebar = useCallback(() => {
    setStudioActivated(true);
    setSidebarOpen((prev) => {
      const next = !prev;
      if (next) {
        scrollToStudio('smooth');
      }
      return next;
    });
  }, [scrollToStudio]);

  const handleHeroGridChange = useCallback((cols: number, rows: number) => {
    setHeroGrid((prev) => (prev.cols === cols && prev.rows === rows ? prev : { cols, rows }));
  }, []);

  // Open docked inspector by default on desktop/tablet viewports (>= 768px)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 768) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSidebarOpen(true);
    }
    if (typeof window !== 'undefined' && (window.location.hash === '#studio' || window.location.hash.startsWith('#s='))) {
      setStudioActivated(true);
      studioRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, []);

  // Lazy-load the heavy Studio engine chunk only when scrolled near `#studio`
  useEffect(() => {
    if (studioActivated) return;
    const el = studioRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setStudioActivated(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setStudioActivated(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '150px', threshold: 0.01 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [studioActivated]);

  // Pre-activate Studio cleanly if the user presses a 1-9/0 quick-style key while still on Hero
  useEffect(() => {
    if (studioActivated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const styleId = resolveQuickStyleId(e.key, quickStyleIds);
        if (styleId) {
          e.preventDefault();
          activateAndRequest(styleId);
          scrollToStudio('smooth');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activateAndRequest, quickStyleIds, scrollToStudio, studioActivated]);

  return (
    <div className="flex min-h-screen w-full flex-col bg-[var(--bg-void)] text-[var(--text-primary)]">
      <Suspense fallback={null}>
        <StyleQuerySync onDeepLinkStyle={handleDeepLinkStyle} />
      </Suspense>

      <HeaderBar
        activeRoute="studio"
        sidebarOpen={sidebarOpen}
        onToggleSidebar={handleToggleSidebar}
      />

      {/* Editorial Motion Hero Section */}
      <section
        id="main-content"
        tabIndex={-1}
        aria-labelledby="hero-motion-heading"
        className="border-b border-[#222] bg-black focus:outline-none"
      >
        <div className="mx-auto grid w-full max-w-7xl grid-cols-1 items-center gap-8 px-4 py-8 sm:px-8 sm:py-12 md:grid-cols-12 md:gap-10 lg:gap-14 lg:py-16">
          {/* Left Column (Typography Companion): stacked second on mobile */}
          <div className="order-2 flex flex-col justify-between gap-6 md:order-1 md:col-span-6 lg:col-span-6">
            <div className="space-y-2.5">
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-zinc-400">
                /01 · POSTER-GLYPH ENGINE
              </p>
              <h1
                id="hero-motion-heading"
                className="font-display text-4xl font-bold uppercase leading-[0.98] tracking-[0.06em] text-white sm:text-5xl lg:text-6xl"
              >
                ASCII MOTION
              </h1>
              <p className="font-display text-xs font-semibold uppercase tracking-[0.26em] text-zinc-300 sm:text-sm">
                CODE MEETS MOVEMENT
              </p>
            </div>

            <div className="border-t border-[#222] pt-5">
              <TypewriterCopy
                text={HERO_PARAGRAPH}
                charIntervalMs={35}
                className="ml-auto max-w-md text-right font-mono text-xs leading-relaxed text-zinc-300 sm:text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleTryPosterGlyph}
                className="inline-flex min-h-10 items-center gap-2 rounded-md border border-zinc-100 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
              >
                <span>Open in Studio</span>
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <Link
                href="/styles"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-[#333] bg-zinc-950 px-4 py-2 font-mono text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
              >
                <span>Explore {quickStyleIds.length} Styles</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {/* Right Column (4:5 Poster-Glyph Eye Frame): motion first on mobile */}
          <figure className="order-1 mx-auto w-full max-w-[530px] md:order-2 md:col-span-6 lg:col-span-6">
            <div className="relative border border-[#222] bg-black p-2">
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -left-px z-10 h-2.5 w-2.5 border-t border-l border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -right-px z-10 h-2.5 w-2.5 border-t border-r border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -left-px z-10 h-2.5 w-2.5 border-b border-l border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -right-px z-10 h-2.5 w-2.5 border-b border-r border-zinc-400" />

              <AsciiMotion
                src="/motion/eye.mp4"
                poster="/motion/eye.webp"
                style="poster-glyph"
                params={{ cellSize: 8 }}
                aspectRatio="4 / 5"
                priority={true}
                replayOnHover={true}
                onGridChange={handleHeroGridChange}
                ariaLabel="Monochrome eye study rendered in Poster Glyph 5-band ASCII motion"
              />
            </div>
            <figcaption className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.12em] text-zinc-400 tabular-nums">
              <span className="whitespace-nowrap">
                FIG.01 / POSTER-GLYPH / {heroGrid.cols}×{heroGrid.rows}
              </span>
              <span aria-hidden="true" className="hidden text-zinc-500 sm:inline">·</span>
              <span className="whitespace-nowrap">5 BANDS · EMA 0.35</span>
            </figcaption>
          </figure>
        </div>
      </section>

      {/* Responsive Split-Pane Studio Workspace (lazy-mounted below the fold) */}
      <main
        id="studio"
        ref={studioRef}
        className="relative flex h-[calc(100dvh-3rem)] min-h-[540px] w-full overflow-hidden bg-[var(--bg-panel)]"
      >
        {studioActivated ? (
          <LazyStudioWorkspace
            initialStyleId={initialStyleId}
            request={workspaceRequest}
            sidebarOpen={sidebarOpen}
            onSetSidebarOpen={setSidebarOpen}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-emerald-400">
              <Terminal className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="font-mono text-xs uppercase tracking-[0.14em] text-zinc-300">
              Interactive WebGL2 Studio Ready Below
            </p>
            <button
              type="button"
              onClick={() => activateAndRequest()}
              className="inline-flex min-h-10 items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 font-mono text-xs font-medium text-zinc-100 transition hover:border-zinc-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
            >
              Launch Studio Engine
            </button>
          </div>
        )}
      </main>

      <SiteFooter activeRoute="studio" />
    </div>
  );
}
