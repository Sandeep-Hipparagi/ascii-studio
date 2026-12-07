import type { Metadata } from 'next';
import { StylesGalleryClient } from '../../components/studio/StylesGalleryClient';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_PATH,
  OG_IMAGE_WIDTH,
} from '../../lib/siteConfig';
import { styleRegistry } from '../../registry';

const TOTAL_STYLES = styleRegistry.listAllStyles().length;

export const metadata: Metadata = {
  title: 'Styles Gallery — All Filters & Shaders',
  description: `Explore all ${TOTAL_STYLES} real-time filters, GLSL fragment shaders, and Web Worker simulations in ASCII Studio — including Poster Glyph 5-band square-cell motion.`,
  alternates: {
    canonical: '/styles',
  },
  openGraph: {
    url: '/styles',
    title: 'Styles Gallery — ASCII Studio',
    description: `Browse ${TOTAL_STYLES} WebGL2 ASCII motion styles with live previews and deep links into ASCII Studio.`,
    images: [
      {
        url: OG_IMAGE_PATH,
        width: OG_IMAGE_WIDTH,
        height: OG_IMAGE_HEIGHT,
        alt: 'ASCII Studio Poster Glyph showcase preview',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Styles Gallery — ASCII Studio',
    description: `Browse ${TOTAL_STYLES} real-time ASCII filters, GLSL shaders, and simulations.`,
    images: [OG_IMAGE_PATH],
  },
};

export default function StylesGalleryPage() {
  return <StylesGalleryClient />;
}
