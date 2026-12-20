import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import type { ProviderProfile } from '@/lib/provider-profile';
import {
  NOW, ORG, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, exclusionHit, fhirAt, lists, npiId, nppes, nppesOrg, OLD_LEIE, OLD_SAM, place, refs, removal, role,
  whole, worker, type Res,
} from '../profile-fixtures';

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
    // The JSON block the download reads carries the build date; it is not shown.
    const shown = c.cloneNode(true) as HTMLElement;
    shown.querySelector('#profile-data')?.remove();
    expect(shown.textContent).not.toContain('2026-12-13');
    expect(sourceOf(c, 'SAM exclusions')).toContain('Our copy has no date');
  });

  it('a hit in an old copy is shown as a hit', async () => {
    const r = rowOf(show(await withLists([exclusionHit('leie')], { leie: OLD_LEIE })), 'Exclusions').textContent!;
    expect(r).toContain('Problem');
    expect(r).toContain('OIG LEIE as of 2026-09-01: listed 2020-01-01');
  });
});

describe('a social security number typed into a name', () => {
  // 900 and up, and 000, are never issued.
  const DASHED = '900-12-3456';
  const PLAIN = '000123456';
  const clean = (p: ProviderProfile) => {
    const json = JSON.stringify(p);
    expect(json).not.toContain(DASHED);
    expect(json).not.toContain(PLAIN);
    for (const v of BOTH) {
      const t = show(p, v).textContent!;
      expect(t).not.toContain(DASHED);
      expect(t).not.toContain(PLAIN);
    }
    return json;
  };
  const human = (over: Res) => ({ family: 'EXAMPLE', given: ['JANE'], ...over });

  it.each([
    ['family', { family: `EXAMPLE ${DASHED}` }],
    ['given', { given: ['JANE', PLAIN] }],
    ['text', { text: `Jane Example ${DASHED}` }],
    ['prefix', { prefix: ['Dr', DASHED] }],
    ['suffix', { suffix: [`MD(${PLAIN})`] }],
  ])('goes from %s, and the name around it stays', async (_part, over) => {
    const json = clean(await buildProfile(cmsPerson({}, { name: [human({ use: 'official', ...over }), human({ use: 'old', ...over })] })));
    expect(json).toContain('EXAMPLE');
    expect(json).toContain('JANE');
  });

  it('a name that is nothing else goes whole, and a list of names left empty goes with its key', async () => {
    const p = await buildProfile(cmsPerson({}, { name: [{ use: 'official', family: DASHED }] }));
    clean(p);
    expect(p.cms.checked && p.cms.found && 'name' in p.cms.resource).toBe(false);
  });

  it('goes from NPPES names, current and other, a person and an organization', async () => {
    clean(await buildProfile(cmsPerson(), {
      fetchNppes: async () => nppes({
        name: { first: `JANE ${DASHED}`, middle: PLAIN, last: 'EXAMPLE', type: null },
        other_names: [{ first: 'JANE', middle: null, last: `ROE ${DASHED}`, type: 'Former Name' }, { first: null, middle: null, last: PLAIN, type: 'Other Name' }],
      }),
    }));
    clean(await buildProfile(cmsOrg(), {
      fetchNppes: async () => nppesOrg({
        organization_name: `EXAMPLE CLINIC ${PLAIN}`, organization_other_names: [{ name: `OTHER ${DASHED}`, type: null }, { name: DASHED, type: null }],
        parent_organization_name: `PARENT ${PLAIN}`,
      }),
    }));
  });

  it('goes from staff, organization and place names, and from what a reference is called', async () => {
    const json = clean(await buildProfile(cmsOrg(
      { staff: whole([worker('1234567802', `SAM ROE ${DASHED}`), worker(null, PLAIN)]), locations: whole([place('l1', '1 Test St', { name: `MAIN OFFICE ${DASHED}` })]) },
      { name: `EXAMPLE CLINIC ${DASHED}`, alias: [PLAIN, `THE CLINIC ${PLAIN}`], partOf: { reference: 'Organization/uuid-1', display: `PARENT ${DASHED}` } },
    )));
    for (const kept of ['SAM ROE', 'MAIN OFFICE', 'EXAMPLE CLINIC', 'THE CLINIC', 'PARENT']) expect(json).toContain(kept);
  });

  it('goes from archived names, so it is in no history line either', async () => {
    const at = (release_date: string, family: string, org_name: string) => digestRow({
      release_date, names: [{ use: 'official', family, given: ['JANE', PLAIN], period_end: null }], role_orgs: [archived(ORG, org_name)],
      medicare_groups: [{ org_pac_id: '1', org_name: `GROUP ${DASHED}`, city: null, state: null, zip: null, specialty: null }],
    });
    const json = clean(await buildProfile(cmsPerson(), digest(at('2026-11-03', `OLDNAME ${DASHED}`, `CLINIC ${DASHED}`), at('2026-12-10', 'EXAMPLE', 'CLINIC'))));
    expect(json).toContain('OLDNAME');
    expect(json).toContain('GROUP');
  });

  it('an identifier that contains one is dropped; an NPI, a license number and plain digits stay', async () => {
    const id = (system: string, value: string) => ({ system, value });
    const json = clean(await buildProfile(cmsPerson({}, {
      identifier: [npiId('1234567893'), id('https://x.example/state', `LIC ${DASHED}`), id('https://x.example/other', '900654321')],
      qualification: [{ identifier: [{ value: 'MD-123456' }] }, { identifier: [{ value: `PA#${DASHED}/1` }] }],
    })));
    for (const kept of ['1234567893', '900654321', 'MD-123456']) expect(json).toContain(kept);
  });

  it('digits that are part of a longer number, and a ZIP code, stay', async () => {
    const p = await buildProfile(cmsPerson({ locations: [place('l1', '1 Test St', { address: { text: '1 TEST ST TESTVILLE PA 190001111', line: ['1 TEST ST'] } })] }, { name: [human({ suffix: ['1234567893'] })] }));
    const json = JSON.stringify(p);
    expect(json).toContain('"suffix":["1234567893"]');
    expect(json).toContain('190001111');
  });
});

describe('a removed person named in an address line', () => {
  const NAMED = 'C/O SAM ROE';
  const STREET = '12 SAM ROE ST';
  const sources = (over: Res = {}) => ({
    ...digest(digestRow({ addresses: [
      { use: 'work', type: 'postal', line: [NAMED, STREET], city: 'SAM ROE', state: 'PA', postal_code: '19000' },
      { use: 'work', type: 'postal', line: ['SAM ROE MD'], city: 'TESTVILLE', state: 'PA', postal_code: '19000' },
    ], ...over })),
  });
  const addr = (line: string) => ({ line, city: 'SAM ROE', state: 'PA', postal_code: '19000', phone: null, fax: null });
  const registry = {
    practice_location: addr(`${NAMED}, ${STREET}`), mailing_address: addr('ROE, SAM, PO BOX 9'), other_practice_locations: [addr(`SAM ROE MD, ${STREET}`), addr(`${STREET}, STE 4`)],
  };
  const own = { address: [{ line: [NAMED, STREET], city: 'SAM ROE', state: 'PA', postalCode: '19000' }] };
  const lines = (p: ProviderProfile) => ({
    cms: p.cms.checked && p.cms.found ? (p.cms.resource.address as { line: string[] }[]).map((a) => a.line) : null,
    file: p.digest.checked ? p.digest.rows[0].addresses!.map((a) => a.line) : null,
    nppes: p.nppes.checked && p.nppes.found ? [p.nppes.practice_location!.line, p.nppes.mailing_address!.line, ...p.nppes.other_practice_locations!.map((a) => a.line)] : null,
  });
  const CLEAN = { cms: [[STREET]], file: [[STREET], []], nppes: [STREET, 'PO BOX 9', STREET, `${STREET}, STE 4`] };
  const check3 = (p: ProviderProfile) => {
    expect(lines(p)).toEqual(CLEAN);
    const json = JSON.stringify(p);
    expect(json).not.toMatch(/C\/O|SAM ROE MD|ROE, SAM/);
    // Never the city, and never a street named after somebody.
    expect(json).toContain('"city":"SAM ROE"');
    for (const v of BOTH) expect(show(p, v).textContent).not.toMatch(/c\/o sam roe/i);
  };

  it('goes from the CMS record, the archived file and NPPES on another person', async () => {
    const roe = { resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] };
    check3(await buildProfile(cmsPerson({ roles: [role(REMOVED)], organizations: [roe] }, own), { ...removal(REMOVED), ...sources(), fetchNppes: async () => nppes(registry) }));
  });

  it('goes from all three on an organization', async () => {
    check3(await buildProfile(cmsOrg({ staff: whole([worker(REMOVED, 'SAM ROE')]) }, own), { ...removal(REMOVED), ...sources({ kind: 'organization' }), fetchNppes: async () => nppesOrg(registry) }));
  });

  it('goes when the name is known from the archived file alone', async () => {
    const p = await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' }, { ...removal(REMOVED), ...sources({ role_orgs: [archived(REMOVED, 'ROE SAM')] }), fetchNppes: async () => nppes(registry) });
    expect(lines(p)).toEqual({ ...CLEAN, cms: null });
  });

  it('with nobody removed, every line stays as written', async () => {
    const p = await buildProfile(cmsPerson({}, own), { ...sources(), fetchNppes: async () => nppes(registry) });
    expect(lines(p).nppes![0]).toBe(`${NAMED}, ${STREET}`);
    expect(lines(p).file![0]).toEqual([NAMED, STREET]);
  });
});

const sectionText = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!.textContent!;

describe('no CMS record is not the same as an unread one', () => {
  const NO_RECORD = 'The CMS directory has no record of this provider, so it lists no practices.';
  const UNREAD = 'The CMS practice list could not be read';
  const missing = { checked: true as const, found: false as const, fetched_at: NOW };

  it.each(BOTH)('%s: CMS has no record and no archived file holds the NPI', async (variant) => {
    const t = sectionText(show(await buildProfile(missing), variant), 'affiliations-title');
    expect(t).toContain(NO_RECORD);
    expect(t).not.toContain(UNREAD);
  });

  it('a CMS read that failed is still "could not be read"', async () => {
    const t = sectionText(show(await buildProfile({ checked: false, fetched_at: NOW, reason: 'timeout' })), 'affiliations-title');
    expect(t).toContain(UNREAD);
    expect(t).not.toContain('has no record');
  });

  it('with the archive unread, nothing is said about what it holds', async () => {
    const t = sectionText(show(await buildProfile(missing, { lookupDigest: async () => ({ checked: false }) })), 'affiliations-title');
    expect(t).not.toContain(NO_RECORD);
  });

  it('with an archived file, its practices are shown and the sentence is not', async () => {
    const t = sectionText(show(await buildProfile(missing, digest(digestRow({ role_orgs: [archived(ORG, 'EXAMPLE CLINIC')] })))), 'affiliations-title');
    expect(t).toContain('Example Clinic');
    expect(t).not.toContain(NO_RECORD);
  });
});

describe('the fix list counts the rows that could not be checked', () => {
  const fix = async (sam: boolean, over: Parameters<typeof buildProfile>[1] = {}, cms = agreeing()) =>
    sectionText(show(await buildProfile(cms, { fetchNppes: async () => agreeingNppes(), ...digest(digestRow({})), lookupExclusions: async () => lists([], sam ? { sam: OLD_SAM } : {}), ...fhirAt('https://fhir.example.com/r4'), ...over })), 'fix-list-title');
  const agreeing = () => cmsPerson(
    { roles: [role(ORG, { location: refs('Location', 'l1') })], locations: [place('l1', '1 TEST ST')] },
    { qualification: [{ code: { coding: [{ system: 'http://nucc.org/provider-taxonomy', code: '207R00000X' }] } }] },
  );
  const agreeingNppes = () => nppes({
    practice_location: { line: '1 TEST ST', city: 'TESTVILLE', state: 'PA', postal_code: '19000', phone: null, fax: null },
    primary_taxonomy: { code: '207R00000X', desc: 'Internal Medicine' } as never,
  });

  it('one row: reads well when only SAM is old', async () => {
    expect(await fix(true)).toContain('No row that was checked needs a fix. 1 row could not be fully checked: Exclusions.');
  });

  it('none: the plain sentence', async () => {
    const t = await fix(false);
    expect(t).toContain('No row in the record check needs a fix.');
    expect(t).not.toContain('could not be fully checked');
  });

  it('several, and beside rows that do need a fix', async () => {
    const t = await fix(true, { fetchNppes: async () => ({ checked: false, fetched_at: NOW, page_url: '' }) });
    expect(t).toMatch(/No row that was checked needs a fix\. \d rows could not be fully checked: .*, Exclusions/);
    const other = await fix(true, { fetchNppes: async () => nppes({ ...agreeingNppes(), name: { first: 'SAM', middle: null, last: 'ROE', type: null } } as never) });
    expect(other).toContain('does not match any name in NPPES');
    expect(other).toContain('1 row could not be fully checked: Exclusions.');
  });
});

describe('practice location: the rule compares ZIP codes, so the words do too', () => {
  const at = (line: string) => nppes({ practice_location: { line, city: 'TESTVILLE', state: 'PA', postal_code: '19000', phone: null, fax: null } });
  const cms = () => cmsPerson({ roles: [role(ORG)], locations: [place('l1', '1 TEST ST')] });

  it.each(BOTH)('%s: another street in the same ZIP code is not called the same place', async (variant) => {
    const r = rowOf(show(await buildProfile(cms(), { fetchNppes: async () => at('99 OTHER AVE') }), variant), 'Practice location').textContent!;
    expect(r).toContain('The CMS directory lists an address in the same ZIP code as the NPPES practice location.');
    expect(r).not.toContain('also listed by the CMS directory');
  });

  it('with the Medicare file, says what was compared for it too', async () => {
    const group = { org_pac_id: '1', org_name: 'G', city: 'TESTVILLE', state: 'PA', zip: '19000', specialty: null };
    const r = rowOf(show(await buildProfile(cms(), { fetchNppes: async () => at('99 OTHER AVE'), ...digest(digestRow({ medicare_groups: [group] as never })) })), 'Practice location').textContent!;
    expect(r).toContain('The CMS directory lists an address in the same ZIP code as the NPPES practice location. An address in the Medicare clinician file shares a ZIP code with NPPES or the CMS directory.');
  });
});

describe('the Medicare clinician file is named by the release it was joined to', () => {
  it.each(BOTH)('%s: never as if that were its own date', async (variant) => {
    const c = show(await buildProfile(cmsPerson(), digest(digestRow({}))), variant);
    const r = rowOf(c, 'Medicare').textContent!;
    expect(r).toContain('CMS Doctors and Clinicians file, joined to CMS release 2026-12-10');
    expect(r).not.toContain('CMS Doctors and Clinicians file, as of');
    expect(sourceOf(c, 'CMS Doctors and Clinicians file')).toContain('Joined to CMS release 2026-12-10');
  });

  it('with no row for the NPI there is no release to name', async () => {
    const r = rowOf(show(await buildProfile(cmsPerson())), 'Medicare').textContent!;
    expect(r).toContain('CMS Doctors and Clinicians file, date not available');
  });
});

describe('nothing empty is left where text was taken out', () => {
  const left = async (over: Res, p: Parameters<typeof buildProfile>[1] = {}) => {
    const out = await buildProfile(cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1') })], locations: [place('l1', '1 TEST ST', over)] }), p);
    return out.cms.checked && out.cms.found && out.cms.kind === 'individual' ? out.cms.locations[0] : {};
  };

  it('after a removal: no empty alias and no empty managingOrganization', async () => {
    const roe = { resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] };
    const over = { alias: ['SAM ROE MD'], managingOrganization: { display: 'SAM ROE MD' } };
    const out = await buildProfile(
      cmsPerson({ roles: [role(ORG, { location: refs('Location', 'l1') }), role(REMOVED)], organizations: [roe], locations: [place('l1', '1 TEST ST', over)] }),
      removal(REMOVED),
    );
    if (!(out.cms.checked && out.cms.found && out.cms.kind === 'individual')) throw new Error('fixture');
    expect(Object.keys(out.cms.locations[0])).not.toContain('alias');
    expect(Object.keys(out.cms.locations[0])).not.toContain('managingOrganization');
  });

  it('after a social security number is dropped from a name', async () => {
    const keys = Object.keys(await left({ alias: ['900-12-3456'], managingOrganization: { display: '900-12-3456' } }));
    expect(keys).not.toContain('alias');
    expect(keys).not.toContain('managingOrganization');
  });
});

describe('the phone in the header when locations were not read', () => {
  const header = (p: ProviderProfile) => show(p).querySelector('header')!.textContent!;
  it.each(['unread', 'part'] as const)('a person, locations %s', async (locations_read) => {
    const t = header(await buildProfile(cmsPerson({ roles: [role(ORG)], locations_read, partial: true })));
    expect(t).toMatch(/Phone[^|]*Could not be read just now/);
    expect(t).not.toMatch(/Phone[a-z ]*Not listed/i);
  });
  it('an organization', async () => {
    const t = header(await buildProfile(cmsOrg({ locations: { checked: false, complete: false, total: null, items: [] } as never, partial: true })));
    expect(t).toMatch(/Phone[^|]*Could not be read just now/);
    expect(t).not.toMatch(/Phone[a-z ]*Not listed/i);
  });
  it('is "Not listed" when everything was read and no source gives one', async () => {
    expect(header(await buildProfile(cmsPerson()))).toMatch(/Phone[a-z ]*Not listed/i);
  });
});
