'use client';

import React, { useEffect, useState } from 'react';

export interface TypewriterCopyProps {
  readonly text: string;
  /** Milliseconds per revealed character (default 35 ms/char). */
  readonly charIntervalMs?: number;
  readonly className?: string;
}

/**
 * Right-aligned real DOM body paragraph with a 35 ms/char typewriter reveal
 * and blinking caret. Keeps exactly ONE text copy in the DOM while reserving
 * wrapped height via CSS `::before` `attr(data-reserve)` for zero CLS.
 */
export function TypewriterCopy({
  text,
  charIntervalMs = 35,
  className = '',
}: TypewriterCopyProps) {
  const [visibleCount, setVisibleCount] = useState(text.length);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = (matches: boolean) => {
      setReducedMotion(matches);
      if (matches) {
        setVisibleCount(text.length);
      }
    };
    sync(mq.matches);
    const onChange = (e: MediaQueryListEvent) => sync(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [text]);

  useEffect(() => {
    if (reducedMotion || typeof window === 'undefined') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVisibleCount(text.length);
      return;
    }

    setVisibleCount(0);
    let count = 0;
    const timer = window.setInterval(() => {
      count += 1;
      setVisibleCount(count);
      if (count >= text.length) {
        window.clearInterval(timer);
      }
    }, charIntervalMs);

    return () => window.clearInterval(timer);
  }, [charIntervalMs, reducedMotion, text]);

  const displayed = text.slice(0, visibleCount);

  return (
    <div
      data-reserve={text}
      className={`grid before:invisible before:col-start-1 before:row-start-1 before:pointer-events-none before:select-none before:content-[attr(data-reserve)] ${className}`}
    >
      <p aria-live="off" className="col-start-1 row-start-1">
        {displayed}
        <span aria-hidden="true" className="ascii-caret" />
      </p>
    </div>
  );
}
