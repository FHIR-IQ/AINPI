import fs from 'node:fs';
import path from 'node:path';
import type { MetadataRoute } from 'next';
import { allSlugs } from '@/data/findings';
import { allStateCodes } from '@/data/states';
import { allConnectivityStates } from '@/lib/load-api-v1';
import { REPORTS } from '@/data/reports';
import { publishedCohortNpis } from '@/lib/load-npi-cohort';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';
import { releaseHref } from '@/lib/directory-readings';

const BASE = 'https://ainpi.dev';

// Next.js runs from frontend/, so repo root is one level up (same convention
// as hub-feed.ts).
const ARTICLES_DIR = path.join(process.cwd(), '..', 'docs', 'articles');

function articleSlugs(): string[] {
  try {
    return fs
      .readdirSync(ARTICLES_DIR)
      .filter((n) => n.endsWith('.md'))
      .map((n) => n.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, ''));
  } catch {
    return [];
  }
}

/**
 * Static sitemap generated at build time. Every public content page is
 * listed; auth-gated and app-utility routes are deliberately absent (they
 * are also disallowed in robots.ts).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticPages: { path: string; priority: number }[] = [
    { path: '/', priority: 1.0 },
    { path: '/findings', priority: 0.9 },
    { path: '/real-health-providers', priority: 0.9 },
    { path: '/map', priority: 0.8 },
    { path: '/primer', priority: 0.9 },
    { path: '/networks', priority: 0.8 },
    { path: '/npd-mcp', priority: 0.6 },
    { path: '/connectathon', priority: 0.6 },
    { path: '/access', priority: 0.6 },
    { path: '/methodology', priority: 0.8 },
    { path: '/for-state-medicaid', priority: 0.8 },
    { path: '/smd-revalidation', priority: 0.7 },
    { path: '/smd-revalidation/cross-audit-roadmap', priority: 0.5 },
    { path: '/pecos', priority: 0.7 },
    { path: '/states', priority: 0.7 },
    { path: '/partners', priority: 0.6 },
    // Databricks integration page. Carries the reference architecture
    // and the joint landing page the ISV partner profile requires, so
    // it is a destination rather than a byproduct.
    { path: '/databricks', priority: 0.6 },
    // Worked examples behind the specialty-context write-up. Listed
    // because the article links to it and it is the surface people are
    // sent to, not a byproduct.
    { path: '/exploratory/specialty-by-organization', priority: 0.6 },
    { path: '/data-sources', priority: 0.6 },
    { path: '/data-quality', priority: 0.6 },
    // The NPI lookup and provider search: the page people reach from a search engine.
    { path: '/npd', priority: 0.9 },
    { path: '/npi', priority: 0.7 },
    { path: '/provider-search', priority: 0.6 },
    { path: '/insights', priority: 0.5 },
    { path: '/developer', priority: 0.5 },
    { path: '/developer/api', priority: 0.5 },
    { path: '/changelog', priority: 0.4 },
    { path: '/briefings/va', priority: 0.5 },
    { path: '/download', priority: 0.5 },
    { path: '/subscribe', priority: 0.5 },
    { path: '/faq', priority: 0.3 },
    { path: '/privacy', priority: 0.2 },
    { path: '/terms', priority: 0.2 },
    { path: '/data-license', priority: 0.3 },
    { path: '/archive', priority: 0.7 },
    // Directory Readings: every rule against every archived release.
    { path: '/readings', priority: 0.8 },
    // Health plans' public directory files beside one CMS release.
    { path: '/plan-directories', priority: 0.8 },
    { path: '/security', priority: 0.2 },
  ];

  const entries: MetadataRoute.Sitemap = staticPages.map((p) => ({
    url: `${BASE}${p.path}`,
    lastModified: now,
    changeFrequency: 'weekly',
    priority: p.priority,
  }));

  // One citable page per archived release in the live readings.
  for (const r of loadDirectoryReadings().releases) {
    entries.push({
      url: `${BASE}${releaseHref(r.release)}`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.6,
    });
  }

  for (const slug of allSlugs()) {
    entries.push({
      url: `${BASE}/findings/${slug}`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.8,
    });
  }

  for (const code of allStateCodes()) {
    entries.push({
      url: `${BASE}/states/${code.toLowerCase()}`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.6,
    });
    entries.push({
      url: `${BASE}/for-state-medicaid/${code.toLowerCase()}`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.6,
    });
  }

  // Section landing pages and standalone dashboards outside the per-state loop.
  entries.push({
    url: `${BASE}/rural-health`,
    lastModified: now,
    changeFrequency: 'monthly',
    priority: 0.8,
  });
  entries.push({
    url: `${BASE}/states/pa/rural-health`,
    lastModified: now,
    changeFrequency: 'monthly',
    priority: 0.7,
  });

  // Per-state connectivity ledgers. Driven off the published payloads rather
  // than a hardcoded list, so a new state appears in the sitemap the moment
  // its JSON lands.
  for (const code of allConnectivityStates()) {
    entries.push({
      url: `${BASE}/states/${code}/connectivity`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.8,
    });
  }

  for (const r of REPORTS) {
    if (r.format === 'web' && r.url.startsWith('/reports/')) {
      entries.push({
        url: `${BASE}${r.url}`,
        lastModified: now,
        changeFrequency: 'monthly',
        priority: 0.6,
      });
    }
  }

  // Suppressed NPIs (removal requests) are excluded, same list as the pages.
  for (const npi of await publishedCohortNpis()) {
    entries.push({
      url: `${BASE}/npi/${npi}`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.5,
    });
  }

  for (const slug of articleSlugs()) {
    entries.push({
      url: `${BASE}/articles/${slug}`,
      lastModified: now,
      changeFrequency: 'monthly',
      priority: 0.7,
    });
  }

  return entries;
}
