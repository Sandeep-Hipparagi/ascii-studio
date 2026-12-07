import { getStyleById } from '../registry';
import type { UniformValue } from '../registry/types';

export interface StudioStatePresetPayload {
  readonly style: string;
  readonly params: Readonly<Record<string, UniformValue>>;
  readonly fontSize?: number;
  readonly ramp?: string;
}

export interface NamedStudioPreset {
  readonly id: string;
  readonly name: string;
  readonly payload: StudioStatePresetPayload;
  readonly createdAt?: number;
}

const STORAGE_KEY = 'ascii-studio:presets:v1';
const HASH_PREFIX = '#s=';

export const CURATED_POSTER_PRESETS: readonly NamedStudioPreset[] = [
  {
    id: 'curated-poster-classic',
    name: 'Poster Classic',
    payload: {
      style: 'poster-glyph',
      ramp: '.K|▫■',
      params: {
        cellSize: 11.25,
        bands: 5,
        contrast: 1.3,
        gamma: 0.9,
        hysteresis: 0.03,
        smoothing: 0.35,
        reveal: 'wipe-up',
        revealDuration: 1.2,
        invert: false,
        breathing: true,
        pointerFx: true,
      },
    },
  },
  {
    id: 'curated-fine-eye',
    name: 'Fine 64×80 Eye',
    payload: {
      style: 'poster-glyph',
      ramp: '.K|▫■',
      params: {
        cellSize: 8,
        bands: 5,
        contrast: 1.35,
        gamma: 0.88,
        hysteresis: 0.03,
        smoothing: 0.35,
        reveal: 'wipe-up',
        revealDuration: 1.2,
        invert: false,
        breathing: true,
        pointerFx: true,
      },
    },
  },
  {
    id: 'curated-brutalist-4',
    name: 'Brutalist 4-Band',
    payload: {
      style: 'poster-glyph',
      ramp: '.|▫■',
      params: {
        cellSize: 16,
        bands: 4,
        contrast: 1.5,
        gamma: 0.85,
        hysteresis: 0.04,
        smoothing: 0.4,
        reveal: 'wipe-down',
        revealDuration: 1.0,
        invert: false,
        breathing: false,
        pointerFx: true,
      },
    },
  },
  {
    id: 'curated-binary-stencil',
    name: 'Binary Stencil',
    payload: {
      style: 'poster-glyph',
      ramp: '.▫■',
      params: {
        cellSize: 12,
        bands: 3,
        contrast: 1.65,
        gamma: 0.9,
        hysteresis: 0.025,
        smoothing: 0.25,
        reveal: 'bloom-center',
        revealDuration: 1.1,
        invert: true,
        breathing: true,
        pointerFx: true,
      },
    },
  },
  {
    id: 'curated-arch-6',
    name: 'Architectural 6-Band',
    payload: {
      style: 'poster-glyph',
      ramp: ' .:|▫■',
      params: {
        cellSize: 10,
        bands: 6,
        contrast: 1.25,
        gamma: 0.95,
        hysteresis: 0.03,
        smoothing: 0.35,
        reveal: 'wipe-up',
        revealDuration: 1.4,
        invert: false,
        breathing: true,
        pointerFx: true,
      },
    },
  },
  {
    id: 'curated-static-print',
    name: 'Static Print',
    payload: {
      style: 'poster-glyph',
      ramp: '.K|▫■',
      params: {
        cellSize: 10,
        bands: 5,
        contrast: 1.4,
        gamma: 0.9,
        hysteresis: 0.03,
        smoothing: 0,
        reveal: 'none',
        revealDuration: 0.8,
        invert: false,
        breathing: false,
        pointerFx: false,
      },
    },
  },
];

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodeStudioPermalinkHash(payload: StudioStatePresetPayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `${HASH_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function decodeStudioPermalinkHash(hash: string): StudioStatePresetPayload | null {
  if (!hash || !hash.startsWith(HASH_PREFIX)) return null;
  const encoded = hash.slice(HASH_PREFIX.length);
  if (!encoded || encoded.length > 4096) return null;

  try {
    const json = new TextDecoder().decode(base64UrlToBytes(encoded));
    const parsed = JSON.parse(json) as Partial<StudioStatePresetPayload>;
    if (!parsed || typeof parsed.style !== 'string') return null;
    const plugin = getStyleById(parsed.style);
    if (!plugin) return null;

    const cleanParams: Record<string, UniformValue> = {};
    if (parsed.params && typeof parsed.params === 'object') {
      for (const control of plugin.uniformSchema) {
        const candidate = (parsed.params as Record<string, unknown>)[control.id];
        if (
          typeof candidate === 'number' ||
          typeof candidate === 'string' ||
          typeof candidate === 'boolean'
        ) {
          cleanParams[control.id] = candidate;
        }
      }
    }

    return {
      style: plugin.id,
      params: cleanParams,
      fontSize: typeof parsed.fontSize === 'number' ? parsed.fontSize : undefined,
      ramp: typeof parsed.ramp === 'string' && parsed.ramp.length > 0 ? parsed.ramp : undefined,
    };
  } catch {
    return null;
  }
}

export function buildShareableStudioUrl(
  baseUrl: string,
  payload: StudioStatePresetPayload
): string {
  const cleanBase = baseUrl.split('#')[0]?.split('?')[0] ?? '/';
  return `${cleanBase}?style=${encodeURIComponent(payload.style)}${encodeStudioPermalinkHash(payload)}`;
}

export function loadSavedPresets(): NamedStudioPreset[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is NamedStudioPreset =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        Boolean(item.payload) &&
        typeof item.payload.style === 'string' &&
        Boolean(getStyleById(item.payload.style))
    );
  } catch {
    return [];
  }
}

export function saveUserPreset(
  name: string,
  payload: StudioStatePresetPayload
): NamedStudioPreset[] {
  const trimmed = name.trim();
  if (!trimmed) return loadSavedPresets();

  const existing = loadSavedPresets();
  const nextEntry: NamedStudioPreset = {
    id: `user-${Date.now().toString(36)}`,
    name: trimmed.slice(0, 36),
    payload,
    createdAt: Date.now(),
  };
  const updated = [nextEntry, ...existing].slice(0, 24);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  return updated;
}

export function deleteUserPreset(id: string): NamedStudioPreset[] {
  const updated = loadSavedPresets().filter((p) => p.id !== id);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage errors cleanly
    }
  }
  return updated;
}
