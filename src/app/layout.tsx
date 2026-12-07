import type { Metadata, Viewport } from 'next';
import { Chakra_Petch, Geist, Geist_Mono, JetBrains_Mono } from 'next/font/google';
import type { ReactNode } from 'react';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_PATH,
  OG_IMAGE_WIDTH,
  SITE_URL,
} from '../lib/siteConfig';
import './globals.css';

const chakraPetch = Chakra_Petch({
  subsets: ['latin'],
  weight: ['600', '700'],
  variable: '--font-display-ui',
  display: 'swap',
});

const geistSans = Geist({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans-ui',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-geist-mono',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const viewport: Viewport = {
  themeColor: '#09090b',
  colorScheme: 'dark',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'ASCII Studio — Real-Time WebGL2 & Procedural ASCII Art',
    template: '%s · ASCII Studio',
  },
  description:
    'Open-source 100% client-side WebGL2 instanced & Web Worker studio for real-time media-to-ASCII rendering and procedural generative ASCII motion.',
  applicationName: 'ASCII Studio',
  keywords: [
    'ASCII art',
    'ASCII motion',
    'WebGL2',
    'Poster Glyph',
    'GLSL shader',
    'Braille halftone',
    'Floyd-Steinberg',
    'Reaction-Diffusion',
  ],
  icons: {
    icon: '/icon.svg',
    apple: '/icon.svg',
  },
  manifest: '/manifest.webmanifest',
  openGraph: {
    type: 'website',
    siteName: 'ASCII Studio',
    title: 'ASCII Studio — Real-Time WebGL2 & Procedural ASCII Art',
    description:
      'Transform images, video, and live shaders into crisp WebGL2 ASCII motion directly in your browser. 100% client-side.',
    images: [
      {
        url: OG_IMAGE_PATH,
        width: OG_IMAGE_WIDTH,
        height: OG_IMAGE_HEIGHT,
        alt: 'ASCII Studio Poster Glyph 5-band monochrome eye study preview',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ASCII Studio — Real-Time WebGL2 & Procedural ASCII Art',
    description:
      'Open-source client-side WebGL2 studio for Poster Glyph ASCII motion, dither kernels, and generative shaders.',
    images: [OG_IMAGE_PATH],
  },
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${chakraPetch.variable} ${geistSans.variable} ${geistMono.variable} ${jetbrainsMono.variable}`}
    >
      <body
        className={`${chakraPetch.variable} ${geistSans.variable} ${geistMono.variable} ${jetbrainsMono.variable} min-h-screen overflow-x-hidden bg-[var(--bg-void)] font-sans text-[var(--text-primary)] antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
