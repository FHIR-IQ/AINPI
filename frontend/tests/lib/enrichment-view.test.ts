import { describe, expect, it } from 'vitest';
import { enrichmentView, monthYear } from '@/lib/enrichment-view';
import { buildProfileView } from '@/lib/provider-view';
import { enrollmentFacts, type EnrichmentLookup, type Area, type Hospital } from '@/lib/provider-enrichment';
import { buildProfile, cmsPerson, cmsOrg, nppes, nppesOrg } from '../profile-fixtures';

const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };
const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const SRC = (extra = {}) => ({ as_of: '2026-12-18', rows: 1, url: 'https://x.test', ...extra });
const ALL = {
  facility_affiliation: SRC(), hospital_general: SRC({ as_of: '2026-11-02' }), medicare_by_provider: SRC({ year: 2023 }),
  rucc: SRC(), hpsa: SRC({ as_of: '2026-10-05' }), zip_county: SRC(), hospital_ownership: SRC({ as_of: '2026-09-01' }),
};
const hosp = (o: Partial<Hospital> = {}): Hospital => ({ known: true, ccn: '390001', name: 'Test General', city: 'Testville', state: 'PA', type: 'Acute Care Hospitals', ownership: 'Voluntary non-profit', rating: '4', ...o });
const area = (o: Partial<Area> = {}): Area => ({ zip: '19000', fips: '42101', county: 'Test County', state: 'PA', share: 100, rucc: 1, rucc_text: 'Metro, 1 million or more', hpsa: { primary_care: 'whole', mental_health: 'part', dental: 'none' }, ...o });
type Checked = Extract<EnrichmentLookup, { checked: true }>;
const lookup = (o: Partial<Checked> = {}): EnrichmentLookup => ({
  configured: true, checked: true, build: 'b', sources: ALL, hospitals: [], medicare: null, hospital_facts: [], areas: { '19000': area() }, enrollment: enrollmentFacts(undefined, {}, 0), ...o,
});

async function ind(enr: EnrichmentLookup) {
  const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }), lookupEnrichment: async () => enr });
  return enrichmentView(p, buildProfileView(p))!;
}
async function org(enr: EnrichmentLookup) {
  const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg(), lookupEnrichment: async () => enr });
  return enrichmentView(p, buildProfileView(p))!;
}
const srcWithout = (...k: string[]) => Object.fromEntries(Object.entries(ALL).filter(([n]) => !k.includes(n)));

describe('monthYear', () => {
  it('names the month', () => expect(monthYear('2026-12-18')).toBe('December 2026'));
});

describe('enrichmentView', () => {
  it('is null when unconfigured', async () => {
    const p = await buildProfile(cmsPerson(), { lookupEnrichment: async () => ({ configured: false }) });
    expect(enrichmentView(p, buildProfileView(p))).toBeNull();
  });

  it('whole lookup unchecked makes every section not checked', async () => {
    const v = await ind({ configured: true, checked: false });
    expect(v.hospitals.state).toBe('not_checked');
    expect(v.hospitals.lines).toEqual(["Medicare's facility affiliation file could not be read just now."]);
    expect(v.medicare!.lines).toEqual(["Medicare's by-provider file could not be read just now."]);
    expect(v.area.lines).toEqual(['The ZIP-to-county file could not be read just now.']);
    expect(v.hospital_facts).toBeNull();
  });

  describe('hospitals', () => {
    it('found: one line each, with sources', async () => {
      const v = await ind(lookup({ hospitals: [hosp(), hosp({ ccn: '2', name: 'B', rating: null })] }));
      expect(v.hospitals.state).toBe('found');
      expect(v.hospitals.lines).toEqual([
        'Test General, Testville, PA. Acute Care Hospitals; Voluntary non-profit; overall rating 4 of 5.',
        'B, Testville, PA. Acute Care Hospitals; Voluntary non-profit; no overall rating published.',
      ]);
      expect(v.hospitals.source).toBe('Medicare facility affiliation file, December 2026; Hospital General Information, November 2026.');
    });
    it('omits null type and ownership; null name uses the CCN', async () => {
      const v = await ind(lookup({ hospitals: [hosp({ name: null, type: null, ownership: null, city: null })] }));
      expect(v.hospitals.lines[0]).toBe('CCN 390001, PA. Overall rating 4 of 5.');
      expect(v.hospitals.lines[0]).not.toMatch(/null|;;|; ;/);
    });
    it('unknown CCN reads exactly the not-in-file line, and is not "none"', async () => {
      const v = await ind(lookup({ hospitals: [hosp({ ccn: '999999', known: false, name: null, city: null, state: null, type: null, ownership: null, rating: null })] }));
      expect(v.hospitals.state).toBe('found');
      expect(v.hospitals.lines).toEqual(['CCN 999999, not in Hospital General Information.']);
      expect(v.hospitals.count).toBe(1);
    });
    it('capitalises the rating clause when it starts the second sentence', async () => {
      const v = await ind(lookup({ hospitals: [hosp({ name: null, type: null, ownership: null, city: null }), hosp({ type: null, ownership: null, rating: null })] }));
      expect(v.hospitals.lines).toEqual(['CCN 390001, PA. Overall rating 4 of 5.', 'Test General, Testville, PA. No overall rating published.']);
    });
    it('keeps a lowercase rating after a semicolon', async () => {
      const v = await ind(lookup({ hospitals: [hosp({ ownership: null, rating: null })] }));
      expect(v.hospitals.lines).toEqual(['Test General, Testville, PA. Acute Care Hospitals; no overall rating published.']);
    });
    it('none', async () => {
      const v = await ind(lookup());
      expect(v.hospitals).toMatchObject({ state: 'none', lines: ["No hospital affiliation in Medicare's facility affiliation file (December 2026)."] });
    });
    it.each(['facility_affiliation', 'hospital_general'])('not checked when %s is missing', async (k) => {
      const v = await ind(lookup({ sources: srcWithout(k), hospitals: [hosp()] }));
      expect(v.hospitals.state).toBe('not_checked');
    });
  });

  describe('medicare', () => {
    const m = { benes: 1467, services: 25000, avg_age: 71.25, dual_pct: 43, risk: 1.0412 };
    it('found: rows, note, source', async () => {
      const v = await ind(lookup({ medicare: m }));
      expect(v.medicare!.rows).toEqual([
        { label: 'Medicare patients (2023)', value: '1,467' },
        { label: 'Services billed', value: '25,000' },
        { label: 'Average patient age', value: '71' },
        { label: 'Share also on Medicaid', value: '43.0%' },
        { label: 'Average risk score (CMS HCC)', value: '1.04' },
      ]);
      expect(v.medicare!.lines).toContain('1.0 is the Medicare average.');
      expect(v.medicare!.source).toBe('Medicare Physician & Other Practitioners, by Provider, 2023. CMS publishes about two years behind.');
      expect(v.medicare!.lines.join(' ')).not.toContain('$');
    });
    it('Not published for nulls', async () => {
      const v = await ind(lookup({ medicare: { ...m, benes: null, services: null, dual_pct: null } }));
      const vals = Object.fromEntries(v.medicare!.rows!.map((r) => [r.label, r.value]));
      expect(vals['Medicare patients (2023)']).toBe('Not published');
      expect(vals['Services billed']).toBe('Not published');
      expect(vals['Share also on Medicaid']).toBe('Not published');
    });
    it('none', async () => {
      const v = await ind(lookup());
      expect(v.medicare!.lines[0]).toBe("Not in Medicare's 2023 by-provider file. CMS leaves out clinicians with fewer than 11 Medicare patients and those who did not bill Medicare that year, so this does not mean the clinician sees no Medicare patients.");
    });
    it('not checked when its source is missing', async () => {
      const v = await ind(lookup({ sources: srcWithout('medicare_by_provider'), medicare: m }));
      expect(v.medicare).toMatchObject({ state: 'not_checked', lines: ["Medicare's by-provider file could not be read just now."] });
    });
    it('is not on an organization', async () => expect((await org(lookup())).medicare).toBeNull());
  });

  describe('area', () => {
    it('found, whole share, three shortage lines in order', async () => {
      const v = await ind(lookup());
      expect(v.area.lines).toEqual([
        'For the address shown at the top of this page, ZIP 19000.',
        'County: Test County, PA.',
        'Rural or metro: Metro, 1 million or more (USDA Rural-Urban Continuum Code 1, 2023).',
        'Test County is a geographic shortage area for primary care (HRSA, 2026-10-05).',
        'Part of Test County is a geographic shortage area for mental health (HRSA, 2026-10-05). This page does not check whether this address is in that part.',
        'Not in a geographic shortage area for dental care (HRSA, 2026-10-05).',
      ]);
      expect(v.area.source).toBe('Census 2010 ZIP-to-county file; USDA ERS Rural-Urban Continuum Codes 2023; HRSA shortage areas, 2026-10-05.');
    });
    it('75.0 shows no share sentence, 74.9 does', async () => {
      expect((await ind(lookup({ areas: { '19000': area({ share: 75 }) } }))).area.lines.join(' ')).not.toContain('spans more than one county');
      const v = await ind(lookup({ areas: { '19000': area({ share: 74.9 }) } }));
      expect(v.area.lines).toContain('ZIP 19000 spans more than one county; about 74.9% of its residents live in Test County.');
    });
    it('rucc present but null for the county', async () => {
      const v = await ind(lookup({ areas: { '19000': area({ rucc: null, rucc_text: null }) } }));
      expect(v.area.lines).toContain('Rural or metro: not matched for this county.');
    });
    it('rucc present, text null', async () => {
      const v = await ind(lookup({ areas: { '19000': area({ rucc: 3, rucc_text: null }) } }));
      expect(v.area.lines).toContain('Rural or metro: USDA Rural-Urban Continuum Code 3 (2023).');
    });
    it('rucc source missing', async () => {
      const v = await ind(lookup({ sources: srcWithout('rucc') }));
      expect(v.area.lines).toContain('USDA Rural-Urban Continuum Codes could not be read just now.');
    });
    it('hpsa source missing replaces the three lines', async () => {
      const v = await ind(lookup({ sources: srcWithout('hpsa'), areas: { '19000': area({ hpsa: null }) } }));
      expect(v.area.lines.filter((l) => /geographic shortage area/.test(l))).toEqual([]);
      expect(v.area.lines).toContain('HRSA shortage areas could not be read just now.');
    });
    it('hpsa read but the county not matched: its own line, never "none" or "not read"', async () => {
      const v = await ind(lookup({ areas: { '19000': area({ county: null, state: null, fips: '09003', rucc: null, rucc_text: null, hpsa: null }) } }));
      expect(v.area.lines).toContain('Shortage areas: not matched for this county. The ZIP file uses 2010 county codes and HRSA uses current ones.');
      expect(v.area.lines).toContain('Rural or metro: not matched for this county.');
      expect(v.area.lines).not.toContain('HRSA shortage areas could not be read just now.');
      expect(v.area.lines.filter((l) => /geographic shortage area/.test(l))).toEqual([]);
      expect(v.area.source).toContain('HRSA shortage areas, 2026-10-05');
    });
    it('county null (Connecticut 2010): code line, County <fips> in sentences', async () => {
      const v = await ind(lookup({ areas: { '19000': area({ county: null, state: null, fips: '09003', share: 60 }) } }));
      expect(v.area.lines).toContain('County: code 09003 (Census 2010), not named in the USDA 2023 file.');
      expect(v.area.lines).toContain('County 09003 is a geographic shortage area for primary care (HRSA, 2026-10-05).');
      expect(v.area.lines).toContain('Part of County 09003 is a geographic shortage area for mental health (HRSA, 2026-10-05). This page does not check whether this address is in that part.');
      expect(v.area.lines.join(' ')).toContain('live in County 09003.');
    });
    it('ZIP with no row is none', async () => {
      const v = await ind(lookup({ areas: { '19000': null } }));
      expect(v.area).toMatchObject({ state: 'none', lines: ['No county could be matched to 19000.'] });
    });
    it('ZIP not looked up is not checked, never none', async () => {
      const v = await ind(lookup({ areas: {} }));
      expect(v.area.state).toBe('not_checked');
    });
    it('zip_county source missing is not checked', async () => {
      expect((await ind(lookup({ sources: srcWithout('zip_county') }))).area.state).toBe('not_checked');
    });
    it('header ZIP null is none', async () => {
      const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }), lookupEnrichment: async () => lookup() });
      const view = buildProfileView(p);
      view.header.zip = null;
      expect(enrichmentView(p, view)!.area).toMatchObject({ state: 'none', lines: ['No ZIP code on the address shown, so no county could be matched.'] });
    });
  });

  describe('hospital facts', () => {
    const f = (o = {}) => ({ ...hosp(), owners: [{ name: 'Parent Health', role: '5% or greater direct ownership', pct: '100' }], individual_owners: 2, ...o });
    it('not rendered for an individual or an organization with no own CCNs', async () => {
      expect((await ind(lookup({ hospital_facts: [f()] }))).hospital_facts).toBeNull();
      expect((await org(lookup())).hospital_facts).toBeNull();
    });
    it('found: hospital line, owner groups, individuals counted', async () => {
      const v = (await org(lookup({ hospital_facts: [f()] }))).hospital_facts!;
      expect(v.groups).toEqual([[
        'Test General, Testville, PA. Acute Care Hospitals; Voluntary non-profit; overall rating 4 of 5.',
        'Direct owners (5% or more): Parent Health, 100%.',
        'Also listed: 2 individuals with an ownership or control role.',
      ]]);
      expect(v.facts![0].owners).toEqual([{ label: 'Direct owners (5% or more)', items: ['Parent Health, 100%'] }]);
      expect(v.source).toBe('Hospital General Information, November 2026; CMS hospital ownership files, September 2026.');
    });
    it('groups CMS roles in a fixed order; INDIRECT never read as DIRECT; highest share first', async () => {
      const owners = [
        { name: 'Ctl Co', role: 'OPERATIONAL/MANAGERIAL CONTROL', pct: '' },
        { name: 'B Indirect', role: '5% OR GREATER INDIRECT OWNERSHIP INTEREST', pct: '20' },
        { name: 'A Indirect', role: '5% OR GREATER INDIRECT OWNERSHIP INTEREST', pct: '80' },
        { name: 'Direct Co', role: '5% OR GREATER DIRECT OWNERSHIP INTEREST', pct: '100' },
        { name: 'LP Co', role: 'LIMITED PARTNERSHIP INTEREST', pct: '10' },
        { name: 'Misc Co', role: 'OTHER', pct: null },
      ];
      const v = (await org(lookup({ hospital_facts: [f({ owners, individual_owners: 0 })] }))).hospital_facts!;
      expect(v.facts![0].owners).toEqual([
        { label: 'Direct owners (5% or more)', items: ['Direct Co, 100%'] },
        { label: 'Indirect owners (5% or more)', items: ['A Indirect, 80%', 'B Indirect, 20%'] },
        { label: 'Operational or managerial control', items: ['Ctl Co'] },
        { label: 'Other roles', items: ['LP Co, 10% (limited partnership interest)', 'Misc Co (other role)'] },
      ]);
      expect(v.facts![0].individuals).toBeNull();
    });
    it('singular individual; first 8 of a group then and N more', async () => {
      const owners = Array.from({ length: 10 }, (_, i) => ({ name: `O${i}`, role: 'OPERATIONAL/MANAGERIAL CONTROL', pct: null }));
      const v = (await org(lookup({ hospital_facts: [f({ owners, individual_owners: 1 })] }))).hospital_facts!;
      const items = v.facts![0].owners[0].items;
      expect(items).toHaveLength(9);
      expect(items).toContain('O7');
      expect(items).not.toContain('O8');
      expect(items[8]).toBe('and 2 more');
      expect(v.facts![0].individuals).toBe('Also listed: 1 individual with an ownership or control role.');
    });
    it('a blank percentage prints the name alone, never "%"', async () => {
      for (const pct of [null, '']) {
        const owners = [{ name: 'Parent Health', role: '5% OR GREATER DIRECT OWNERSHIP INTEREST', pct }];
        const v = (await org(lookup({ hospital_facts: [f({ owners, individual_owners: 0 })] }))).hospital_facts!;
        expect(v.groups![0][1]).toBe('Direct owners (5% or more): Parent Health.');
      }
    });
    it('owners listed as none: says so, and still counts individuals', async () => {
      const v = (await org(lookup({ hospital_facts: [f({ owners: [], individual_owners: 3 })] }))).hospital_facts!;
      expect(v.groups![0].slice(1)).toEqual(['No organizations listed as owners.', 'Also listed: 3 individuals with an ownership or control role.']);
    });
    it('unknown owned CCN: only the not-in-file line', async () => {
      const u = f({ ccn: '888888', known: false, name: null, city: null, state: null, type: null, ownership: null, rating: null, owners: null, individual_owners: null });
      const v = (await org(lookup({ hospital_facts: [u] }))).hospital_facts!;
      expect(v.groups).toEqual([['CCN 888888, not in Hospital General Information.']]);
    });
    it('owners null: not listed, no individuals clause', async () => {
      const v = (await org(lookup({ hospital_facts: [f({ owners: null, individual_owners: 3 })] }))).hospital_facts!;
      expect(v.groups![0].slice(1)).toEqual(['Owners: not listed in the CMS hospital ownership files.']);
    });
    it('individual_owners null or 0 adds nothing', async () => {
      for (const n of [null, 0]) {
        const v = (await org(lookup({ hospital_facts: [f({ individual_owners: n })] }))).hospital_facts!;
        expect(v.groups![0].join(' ')).not.toContain('individual');
      }
    });
    it('not checked when ownership source is missing', async () => {
      const v = (await org(lookup({ sources: srcWithout('hospital_ownership'), hospital_facts: [f()] }))).hospital_facts!;
      expect(v).toMatchObject({ state: 'not_checked', lines: ['The CMS hospital ownership files could not be read just now.'] });
    });
  });
});
