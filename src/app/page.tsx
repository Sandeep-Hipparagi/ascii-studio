import type { Metadata } from 'next';
import { HomeClient } from '../components/studio/HomeClient';
import {
  GITHUB_REPO_URL,
  LICENSE_URL,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_PATH,
  OG_IMAGE_WIDTH,
  SITE_URL,
} from '../lib/siteConfig';
import { styleRegistry } from '../registry';

const TOTAL_STYLES = styleRegistry.listAllStyles().length;

export const metadata: Metadata = {
  title: 'ASCII Studio — Real-Time WebGL2 ASCII Motion & Shader Workbench',
  description: `Transform images, video, webcam, and procedural shaders into real-time WebGL2 ASCII art across ${TOTAL_STYLES} styles including Poster Glyph. 100% client-side, media never uploaded.`,
  alternates: {
    canonical: '/',
  },
  openGraph: {
    url: '/',
    title: 'ASCII Studio — Real-Time WebGL2 ASCII Motion & Shader Workbench',
    description: `100% client-side WebGL2 instanced ASCII engine with Poster Glyph motion, dither kernels, Braille halftones, and Web Worker simulations (${TOTAL_STYLES} styles).`,
    images: [
      {
        url: OG_IMAGE_PATH,
        width: OG_IMAGE_WIDTH,
        height: OG_IMAGE_HEIGHT,
        alt: 'ASCII Studio Poster Glyph 5-band monochrome study',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ASCII Studio — Real-Time WebGL2 ASCII Motion',
    description:
      'Open-source 100% client-side WebGL2 studio for Poster Glyph ASCII motion, dither filters, and generative shaders.',
    images: [OG_IMAGE_PATH],
  },
};

const SOFTWARE_APPLICATION_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'ASCII Studio',
  applicationCategory: 'MultimediaApplication',
  operatingSystem: 'Any (WebGL2 Browser)',
  url: SITE_URL,
  isAccessibleForFree: true,
  license: LICENSE_URL,
  codeRepository: GITHUB_REPO_URL,
  description:
    'Open-source 100% client-side WebGL2 & Web Worker studio for real-time ASCII motion filters, Poster Glyph quantisation, and procedural shaders.',
  featureList: [
    'Poster Glyph 5-band square-cell WebGL2 filter with EMA smoothing and wipe reveal',
    'Bayer, Floyd-Steinberg, Braille, and Sobel directional ASCII kernels',
    'GLSL ES 3.00 generative shaders and Web Worker Reaction-Diffusion',
    'Client-side PNG, SVG, ANSI text, and WebM/MP4 video export',
  ],
};

export default function AsciiStudioPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(SOFTWARE_APPLICATION_JSON_LD).replace(/</g, '\\u003c'),
        }}
      />
      <HomeClient />
    </>
  );
}
