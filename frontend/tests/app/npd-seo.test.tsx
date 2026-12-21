import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

// The form is tested in tests/components/provider-search.test.tsx. Here only
// the page around it matters, so the client component is left out.
vi.mock('@/components/provider-search/ProviderSearch', () => ({ default: () => null }));
vi.mock('@/components/Navbar', () => ({ default: () => null }));
// The sitemap lists the published cohort, which reads the removal list. A
// synthetic check-digit-valid NPI stands in for it.
vi.mock('@/lib/load-npi-cohort', () => ({ publishedCohortNpis: async () => ['1234567893'] }));

import NpdSearchPage, { metadata } from '@/app/npd/page';
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import { WebSiteJsonLd } from '@/components/JsonLd';
import { NPD_FAQ, NPPES_REGISTRY_URL, faqAnswerText } from '@/data/npd-faq';
import { queryToForm } from '@/lib/provider-search-params';

type Ld = Record<string, unknown>;

function ldScripts(container: HTMLElement): Ld[] {
  return [...container.querySelectorAll('script[type="application/ld+json"]')].map((el) =>
    JSON.parse(el.textContent || '{}'),
  );
}

describe('/npd metadata', () => {
  it('uses the words people search for, and keeps one canonical', () => {
    expect(metadata.title).toMatch(/^NPI lookup/);
    expect(String(metadata.title)).toMatch(/doctor search/);
    expect(String(metadata.description)).toMatch(/^Independent NPI lookup and provider search/);
    expect(String(metadata.description)).toMatch(/Not CMS or NPPES/);
    expect(String(metadata.description).length).toBeLessThanOrEqual(160);
    expect(String(metadata.description)).toMatch(/National Provider Directory/);
    expect(metadata.alternates?.canonical).toBe('/npd');
    expect(metadata.openGraph?.url).toBe('https://ainpi.dev/npd');
    // Its own card, not the layout's description of the audit.
    expect((metadata.twitter as { title?: string } | undefined)?.title).toMatch(/^NPI lookup/);
  });

  it('never calls itself official and carries no robots override', () => {
    for (const s of [metadata.title, metadata.description]) expect(String(s)).not.toMatch(/official|#1|\u2014/i);
    expect(metadata.robots).toBeUndefined();
  });

  it('stays a static page (no searchParams prop, no dynamic export)', async () => {
    const mod = (await import('@/app/npd/page')) as Record<string, unknown>;
    expect(mod.dynamic).toBeUndefined();
    expect(NpdSearchPage.length).toBe(0);
  });
});

describe('/npd page', () => {
  it('has one h1 naming the lookup and links the official registry', () => {
    const { container } = render(<NpdSearchPage />);
    const h1 = container.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0].textContent).toBe('NPI lookup and provider search');
    expect(container.querySelector(`a[href="${NPPES_REGISTRY_URL}"]`)).not.toBeNull();
    expect(container.textContent).toMatch(/AINPI is independent/);
    expect(container.textContent).not.toMatch(/\u2014/);
  });

  it('uses "official" only about NPPES', () => {
    const { container } = render(<NpdSearchPage />);
    container.querySelectorAll('script').forEach((el) => el.remove());
    // "authorized official" is NPPES's name for an organization's contact, not a claim about AINPI.
    const text = (container.textContent || '').replace(/authorized official/g, '');
    const sentences = text.split(/(?<=[.?!])\s*(?=[A-Z])/).filter((s) => /official/i.test(s));
    expect(sentences.length).toBeGreaterThan(0);
    for (const s of sentences) {
      if (s.trim() === 'Is this the official NPI registry?') continue;
      expect(s).toMatch(/NPPES/);
    }
  });

  it('emits FAQPage JSON-LD that matches the visible questions and answers', () => {
    const { container } = render(<NpdSearchPage />);
    const faq = ldScripts(container).find((d) => d['@type'] === 'FAQPage');
    expect(faq, 'no FAQPage JSON-LD').toBeDefined();
    expect(faq!['@context']).toBe('https://schema.org');
    const qs = faq!.mainEntity as { '@type': string; name: string; acceptedAnswer: { '@type': string; text: string } }[];
    expect(qs).toHaveLength(NPD_FAQ.length);
    expect(qs.length).toBeGreaterThanOrEqual(5);

    const dts = [...container.querySelectorAll('dt')].map((d) => d.textContent);
    const dds = [...container.querySelectorAll('dd')].map((d) => d.textContent);
    qs.forEach((q, i) => {
      expect(q['@type']).toBe('Question');
      expect(q.acceptedAnswer['@type']).toBe('Answer');
      expect(q.name).toBe(NPD_FAQ[i].question);
      expect(q.acceptedAnswer.text).toBe(faqAnswerText(NPD_FAQ[i]));
      expect(q.acceptedAnswer.text.length).toBeGreaterThan(40);
      // Google requires marked-up answers to be on the page.
      expect(dts).toContain(q.name);
      expect(dds).toContain(q.acceptedAnswer.text);
    });
  });

  it('answers the questions people ask', () => {
    const asked = NPD_FAQ.map((f) => f.question);
    expect(asked).toEqual(
      expect.arrayContaining([
        'What is an NPI?',
        'How do I look up an NPI number?',
        'How do I find a doctor\u2019s NPI by name?',
        'Is this the official NPI registry?',
        'What sources does a provider profile check?',
        'Is the provider search free?',
      ]),
    );
    // The page test forbids jargon on /npd; the answers follow the same rule.
    for (const f of NPD_FAQ) expect(faqAnswerText(f)).not.toMatch(/\u2014|FHIR|PractitionerRole|endpoint|score|rating/i);
    // Never a promise that it stays free.
    expect(faqAnswerText(NPD_FAQ.find((f) => /free/.test(f.question))!)).not.toMatch(/always|forever/i);
  });
});

describe('site search action', () => {
  it('points at /npd?q=, which the search page reads', () => {
    const { container } = render(<WebSiteJsonLd />);
    const site = ldScripts(container)[0] as { potentialAction: { target: { urlTemplate: string } } };
    expect(site.potentialAction.target.urlTemplate).toBe('https://ainpi.dev/npd?q={search_term_string}');
    expect(queryToForm(new URLSearchParams('q=1234567893')).q).toBe('1234567893');
  });
});

describe('sitemap and robots', () => {
  it('lists /npd high and never a /provider/ page', async () => {
    const entries = await sitemap();
    const npd = entries.find((e) => e.url === 'https://ainpi.dev/npd');
    expect(npd?.priority).toBeGreaterThanOrEqual(0.8);
    // /provider-search is a different page and may be listed; /provider/<npi> may not.
    expect(entries.filter((e) => /^https:\/\/ainpi\.dev\/provider\//.test(e.url))).toEqual([]);
  });

  it('keeps /provider/<npi> and its verify sheet noindex', async () => {
    const page = await import('@/app/provider/[npi]/page');
    const sheet = await import('@/app/provider/[npi]/verify/page');
    expect(page.metadata.robots).toEqual({ index: false, follow: false });
    expect(sheet.metadata.robots).toEqual({ index: false, follow: false });
  });

  it('lets crawlers reach /npd and keeps /provider/ out', () => {
    const r = robots();
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    const disallowed = rules.flatMap((x) => [x.disallow ?? []].flat());
    expect(disallowed).toContain('/provider/');
    expect(disallowed.some((d) => '/npd'.startsWith(d) && d !== '/')).toBe(false);
  });
});
