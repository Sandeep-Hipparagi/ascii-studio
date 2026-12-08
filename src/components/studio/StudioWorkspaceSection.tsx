'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

import { StudioViewport } from './StudioViewport';
import { StyleControlsPanel } from './StyleControlsPanel';
import { useAsciiEngine } from '../../hooks/useAsciiEngine';
import {
  decodeStudioPermalinkHash,
  type StudioStatePresetPayload,
} from '../../lib/studioPresets';
import { getStyleById, resolveQuickStyleId, styleRegistry } from '../../registry';

const LazyExportModal = dynamic(
  () => import('./ExportModal').then((m) => m.ExportModal),
  { ssr: false }
);

export interface StudioWorkspaceRequest {
  readonly nonce: number;
  readonly styleId?: string;
  readonly sampleId?: 'eye' | 'eye-alt' | 'flower-bloom';
}

export interface StudioWorkspaceSectionProps {
  readonly initialStyleId?: string;
  readonly request?: StudioWorkspaceRequest | null;
  readonly sidebarOpen: boolean;
  readonly onSetSidebarOpen: (open: boolean) => void;
  readonly onReady?: () => void;
}

export function StudioWorkspaceSection({
  initialStyleId = 'classic-density',
  request,
  sidebarOpen,
  onSetSidebarOpen,
  onReady,
}: StudioWorkspaceSectionProps) {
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
  } = useAsciiEngine(initialStyleId);

  const [exportOpen, setExportOpen] = useState(false);
  const handledNonceRef = useRef<number>(0);
  const hashAppliedRef = useRef(false);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  const applyPresetPayload = useCallback(
    (payload: StudioStatePresetPayload) => {
      const plugin = getStyleById(payload.style);
      if (!plugin) return;
      setStyle(plugin.id, { fromUrl: true });
      for (const [k, v] of Object.entries(payload.params)) {
        updateUniform(k, v);
      }
      if (typeof payload.ramp === 'string' && payload.ramp.length > 0) {
        setRamp(payload.ramp, false);
      }
      if (typeof payload.fontSize === 'number') {
        setFontSize(payload.fontSize);
      }
    },
    [setFontSize, setRamp, setStyle, updateUniform]
  );

  // Restore full style + params from URL hash `#s=` on initial mount
  useEffect(() => {
    if (hashAppliedRef.current || typeof window === 'undefined') return;
    hashAppliedRef.current = true;
    const decoded = decodeStudioPermalinkHash(window.location.hash);
    if (decoded) {
      applyPresetPayload(decoded);
    }
  }, [applyPresetPayload]);

  // Apply explicit command requests triggered before or after dynamic mount
  useEffect(() => {
    if (!request || request.nonce === handledNonceRef.current) return;
    handledNonceRef.current = request.nonce;

    if (request.styleId) {
      const plugin = getStyleById(request.styleId);
      if (plugin) {
        setStyle(plugin.id, { fromUrl: true });
      }
    }
    if (request.sampleId) {
      void loadCuratedSample(request.sampleId).catch(() => {});
    }
  }, [loadCuratedSample, request, setStyle]);

  const quickStyleIds = useMemo(
    () => styleRegistry.listAllStyles().map((s) => s.id),
    []
  );

  // Studio keyboard shortcuts: Cmd/Ctrl+E (Export), Escape (close drawer), Space (play/pause), 1-9/0 (styles)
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
        onSetSidebarOpen(false);
        return;
      }

      if (isEditingText || exportOpen) return;

      if (e.code === 'Space') {
        const studioEl = document.getElementById('studio');
        const insideStudio = Boolean(studioEl && target && studioEl.contains(target));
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
  }, [exportOpen, onSetSidebarOpen, quickStyleIds, setStyle, togglePlay]);

  return (
    <>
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

      {/* Mobile Bottom-Sheet Scrim Backdrop */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => onSetSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-[1px] md:hidden"
        />
      )}

      {/* Docked Desktop Inspector / Mobile Bottom-Sheet Controls */}
      {sidebarOpen && (
        <div
          role="dialog"
          aria-label="Style parameters inspector"
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[78dvh] flex-col rounded-t-2xl border-t border-zinc-700 bg-[var(--bg-panel)] shadow-2xl md:static md:inset-auto md:z-auto md:max-h-none md:w-[360px] lg:w-[384px] md:rounded-none md:border-t-0 md:border-l md:border-[var(--border-subtle)] md:shadow-none"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2 md:hidden">
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-zinc-300">
              Style Controls
            </span>
            <button
              type="button"
              onClick={() => onSetSidebarOpen(false)}
              className="inline-flex min-h-11 items-center rounded-md border border-zinc-700 bg-zinc-900 px-3 text-xs font-medium text-zinc-100 hover:bg-zinc-800"
            >
              Done
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <StyleControlsPanel
              snapshot={snapshot}
              onSelectStyle={setStyle}
              onUpdateUniform={updateUniform}
              onResetStyle={resetStyle}
              onApplyPreset={applyPresetPayload}
              onSetFontSize={setFontSize}
              onSetFilterMode={setFilterMode}
              onSetRamp={setRamp}
              onSortRampByVisualDensity={sortRampByVisualDensity}
              onSetGrading={setGrading}
              onSetPalette={setPalette}
              onSetPostFx={setPostFx}
              onSetAutoMode={setAutoMode}
              onSetAutoTuneOverride={setAutoTuneOverride}
              onRerunAutoTune={rerunAutoTune}
            />
          </div>
        </div>
      )}

      {exportOpen && (
        <LazyExportModal
          isOpen={exportOpen}
          onClose={() => setExportOpen(false)}
          snapshot={snapshot}
          onExport={exportArtifact}
        />
      )}
    </>
  );
}
