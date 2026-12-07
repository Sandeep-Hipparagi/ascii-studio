'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, Lock, Scale } from 'lucide-react';
import { CREDITS_URL, GITHUB_REPO_URL, LICENSE_URL } from '../../lib/siteConfig';

export interface SiteFooterProps {
  readonly activeRoute: 'studio' | 'styles';
}

export function GitHubMark({ className = 'h-3.5 w-3.5' }: { readonly className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  );
}

export function SiteFooter({ activeRoute }: SiteFooterProps) {
  return (
    <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-void)] px-4 py-6 text-xs text-zinc-400 sm:px-8">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1.5">
          <p className="inline-flex items-center gap-2 font-mono text-[11px] text-zinc-200">
            <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <span>
              100% client-side, media never uploaded. Frames decode locally into WebGL2 instanced
              glyph textures and Web Workers inside your browser.
            </span>
          </p>
          <p className="font-mono text-[11px] text-zinc-400">
            ASCII Studio · Real-time CPU kernels, GLSL ES 3.00 fragment shaders &amp; Reaction-Diffusion simulations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <a
            href={LICENSE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition hover:border-zinc-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            <Scale className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
            <span>MIT License</span>
          </a>

          <a
            href={CREDITS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-8 items-center rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition hover:border-zinc-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            Credits
          </a>

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-200 transition hover:border-zinc-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            <GitHubMark className="h-3.5 w-3.5" />
            <span>GitHub Source</span>
          </a>

          {activeRoute === 'styles' ? (
            <Link
              href="/"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-medium text-emerald-200 transition hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
            >
              <span>Open live Studio</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          ) : (
            <Link
              href="/styles"
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-3 py-1 font-medium text-zinc-200 transition hover:border-zinc-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
            >
              <span>Browse Styles Directory</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      </div>
    </footer>
  );
}
