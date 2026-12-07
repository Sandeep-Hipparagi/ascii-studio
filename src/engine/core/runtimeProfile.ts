/**
 * Runtime capability guards, Data-Saver / Low-Power detection, and a site-wide
 * live WebGL2 canvas lease pool so pages never exceed browser context budgets.
 */

export interface NavigatorConnectionLike {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}

export function isDataSaverEnabled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { readonly connection?: NavigatorConnectionLike })
    .connection;
  if (!conn) return false;
  return Boolean(conn.saveData) || conn.effectiveType === 'slow-2g';
}

export function isLowPowerDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { readonly deviceMemory?: number };
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 8;
  const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 8;
  return cores <= 4 || mem <= 4;
}

interface LiveCanvasLease {
  readonly id: string;
  readonly onRevoke: () => void;
}

const activeLeases: LiveCanvasLease[] = [];

export function getMaxSitewideLiveCanvases(): number {
  return isLowPowerDevice() ? 2 : 4;
}

/**
 * Acquires a site-wide slot for an actively animating canvas. If the global
 * budget is full, the oldest leased canvas is revoked first (LRU).
 */
export function acquireLiveCanvasLease(id: string, onRevoke: () => void): void {
  const existingIdx = activeLeases.findIndex((entry) => entry.id === id);
  if (existingIdx !== -1) {
    activeLeases.splice(existingIdx, 1);
  }
  activeLeases.push({ id, onRevoke });

  const cap = getMaxSitewideLiveCanvases();
  while (activeLeases.length > cap) {
    const evicted = activeLeases.shift();
    if (evicted && evicted.id !== id) {
      evicted.onRevoke();
    }
  }
}

export function releaseLiveCanvasLease(id: string): void {
  const idx = activeLeases.findIndex((entry) => entry.id === id);
  if (idx !== -1) {
    activeLeases.splice(idx, 1);
  }
}

export function getActiveLiveCanvasCount(): number {
  return activeLeases.length;
}
