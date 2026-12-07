'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowRight } from 'lucide-react';

import { AsciiMotion } from '../motion/AsciiMotion';
import { TypewriterCopy } from '../motion/TypewriterCopy';
import { ExportModal } from './ExportModal';
import { HeaderBar } from './HeaderBar';
import { SiteFooter } from './SiteFooter';
import { StudioViewport } from './StudioViewport';
import { StyleControlsPanel } from './StyleControlsPanel';
import { useAsciiEngine } from '../../hooks/useAsciiEngine';
import { getStyleById, resolveQuickStyleId, styleRegistry } from '../../registry';

const HERO_PARAGRAPH =
  'ASCII motion transforms images into dynamic grids of text characters, blending retro aesthetics with real-time WebGL2 shaders.';

function StyleQuerySync({
  onSelectStyle,
  onDeepLinkScroll,
}: {
  readonly onSelectStyle: (
    styleId: string,
    options?: { readonly fromUrl?: boolean; readonly syncUrl?: boolean }
  ) => void;
  readonly onDeepLinkScroll: () => void;
}) {
  const searchParams = useSearchParams();
  const styleParam = searchParams.get('style');

  useEffect(() => {
    if (!styleParam) return;
    const plugin = getStyleById(styleParam);
    if (!plugin) return;
    onSelectStyle(plugin.id, { fromUrl: true });
    onDeepLinkScroll();
  }, [onDeepLinkScroll, onSelectStyle, styleParam]);

  return null;
}

export function HomeClient() {
  const {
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
    setFontSize,
    setRamp,
    sortRampByVisualDensity,
    setGrading,
    setPalette,
    setPostFx,
    setFilterMode,
    togglePlay,
    resetSimulation,
    resetStyle,
    renderCompareSource,
    exportArtifact,
    onPointerDown,
    onPointerMove,
    onPointerUp,
  } = useAsciiEngine('classic-density');

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [heroGrid, setHeroGrid] = useState<{ cols: number; rows: number }>({
    cols: 64,
    rows: 80,
  });
  const studioRef = useRef<HTMLDivElement | null>(null);

  const scrollToStudio = useCallback(() => {
    studioRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleDeepLinkScroll = useCallback(() => {
    studioRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
  }, []);

  const handleTryPosterGlyph = useCallback(() => {
    setStyle('poster-glyph');
    void loadCuratedSample('eye').catch(() => {});
    scrollToStudio();
  }, [loadCuratedSample, scrollToStudio, setStyle]);

  const handleHeroGridChange = useCallback((cols: number, rows: number) => {
    setHeroGrid((prev) => (prev.cols === cols && prev.rows === rows ? prev : { cols, rows }));
  }, []);

  // Open docked inspector by default on desktop/tablet viewports (>= 768px)
  // while keeping mobile (< 768px) unobstructed on initial load.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 768) {
      // Viewport-dependent init must stay effect-based to avoid SSG hydration mismatch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSidebarOpen(true);
    }
  }, []);

  const quickStyleIds = useMemo(
    () => styleRegistry.listAllStyles().map((s) => s.id),
    []
  );

  // Global Studio Keyboard Shortcuts: Space (play/pause), Cmd/Ctrl+E (export), 1-9/0 (styles), Escape (mobile drawer)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEditingText =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      const isInteractiveControl = Boolean(
        target?.closest('button, a, [role="button"], [role="switch"], [role="tab"], [role="slider"], summary')
      );

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setExportOpen((open) => !open);
        return;
      }

      if (e.key === 'Escape' && !exportOpen && typeof window !== 'undefined' && window.innerWidth < 768) {
        setSidebarOpen(false);
        return;
      }

      if (isEditingText || exportOpen) return;

      if (e.code === 'Space') {
        const insideStudio = Boolean(
          studioRef.current && target && studioRef.current.contains(target)
        );
        const scrolledToStudio = typeof window !== 'undefined' && window.scrollY > 160;
        if (isInteractiveControl || (!insideStudio && !scrolledToStudio)) return;
        e.preventDefault();
        togglePlay();
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const styleId = resolveQuickStyleId(e.key, quickStyleIds);
        if (styleId) {
          e.preventDefault();
          setStyle(styleId);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exportOpen, quickStyleIds, setStyle, togglePlay]);

  return (
    <div className="flex min-h-screen w-full flex-col bg-[var(--bg-void)] text-[var(--text-primary)]">
      <Suspense fallback={null}>
        <StyleQuerySync
          onSelectStyle={setStyle}
          onDeepLinkScroll={handleDeepLinkScroll}
        />
      </Suspense>

      <HeaderBar
        activeRoute="studio"
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((s) => !s)}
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

      {/* Responsive Split-Pane Studio Workspace */}
      <main
        id="studio"
        ref={studioRef}
        className="relative flex h-[calc(100dvh-3rem)] min-h-[540px] w-full overflow-hidden bg-[var(--bg-panel)]"
      >
        <section className="relative flex min-w-0 flex-1">
          <StudioViewport
            containerRef={containerRef}
            canvasRef={canvasRef}
            snapshot={snapshot}
            audioState={audioState}
            onTogglePlay={togglePlay}
            onToggleWebcam={toggleWebcam}
            onToggleAudioMic={toggleAudioMic}
            onLoadAudioFile={loadAudioFile}
            onStopAudio={stopAudio}
            onLoadFile={loadMediaFile}
            onLoadSamplePreset={loadSamplePreset}
            onLoadCuratedSample={loadCuratedSample}
            onRenderCompareSource={renderCompareSource}
            onResetSimulation={resetSimulation}
            onOpenExport={() => setExportOpen(true)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
        </section>

        {/* Mobile Inspector Scrim Backdrop */}
        {sidebarOpen && (
          <div
            aria-hidden="true"
            onClick={() => setSidebarOpen(false)}
            className="absolute inset-0 z-20 bg-black/60 backdrop-blur-[1px] md:hidden"
          />
        )}

        {/* Docked Desktop Inspector / Collapsible Mobile Slide-Over Drawer */}
        {sidebarOpen && (
          <div className="absolute inset-y-0 right-0 z-30 w-80 max-w-[88vw] border-l border-[var(--border-subtle)] bg-[var(--bg-panel)] shadow-2xl md:static md:w-[360px] lg:w-[384px] md:shadow-none">
            <StyleControlsPanel
              snapshot={snapshot}
              onSelectStyle={setStyle}
              onUpdateUniform={updateUniform}
              onResetStyle={resetStyle}
              onSetFontSize={setFontSize}
              onSetFilterMode={setFilterMode}
              onSetRamp={setRamp}
              onSortRampByVisualDensity={sortRampByVisualDensity}
              onSetGrading={setGrading}
              onSetPalette={setPalette}
              onSetPostFx={setPostFx}
            />
          </div>
        )}
      </main>

      <SiteFooter activeRoute="studio" />

      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        snapshot={snapshot}
        onExport={exportArtifact}
      />
    </div>
  );
}
