import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { PARITY_GAPS, type ProviderProfile } from '@/lib/provider-profile';
import {
  NOW, NPI, ORG, ORG_B, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, npiId, nppes, nppesOrg, place, refs, removal, role, whole, worker,
  type Res,
} from '../profile-fixtures';

// Fields CMS's own page shows that are in the public data a profile already reads.

const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const section = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!;
/** The "Details on the record" rows, by label. */
const details = (c: HTMLElement): Record<string, string> =>
  Object.fromEntries([...section(c, 'details-title').querySelectorAll('dt')].map((d) => [d.textContent!, d.nextElementSibling!.textContent!]));
const tax = (code: string, display: string, over: Res = {}): Res => ({ code: { coding: [{ code, display }] }, ...over });
const license = (value: string, state: string | null) => tax('207Q00000X', 'Family Medicine', { identifier: [{ value }], ...(state ? { issuer: { reference: `Organization/State-${state}` } } : {}) });
const addr = (line: string, over = {}) => ({ line, city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null, ...over });
const nTax = (code: string, desc: string, over = {}) => ({ code, desc, license: null, state: null, primary: false, ...over });
const DOWN = { checked: false as const, fetched_at: NOW, page_url: '' };
const CMS_DOWN = { checked: false as const, fetched_at: NOW, reason: 'timeout' as const };
const CLINIC = { resourceType: 'Organization', id: ORG, name: 'SHOWN CLINIC', identifier: [npiId(ORG)] };

describe('a person: details on the record', () => {
  const cms = () =>
    cmsPerson(
      { roles: [role(ORG)], organizations: [CLINIC] },
      {
        gender: 'female',
        name: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'] }, { use: 'usual', family: 'EXAMPLE', given: ['JANE', 'Q'] }, { use: 'old', family: 'FORMER', given: ['JANE'] }, { use: 'usual', family: 'THIRD', given: ['JANE'] }],
        qualification: [tax('207R00000X', 'Internal Medicine'), tax('207Q00000X', 'Family Medicine'), license('T-100', 'PA'), license('T-200', 'NJ'), tax('1041C0700X', 'Clinical Social Worker', { identifier: [{ value: 'T-300' }] })],
        telecom: [{ system: 'phone', value: '2155550100' }, { system: 'fax', value: '2155550101' }],
        address: [{ type: 'physical', line: ['3 Own St'], city: 'Testville', state: 'PA', postalCode: '19000' }, { use: 'billing', type: 'postal', line: ['PO Box 1'], city: 'Billtown', state: 'NJ', postalCode: '07030' }],
        communication: [{ language: { text: 'Spanish' } }],
        extension: [{ url: 'https://x.example/base-ext-cms_aligned_with_data_network', valueBoolean: true }],
      },
    );
  const registry = () =>
    nppes({
      other_names: [{ first: 'JANE', middle: null, last: 'FORMER', type: 'Former Name' }, { first: 'JANE', middle: null, last: 'PEN', type: 'Professional Name' }],
      enumeration_date: '2009-05-21', last_updated: '2025-08-26', sole_proprietor: false, credential: 'MD',
      practice_location: addr('3 OWN ST', { phone: '2155550100', fax: '2155550102' }), mailing_address: addr('PO BOX 9'),
      primary_taxonomy: { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' }, license_states: ['PA', 'DE'],
      taxonomies: [nTax('207Q00000X', 'Family Medicine', { primary: true, license: 't100', state: 'PA' }), nTax('208D00000X', 'General Practice', { state: 'DE' })],
    });
  const full = (over = {}) => buildProfile(cms(), { fetchNppes: async () => registry(), ...digest(digestRow({ telehealth: true, medicare_groups: [{ org_pac_id: '1', org_name: 'G', city: null, state: null, zip: null, specialty: 'FAMILY PRACTICE' }] })), ...over });

  it('holds every identity field, each from a named source', async () => {
    expect(details(show(await full()))).toEqual({
      'Other names': 'Jane Former (Former Name in NPPES; old in the CMS directory)Jane Pen (Professional Name in NPPES)Jane Q Example (usual in the CMS directory)Jane Third (usual in the CMS directory)',
      Gender: 'Female, as stated by CMS',
      Specialties:
        'Internal Medicine (207R00000X)Family Medicine (207Q00000X), primary in NPPESClinical Social Worker (1041C0700X), named only on a licenseGeneral Practice (208D00000X), in NPPES but not in the CMS record',
      'Medicare specialty': 'Family Practice (Medicare clinician file)',
      Licenses: 'PA: T-100 (CMS directory and NPPES)NJ: T-200 (CMS directory)State not given: T-300 (CMS directory)DE: number not given (NPPES)',
      Credentials: 'MD',
      Languages: 'Spanish',
      Telehealth: 'Offered, per the Medicare clinician file',
      'Address for mail': 'PO Box 1, Billtown, NJ 07030 (CMS directory)PO Box 9, Testville, PA 19000 (NPPES)',
      'Phone numbers': '(215) 555-0100 (CMS directory and NPPES)',
      'Fax numbers': '(215) 555-0101 (CMS directory)(215) 555-0102 (NPPES)',
      'Sole proprietor': 'No, per NPPES',
      'CMS-aligned data network': 'Takes part, as stated by CMS. The record does not name the network',
      'NPI assigned': '2009-05-21, per NPPES',
      'NPPES record last updated': '2025-08-26',
    });
  });

  it('a name with a middle name is listed once, with every source that writes it so', async () => {
    const c = cmsPerson({}, { name: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'] }, { use: 'official', family: 'EXAMPLE', given: ['JANE', 'QUINN'] }, { use: 'official', family: 'EXAMPLE', given: ['JANE QUINN'] }] });
    const d = details(show(await buildProfile(c, { fetchNppes: async () => nppes({ name: { first: 'JANE', middle: 'QUINN', last: 'EXAMPLE', type: null } }) })));
    expect(d['Other names']).toBe('Jane Quinn Example (current name in NPPES; official in the CMS directory)');
  });

  it('comes after locations, and the header and record check stay first', async () => {
    const hs = [...show(await full()).querySelectorAll('h1, h2')].map((h) => h.textContent);
    const at = ['Jane Example, MD', 'Record check', 'Practices and affiliations', 'Locations', 'Details on the record', 'Electronic endpoints'].map((h) => hs.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('keeps "not stated", "not read" and "none" apart', async () => {
    const bare = details(show(await buildProfile(cmsPerson())));
    expect(bare).toMatchObject({ 'Other names': 'None listed', Gender: 'Not stated', Licenses: 'None listed', 'Sole proprietor': 'Not stated', 'NPI assigned': 'Not stated', 'Fax numbers': 'None listed', 'CMS-aligned data network': 'Not stated' });
    const cmsDown = details(show(await buildProfile(CMS_DOWN, { lookupDigest: async () => ({ checked: false }), fetchNppes: async () => registry() })));
    expect(cmsDown.Gender).toBe('Could not be read just now');
    expect(cmsDown['CMS-aligned data network']).toBe('Could not be read just now');
    expect(cmsDown.Licenses).toBe('PA: t100 (NPPES)DE: number not given (NPPES)The CMS directory could not be read just now.');
    // With no CMS record read, nothing is said to be missing from it.
    expect(cmsDown.Specialties).not.toContain('not in the CMS record');
    const nppesDown = details(show(await buildProfile(cms(), { fetchNppes: async () => DOWN })));
    expect(nppesDown['NPI assigned']).toBe('Could not be read just now');
    expect(nppesDown['Other names']).toBe('Jane Q Example (usual in the CMS directory)Jane Former (old in the CMS directory)Jane Third (usual in the CMS directory)NPPES could not be read just now.');
    const all = details(show(await buildProfile(CMS_DOWN, { lookupDigest: async () => ({ checked: false }), fetchNppes: async () => DOWN })));
    expect(new Set(Object.values(all))).toEqual(new Set(['Could not be read just now']));
  });

  it('an archived record supplies its own gender and names', async () => {
    const d = details(show(await buildProfile(CMS_DOWN, digest(digestRow({ gender: 'male', names: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'], period_end: null }, { use: 'old', family: 'FORMER', given: ['JANE'], period_end: null }] })))));
    expect(d.Gender).toBe('Male, as stated by CMS');
    expect(d['Other names']).toContain('Jane Former (old in the CMS directory)');
    // The archived row holds no languages, licenses or phone numbers, so their absence says nothing.
    for (const k of ['Languages', 'Licenses', 'Fax numbers', 'CMS-aligned data network']) expect(d[k]).toBe('Could not be read just now');
  });

  it('a social security number in a license field is never shown or passed on', async () => {
    const c = cmsPerson({}, { qualification: [license('000-00-0001', 'PA'), license('T-100', 'PA')] });
    const p = await buildProfile(c, { fetchNppes: async () => nppes({ taxonomies: [nTax('207Q00000X', 'Family Medicine', { state: 'PA' })] }) });
    expect(JSON.stringify(p)).not.toContain('000-00');
    expect(details(show(p)).Licenses).toBe('PA: T-100 (CMS directory)PA: number not given (NPPES)');
  });

  it('source text is rendered as text', async () => {
    const c = show(await buildProfile(cmsPerson({}, { gender: '<img src=x>', name: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'] }, { family: '<script>1</script>', given: ['A'] }] })));
    expect(c.querySelector('img, script:not(#profile-data)')).toBeNull();
    expect(c.textContent).toContain('<script>1</script>');
  });
});

describe('a person: each practice', () => {
  it('has its NPI linked, its status, dates, specialty, phone and fax when the role carries them', async () => {
    const roles = [
      role(ORG, { period: { start: '2019-03-01T00:00:00Z' }, specialty: [{ coding: [{ code: '207Q00000X', display: 'Family Medicine' }] }], telecom: [{ system: 'fax', value: '2155550105' }, { system: 'phone', value: '2155550104' }] }),
      role(ORG_B, { active: false, period: { start: '2015-01-01', end: '2018-12-31' } }),
      { resourceType: 'PractitionerRole', organization: { reference: 'Organization/uuid-1', display: 'PLAIN CLINIC' } },
    ];
    const c = show(await buildProfile(cmsPerson({ roles, organizations: [CLINIC, { id: ORG_B, name: 'PAST CLINIC', identifier: [npiId(ORG_B)] }] }), digest(digestRow({ role_orgs: [archived('2000000028', 'FILE CLINIC')] }))));
    const li = [...section(c, 'affiliations-title').querySelectorAll('li')];
    expect(li.map((l) => l.textContent)).toEqual([
      `Shown Clinic CMS directory role NPI ${ORG}Active; since 2019-03-01; Family Medicine (207Q00000X); phone (215) 555-0104; fax (215) 555-0105`,
      `Past Clinic CMS directory role (marked inactive in the record) NPI ${ORG_B}since 2015-01-01; until 2018-12-31`,
      'Plain Clinic CMS directory role',
      "File Clinic CMS directory role In the 2026-12-10 CMS file, not in today's live record; NPI 2000000028",
    ]);
    expect(li.map((l) => l.querySelector('a')?.getAttribute('href') ?? null)).toEqual([`/provider/${ORG}`, `/provider/${ORG_B}`, null, '/provider/2000000028']);
  });
});

describe('a person: locations', () => {
  it('each carries its status when stated, and its fax', async () => {
    const locations = [
      place('l1', '1 Test St', { status: 'active', telecom: [{ system: 'fax', value: '2155550101' }, { system: 'phone', value: '2155550100' }] }),
      place('l2', '2 Test St', { status: 'suspended' }), place('l3', '3 Test St'),
    ];
    const li = [...section(show(await buildProfile(cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1', 'l2', 'l3') })], organizations: [CLINIC], locations }))), 'locations-title').querySelectorAll('li')];
    expect(li.map((l) => l.textContent)).toEqual([
      '1 Test St, Testville, PA 19000 · (215) 555-0100 · fax (215) 555-0101 (active)', '3 Test St, Testville, PA 19000', '2 Test St, Testville, PA 19000 (marked suspended)',
    ]);
  });

  it('every number of a place or a practice is shown, once each, and the header keeps the first', async () => {
    const phones = [{ system: 'phone', value: '2155550104' }, { system: 'phone', value: '215-555-0104' }, { system: 'phone', value: '2155550105' }];
    const p = await buildProfile(cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1'), telecom: phones })], organizations: [CLINIC], locations: [place('l1', '1 Test St', { telecom: phones })] }));
    const c = show(p);
    expect(section(c, 'locations-title').textContent).toContain('PA 19000 · (215) 555-0104, (215) 555-0105');
    expect(section(c, 'affiliations-title').textContent).toContain('phone (215) 555-0104, (215) 555-0105');
    expect(c.querySelector('header')!.textContent).toContain('(215) 555-0104');
    expect(c.querySelector('header')!.textContent).not.toContain('555-0105');
  });

  it('other places on the record and in NPPES are listed apart, once each, and a mail address is not one of them', async () => {
    const own = [{ type: 'physical', line: ['1 Test St'], city: 'Testville', state: 'PA', postalCode: '190001111' }, { type: 'physical', line: ['3 Own St'], city: 'Testville', state: 'PA', postalCode: '19000' }, { use: 'billing', line: ['PO Box 1'], city: 'B', state: 'NJ', postalCode: '07030' }];
    const p = await buildProfile(
      cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1') })], organizations: [CLINIC], locations: [place('l1', '1 Test St')] }, { address: own }),
      { fetchNppes: async () => nppes({ practice_location: addr('1 TEST ST.'), other_practice_locations: [addr('3 OWN ST'), addr('8 Registry Rd', { phone: '2155550111' })] }) },
    );
    const text = section(show(p), 'locations-title').textContent!;
    expect(text).toContain('Other addresses3 Own St, Testville, PA 19000 (CMS directory and NPPES)8 Registry Rd, Testville, PA 19000 · (215) 555-0111 (NPPES)');
    expect(text).not.toContain('PO Box');
  });
});

describe('long lists', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const cms = () =>
    cmsPerson({
      roles: many(12).map((i) => ({ ...role(null), organization: { display: `CLINIC ${i}` }, location: refs('Location', `l${i}`) })),
      locations: many(13).map((i) => place(`l${i}`, `${i} Test St`)),
    });
  const registry = async () => nppes({ other_names: many(11).map((i) => ({ first: 'JANE', middle: null, last: `NAME${i}`, type: 'Other Name' })) });

  it('show 10, then how many more there are; the verify sheet shows all', async () => {
    const p = await buildProfile(cms(), { fetchNppes: registry });
    const page = show(p);
    expect(section(page, 'affiliations-title').querySelectorAll('li')).toHaveLength(10);
    expect(section(page, 'affiliations-title').textContent).toContain('and 2 more');
    expect(section(page, 'locations-title').querySelectorAll('li')).toHaveLength(10);
    expect(section(page, 'locations-title').textContent).toContain('and 3 more');
    expect(details(page)['Other names']).toMatch(/Name10 .*and 1 more$/);
    const sheet = show(p, 'sheet');
    expect(section(sheet, 'affiliations-title').querySelectorAll('li')).toHaveLength(12);
    expect(section(sheet, 'locations-title').querySelectorAll('li')).toHaveLength(13);
    expect(details(sheet)['Other names']).toContain('Name11');
    expect(sheet.textContent).not.toMatch(/and \d+ more/);
  });

  it('an organization shows 10 further addresses and 5 phone and fax numbers', async () => {
    const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ practice_location: addr('0 Main St', { phone: '2155550100' }), other_practice_locations: many(12).map((i) => addr(`${i} Side St`, { phone: `21555502${10 + i}`, fax: `21555503${10 + i}` })) }) });
    const d = details(show(p));
    expect(d['Other practice addresses']).toMatch(/10 Side St, Testville, PA 19000 · \(215\) 555-0220 \(NPPES\)and 2 more$/);
    expect(d['Other phone numbers']).toMatch(/0215 \(NPPES\)and 7 more$/);
    expect(d['Fax numbers']).toMatch(/0315 \(NPPES\)and 7 more$/);
    expect(d['Other phone numbers']).not.toContain('555-0100');
    expect(details(show(p, 'sheet'))['Fax numbers']).toContain('555-0322');
  });
});

describe('an organization: details on the record', () => {
  const registry = () =>
    nppesOrg({
      organization_other_names: [{ name: 'EXAMPLE CARE', type: 'Doing Business As' }], subpart: true, parent_organization_name: 'EXAMPLE HEALTH,',
      enumeration_date: '2009-05-21', last_updated: '2025-08-26', practice_location: addr('8 Registry Rd', { phone: '2155550111', fax: '2155550112' }), mailing_address: addr('PO BOX 9', { phone: '2155550113' }),
      taxonomies: [nTax('261QP2300X', 'Clinic/Center, Primary Care', { primary: true }), nTax('207Q00000X', 'Family Medicine')],
    });

  it('holds every identity field, each from a named source', async () => {
    const p = await buildProfile(
      cmsOrg({}, { alias: ['Example Walk-In'], telecom: [{ system: 'phone', value: '2155550100' }], address: [{ type: 'physical', line: ['1 Test St'], city: 'Testville', state: 'PA', postalCode: '19000' }, { type: 'physical', line: ['2 Test St'], city: 'Testville', state: 'PA', postalCode: '19000' }] }),
      { fetchNppes: async () => registry() },
    );
    expect(details(show(p))).toEqual({
      'Other names': 'Example Walk-In (CMS directory)Example Care (Doing Business As in NPPES)',
      Specialties: 'Clinic/Center, Primary Care (261QP2300X), primary in NPPESFamily Medicine (207Q00000X)',
      'Part of a larger organization': 'Yes, per NPPES',
      'Parent organization': 'Example Health (NPPES)',
      'Other practice addresses': '2 Test St, Testville, PA 19000 (CMS directory)8 Registry Rd, Testville, PA 19000 · (215) 555-0111 (NPPES)',
      'Address for mail': 'PO Box 9, Testville, PA 19000 (NPPES)',
      'Other phone numbers': '(215) 555-0111 (NPPES)(215) 555-0113 (NPPES)',
      'Fax numbers': '(215) 555-0112 (NPPES)',
      'NPI assigned': '2009-05-21, per NPPES',
      'NPPES record last updated': '2025-08-26',
    });
  });

  it('names the kind of group once, when NPPES files its specialties under one', async () => {
    const group = { code: '193400000X', name: 'Multiple Single Specialty Group' };
    const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ taxonomies: [nTax('207Q00000X', 'Family Medicine', { group }), nTax('208D00000X', 'General Practice', { group })] }) });
    expect(details(show(p))['Kind of group']).toBe('Multiple Single Specialty Group (193400000X), per NPPES');
  });

  it('shows a CLIA number when the CMS record carries one as an identifier', async () => {
    for (const id of [{ system: 'urn:oid:2.16.840.1.113883.4.7', value: '00D0000000' }, { system: 'https://x.example/sid/us-clia', value: '00D0000000' }, { type: { text: 'CLIA' }, value: '00D0000000' }]) {
      expect(details(show(await buildProfile(cmsOrg({}, { identifier: [npiId(ORG), id] }))))['CLIA number']).toBe('00D0000000 (CMS directory)');
    }
    expect(details(show(await buildProfile(cmsOrg())))).not.toHaveProperty('CLIA number');
  });

  it('an unread registry is not "no parent" or "no other name"', async () => {
    const d = details(show(await buildProfile(cmsOrg(), { fetchNppes: async () => DOWN })));
    for (const k of ['Other names', 'Specialties', 'Part of a larger organization', 'NPI assigned', 'Fax numbers']) expect(d[k]).toBe('Could not be read just now');
    const no = details(show(await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ subpart: false }) })));
    expect(no['Part of a larger organization']).toBe('No, per NPPES');
    expect(no).not.toHaveProperty('Parent organization');
  });

  it('a removed person does not come back through an other name or a parent name, on the page or in the JSON', async () => {
    const staff = whole([worker(REMOVED, 'SAM ROE')]);
    const named = async () => nppesOrg({ organization_other_names: [{ name: 'ROE, SAM MD', type: 'Other Name' }, { name: 'EXAMPLE CARE', type: 'Other Name' }], parent_organization_name: 'SAM ROE MD PC', subpart: true });
    const clean = async () => nppesOrg({ organization_other_names: [{ name: 'EXAMPLE CARE', type: 'Other Name' }], parent_organization_name: null, subpart: true });
    const a = await buildProfile(cmsOrg({ staff }), { ...removal(REMOVED), fetchNppes: named });
    const b = await buildProfile(cmsOrg(), { ...removal(REMOVED), fetchNppes: clean });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (const v of ['page', 'sheet'] as const) expect(show(a, v).innerHTML).toBe(show(b, v).innerHTML);
  });
});

describe('what the page still does not show', () => {
  it('gives the whole reason for each line, and none is a field the page shows', async () => {
    for (const [kind, gaps] of Object.entries(PARITY_GAPS)) {
      const p = await buildProfile(kind === 'individual' ? cmsPerson({}, {}) : cmsOrg());
      const c = show(p);
      const parity = section(c, 'parity-title');
      const shown = Object.keys(details(c)).map((l) => l.toLowerCase());
      for (const g of gaps) {
        expect(parity.textContent).toContain(g);
        expect(g).toMatch(/^[^:]+: [^:]+\.$/);
        expect(shown).not.toContain(g.split(':')[0].toLowerCase());
      }
      expect(parity.querySelector('a')!.getAttribute('href')).toBe(`https://directory.cms.gov/${kind === 'individual' ? `provider/${NPI}` : `organization/${ORG}`}`);
    }
    expect(PARITY_GAPS.organization).toContain('Authorized official: left out, because a removal request could not be matched to it.');
  });
});
