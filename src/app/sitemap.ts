import type { MetadataRoute } from 'next';
import { SITE_URL } from '../lib/siteConfig';
import { styleRegistry } from '../registry';

export const dynamic = 'force-static';

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const baseEntries: MetadataRoute.Sitemap = [
    {
      url: `${SITE_URL}/`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 1,
    },
    {
      url: `${SITE_URL}/styles`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.9,
    },
  ];

  const styleEntries: MetadataRoute.Sitemap = styleRegistry.listAllStyles().map((style) => ({
    url: `${SITE_URL}/?style=${encodeURIComponent(style.id)}`,
    lastModified: now,
    changeFrequency: 'monthly',
    priority: 0.7,
  }));

  return [...baseEntries, ...styleEntries];
}
