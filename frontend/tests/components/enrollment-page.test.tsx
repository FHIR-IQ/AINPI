import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import ProviderRecordView, { sourcesFor } from '@/components/provider/ProviderRecordView';
import FixCard from '@/components/provider/FixCard';
import { enrollmentFacts, type EnrichmentLookup, type EnrichmentSource, type EnrollmentSourceKey } from '@/lib/provider-enrichment';
import { buildProfile, cmsOrg, cmsPerson, nppes, nppesOrg, NOW } from '../profile-fixtures';

// The clock is pinned: NOW is 2026-12-15T12:00Z and every file is dated against it.
const T = Date.parse(NOW);
const S = (as_of: string): EnrichmentSource => ({ as_of, rows: 1, url: 'https://x.test' });
const KEYS: EnrollmentSourceKey[] = ['order_referring', 'fiss_attending', 'opt_out', 'revalidation', 'deactivated', 'no_digital_contact'];
const fresh = (over = {}) => ({ ...Object.fromEntries(KEYS.map((k) => [k, S('2026-12-10')])), ...over }) as Record<EnrollmentSourceKey, EnrichmentSource>;
const lookup = (rec: Record<string, unknown> | undefined, sources = fresh()): EnrichmentLookup => ({
  configured: true, checked: true, build: 'b', sources, hospitals: [], medicare: null, hospital_facts: [], areas: {},
  enrollment: enrollmentFacts(rec, sources, T),
});
const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };
const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const person = (e: EnrichmentLookup) =>
  buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }), lookupEnrichment: async () => e });
const sectionText = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)?.closest('section')?.textContent ?? '';
const NDC = { ndc: 1 };
const LINE = 'CMS lists this NPI on its public report of providers with no digital contact information in NPPES (Q4 2026).';

describe('Medicare enrollment on the page', () => {
  it('individual: after Hospitals, before Medicare patients', async () => {
    const { container } = render(<ProviderRecordView profile={await person(lookup({ ar: 1 }))} />);
    const ids = [...container.querySelectorAll('h2[id]')].map((h) => h.id);
    expect(ids.indexOf('enrollment-title')).toBe(ids.indexOf('hospitals-title') + 1);
    expect(sectionText(container, 'enrollment-title')).toContain('Attending or rendering on institutional claims');
  });

  it('organization: first of the Context sections, revalidation only', async () => {
    const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg(), lookupEnrichment: async () => lookup(undefined) });
    const { container } = render(<ProviderRecordView profile={p} />);
    const ids = [...container.querySelectorAll('h2[id]')].map((h) => h.id);
    expect(ids.indexOf('enrollment-title')).toBeLessThan(ids.indexOf('area-title'));
    const t = sectionText(container, 'enrollment-title');
    expect(t).toContain('Revalidation');
    expect(t).not.toContain('Ordering and referring');
  });
});

describe('digital contact on the page', () => {
  it('endpoints section, fix card and fix list carry it', async () => {
    const { container } = render(<ProviderRecordView profile={await person(lookup(NDC))} />);
    expect(sectionText(container, 'endpoints-title')).toContain(LINE);
    const card = [...container.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Is this your record?'))!.parentElement!;
    expect(card.textContent).toContain('Digital contact in NPPES');
    expect(card.textContent).not.toContain('Add a Direct address or FHIR endpoint in NPPES');
    const fix = container.querySelector('#fix-list-title')!.closest('section')!;
    expect(fix.textContent).toContain('Add a Direct address or FHIR endpoint in NPPES');
    const link = [...fix.querySelectorAll('a')].find((a) => a.textContent?.startsWith('NPPES'));
    expect(link?.getAttribute('href')).toBe('https://nppes.cms.hhs.gov/');
  });

  it('not on the list: no line, no card item', async () => {
    const { container } = render(<ProviderRecordView profile={await person(lookup(undefined))} />);
    expect(sectionText(container, 'endpoints-title')).not.toContain('no digital contact information');
    expect(container.textContent).not.toContain('Add a Direct address or FHIR endpoint in NPPES');
    expect(container.textContent).not.toContain('Digital contact in NPPES');
  });

  it('FixCard renders for an extra item alone and counts it', () => {
    const { container } = render(<FixCard check={{ kind: 'individual', rows: [], checked_at: NOW }} extra={['Digital contact in NPPES']} />);
    expect(container.textContent).toContain('1 thing to check');
    const empty = render(<FixCard check={{ kind: 'individual', rows: [], checked_at: NOW }} />);
    expect(empty.container.textContent).toBe('');
  });
});

describe('data sources list the enrollment files with their dates', () => {
  it('individual: six files; an old one says so', async () => {
    const p = await person(lookup(undefined, fresh({ order_referring: S('2026-10-01') })));
    const by = Object.fromEntries(sourcesFor(p).map((s) => [s.name, s.asOf]));
    expect(by['CMS Order and Referring']).toBe('Copy from October 1, 2026, too old to rely on');
    expect(by['CMS Opt Out Affidavits']).toBe('Copy from December 10, 2026');
    expect(by['NPPES Deactivated NPI Report']).toBe('Copy from December 10, 2026');
    expect(by['CMS Public Reporting of Missing Digital Contact Information']).toBe('Copy from December 10, 2026');
  });
  it('organization: no individual-only file; unread lookup: could not be read', async () => {
    const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg(), lookupEnrichment: async () => ({ configured: true, checked: false }) });
    const names = sourcesFor(p).map((s) => s.name);
    expect(names).toContain('CMS Revalidation Due Date List');
    expect(names).not.toContain('CMS Order and Referring');
    expect(sourcesFor(p).find((s) => s.name === 'CMS Revalidation Due Date List')!.asOf).toBe('Could not be read');
  });
  it('enrichment not set up: not listed', async () => {
    const p = await person({ configured: false });
    expect(sourcesFor(p).map((s) => s.name)).not.toContain('CMS Order and Referring');
  });
});
