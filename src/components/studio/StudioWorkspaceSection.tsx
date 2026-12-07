'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

import { StudioViewport } from './StudioViewport';
import { StyleControlsPanel } from './StyleControlsPanel';
import { useAsciiEngine } from '../../hooks/useAsciiEngine';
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

  useEffect(() => {
    onReady?.();
  }, [onReady]);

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

      {/* Mobile Inspector Scrim Backdrop */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => onSetSidebarOpen(false)}
          className="absolute inset-0 z-20 bg-black/60 backdrop-blur-[1px] md:hidden"
        />
      )}

      {/* Docked Desktop Inspector / Collapsible Mobile Drawer */}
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
