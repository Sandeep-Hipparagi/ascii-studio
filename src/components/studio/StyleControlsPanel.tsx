'use client';

import React, { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpDown,
  BookmarkPlus,
  Check,
  ChevronDown,
  Link2,
  Monitor,
  Palette,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Tv,
  Type,
} from 'lucide-react';

import type {
  AsciiEngineSnapshot,
  AtlasFilterMode,
  MediaGradingParams,
  PaletteConfig,
  PostFxUniforms,
} from '../../engine/core/types';
import type { AutoTuneResult, DenoiseMode } from '../../engine/realtime/preprocessPipeline';
import {
  CURATED_POSTER_PRESETS,
  buildShareableStudioUrl,
  deleteUserPreset,
  loadSavedPresets,
  saveUserPreset,
  type NamedStudioPreset,
  type StudioStatePresetPayload,
} from '../../lib/studioPresets';
import { COLOR_PALETTE_PRESETS, listStylesByMode } from '../../registry';
import type {
  ControlGroup,
  StyleMode,
  StylePlugin,
  UniformControl,
  UniformValue,
} from '../../registry/types';

export interface StyleControlsPanelProps {
  readonly snapshot: AsciiEngineSnapshot;
  readonly onSelectStyle: (styleId: string) => void;
  readonly onUpdateUniform: (id: string, value: UniformValue) => void;
  readonly onResetStyle: () => void;
  readonly onApplyPreset?: (payload: StudioStatePresetPayload) => void;
  readonly onSetFontSize: (px: number) => void;
  readonly onSetFilterMode: (mode: AtlasFilterMode) => void;
  readonly onSetRamp: (ramp: string, sortByDensity?: boolean) => void;
  readonly onSortRampByVisualDensity: () => string;
  readonly onSetGrading: (partial: Partial<MediaGradingParams>) => void;
  readonly onSetPalette: (partial: Partial<PaletteConfig>) => void;
  readonly onSetPostFx: (partial: Partial<PostFxUniforms>) => void;
  readonly onSetAutoMode?: (enabled: boolean) => void;
  readonly onSetAutoTuneOverride?: (partial: Partial<AutoTuneResult>) => void;
  readonly onRerunAutoTune?: () => void;
}

type AccordionSectionId =
  | 'style'
  | 'parameters'
  | 'typography'
  | 'color'
  | 'postfx';

const RAMP_OPTIONS = [
  { id: 'detailed', label: 'Detailed (~70)', value: 'detailed' },
  { id: 'classic', label: 'Classic (10)', value: 'classic' },
  { id: 'blocks', label: 'Blocks', value: 'blocks' },
  { id: 'minimal', label: 'Minimal', value: ' .:+*#@' },
  { id: 'directional', label: 'Directional', value: ' .-|/\\+*' },
] as const;

const CONTROL_GROUP_LABELS: Readonly<Record<ControlGroup, string>> = {
  shape: 'Shape & Geometry',
  motion: 'Motion & Timing',
  color: 'Color Response',
  simulation: 'Simulation Kinetics',
  grading: 'Signal Thresholding',
};

function getPluginBadge(plugin: StylePlugin): { label: string; tone: string } {
  if (plugin.mode === 'realtime') {
    if (plugin.category === 'braille') {
      return {
        label: 'Braille 2×4',
        tone: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
      };
    }
    if (plugin.category === 'edge-detection') {
      return {
        label: 'CPU Kernel',
        tone: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
      };
    }
    return {
      label: 'CPU Kernel',
      tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    };
  }
  if (plugin.executionMode === 'worker-grid') {
    return {
      label: 'WebWorker',
      tone: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    };
  }
  if (plugin.category === 'audio-spectral' || plugin.supportsAudio) {
    return {
      label: 'Audio-FFT',
      tone: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    };
  }
  return {
    label: 'WebGL2 Shader',
    tone: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  };
}

export function StyleControlsPanel({
  snapshot,
  onSelectStyle,
  onUpdateUniform,
  onResetStyle,
  onApplyPreset,
  onSetFontSize,
  onSetFilterMode,
  onSetRamp,
  onSortRampByVisualDensity,
  onSetGrading,
  onSetPalette,
  onSetPostFx,
  onSetAutoMode,
  onSetAutoTuneOverride,
  onRerunAutoTune,
}: StyleControlsPanelProps) {
  const [customRampDraft, setCustomRampDraft] = useState<string>(snapshot.ramp);
  const [savedPresets, setSavedPresets] = useState<NamedStudioPreset[]>([]);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSavedPresets(loadSavedPresets());
  }, []);
  const [openSections, setOpenSections] = useState<Record<AccordionSectionId, boolean>>({
    style: true,
    parameters: true,
    typography: false,
    color: false,
    postfx: false,
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCustomRampDraft(snapshot.ramp);
  }, [snapshot.activeStyleId, snapshot.ramp]);

  const realtimeStyles = useMemo(() => listStylesByMode('realtime'), []);
  const generativeStyles = useMemo(() => listStylesByMode('generative'), []);

  const currentMode: StyleMode =
    snapshot.sourceKind === 'generative' ? 'generative' : 'realtime';
  const visibleStyles = currentMode === 'realtime' ? realtimeStyles : generativeStyles;

  const activePlugin = useMemo(() => {
    const all = [...realtimeStyles, ...generativeStyles];
    return all.find((p) => p.id === snapshot.activeStyleId) ?? visibleStyles[0] ?? null;
  }, [generativeStyles, realtimeStyles, snapshot.activeStyleId, visibleStyles]);

  const activeParamValues =
    snapshot.sourceKind === 'generative'
      ? snapshot.generativeParams
      : snapshot.realtimeParams;

  const buildCurrentPayload = (): StudioStatePresetPayload => ({
    style: activePlugin?.id ?? snapshot.activeStyleId ?? 'poster-glyph',
    params: activeParamValues,
    fontSize: snapshot.fontSize,
    ramp: snapshot.ramp,
  });

  const handleCopyPermalink = async () => {
    if (typeof window === 'undefined') return;
    const shareUrl = buildShareableStudioUrl(
      `${window.location.origin}${window.location.pathname}`,
      buildCurrentPayload()
    );
    window.history.replaceState(null, '', shareUrl.replace(window.location.origin, ''));
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  const handleSavePreset = () => {
    const label =
      presetNameDraft.trim() ||
      `${activePlugin?.name ?? 'Custom'} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    const updated = saveUserPreset(label, buildCurrentPayload());
    setSavedPresets(updated);
    setPresetNameDraft('');
  };

  const groupedUniforms = useMemo(() => {
    if (!activePlugin) return [];
    const groups = new Map<ControlGroup | 'general', UniformControl[]>();
    for (const control of activePlugin.uniformSchema) {
      const key = control.group ?? 'general';
      const list = groups.get(key) ?? [];
      list.push(control);
      groups.set(key, list);
    }
    return Array.from(groups.entries());
  }, [activePlugin]);

  const activePalettePresetName = useMemo(() => {
    const match = COLOR_PALETTE_PRESETS.find(
      (preset) =>
        snapshot.palette.colorMode === preset.colorMode &&
        snapshot.palette.fgRgba[0] === preset.fgRgba[0] &&
        snapshot.palette.fgRgba[1] === preset.fgRgba[1] &&
        snapshot.palette.bgRgba[0] === preset.bgRgba[0]
    );
    return match?.name ?? snapshot.palette.colorMode;
  }, [snapshot.palette]);

  const toggleSection = (id: AccordionSectionId) => {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleModeSwitch = (mode: StyleMode) => {
    if (currentMode === mode) return;
    const list = mode === 'realtime' ? realtimeStyles : generativeStyles;
    const first = list[0];
    if (first && snapshot.activeStyleId !== first.id) {
      onSelectStyle(first.id);
    }
  };

  return (
    <aside
      aria-label="Studio Inspector"
      className="flex h-full w-full flex-col bg-[var(--bg-panel)] text-[var(--text-primary)] select-none"
    >
      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
        {/* Top Auto-Tune Panel (Active on Photos, Uploads, and Webcam Frames) */}
        {snapshot.sourceKind === 'media' && (
          <section
            data-auto-tune-panel="true"
            aria-label="Auto tone and signal pre-processing"
            className="bg-zinc-950/60 px-3.5 py-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  role="switch"
                  aria-checked={snapshot.autoMode}
                  onClick={() => onSetAutoMode?.(!snapshot.autoMode)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                    snapshot.autoMode && snapshot.autoStatus === 'auto'
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : snapshot.autoMode
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                        : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-400'
                  }`}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>Auto</span>
                  <span className="rounded bg-black/40 px-1 py-0.5 font-mono text-[9px] uppercase">
                    {snapshot.autoMode && snapshot.autoStatus === 'auto' ? 'Auto' : 'Custom'}
                  </span>
                </button>
              </div>

              {onRerunAutoTune && (
                <button
                  type="button"
                  onClick={onRerunAutoTune}
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Re-run auto</span>
                </button>
              )}
            </div>

            {snapshot.autoTune && (
              <div className="space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-zinc-400 tabular-nums">
                  <span>
                    lvl {snapshot.autoTune.levels.lo.toFixed(2)}..{snapshot.autoTune.levels.hi.toFixed(2)}
                  </span>
                  <span>
                    γ {snapshot.autoTune.gamma.toFixed(2)} · sharp {snapshot.autoTune.sharpenAmount.toFixed(2)}
                  </span>
                </div>

                {/* Denoise selector */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Denoise</span>
                  <div className="inline-flex rounded border border-[var(--border-default)] bg-[var(--bg-card)] p-0.5">
                    {(['none', 'gaussian', 'bilateral'] as const satisfies readonly DenoiseMode[]).map(
                      (mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => onSetAutoTuneOverride?.({ denoise: mode })}
                          className={`rounded px-1.5 py-0.5 text-[10px] capitalize transition ${
                            snapshot.autoTune?.denoise === mode
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {mode}
                        </button>
                      )
                    )}
                  </div>
                </div>

                {/* Stage Toggles */}
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      {
                        key: 'levels',
                        label: 'Levels',
                        active: snapshot.autoTune.levels.enabled,
                        onToggle: () =>
                          onSetAutoTuneOverride?.({
                            levels: {
                              ...snapshot.autoTune!.levels,
                              enabled: !snapshot.autoTune!.levels.enabled,
                            },
                          }),
                      },
                      {
                        key: 'clahe',
                        label: 'CLAHE',
                        active: snapshot.autoTune.clahe,
                        onToggle: () =>
                          onSetAutoTuneOverride?.({ clahe: !snapshot.autoTune!.clahe }),
                      },
                      {
                        key: 'sharpen',
                        label: 'Sharpen',
                        active: snapshot.autoTune.sharpen,
                        onToggle: () =>
                          onSetAutoTuneOverride?.({ sharpen: !snapshot.autoTune!.sharpen }),
                      },
                      {
                        key: 'equalise',
                        label: 'Equalise',
                        active: snapshot.autoTune.equalise,
                        onToggle: () =>
                          onSetAutoTuneOverride?.({ equalise: !snapshot.autoTune!.equalise }),
                      },
                      {
                        key: 'deblock',
                        label: 'Deblock',
                        active: snapshot.autoTune.deblock,
                        onToggle: () =>
                          onSetAutoTuneOverride?.({ deblock: !snapshot.autoTune!.deblock }),
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={item.active}
                      onClick={item.onToggle}
                      className={`rounded border px-1.5 py-1 text-[10px] font-medium transition ${
                        item.active
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Gamma Override */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-zinc-400">
                    <span>Auto Gamma</span>
                    <span className="font-mono text-emerald-300 tabular-nums">
                      {snapshot.autoTune.gamma.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.6}
                    max={1.6}
                    step={0.02}
                    value={snapshot.autoTune.gamma}
                    onChange={(e) =>
                      onSetAutoTuneOverride?.({ gamma: parseFloat(e.target.value) })
                    }
                    className="w-full cursor-pointer accent-emerald-400"
                  />
                </div>
              </div>
            )}
          </section>
        )}

        {/* Accordion 1: Style & Preset */}
        <AccordionSection
          id="style"
          title="Style & Preset"
          summary={activePlugin?.name ?? 'Select style'}
          icon={<Sparkles className="h-3.5 w-3.5 text-emerald-400" />}
          isOpen={openSections.style}
          onToggle={() => toggleSection('style')}
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Rendering mode"
                className="grid flex-1 grid-cols-2 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={currentMode === 'realtime'}
                  onClick={() => handleModeSwitch('realtime')}
                  className={`flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    currentMode === 'realtime'
                      ? 'bg-zinc-800 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>Real-Time</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={currentMode === 'generative'}
                  onClick={() => handleModeSwitch('generative')}
                  className={`flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                    currentMode === 'generative'
                      ? 'bg-zinc-800 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Generative</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {visibleStyles.map((plugin) => {
                const isActive = snapshot.activeStyleId === plugin.id;
                const badge = getPluginBadge(plugin);
                return (
                  <button
                    key={plugin.id}
                    type="button"
                    onClick={() => onSelectStyle(plugin.id)}
                    aria-pressed={isActive}
                    className={`flex flex-col items-start justify-between gap-1.5 rounded-lg border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                      isActive
                        ? 'border-[var(--border-active)] bg-[var(--accent-signal-soft)] text-white'
                        : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-300 hover:border-zinc-600 hover:bg-[var(--bg-card-hover)]'
                    }`}
                  >
                    <span className="text-xs font-semibold leading-snug">
                      {plugin.name}
                    </span>
                    <div className="flex w-full items-center justify-between gap-1.5">
                      <span className="truncate font-mono text-[10px] text-zinc-400">
                        {plugin.category}
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-medium ${badge.tone}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-0.5 text-[11px]">
              <span className="font-mono text-[var(--text-muted)]">
                {visibleStyles.length} presets in mode
              </span>
              <Link
                href="/styles"
                className="inline-flex items-center gap-1 font-medium text-emerald-300 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] rounded"
              >
                <span>Browse Gallery</span>
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </div>
        </AccordionSection>

        {/* Accordion 2: Active Style Parameters */}
        {activePlugin && (
          <AccordionSection
            id="parameters"
            title="Parameters"
            summary={`${activePlugin.uniformSchema.length} controls`}
            icon={<Sliders className="h-3.5 w-3.5 text-sky-400" />}
            isOpen={openSections.parameters}
            onToggle={() => toggleSection('parameters')}
          >
            <div className="space-y-3.5">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-zinc-100">
                    {activePlugin.name}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyPermalink()}
                      aria-label="Copy link to active style and parameters"
                      title="Encode style & parameters into shareable URL"
                      className={`inline-flex min-h-7 shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                        copiedLink
                          ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                          : 'border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:text-white'
                      }`}
                    >
                      {copiedLink ? (
                        <Check className="h-3 w-3 text-emerald-300" />
                      ) : (
                        <Link2 className="h-3 w-3" />
                      )}
                      <span>{copiedLink ? 'Copied!' : 'Copy link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onResetStyle}
                      aria-label="Reset style parameters to defaults"
                      title="Restore default parameters and character ramp"
                      className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:border-emerald-500/50 hover:text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reset Style</span>
                    </button>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">
                  {activePlugin.description}
                </p>
              </div>

              {/* Curated Poster-Glyph Presets + User localStorage Presets */}
              {onApplyPreset && (
                <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]/70 p-2.5">
                  {activePlugin.id === 'poster-glyph' && (
                    <div className="space-y-1.5">
                      <span className="block font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                        Curated Poster-Glyph Presets
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        {CURATED_POSTER_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onApplyPreset(preset.payload)}
                            className="truncate rounded border border-zinc-800 bg-zinc-950/90 px-2 py-1 text-left font-mono text-[10px] text-zinc-200 transition hover:border-emerald-500/50 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                          >
                            {preset.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5 pt-0.5">
                    <span className="block font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      Saved Local Presets
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={presetNameDraft}
                        onChange={(e) => setPresetNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSavePreset();
                          }
                        }}
                        placeholder="Preset name..."
                        aria-label="New preset name"
                        className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSavePreset}
                        aria-label="Save preset"
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-100 hover:border-emerald-500/50 hover:text-emerald-200"
                      >
                        <BookmarkPlus className="h-3 w-3" />
                        <span>Save</span>
                      </button>
                    </div>

                    {savedPresets.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {savedPresets.map((preset) => (
                          <div
                            key={preset.id}
                            className="inline-flex max-w-full items-center rounded border border-zinc-800 bg-zinc-950 text-[10px]"
                          >
                            <button
                              type="button"
                              onClick={() => onApplyPreset(preset.payload)}
                              className="max-w-[140px] truncate px-2 py-1 font-mono text-zinc-200 hover:text-white"
                            >
                              {preset.name}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSavedPresets(deleteUserPreset(preset.id))}
                              aria-label={`Delete preset ${preset.name}`}
                              className="border-l border-zinc-800 px-1.5 py-1 text-zinc-400 hover:text-red-300"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {groupedUniforms.map(([groupKey, controls]) => (
                <div key={groupKey} className="space-y-2.5">
                  {groupedUniforms.length > 1 && groupKey !== 'general' && (
                    <div className="border-b border-[var(--border-subtle)] pb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                      {CONTROL_GROUP_LABELS[groupKey]}
                    </div>
                  )}
                  <div className="space-y-3">
                    {controls.map((control) => (
                      <UniformControlField
                        key={`${activePlugin.id}:${control.id}`}
                        control={control}
                        value={activeParamValues[control.id] ?? control.default}
                        onChange={(val) => onUpdateUniform(control.id, val)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </AccordionSection>
        )}

        {/* Accordion 3: Typography & Ramp */}
        <AccordionSection
          id="typography"
          title="Typography & Ramp"
          summary={`${snapshot.fontSize}px · ${snapshot.cols}×${snapshot.rows}`}
          icon={<Type className="h-3.5 w-3.5 text-zinc-300" />}
          isOpen={openSections.typography}
          onToggle={() => toggleSection('typography')}
        >
          <div className="space-y-4">
            {/* Cell Size / Grid Resolution */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="studio-font-size" className="font-medium text-zinc-300">
                  Cell Size (Grid: {snapshot.cols}×{snapshot.rows})
                </label>
                <span className="font-mono text-zinc-400">{snapshot.fontSize}px</span>
              </div>
              <input
                id="studio-font-size"
                type="range"
                min={6}
                max={28}
                step={0.5}
                value={snapshot.fontSize}
                onDoubleClick={() => onSetFontSize(12)}
                onChange={(e) => onSetFontSize(parseFloat(e.target.value))}
                className="w-full cursor-pointer accent-emerald-400"
              />
            </div>

            {/* Atlas Filtering */}
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300">Atlas Filtering</span>
              <div className="inline-flex rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] p-0.5">
                {(['linear', 'nearest'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onSetFilterMode(mode)}
                    className={`rounded px-2 py-1 text-[11px] font-medium capitalize transition ${
                      snapshot.filterMode === mode
                        ? 'bg-zinc-700 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* Character Ramp Selector & Density Sort */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-300">Character Ramp</span>
                <button
                  type="button"
                  onClick={() => {
                    onSetRamp(customRampDraft, false);
                    const sorted = onSortRampByVisualDensity();
                    if (sorted) setCustomRampDraft(sorted);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-emerald-300 hover:border-emerald-500/50"
                >
                  <ArrowUpDown className="h-3 w-3" />
                  <span>Sort Density</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {RAMP_OPTIONS.map((opt) => {
                  const resolvedOptValue =
                    opt.id === 'detailed' ? (snapshot.sortedDenseRamp ?? opt.value) : opt.value;
                  const isSelected =
                    snapshot.ramp === resolvedOptValue ||
                    snapshot.ramp === opt.value ||
                    (opt.id === 'detailed' && snapshot.ramp.length >= 40) ||
                    (opt.id === 'classic' && snapshot.ramp.length === 10) ||
                    (opt.id === 'blocks' && snapshot.ramp.includes('▓'));
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setCustomRampDraft(resolvedOptValue);
                        onSetRamp(opt.value, false);
                      }}
                      className={`rounded border px-2 py-1 text-[11px] transition ${
                        isSelected
                          ? 'border-[var(--border-active)] bg-[var(--accent-signal-soft)] text-emerald-200'
                          : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                aria-label="Custom character ramp"
                value={customRampDraft}
                onChange={(e) => {
                  setCustomRampDraft(e.target.value);
                  if (e.target.value.length > 0) {
                    onSetRamp(e.target.value, false);
                  }
                }}
                className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                placeholder=" .:-=+*#%@"
              />
            </div>
          </div>
        </AccordionSection>

        {/* Accordion 4: Color & Palette */}
        <AccordionSection
          id="color"
          title="Color & Palette"
          summary={activePalettePresetName}
          icon={<Palette className="h-3.5 w-3.5 text-amber-300" />}
          isOpen={openSections.color}
          onToggle={() => toggleSection('color')}
        >
          <div className="space-y-2.5">
            <span className="block text-xs font-medium text-zinc-300">
              Color Palette Preset
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {COLOR_PALETTE_PRESETS.map((preset) => {
                const selected =
                  snapshot.palette.colorMode === preset.colorMode &&
                  snapshot.palette.fgRgba[0] === preset.fgRgba[0] &&
                  snapshot.palette.fgRgba[1] === preset.fgRgba[1] &&
                  snapshot.palette.bgRgba[0] === preset.bgRgba[0];

                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      onSetPalette({
                        colorMode: preset.colorMode,
                        fgRgba: preset.fgRgba,
                        bgRgba: preset.bgRgba,
                      })
                    }
                    className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition ${
                      selected
                        ? 'border-[var(--border-active)] bg-[var(--accent-signal-soft)] text-white'
                        : 'border-[var(--border-default)] bg-[var(--bg-card)] text-zinc-300 hover:border-zinc-600'
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/20"
                      style={{ backgroundColor: preset.accentHex }}
                    />
                    <span className="truncate">{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </AccordionSection>

        {/* Accordion 5: CRT & Post-FX */}
        <AccordionSection
          id="postfx"
          title="CRT & Post-FX"
          summary={
            snapshot.postFx.crtScanlineIntensity > 0 || snapshot.postFx.bloomIntensity > 0
              ? 'FX Active'
              : 'Neutral'
          }
          icon={<Tv className="h-3.5 w-3.5 text-violet-300" />}
          isOpen={openSections.postfx}
          onToggle={() => toggleSection('postfx')}
        >
          <div className="space-y-4">
            <div className="space-y-3 border-b border-[var(--border-subtle)] pb-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-zinc-400">
                Tone &amp; Grading
              </div>
              <SimpleSlider
                label="Brightness"
                value={snapshot.grading.brightness}
                min={-0.5}
                max={0.5}
                step={0.02}
                defaultValue={0}
                onChange={(v) => onSetGrading({ brightness: v })}
              />
              <SimpleSlider
                label="Contrast"
                value={snapshot.grading.contrast}
                min={-0.9}
                max={0.9}
                step={0.02}
                defaultValue={0}
                onChange={(v) => onSetGrading({ contrast: v })}
              />
              <SimpleSlider
                label="Gamma"
                value={snapshot.grading.gamma}
                min={0.3}
                max={2.5}
                step={0.05}
                defaultValue={1.0}
                onChange={(v) => onSetGrading({ gamma: v })}
              />
            </div>

            <div className="space-y-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-zinc-400">
                CRT &amp; Phosphor FX
              </div>
              <SimpleSlider
                label="CRT Scanlines"
                value={snapshot.postFx.crtScanlineIntensity}
                min={0}
                max={0.85}
                step={0.02}
                defaultValue={0}
                onChange={(v) => onSetPostFx({ crtScanlineIntensity: v })}
              />
              <SimpleSlider
                label="Scanline Density"
                value={snapshot.postFx.crtScanlineDensity}
                min={0.5}
                max={3.5}
                step={0.1}
                defaultValue={1.5}
                onChange={(v) => onSetPostFx({ crtScanlineDensity: v })}
              />
              <SimpleSlider
                label="Phosphor Bloom"
                value={snapshot.postFx.bloomIntensity}
                min={0}
                max={1.5}
                step={0.05}
                defaultValue={0}
                onChange={(v) => onSetPostFx({ bloomIntensity: v })}
              />
              <SimpleSlider
                label="Source Backdrop"
                value={snapshot.postFx.backdropOpacity ?? 0}
                min={0}
                max={0.6}
                step={0.02}
                defaultValue={0}
                onChange={(v) => onSetPostFx({ backdropOpacity: v })}
              />
            </div>
          </div>
        </AccordionSection>
      </div>
    </aside>
  );
}

// --- Collapsible Accordion Wrapper ---

function AccordionSection({
  id,
  title,
  summary,
  icon,
  isOpen,
  onToggle,
  children,
}: {
  readonly id: AccordionSectionId;
  readonly title: string;
  readonly summary: string;
  readonly icon: ReactNode;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const panelId = `inspector-accordion-${id}`;
  return (
    <section aria-labelledby={`${panelId}-trigger`}>
      <button
        id={`${panelId}-trigger`}
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-zinc-900/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-focus)]"
      >
        <div className="flex items-center gap-2">
          {icon}
          <span className="text-xs font-semibold tracking-tight text-zinc-100">
            {title}
          </span>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
            {summary}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-150 ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </div>
      </button>
      {isOpen && (
        <div id={panelId} className="px-3.5 pb-3.5 pt-1">
          {children}
        </div>
      )}
    </section>
  );
}

// --- Schema-Driven Uniform Field Renderer ---

function UniformControlField({
  control,
  value,
  onChange,
}: {
  readonly control: UniformControl;
  readonly value: UniformValue;
  readonly onChange: (value: UniformValue) => void;
}) {
  switch (control.kind) {
    case 'slider': {
      const numVal = typeof value === 'number' ? value : control.default;
      return (
        <SimpleSlider
          label={control.label}
          value={numVal}
          min={control.min}
          max={control.max}
          step={control.step}
          defaultValue={control.default}
          unit={control.unit}
          onChange={onChange}
        />
      );
    }

    case 'toggle': {
      const boolVal = typeof value === 'boolean' ? value : control.default;
      return (
        <div className="flex items-center justify-between py-1">
          <span className="text-xs font-medium text-zinc-300">{control.label}</span>
          <button
            type="button"
            role="switch"
            aria-checked={boolVal}
            aria-label={control.label}
            onClick={() => onChange(!boolVal)}
            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              boolVal ? 'bg-emerald-500' : 'bg-zinc-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                boolVal ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      );
    }

    case 'select': {
      const strVal = typeof value === 'string' ? value : control.default;
      if (control.options.length <= 4) {
        return (
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-zinc-300">
              {control.label}
            </span>
            <div className="flex flex-wrap gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] p-1">
              {control.options.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange(opt.value)}
                  className={`flex-1 rounded px-2 py-1 text-[11px] font-medium transition ${
                    strVal === opt.value
                      ? 'bg-zinc-700 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        );
      }

      return (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-300">
            {control.label}
          </label>
          <select
            value={strVal}
            onChange={(e) => onChange(e.target.value)}
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
          >
            {control.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      );
    }

    case 'color': {
      const colorVal = typeof value === 'string' ? value : control.default;
      return (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-zinc-300">{control.label}</span>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              aria-label={`${control.label} swatch`}
              value={colorVal}
              onChange={(e) => onChange(e.target.value)}
              className="h-6 w-7 cursor-pointer rounded border border-zinc-700 bg-transparent p-0"
            />
            <input
              type="text"
              aria-label={`${control.label} hex`}
              value={colorVal}
              onChange={(e) => onChange(e.target.value)}
              className="w-20 rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 font-mono text-xs text-zinc-200"
            />
          </div>
        </div>
      );
    }

    case 'text': {
      const strVal = typeof value === 'string' ? value : control.default;
      return (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-300">
            {control.label}
          </label>
          <input
            type="text"
            aria-label={control.label}
            value={strVal}
            placeholder={control.placeholder}
            onChange={(e) => onChange(e.target.value)}
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      );
    }

    case 'vec2': {
      const vecVal = Array.isArray(value) ? value : control.default;
      const vx = Number(vecVal[0] ?? control.default[0]);
      const vy = Number(vecVal[1] ?? control.default[1]);
      return (
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-zinc-300">
            {control.label}
          </span>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-xs">
              <span className="text-zinc-500">X</span>
              <input
                type="number"
                min={control.min[0]}
                max={control.max[0]}
                step={control.step[0]}
                value={vx}
                onChange={(e) => onChange([parseFloat(e.target.value) || 0, vy])}
                className="w-full bg-transparent font-mono text-zinc-100 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 rounded border border-[var(--border-default)] bg-[var(--bg-card)] px-2 py-1 text-xs">
              <span className="text-zinc-500">Y</span>
              <input
                type="number"
                min={control.min[1]}
                max={control.max[1]}
                step={control.step[1]}
                value={vy}
                onChange={(e) => onChange([vx, parseFloat(e.target.value) || 0])}
                className="w-full bg-transparent font-mono text-zinc-100 focus:outline-none"
              />
            </label>
          </div>
        </div>
      );
    }
  }
}

function SimpleSlider({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  unit,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly unit?: string;
  readonly onChange: (val: number) => void;
}) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-zinc-300">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-zinc-400">
          {value.toFixed(decimals)}
          {unit ?? ''}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        title="Double-click to reset to default"
        onDoubleClick={() => onChange(defaultValue)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full cursor-pointer accent-emerald-400"
      />
    </div>
  );
}
