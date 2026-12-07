import type { MetadataRoute } from 'next';

export const dynamic = 'force-static';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'ASCII Studio — Real-Time WebGL2 & Procedural ASCII Motion',
    short_name: 'ASCII Studio',
    description:
      'Open-source 100% client-side WebGL2 & Web Worker studio for real-time ASCII motion filters and procedural shaders.',
    start_url: '/',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#09090b',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
      {
        src: '/og-poster-glyph.png',
        sizes: '1200x630',
        type: 'image/png',
      },
    ],
  };
}
