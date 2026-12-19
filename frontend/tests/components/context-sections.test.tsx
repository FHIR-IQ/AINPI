import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { enrollmentFacts, type EnrichmentLookup } from '@/lib/provider-enrichment';
import { buildProfile, cmsPerson, cmsOrg, nppes, nppesOrg } from '../profile-fixtures';

const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };
const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const S = (extra = {}) => ({ as_of: '2026-12-18', rows: 1, url: 'https://x.test', ...extra });
const hosp = { known: true, ccn: '390001', name: 'Test General', city: 'Testville', state: 'PA', type: 'Acute Care Hospitals', ownership: 'Voluntary non-profit', rating: '4' };
const enr: EnrichmentLookup = {
  configured: true, checked: true, build: 'b',
  sources: { facility_affiliation: S(), hospital_general: S(), medicare_by_provider: S({ year: 2023 }), rucc: S(), hpsa: S(), zip_county: S(), hospital_ownership: S() },
  hospitals: [hosp],
  medicare: { benes: 1467, services: 25000, avg_age: 71.2, dual_pct: 43, risk: 1.04 },
  hospital_facts: [{ ...hosp, owners: [{ name: 'Parent Health', role: '5% OR GREATER DIRECT OWNERSHIP INTEREST', pct: '100' }], individual_owners: 1 }],
  areas: { '19000': { zip: '19000', fips: '42101', county: 'Test County', state: 'PA', share: 100, rucc: 1, rucc_text: 'Metro', hpsa: { primary_care: 'none', mental_health: 'none', dental: 'none' } } },
  enrollment: enrollmentFacts(undefined, {}, 0),
};
const indiv = (e: EnrichmentLookup) => buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }), lookupEnrichment: async () => e });
const orgp = (e: EnrichmentLookup) => buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg(), lookupEnrichment: async () => e });
const navLinks = (c: HTMLElement, group: string) => {
  const nav = c.querySelector('nav[aria-label="On this page"]')!;
  const g = [...nav.querySelectorAll('[data-nav-group]')].find((x) => x.textContent === group);
  return g ? [...g.parentElement!.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]) : null;
};
const contextText = (c: HTMLElement) => ['hospitals-title', 'enrollment-title', 'medicare-title', 'area-title', 'hospital-facts-title']
  .map((id) => c.querySelector(`#${id}`)?.closest('section')?.textContent ?? '').join(' ');

describe('Context sections', () => {
  it('individual: four sections and a Context nav group after the CMS group', async () => {
    const { container } = render(<ProviderRecordView profile={await indiv(enr)} />);
    for (const id of ['hospitals-title', 'enrollment-title', 'medicare-title', 'area-title']) expect(container.querySelector(`#${id}`)).not.toBeNull();
    expect(container.querySelector('#hospital-facts-title')).toBeNull();
    expect(navLinks(container, 'Context')).toEqual([
      ['#hospitals-title', 'Hospitals'], ['#enrollment-title', 'Medicare enrollment'], ['#medicare-title', 'Medicare patients'], ['#area-title', 'Area'],
    ]);
    const groups = [...container.querySelector('nav[aria-label="On this page"]')!.querySelectorAll('[data-nav-group]')].map((g) => g.textContent);
    expect(groups.slice(0, 2)).toEqual(['On the CMS record', 'Context']);
    expect(container.textContent).toContain('Test General, Testville, PA. Acute Care Hospitals; Voluntary non-profit; overall rating 4 of 5.');
    expect(container.textContent).toContain('1,467');
  });
  it('organization: hospital facts and area', async () => {
    const { container } = render(<ProviderRecordView profile={await orgp(enr)} />);
    expect(navLinks(container, 'Context')).toEqual([
      ['#enrollment-title', 'Medicare enrollment'], ['#hospital-facts-title', 'Hospital facts'], ['#area-title', 'Area'],
    ]);
    expect(container.querySelector('#medicare-title')).toBeNull();
    expect(container.querySelector('#hospitals-title')).toBeNull();
    expect(container.textContent).toContain('Direct owners (5% or more)');
    expect(container.textContent).toContain('Parent Health, 100%');
    expect(container.textContent).toContain('Also listed: 1 individual with an ownership or control role.');
  });
  it('organization with no own hospitals: enrollment and area only', async () => {
    const { container } = render(<ProviderRecordView profile={await orgp({ ...enr, hospital_facts: [] } as EnrichmentLookup)} />);
    expect(navLinks(container, 'Context')).toEqual([['#enrollment-title', 'Medicare enrollment'], ['#area-title', 'Area']]);
  });
  it('unconfigured: no sections, no nav group', async () => {
    const { container } = render(<ProviderRecordView profile={await indiv({ configured: false })} />);
    expect(container.querySelector('#hospitals-title')).toBeNull();
    expect(container.querySelector('#area-title')).toBeNull();
    expect(navLinks(container, 'Context')).toBeNull();
    expect(container.querySelector('nav[aria-label="On this page"]')!.textContent).not.toContain('Context');
  });
  it('not checked: each section says so', async () => {
    const { container } = render(<ProviderRecordView profile={await indiv({ configured: true, checked: false })} />);
    const t = contextText(container);
    expect(t).toContain("Medicare's facility affiliation file could not be read just now.");
    expect(t).toContain("Medicare's by-provider file could not be read just now.");
    expect(t).toContain('The ZIP-to-county file could not be read just now.');
  });
  it('none states render their copy', async () => {
    const { container } = render(<ProviderRecordView profile={await indiv({ ...enr, hospitals: [], medicare: null, areas: { '19000': null } } as EnrichmentLookup)} />);
    const t = contextText(container);
    expect(t).toContain("No hospital affiliation in Medicare's facility affiliation file (December 2026).");
    expect(t).toContain("Not in Medicare's 2023 by-provider file.");
    expect(t).toContain('No county could be matched to 19000.');
  });
  it('no forbidden word and no $ in Medicare', async () => {
    for (const p of [await indiv(enr), await orgp(enr)]) {
      const { container, unmount } = render(<ProviderRecordView profile={p} />);
      const t = contextText(container);
      expect(t).not.toMatch(/verified|accurate/i);
      expect(t).not.toMatch(/(?<!risk )\bscore/i);
      expect(container.querySelector('#medicare-title')?.closest('section')?.textContent ?? '').not.toContain('$');
      unmount();
    }
  });
  it('the sheet variant carries the same sections without the nav', async () => {
    const { container } = render(<ProviderRecordView profile={await indiv(enr)} variant="sheet" />);
    expect(container.querySelector('#hospitals-title')).not.toBeNull();
    expect(container.querySelector('nav[aria-label="On this page"]')).toBeNull();
  });
});
