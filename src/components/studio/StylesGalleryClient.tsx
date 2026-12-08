'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { RotateCcw, Search, X } from 'lucide-react';

import { AsciiMotion } from '../motion/AsciiMotion';
import { HeaderBar } from './HeaderBar';
import { SiteFooter } from './SiteFooter';
import { StyleCard } from './StyleCard';
import { useGalleryLiveSlot } from './StylePreviewCanvas';
import { DOT_MATRIX_HORSE_PRESET } from '../../engine/realtime/samplePresets';
import { styleRegistry } from '../../registry';
import type { StylePlugin, UniformValue } from '../../registry/types';

interface ShowcaseClipDef {
  readonly id: string;
  readonly title: string;
  readonly src: string;
  readonly poster: string;
  readonly aspectRatio: string;
  readonly posterWidth: number;
  readonly posterHeight: number;
  readonly featuredSpan?: boolean;
  readonly ariaLabel: string;
  readonly params: Readonly<Record<string, UniformValue>>;
}

const FEATURED_CLIP_PARAMS = {
  ...DOT_MATRIX_HORSE_PRESET,
} as const;

const MOTION_SHOWCASE_CLIPS: readonly ShowcaseClipDef[] = [
  {
    id: 'horse-gallop',
    title: 'FIG.04 · HORSE GALLOP · DOT-MATRIX',
    src: '/motion/horse-gallop.mp4',
    poster: '/motion/horse-gallop.webp',
    aspectRatio: '9 / 5',
    posterWidth: 720,
    posterHeight: 400,
    featuredSpan: true,
    ariaLabel: 'Black and white dot-matrix animation of a galloping horse',
    params: DOT_MATRIX_HORSE_PRESET,
  },
  {
    id: 'eye',
    title: 'FIG.01 · EYE STUDY',
    src: '/motion/eye.mp4',
    poster: '/motion/eye.webp',
    aspectRatio: '4 / 5',
    posterWidth: 720,
    posterHeight: 900,
    ariaLabel: 'FIG.01 · EYE STUDY rendered in Poster Glyph style',
    params: {
      cellSize: 11.25,
      bands: 5,
      ramp: '.K|▫■',
      bgKey: 0,
      reveal: 'wipe-up',
      revealDuration: 1.2,
    },
  },
  {
    id: 'eye-alt',
    title: 'FIG.02 · EYE MATRIX 3×3',
    src: '/motion/eye-alt.mp4',
    poster: '/motion/eye-alt.webp',
    aspectRatio: '4 / 5',
    posterWidth: 720,
    posterHeight: 900,
    ariaLabel: 'FIG.02 · EYE MATRIX 3×3 rendered in Poster Glyph style',
    params: {
      cellSize: 11.25,
      bands: 5,
      ramp: '.K|▫■',
      bgKey: 0,
      reveal: 'wipe-up',
      revealDuration: 1.2,
    },
  },
  {
    id: 'flower-bloom',
    title: 'FIG.03 · FLOWER BLOOM',
    src: '/motion/flower-bloom.mp4',
    poster: '/motion/flower-bloom.webp',
    aspectRatio: '4 / 5',
    posterWidth: 720,
    posterHeight: 900,
    ariaLabel: 'FIG.03 · FLOWER BLOOM rendered in Poster Glyph style',
    params: {
      cellSize: 10,
      bands: 5,
      ramp: '.K|▫■',
      bgKey: 0,
      reveal: 'wipe-up',
      revealDuration: 1.2,
    },
  },
] as const;

type GalleryCategoryId =
  | 'all'
  | 'realtime'
  | 'generative'
  | 'simulations'
  | 'high-res';

interface CategoryFilterDef {
  readonly id: GalleryCategoryId;
  readonly label: string;
  readonly match: (plugin: StylePlugin) => boolean;
}

const CATEGORY_FILTERS: readonly CategoryFilterDef[] = [
  {
    id: 'all',
    label: 'All',
    match: () => true,
  },
  {
    id: 'realtime',
    label: 'Real-Time Filters',
    match: (p) => p.mode === 'realtime',
  },
  {
    id: 'generative',
    label: 'Generative Shaders',
    match: (p) => p.mode === 'generative' && p.executionMode === 'glsl-fragment',
  },
  {
    id: 'simulations',
    label: 'Simulations',
    match: (p) => p.mode === 'generative' && p.executionMode === 'worker-grid',
  },
  {
    id: 'high-res',
    label: 'High-Res Unicode',
    match: (p) =>
      p.category === 'braille' || Boolean(p.supportsDirectionalGlyphs),
  },
] as const;

export function StylesGalleryClient() {
  const allStyles = useMemo(() => styleRegistry.listAllStyles(), []);
  const [selectedCategory, setSelectedCategory] = useState<GalleryCategoryId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [replayCounts, setReplayCounts] = useState<Record<string, number>>({});
  const [showcaseCellSizes, setShowcaseCellSizes] = useState<Record<string, number>>({});
  const [featuredGrid, setFeaturedGrid] = useState<{ cols: number; rows: number; cellSize: number }>({
    cols: 240,
    rows: 133,
    cellSize: DOT_MATRIX_HORSE_PRESET.cellSize,
  });
  const [featuredVisible, setFeaturedVisible] = useState(true);
  const [featuredHovered, setFeaturedHovered] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const featuredWrapRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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
    const el = featuredWrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === el) {
            setFeaturedVisible(entry.isIntersecting);
          }
        }
      },
      { rootMargin: '100px', threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isFeaturedLiveSlot = useGalleryLiveSlot(
    'featured:horse-gallop',
    featuredVisible,
    featuredHovered,
    reducedMotion
  );

  const handleFeaturedGridChange = useCallback(
    (cols: number, rows: number, effectiveCellSize?: number) => {
      const nextCell = effectiveCellSize ?? DOT_MATRIX_HORSE_PRESET.cellSize;
      setFeaturedGrid((prev) =>
        prev.cols === cols && prev.rows === rows && prev.cellSize === nextCell
          ? prev
          : { cols, rows, cellSize: nextCell }
      );
    },
    []
  );

  const handleShowcaseGridChange = useCallback(
    (clipId: string, _cols: number, _rows: number, effectiveCellSize?: number) => {
      if (effectiveCellSize === undefined) return;
      setShowcaseCellSizes((prev) =>
        prev[clipId] === effectiveCellSize ? prev : { ...prev, [clipId]: effectiveCellSize }
      );
    },
    []
  );

  const triggerClipReplay = (clipId: string) => {
    setReplayCounts((prev) => ({
      ...prev,
      [clipId]: (prev[clipId] ?? 0) + 1,
    }));
  };

  const countsByCategory = useMemo(() => {
    const counts: Record<GalleryCategoryId, number> = {
      all: allStyles.length,
      realtime: 0,
      generative: 0,
      simulations: 0,
      'high-res': 0,
    };
    for (const def of CATEGORY_FILTERS) {
      counts[def.id] = allStyles.filter(def.match).length;
    }
    return counts;
  }, [allStyles]);

  const filteredStyles = useMemo(() => {
    const activeFilter =
      CATEGORY_FILTERS.find((c) => c.id === selectedCategory) ?? CATEGORY_FILTERS[0];
    const q = searchQuery.trim().toLowerCase();

    return allStyles.filter((plugin) => {
      if (activeFilter && !activeFilter.match(plugin)) return false;
      if (!q) return true;
      return (
        plugin.name.toLowerCase().includes(q) ||
        plugin.id.toLowerCase().includes(q) ||
        plugin.category.toLowerCase().includes(q) ||
        plugin.description.toLowerCase().includes(q) ||
        plugin.executionMode.toLowerCase().includes(q)
      );
    });
  }, [allStyles, searchQuery, selectedCategory]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const nextIdx = (idx + delta + CATEGORY_FILTERS.length) % CATEGORY_FILTERS.length;
    const nextFilter = CATEGORY_FILTERS[nextIdx];
    if (nextFilter) {
      setSelectedCategory(nextFilter.id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-void)] text-[var(--text-primary)]">
      <HeaderBar activeRoute="styles" />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-7xl flex-1 flex-col border-x border-[var(--border-subtle)] focus:outline-none"
      >
        {/* Editorial Hero Header */}
        <section className="px-4 py-8 sm:px-8 sm:py-10">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--text-muted)]">
            /Curated Style Registry
          </p>
          <div className="mt-2.5 flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl space-y-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-4xl">
                Every filter and shader in ASCII Studio
              </h1>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm">
                Inspect live outputs from our CPU kernel processors, GLSL ES 3.00 fragment shaders,
                and Web Worker simulations. Hover or tap any card to peek source pixels or animate shaders,
                then jump straight into the Studio workspace.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-zinc-400">
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 tabular-nums">
                {allStyles.length} Styles Loaded
              </span>
            </div>
          </div>
        </section>

        {/* Featured Motion Band (Horse Gallop · Strict B&W 4-State Dot Matrix) */}
        <section
          ref={featuredWrapRef}
          aria-labelledby="featured-motion-heading"
          className="border-t border-[#222] bg-black px-4 py-8 sm:px-8"
        >
          <div className="mb-4 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-zinc-400">
                /Featured Motion · Dot Matrix
              </p>
              <h2
                id="featured-motion-heading"
                className="mt-1 font-display text-lg font-bold uppercase tracking-[0.06em] text-white sm:text-xl"
              >
                Monochrome Gallop Study
              </h2>
            </div>
            <p className="font-mono text-[11px] text-zinc-400">
              Hover or tap to replay · Space / Enter toggles playback
            </p>
          </div>

          <figure
            data-featured-motion="horse-gallop"
            onMouseEnter={() => setFeaturedHovered(true)}
            onMouseLeave={() => setFeaturedHovered(false)}
            className="flex flex-col border border-[#222] bg-black p-2"
          >
            <div className="relative border border-[#222] bg-black">
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -left-px z-10 h-2.5 w-2.5 border-t border-l border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -top-px -right-px z-10 h-2.5 w-2.5 border-t border-r border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -left-px z-10 h-2.5 w-2.5 border-b border-l border-zinc-400" />
              <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -right-px z-10 h-2.5 w-2.5 border-b border-r border-zinc-400" />
              <AsciiMotion
                src="/motion/horse-gallop.mp4"
                poster="/motion/horse-gallop.webp"
                style="poster-glyph"
                params={FEATURED_CLIP_PARAMS}
                aspectRatio="9 / 5"
                posterWidth={720}
                posterHeight={400}
                priority={true}
                animate={isFeaturedLiveSlot}
                replayOnHover={true}
                replayOnTap={true}
                interactivePlayback={true}
                replayKey={replayCounts['featured-horse'] ?? 0}
                onGridChange={handleFeaturedGridChange}
                ariaLabel="Black and white dot-matrix animation of a galloping horse"
              />
            </div>
            <figcaption className="mt-2.5 flex flex-col justify-between gap-2 px-0.5 font-mono text-[11px] text-zinc-300 sm:flex-row sm:items-center">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                <span className="font-semibold text-white">
                  FIG.04 / DOT-MATRIX / {featuredGrid.cols}×{featuredGrid.rows} / {DOT_MATRIX_HORSE_PRESET.bands} STATES
                </span>
                <span className="text-zinc-400">
                  cellSize:{featuredGrid.cellSize}px · bands:{DOT_MATRIX_HORSE_PRESET.bands} · ramp:{DOT_MATRIX_HORSE_PRESET.ramp}
                </span>
              </div>
              <button
                type="button"
                onClick={() => triggerClipReplay('featured-horse')}
                aria-label="Replay FIG.04 horse gallop from frame 0"
                className="inline-flex min-h-7 max-md:min-h-11 shrink-0 items-center gap-1 self-start rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10px] font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300 sm:self-auto"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Replay</span>
              </button>
            </figcaption>
          </figure>
        </section>

        {/* Full-Width Motion Showcase Band (Poster Glyph · 4 Clips) */}
        <section
          aria-labelledby="motion-showcase-heading"
          className="border-t border-[#222] bg-black px-4 py-8 sm:px-8"
        >
          <div className="mb-5 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-zinc-400">
                /Motion Showcase · Poster Glyph
              </p>
              <h2
                id="motion-showcase-heading"
                className="mt-1 font-display text-lg font-bold uppercase tracking-[0.06em] text-white sm:text-xl"
              >
                Square-Cell &amp; Dot-Matrix Studies
              </h2>
            </div>
            <p className="font-mono text-[11px] text-zinc-400">
              Hover, tap, or press Replay · Space / Enter toggles play/pause
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-5">
            {MOTION_SHOWCASE_CLIPS.map((clip) => {
              const liveCell =
                showcaseCellSizes[clip.id] ??
                (typeof clip.params.cellSize === 'number' ? clip.params.cellSize : 10);
              const bandsVal = typeof clip.params.bands === 'number' ? clip.params.bands : 5;
              const rampVal = typeof clip.params.ramp === 'string' ? clip.params.ramp : '.K|▫■';

              return (
                <figure
                  key={clip.id}
                  data-showcase-clip={clip.id}
                  className={`flex flex-col border border-[#222] bg-black p-2 ${
                    clip.featuredSpan ? 'order-first sm:order-none sm:col-span-2 lg:col-span-2' : ''
                  }`}
                >
                  <div className="relative border border-[#222] bg-black">
                    <span aria-hidden="true" className="pointer-events-none absolute -top-px -left-px z-10 h-2 w-2 border-t border-l border-zinc-500" />
                    <span aria-hidden="true" className="pointer-events-none absolute -top-px -right-px z-10 h-2 w-2 border-t border-r border-zinc-500" />
                    <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -left-px z-10 h-2 w-2 border-b border-l border-zinc-500" />
                    <span aria-hidden="true" className="pointer-events-none absolute -bottom-px -right-px z-10 h-2 w-2 border-b border-r border-zinc-500" />
                    <AsciiMotion
                      src={clip.src}
                      poster={clip.poster}
                      style="poster-glyph"
                      params={clip.params}
                      aspectRatio={clip.aspectRatio}
                      posterWidth={clip.posterWidth}
                      posterHeight={clip.posterHeight}
                      priority={false}
                      replayOnHover={true}
                      replayOnTap={true}
                      interactivePlayback={true}
                      replayKey={replayCounts[clip.id] ?? 0}
                      onGridChange={(cols, rows, eff) =>
                        handleShowcaseGridChange(clip.id, cols, rows, eff)
                      }
                      ariaLabel={clip.ariaLabel}
                    />
                  </div>
                  <figcaption className="mt-2.5 space-y-1 px-0.5 font-mono text-[11px] text-zinc-300">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-zinc-200">{clip.title}</span>
                      <button
                        type="button"
                        onClick={() => triggerClipReplay(clip.id)}
                        aria-label={`Replay ${clip.title}`}
                        className="inline-flex min-h-7 max-md:min-h-11 shrink-0 items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10px] font-medium text-zinc-200 transition hover:border-zinc-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Replay</span>
                      </button>
                    </div>
                    <div className="break-words text-zinc-400 tabular-nums">
                      cellSize:{liveCell}px · bands:{bandsVal} · ramp:{rampVal}
                    </div>
                  </figcaption>
                </figure>
              );
            })}
          </div>
        </section>

        {/* Sticky Category Filter Tabs & Search */}
        <section
          aria-label="Filter and search styles"
          className="sticky top-0 z-30 border-y border-[var(--border-subtle)] bg-[var(--bg-void)]/95 px-4 py-3 backdrop-blur-md sm:px-8"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div
              role="tablist"
              aria-label="Style categories"
              className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 lg:pb-0"
            >
              {CATEGORY_FILTERS.map((cat, idx) => {
                const isSelected = selectedCategory === cat.id;
                const count = countsByCategory[cat.id];
                return (
                  <button
                    key={cat.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedCategory(cat.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                      isSelected
                        ? 'border-zinc-100 bg-zinc-100 text-zinc-950'
                        : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-300 hover:border-zinc-500 hover:text-white'
                    }`}
                  >
                    <span>{cat.label}</span>
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        isSelected ? 'text-zinc-700' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full lg:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search filters or shaders..."
                aria-label="Search styles"
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] py-1.5 pr-8 pl-8 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search query"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Responsive 1-4 Column Showcase Grid */}
        <section aria-labelledby="styles-grid-heading" className="flex-1 px-4 py-8 sm:px-8">
          <h2 id="styles-grid-heading" className="sr-only">
            Registered Styles Directory
          </h2>
          {filteredStyles.length > 0 ? (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredStyles.map((plugin) => (
                <StyleCard key={plugin.id} plugin={plugin} />
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-card)]/40 px-6 py-14 text-center">
              <p className="text-sm font-medium text-zinc-200">
                No styles match your current filter
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Try clearing the search query or switching back to All styles.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('all');
                  setSearchQuery('');
                }}
                className="mt-4 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-500"
              >
                Reset Filters
              </button>
            </div>
          )}
        </section>
      </main>

      <SiteFooter activeRoute="styles" />
    </div>
  );
}
