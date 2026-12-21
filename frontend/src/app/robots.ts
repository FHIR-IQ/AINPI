import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/api/npd/',       // live BQ-backed routes; crawling them costs money
          '/api/provider-search',
          '/provider/',      // live CMS and NPPES reads per visit; never crawled
        ],
      },
    ],
    sitemap: 'https://ainpi.dev/sitemap.xml',
  };
}
