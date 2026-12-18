import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { fieldLine } from '@/components/provider/HistoryList';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CmsRecord } from '@/lib/cms-fhir';
import { mergeCredentials, recordCredentials } from '@/lib/credentials';
import { readableName } from '@/lib/readable-name';
import {
  NOW, NPI, ORG, ORG_B, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, direct, npiId, nppes, nppesOrg, place, refs, removal, role, screenDown, whole, worker,
  type Res,
} from '../profile-fixtures';

// What the review of the parity work found, on the page and in the JSON.

const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const section = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!;
const details = (c: HTMLElement): Record<string, string> =>
  Object.fromEntries([...section(c, 'details-title').querySelectorAll('dt')].map((d) => [d.textContent!, d.nextElementSibling!.textContent!]));
const header = (c: HTMLElement) => [...c.querySelectorAll('header dl > *')].map((x) => x.textContent).join('|');
const check = (p: ProviderProfile, fact: string) => p.record_check.rows.find((r) => r.fact === fact)!;
const CLINIC = { resourceType: 'Organization', id: ORG, name: 'SHOWN CLINIC', identifier: [npiId(ORG)] };
const ROE = { resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] };
const group = (org_name: string | null, over = {}) => ({ org_pac_id: '1', org_name, city: null, state: null, zip: null, specialty: null, ...over });
const CMS_DOWN = { checked: false as const, fetched_at: NOW, reason: 'timeout' as const };
const CMS_NONE = { checked: true as const, found: false as const, fetched_at: NOW } as CmsRecord;
const NPPES_DOWN = { checked: false as const, fetched_at: NOW, page_url: '' };
const tel = (system: string, value: string) => ({ system, value });
const addr = (line: string, over = {}) => ({ line, city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null, ...over });

describe('a removed person, known by name, on another person\'s profile', () => {
  const base = (over = {}) =>
    cmsPerson({ roles: [role(ORG, { endpoint: refs('Endpoint', 'e1') })], organizations: [CLINIC], endpoints: [direct('e1', 'jane.example@direct.example')], ...over });
  const withRoe = (over: { roles?: Res[]; organizations?: Res[]; endpoints?: Res[]; locations?: Res[] } = {}) => {
    const b = base();
    return { ...b, roles: [role(REMOVED), ...b.roles, ...(over.roles ?? [])], organizations: [ROE, ...b.organizations, ...(over.organizations ?? [])], endpoints: [...b.endpoints, ...(over.endpoints ?? [])], locations: over.locations ?? [] };
  };
  const same = async (cms: CmsRecord, clean: CmsRecord = base(), over = {}, cleanOver = over) => {
    const [a, b] = [await buildProfile(cms, { ...removal(REMOVED), ...over }), await buildProfile(clean, { ...removal(REMOVED), ...cleanOver })];
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (const v of ['page', 'sheet'] as const) expect(show(a, v).innerHTML).toBe(show(b, v).innerHTML);
  };

  it('a role that displays the name under another organization id is dropped, with what only it points to', async () => {
    const display = { ...role(null), organization: { reference: 'Organization/uuid-9', display: 'Sam Roe MD' }, endpoint: refs('Endpoint', 'e9'), location: refs('Location', 'l9') };
    await same(withRoe({ roles: [display, role('uuid-9')], endpoints: [direct('e9', 'office@direct.example')], locations: [place('l9', '9 Roe St')] }));
  });

  it('an organization whose legal name carries the name is dropped, live and in the file', async () => {
    const practice = { resourceType: 'Organization', id: ORG_B, name: 'SAM ROE MD PC', identifier: [npiId(ORG_B)] };
    await same(
      withRoe({ roles: [role(ORG_B)], organizations: [practice] }), base(),
      digest(digestRow({ role_orgs: [archived(ORG_B, 'ROE PRACTICE'), archived(null, 'ROE, SAM A. DO LLC'), archived('2000000028', 'FILE CLINIC')], medicare_groups: [group('SAM ROE MD PC'), group('G')] })),
      digest(digestRow({ role_orgs: [archived('2000000028', 'FILE CLINIC')], medicare_groups: [group('G')] })),
    );
  });

  it('a Direct address that spells the name is dropped, however it is put together', async () => {
    for (const local of ['sam.roe', 'roe.sam', 'sam_roe', 'SamRoe', 'roesam', 'sam.a.roe', 'samaroe', 'samroemd', 'dr-sam-roe', 'sam.roe2', 'samroe.office']) {
      await same({ ...withRoe({ endpoints: [direct('e2', `mailto:${local}@direct.example`)] }), roles: [role(REMOVED), role(ORG, { endpoint: refs('Endpoint', 'e1', 'e2') })] });
    }
  });

  it('and one that does not is kept', async () => {
    for (const local of ['sam.jones', 'samuel.monroe', 'samuelmonroe', 'front.desk', 'roe']) {
      const p = await buildProfile({ ...withRoe({ endpoints: [direct('e2', `${local}@sam-roe.example`)] }), roles: [role(REMOVED), role(ORG, { endpoint: refs('Endpoint', 'e1', 'e2') })] }, removal(REMOVED));
      expect(p.direct_addresses.map((d) => d.address)).toContain(`${local}@sam-roe.example`);
    }
  });

  it('a business name filed under the removed NPI hides that business and not every one like it', async () => {
    const office = { ...ROE, name: 'FAMILY CARE CLINIC' };
    const other = { ...CLINIC, name: 'FAMILY EYE CLINIC' };
    const p = await buildProfile({ ...base(), roles: [role(REMOVED), role(ORG)], organizations: [office, other] }, removal(REMOVED));
    expect(JSON.stringify(p)).not.toContain('FAMILY CARE CLINIC');
    expect(show(p).textContent).toContain('Family Eye Clinic');
  });

  it('a shared credential or surname alone hides nobody, and a short surname is still a name', async () => {
    const left = async (removed: string, practice: string) =>
      JSON.stringify(await buildProfile({ ...base(), roles: [role(REMOVED), role(ORG)], organizations: [{ ...ROE, name: removed }, { ...CLINIC, name: practice }] }, removal(REMOVED))).includes(practice);
    expect(await left('ROE SAM MD', 'JANE ROE MD PC')).toBe(true);
    expect(await left('SAM ROE MD PC', 'SAM JONES MD PC')).toBe(true);
    expect(await left('ANNA DO MD', 'ANNA JONES MD')).toBe(true);
    expect(await left('ANNA DO MD', 'DO, ANNA LLC')).toBe(false);
    expect(await left('ROE, SAM QUINCY', 'SAM ROE CLINIC')).toBe(false);
  });

  it('an address named for or owned by the person is dropped', async () => {
    for (const over of [{ name: 'Sam Roe Direct' }, { managingOrganization: { reference: 'Organization/uuid-9', display: 'ROE, SAM' } }]) {
      await same({ ...withRoe({ endpoints: [direct('e2', 'office@direct.example', over)] }), roles: [role(REMOVED), role(ORG, { endpoint: refs('Endpoint', 'e1', 'e2') })] });
    }
  });

  it('the name does not stay in what a kept role, place or practice says about itself', async () => {
    const said = (r: Res, over: Res) => ({ ...r, ...over });
    const b = base();
    const l1 = place('l1', '1 Test St');
    const at = { location: refs('Location', 'l1') };
    await same(
      {
        ...withRoe({ locations: [said(l1, { telecom: [tel('email', 'roe.sam@mail.example'), tel('phone', '2155550100')] })] }),
        roles: [role(REMOVED), said(b.roles[0], { location: [{ reference: 'Location/l1', display: 'Office of Sam Roe' }], telecom: [tel('email', 'sam.roe@mail.example')] })],
        organizations: [ROE, said(CLINIC, { alias: ['Sam Roe Clinic'], partOf: { display: 'SAM ROE MD PC' }, contact: [{ name: { text: 'Sam Roe' } }] })],
      },
      { ...b, roles: [said(b.roles[0], at)], locations: [said(l1, { telecom: [tel('phone', '2155550100')] })] },
    );
  });

  it('a Medicare group is withheld, not "none", when the removal list could not be read', async () => {
    const p = await buildProfile(base(), { ...screenDown, ...digest(digestRow({ medicare_groups: [group('G', { specialty: 'FAMILY PRACTICE' })], telehealth: true })) });
    expect(JSON.stringify(p)).not.toContain('"G"');
    expect(check(p, 'medicare').verdict).toBe('not_checked');
    const c = show(p);
    expect(section(c, 'affiliations-title').textContent).toContain('Affiliations could not be shown right now');
    expect(section(c, 'affiliations-title').textContent).not.toMatch(/Medicare clinician file could not be read|No practice or group/);
    expect(details(c)['Medicare specialty']).toBe('Could not be read just now');
    expect(details(c).Telehealth).toBe('Offered, per the Medicare clinician file');
  });

  it('an organization keeps its own legal name on its own profile', async () => {
    const p = await buildProfile(cmsOrg({ staff: whole([worker(REMOVED, 'SAM ROE')]) }, { name: 'SAM ROE MD PC', telecom: [tel('email', 'sam.roe@mail.example')] }), removal(REMOVED));
    expect(show(p).querySelector('h1')!.textContent).toBe('Sam Roe MD PC');
    expect(JSON.stringify(p)).not.toContain('sam.roe@');
  });
});

describe('contacts of an organization', () => {
  const contact = [{ name: { text: 'Pat Contact' }, telecom: [tel('phone', '2155550199')] }];
  it('are left out at the top level and on a person\'s practices', async () => {
    const own = await buildProfile(cmsOrg({}, { contact }));
    const nested = await buildProfile(cmsPerson({ roles: [role(ORG)], organizations: [{ ...CLINIC, contact }] }));
    for (const p of [own, nested]) expect(JSON.stringify(p)).not.toMatch(/Pat Contact|5550199|"contact"/);
    expect(JSON.stringify(nested)).toContain('SHOWN CLINIC');
  });
});

describe('phone and fax numbers', () => {
  const person = (over = {}) =>
    cmsPerson(
      { roles: [role(ORG, { location: refs('Location', 'l1'), telecom: [tel('fax', '2155550102'), tel('phone', '2155550101')] })], organizations: [CLINIC], locations: [place('l1', '1 Test St', { telecom: [tel('fax', '2155550103'), tel('fax', '215-555-0102'), tel('phone', '2155550104')] })], ...over },
      { telecom: [tel('phone', '2155550100')] },
    );
  it('of a person include those of roles and locations, once each, with the source', async () => {
    const d = details(show(await buildProfile(person(), { fetchNppes: async () => nppes({ practice_location: addr('1 Test St', { fax: '2155550103' }) }) })));
    expect(d['Phone numbers']).toBe('(215) 555-0100 (CMS directory)(215) 555-0101 (CMS directory)(215) 555-0104 (CMS directory)');
    expect(d['Fax numbers']).toBe('(215) 555-0102 (CMS directory)(215) 555-0103 (CMS directory and NPPES)');
  });
  it('of an organization include those of the locations it manages', async () => {
    const p = await buildProfile(cmsOrg({ locations: whole([place('l1', '1 Test St', { telecom: [tel('fax', '2155550103'), tel('phone', '2155550104')] })]) }, { telecom: [tel('phone', '2155550100')] }));
    const d = details(show(p));
    expect(d['Other phone numbers']).toBe('(215) 555-0104 (CMS directory)');
    expect(d['Fax numbers']).toBe('(215) 555-0103 (CMS directory)');
  });
  it('are not "none" while a role or a location was not read', async () => {
    const PART = /Not every (role|location|role or location) in the CMS record was read\.$/;
    for (const over of [{ roles_read: 'unread' as const, roles: [], partial: true }, { roles_read: 'part' as const, partial: true }, { locations_read: 'unread' as const, partial: true }]) {
      const none = details(show(await buildProfile(cmsPerson(over))));
      expect([none['Phone numbers'], none['Fax numbers']]).toEqual(['Could not be read just now', 'Could not be read just now']);
      expect(details(show(await buildProfile(person({ ...over, locations: [] }))))['Phone numbers']).toMatch(PART);
    }
    const loc = (over: object) => buildProfile(cmsOrg({ locations: { checked: true, complete: true, total: 0, items: [], ...over }, partial: true }));
    expect(details(show(await loc({ checked: false, complete: false, total: null })))['Fax numbers']).toBe('Could not be read just now');
    expect(details(show(await loc({ complete: false, total: 900 })))['Other phone numbers']).toBe('Could not be read just now');
    expect(details(show(await loc({})))['Fax numbers']).toBe('None listed');
  });
});

describe('a readable Direct address beside an address that was not read', () => {
  it('does not say that no FHIR endpoint was found', async () => {
    const p = await buildProfile(cmsPerson({ roles: [role(ORG, { endpoint: refs('Endpoint', 'e1', 'e2') })], organizations: [CLINIC], endpoints: [direct('e1', 'jane.example@direct.example')] }));
    expect(check(p, 'reachable')).toMatchObject({ verdict: 'ok', summary: 'CMS lists a Direct secure messaging address. FHIR endpoints could not be checked.' });
    expect(show(p).textContent).not.toContain('No FHIR endpoint was found');
  });
});

describe('an archived release, when CMS has no current record', () => {
  const HELD = 'Not held in the archived release';
  const row = digestRow({ gender: 'male', names: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'], period_end: null }], addresses: [{ use: null, type: 'physical', line: ['3 Own St'], city: 'Testville', state: 'PA', postal_code: '19000' }] });
  it('a person: what the release does not hold is called that', async () => {
    const c = show(await buildProfile(CMS_NONE, digest(row)));
    const d = details(c);
    for (const k of ['Licenses', 'Languages', 'Phone numbers', 'Fax numbers', 'CMS-aligned data network']) expect(d[k]).toBe(HELD);
    expect(d).toMatchObject({ Gender: 'Male, as stated by CMS', 'Other names': 'None listed', 'Sole proprietor': 'Not stated', 'Address for mail': 'None listed' });
    expect(header(c)).toContain(`Phone on the record|${HELD}`);
  });
  it('NPPES still fills a row, and the note says what the release lacks', async () => {
    const d = details(show(await buildProfile(CMS_NONE, { ...digest(row), fetchNppes: async () => nppes({ license_states: ['PA'] }) })));
    expect(d.Licenses).toBe('PA: number not given (NPPES)The archived release does not hold this.');
  });
  it('a source that failed is still "could not be read"', async () => {
    const d = details(show(await buildProfile(CMS_NONE, { ...digest(row), fetchNppes: async () => NPPES_DOWN })));
    expect(d['Fax numbers']).toBe('Could not be read just now');
    expect(details(show(await buildProfile(CMS_DOWN, digest(row)))).Languages).toBe('Could not be read just now');
  });
  it('an organization: numbers, other names and its type', async () => {
    const c = show(await buildProfile(CMS_NONE, { ...digest(digestRow({ kind: 'organization', names: [{ use: null, family: 'EXAMPLE CLINIC', given: [], period_end: null }] })), fetchNppes: async () => nppesOrg() }));
    const d = details(c);
    for (const k of ['Other names', 'Other phone numbers', 'Fax numbers']) expect(d[k]).toBe(HELD);
    expect(header(c)).toContain(`Type|${HELD}`);
  });
});

describe('credentials that share letters', () => {
  const labels = (...s: string[]) => mergeCredentials(...s).map((c) => c.label);
  it('keep the spelling of the source and are never merged', () => {
    expect(labels('LAC', 'LAc')).toEqual(['LAC', 'LAc']);
    expect(labels('L.A.C.', 'LAC')).toEqual(['L.A.C.']);
    expect(labels('MAC', 'MAc', 'DAC', 'DAc', 'CAC', 'CAc', 'RAC', 'RAc')).toHaveLength(8);
    expect(labels('DPH', 'DPh', 'CPH', 'CPh')).toHaveLength(4);
    expect(labels('LAC MA')).toEqual(['LAC', 'MA']);
  });
  it('others are still one, whatever the punctuation or case', () => {
    expect(labels('M.D.', 'md', 'PHD', 'Ph.D.')).toEqual(['MD', 'PhD']);
  });
  it('a short credential with no code that is not on the list is shown as written', () => {
    const q = (text: string) => ({ code: { text } });
    const of = (...t: string[]) => recordCredentials({ qualification: t.map(q) }).map((c) => c.label);
    expect(of('LCADC', 'M.Ed.', 'LAC')).toEqual(['LCADC', 'M.Ed.', 'LAC']);
    // The cost of showing what is not on the list: a short word in capitals passes too.
    expect(of('UROLOGY')).toEqual(['UROLOGY']);
    expect(of('PACSOMETHINGELSE', 'None', 'OTHER', 'N/A', 'Urology')).toEqual([]);
  });
});

describe('specialties and affiliations that were not read whole', () => {
  const tax = (code: string, display: string) => ({ code: { coding: [{ code, display }] } });
  const nTax = (code: string, desc: string, over = {}) => ({ code, desc, license: null, state: null, primary: false, ...over });
  const own = { qualification: [tax('207Q00000X', 'Family Medicine')] };

  it('a file organization is not called missing from the live record while a live one could not be read', async () => {
    const text = section(show(await buildProfile(cmsPerson({ roles: [role(ORG), role(ORG_B)], organizations: [CLINIC] }), digest(digestRow({ role_orgs: [archived('2000000028', 'FILE CLINIC')] })))), 'affiliations-title').textContent!;
    expect(text).toContain("In the 2026-12-10 CMS file; today's live record was not read in full");
  });

  it('with none marked primary in NPPES, none is called primary and the header takes the first CMS one', async () => {
    const taxonomies = [nTax('207R00000X', 'Internal Medicine'), nTax('207Q00000X', 'Family Medicine')];
    const c = show(await buildProfile(cmsPerson({}, own), { fetchNppes: async () => nppes({ taxonomies }) }));
    expect(details(c).Specialties).toBe('Family Medicine (207Q00000X)Internal Medicine (207R00000X), in NPPES but not in the CMS record');
    expect(header(c)).toContain('Specialty|Family Medicine');
    // With no CMS specialty either, NPPES's first is shown and not called primary.
    expect(header(show(await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ taxonomies }) })))).toContain('Specialty|Internal Medicine');
  });

  it('say so beside the list', async () => {
    const d = async (cms: CmsRecord, over = {}) => details(show(await buildProfile(cms, over))).Specialties;
    expect(await d(cmsPerson({}, own), { fetchNppes: async () => NPPES_DOWN })).toBe('Family Medicine (207Q00000X)NPPES could not be read just now.');
    expect(await d(cmsPerson({ roles_read: 'part', partial: true }, own))).toBe('Family Medicine (207Q00000X)Not every role in the CMS record was read.');
    expect(await d(CMS_DOWN, { fetchNppes: async () => nppes({ taxonomies: [nTax('207R00000X', 'Internal Medicine')] }) })).toBe('Internal Medicine (207R00000X)The CMS directory could not be read just now.');
    expect(await d(cmsPerson(), { fetchNppes: async () => NPPES_DOWN })).toBe('Could not be read just now');
    expect(details(show(await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD' }), lookupDigest: async () => ({ checked: false }) }))).Credentials).toBe('MDThe Medicare clinician file could not be read just now.');
  });
});

describe('the exclusions row', () => {
  it('lists CMS among its sources when it uses the flag CMS states', async () => {
    const at = async (ext: Res[]) => check(await buildProfile(cmsPerson({}, { extension: ext })), 'exclusions').sources.map((s) => s.name);
    const flag = (valueBoolean: boolean) => [{ url: 'https://x.example/base-ext-hhs-in-exclusion-list', valueBoolean }];
    const without = await at([]);
    for (const v of [true, false]) expect((await at(flag(v))).length).toBe(without.length + 1);
    expect((await at(flag(true))).join()).toMatch(/CMS/);
    expect(without.join()).not.toMatch(/CMS/);
  });
});

describe('how values read on the page', () => {
  it('an inactive affiliation from the file keeps its facts apart', async () => {
    const li = section(show(await buildProfile(cmsPerson(), digest(digestRow({ role_orgs: [archived(ORG_B, 'FILE CLINIC', false)] })))), 'affiliations-title').querySelector('li')!;
    expect(li.textContent).toContain(`marked inactive; NPI ${ORG_B}`);
  });

  const added = (after: string) => [{ field: 'x', change: 'added', before: null, after, directory_wide_pct: null }] as never;
  it('a placeholder word in the name field is quoted as the CMS file had it, not read as a name', () => {
    const swap = [{ field: 'name', change: 'changed', before: 'SOUTHERN CLINIC LLC', after: 'NONE', directory_wide_pct: null }] as never;
    expect(fieldLine('name', swap, 'organization')).toBe('Name: added the placeholder "NONE" in place of a name. removed Southern Clinic LLC.');
    const back = [{ field: 'name', change: 'changed', before: 'NULL', after: 'NEW CLINIC', directory_wide_pct: null }] as never;
    expect(fieldLine('name', back, 'organization')).toBe('Name: added New Clinic. removed the placeholder "NULL" in place of a name.');
  });

  it('history keeps NPI and state capitals, names the specialties it can, and calls a Medicare code what it is', () => {
    expect(fieldLine('affiliation', added(`FILE CLINIC (NPI ${NPI})`))).toBe(`Practice affiliation: added File Clinic (NPI ${NPI}).`);
    expect(fieldLine('medicare_group', added('FILE CLINIC - TESTVILLE, CA'))).toBe('Medicare group: added File Clinic - Testville, CA.');
    expect(fieldLine('medicare_group', added('PAC 123'))).toBe('Medicare group: added PAC 123.');
    expect(fieldLine('specialty', added('390200000X'))).toMatch(/^Specialty: added (?!Taxonomy code).+ \(390200000X\)\.$/);
    expect(fieldLine('specialty', added('207Q00000X'))).toContain('(207Q00000X)');
    expect(fieldLine('specialty', added('999Z00000X'))).toBe('Specialty: added Taxonomy code 999Z00000X.');
    expect(fieldLine('specialty', added('07'))).toBe('Specialty: added Medicare specialty code 07.');
    expect(fieldLine('specialty', added('14-07'))).toBe('Specialty: added Medicare specialty code 14-07.');
    expect(fieldLine('address', added('1 OLD MAIN ST NE, TESTVILLE, CA 190001111'))).toBe('Address: added 1 Old Main St NE, Testville, CA 19000-1111.');
  });

  it('Medicare lines and NPPES addresses are in upper and lower case; the JSON keeps the source text', async () => {
    const p = await buildProfile(cmsPerson(), {
      fetchNppes: async () => nppes({ practice_location: addr('1 MAIN ST', { city: 'TESTVILLE' }), other_practice_locations: [addr('22ND FLOOR, 8 US HWY 1 NW, STE 4B', { city: 'NORTH TESTVILLE' })], mailing_address: addr('PO BOX 9', { city: 'TESTVILLE' }) }),
      ...digest(digestRow({ medicare_groups: [group('G', { city: 'TESTVILLE', state: 'FL', specialty: 'OBSTETRICS/GYNECOLOGY' })] })),
    });
    const c = show(p);
    expect(section(c, 'affiliations-title').textContent).toContain('Testville, FL; Obstetrics/Gynecology');
    expect(section(c, 'locations-title').textContent).toContain('22nd Floor, 8 US Hwy 1 NW, Ste 4B, North Testville, PA 19000');
    expect(details(c)['Address for mail']).toBe('PO Box 9, Testville, PA 19000 (NPPES)');
    expect(header(c)).toContain('1 Main St, Testville, PA 19000');
    const json = JSON.stringify(p);
    for (const t of ['PO BOX 9', '22ND FLOOR', 'OBSTETRICS/GYNECOLOGY', '"TESTVILLE"']) expect(json).toContain(t);
  });

  it.each([
    ['P.O. BOX 12', 'P.O. Box 12'],
    ['100 AVENUE OF THE AMERICAS', '100 Avenue of the Americas'],
    ['1ST AVE SW APT 12C', '1st Ave SW Apt 12C'],
    ['RR 2 BOX 14', 'RR 2 Box 14'],
    ['12 McDonald Rd', '12 McDonald Rd'],
    ['12 MCDONALD RD BLDG A', '12 McDonald Rd Bldg A'],
  ])('address %s', (a, b) => expect(readableName(a, 'address')).toBe(b));
});
