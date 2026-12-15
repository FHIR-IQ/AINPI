import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildProfile, cmsPerson, exclusionHit, lists, OLD_LEIE, OLD_SAM } from '../profile-fixtures';

// What the last review of the whole branch found, as the page and the verify sheet show it.

const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const rowOf = (c: HTMLElement, label: string) =>
  [...c.querySelector('#record-check-title')!.closest('section')!.querySelectorAll('li')].find((l) => l.textContent!.startsWith(label))!;
const sourceOf = (c: HTMLElement, name: string) =>
  [...c.querySelector('#data-sources-title')!.closest('section')!.querySelectorAll('dt')].find((d) => d.textContent!.startsWith(name))!.textContent!;
const BOTH = ['page', 'sheet'] as const;

describe('the exclusion lists, each with its own date', () => {
  const withLists = (...a: Parameters<typeof lists>) => buildProfile(cmsPerson(), { lookupExclusions: async () => lists(...a) });

  it.each(BOTH)('%s: an old SAM copy is "Not checked", with both dates', async (variant) => {
    const c = show(await withLists([], { sam: OLD_SAM }), variant);
    const r = rowOf(c, 'Exclusions').textContent!;
    expect(r).toContain('Not checked');
    expect(r).not.toContain('None found');
    expect(r).toContain('No match for this NPI in OIG LEIE as of 2026-12-14. SAM was not checked, because our copy is from 2026-04-30.');
    expect(r).toContain('OIG LEIE, as of 2026-12-14');
    expect(r).toContain('SAM exclusions, as of 2026-04-30');
    expect(sourceOf(c, 'OIG LEIE')).toContain('Copy from 2026-12-14');
    expect(sourceOf(c, 'SAM exclusions')).toContain('Copy from 2026-04-30, too old to count as a check');
  });

  it.each(BOTH)('%s: says only the NPI was matched, and links both name searches', async (variant) => {
    const r = rowOf(show(await withLists(), variant), 'Exclusions');
    expect(r.textContent).toContain('None found');
    expect(r.textContent).toContain('Only the NPI was matched. Most entries in both lists carry no NPI, so also search both by name.');
    const hrefs = [...r.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('https://exclusions.oig.hhs.gov/');
    expect(hrefs).toContain('https://sam.gov/search/?index=ex');
  });

  it('the date the file was built is never shown as the date of a list', async () => {
    const built = { ...lists([], { leie: OLD_LEIE, sam: { as_of: null, current: false } }), generated_at: '2026-12-13T00:00:00Z' };
    const c = show(await buildProfile(cmsPerson(), { lookupExclusions: async () => built }));
    expect(c.textContent).not.toContain('2026-12-13');
    expect(sourceOf(c, 'SAM exclusions')).toContain('Our copy has no date');
  });

  it('a hit in an old copy is shown as a hit', async () => {
    const r = rowOf(show(await withLists([exclusionHit('leie')], { leie: OLD_LEIE })), 'Exclusions').textContent!;
    expect(r).toContain('Problem');
    expect(r).toContain('OIG LEIE as of 2026-09-01: listed 2020-01-01');
  });
});
