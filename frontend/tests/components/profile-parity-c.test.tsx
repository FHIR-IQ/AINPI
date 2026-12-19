import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import {
  NOW, ORG, ORG_B, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, npiId, place, refs, removal, role, screenDown,
} from '../profile-fixtures';

// The 2026-12-19 parity work: network-only roles, endpoints per affiliation, role dates,
// previously listed affiliations and Medicare codes.

const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const sectionText = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!.textContent!;
const CMS_DOWN = { checked: false as const, fetched_at: NOW, reason: 'timeout' as const };

describe('an archived profile: roles that name no organization', () => {
  it('on a row built before 2026-12-19, an entry with neither name nor NPI counts as a role that names no organization, never a practice', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG, 'EXAMPLE CLINIC'), archived(null, null), archived(null, null)] })));
    const v = buildProfileView(p);
    expect([v.affiliations.unnamed_roles, v.affiliations.unread_orgs, v.affiliations.no_org_roles]).toEqual([0, 0, 2]);
    expect(v.affiliations.complete).toBe(false);
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).toContain('2 roles in the 2026-12-10 release name no organization that release resolves.');
    expect(text).not.toMatch(/practices? in the/);
    expect(text).not.toContain('No practice or group');
  });

  it('on a row built before 2026-12-19 with only such entries, never says no practice is named', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(null, null)] })));
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).toContain('1 role in the 2026-12-10 release names no organization that release resolves.');
    expect(text).not.toContain('No practice or group');
  });

  it('on a rebuilt row, counts distinct unnamed organizations once each, as practices', async () => {
    const rebuilt = (o: ReturnType<typeof archived>, n?: number) => ({ ...o, period_start: null, parent_npi: null, parent_name: null, ...(n ? { unnamed_org: n } : {}) });
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [rebuilt(archived(null, null), 1), rebuilt(archived(null, null), 1)] })));
    const v = buildProfileView(p);
    const text = sectionText(show(p), 'affiliations-title');
    expect([v.affiliations.unread_orgs, v.affiliations.no_org_roles]).toEqual([1, 0]);
    expect(v.affiliations.complete).toBe(false);
    expect(text).toContain('1 practice in the 2026-12-10 release has no name there');
    expect(text).not.toContain('No practice or group');
    expect(text).not.toMatch(/names? no organization/);
  });

  it('detects a rebuilt row by its parent_npi key, not by period_start', async () => {
    const noStart = { ...archived(null, null), parent_npi: null, parent_name: null, unnamed_org: 1 };
    const v = buildProfileView(await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [noStart] }))));
    expect([v.affiliations.unread_orgs, v.affiliations.no_org_roles]).toEqual([1, 0]);
  });

  it('still reports a role whose organization has an NPI and no name', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG_B, null)] })));
    const v = buildProfileView(p);
    expect(v.affiliations.unread_orgs).toBe(1);
    expect(v.affiliations.unnamed_roles).toBe(0);
  });
});

describe('a live profile: roles that name no organization', () => {
  it('are not counted; a role that gives only an organization NPI is', async () => {
    const roles = [role(null), role(null), role(null, { organization: { display: '' } }), role(null, { organization: { identifier: npiId(ORG_B) } })];
    const p = await buildProfile(cmsPerson({ roles }));
    const v = buildProfileView(p);
    expect(v.affiliations.unnamed_roles).toBe(1);
    expect(v.affiliations.unread_orgs).toBe(0);
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).toContain("1 role in the CMS record gives an organization's NPI and no name");
  });

  it('a record whose only roles name nothing has no count line', async () => {
    const p = await buildProfile(cmsPerson({ roles: [role(null), role(null)] }));
    expect(buildProfileView(p).affiliations.unnamed_roles).toBe(0);
    expect(sectionText(show(p), 'affiliations-title')).not.toContain('and no name');
  });

  it('an identifier that is not a valid NPI is not counted', async () => {
    const p = await buildProfile(cmsPerson({ roles: [role(null, { organization: { identifier: npiId('1234567890') } })] }));
    expect(buildProfileView(p).affiliations.unnamed_roles).toBe(0);
  });
});

// ---- B: endpoints per affiliation, role dates on locations, every number of an organization ----

const endpoint = (url: string, over: Record<string, unknown> = {}) =>
  ({ base_url: url, vendor: null, source: 'ndh', sources: ['ndh'], ndh: null, vendor_file: null, ...over });
const indexWith = (byNpi: Record<string, ReturnType<typeof endpoint>[]>) => ({
  lookupOrg: ((_i: unknown, npi: string) => ({
    npi, found: !!byNpi[npi], names: [{ name: `INDEX NAME ${npi}`, source: 'ndh' }], state: null, states: [], release_date: '2026-10-07', notes: '',
    endpoints: byNpi[npi] ?? [],
  })) as never,
});

describe('a person: FHIR endpoints of each affiliated organization', () => {
  const live = () => cmsPerson({ roles: [role(ORG), role(ORG_B)], organizations: [{ resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC', identifier: [npiId(ORG)] }] });
  const seven = Array.from({ length: 7 }, (_, i) => endpoint(`https://fhir${i}.example.org/r4`));
  const listed = endpoint('https://vendor.example.org/r4', { source: 'vendor_file', vendor_file: { npis_on_url: 40 } });

  it('keeps the count and the first five per organization, direct links first', async () => {
    const p = await buildProfile(live(), indexWith({ [ORG]: [listed, ...seven], [ORG_B]: [] }));
    const list = p.affiliation_endpoints;
    expect(list && list.checked && list.complete).toBe(true);
    if (!list || !list.checked) throw new Error('unchecked');
    const [a, b] = list.items;
    expect(a).toMatchObject({ org_npi: ORG, name: 'EXAMPLE CLINIC', total: 8 });
    expect(a.items).toHaveLength(5);
    expect(a.items.every((e) => e.tier === 'deterministic')).toBe(true);
    expect(b).toMatchObject({ org_npi: ORG_B, name: `INDEX NAME ${ORG_B}`, total: 0, items: [] });
    // The flat list keeps every URL, as before.
    expect(p.endpoints).toHaveLength(8);
    const text = sectionText(show(p), 'endpoints-title');
    expect(text).toContain('FHIR endpoints of each affiliated organization');
    expect(text).toContain('8 in the index, the first 5 shown.');
    expect(text).toContain('None in the index.');
  });

  it('labels a vendor list of more than 10 NPIs as inferred', async () => {
    const p = await buildProfile(live(), indexWith({ [ORG]: [listed] }));
    const list = p.affiliation_endpoints;
    if (!list || !list.checked) throw new Error('unchecked');
    expect(list.items[0].items).toEqual([{ url: 'https://vendor.example.org/r4', source: 'vendor_file', tier: 'inferred' }]);
  });

  it('is not checked when the index cannot be read, never an empty list', async () => {
    const p = await buildProfile(live(), { loadOrgIndex: async () => { throw new Error('down'); } });
    expect(p.affiliation_endpoints).toEqual({ checked: false });
    expect(sectionText(show(p), 'endpoints-title')).toContain('Could not be checked just now.');
  });

  it('leaves out an organization removed on request, and is not checked when the removal list is down', async () => {
    const p = await buildProfile(live(), { ...indexWith({ [ORG]: seven, [ORG_B]: seven }), ...removal(ORG_B) });
    const list = p.affiliation_endpoints;
    if (!list || !list.checked) throw new Error('unchecked');
    expect(list.items.map((o) => o.org_npi)).toEqual([ORG]);
    const down = await buildProfile(live(), { ...indexWith({ [ORG]: seven }), ...screenDown });
    expect(down.affiliation_endpoints).toEqual({ checked: false });
  });

  it('prefers the record\'s name; an index name is a labelled fallback', async () => {
    const p = await buildProfile(live(), indexWith({ [ORG]: seven, [ORG_B]: seven }));
    const list = p.affiliation_endpoints;
    if (!list || !list.checked) throw new Error('unchecked');
    expect(list.items.map((o) => [o.name, o.name_from])).toEqual([['EXAMPLE CLINIC', 'record'], [`INDEX NAME ${ORG_B}`, 'endpoint_index']]);
    const text = sectionText(show(p), 'endpoints-title');
    expect(text).toContain('(name from the endpoint index; the CMS record names none, and a vendor list can name a sibling department)');
  });

  it('never prints an index name that is a removed person\'s name', async () => {
    // A role points to the removed NPI, which the record names; the index files another organization under that name.
    const person = cmsPerson({
      roles: [role(REMOVED), role(ORG_B)],
      organizations: [{ resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] }],
    });
    const index = {
      lookupOrg: ((_i: unknown, npi: string) => ({
        npi, found: true, names: [{ name: npi === ORG_B ? 'Roe, Sam' : 'OTHER', source: 'vendor_file' }], state: null, states: [],
        release_date: '2026-10-07', notes: '', endpoints: seven,
      })) as never,
    };
    const p = await buildProfile(person, { ...index, ...removal(REMOVED) });
    const list = p.affiliation_endpoints;
    if (!list || !list.checked) throw new Error('unchecked');
    expect(list.items.map((o) => [o.org_npi, o.name])).toEqual([[ORG_B, null]]);
    const page = show(p).textContent!;
    expect(page).not.toMatch(/roe/i);
  });

  it('an archived entry with no NPI makes the list incomplete, so no endpoint reads as not checked, never none', async () => {
    const p = await buildProfile(CMS_DOWN, { ...digest(digestRow({ role_orgs: [archived(ORG, 'EXAMPLE CLINIC'), archived(null, null)] })), ...indexWith({ [ORG]: [] }) });
    const list = p.affiliation_endpoints;
    if (!list || !list.checked) throw new Error('unchecked');
    expect(list.complete).toBe(false);
    expect(p.endpoints).toEqual([]);
    const reach = p.record_check.rows.find((r) => r.fact === 'reachable');
    expect(reach?.verdict).toBe('not_checked');
  });

  it('is null for an organization, whose own endpoints are the list', async () => {
    const p = await buildProfile(cmsOrg(), indexWith({ [ORG]: seven }));
    expect(p.affiliation_endpoints).toBeNull();
  });
});

describe('a person: locations carry the start date of the role that lists them', () => {
  it('prints each active role start beside its location, and none when the role has none', async () => {
    const roles = [
      role(ORG, { period: { start: '2012-05-01' }, location: refs('Location', 'L1', 'L2') }),
      role(ORG_B, { period: { start: '2019-03-01T00:00:00Z' }, location: refs('Location', 'L2') }),
      role(ORG_B, { active: false, period: { start: '2001-01-01' }, location: refs('Location', 'L2') }),
      role(ORG, { location: refs('Location', 'L3') }),
    ];
    const p = await buildProfile(cmsPerson({ roles, locations: [place('L1', '1 First St'), place('L2', '2 Second St'), place('L3', '3 Third St')] }));
    const v = buildProfileView(p);
    const by = Object.fromEntries(v.locations.map((l) => [l.address.split(',')[0], l.role_since]));
    expect(by).toEqual({ '1 First St': ['2012-05-01'], '2 Second St': ['2012-05-01', '2019-03-01'], '3 Third St': [] });
    const text = sectionText(show(p), 'locations-title');
    expect(text).toContain("Listed by a role since 2012-05-01, the role's start date in the CMS record");
    expect(text).toContain("Listed by roles since 2012-05-01 and 2019-03-01, the roles' start dates in the CMS record");
  });
});

describe('an organization: every number on the live record', () => {
  it('lists all of them once, and prints a long value whole with a label', async () => {
    const phones = Array.from({ length: 19 }, (_, i) => ({ system: 'phone', value: `412555${String(1000 + i)}` }));
    const telecom = [...phones, { system: 'phone', value: '4125551000' }, { system: 'phone', value: '4125552000123' }];
    const p = await buildProfile(cmsOrg({}, { telecom }));
    const row = buildProfileView(p).details.find((r) => r.label === 'Other phone numbers')!;
    // 19 distinct plus the long one, less the one shown in the heading.
    expect(row.items).toHaveLength(19);
    expect(row.items).toContain('4125552000123 (as written, more digits than a phone number, perhaps with an extension run on) (CMS directory)');
    const sheet = sectionText(show(p, 'sheet'), 'details-title');
    expect(sheet).toContain('4125552000123 (as written');
  });
});

// ---- C and E: previously listed affiliations; role start dates and parents from the digest ----

describe('a person: previously listed affiliations', () => {
  const CLINIC = { resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC', identifier: [npiId(ORG)] };
  const live = (over = {}) => cmsPerson({ roles: [role(ORG)], organizations: [CLINIC], ...over });
  const rows = (...r: [string, ReturnType<typeof archived>[]][]) => digest(...r.map(([release_date, role_orgs]) => digestRow({ release_date, role_orgs })));
  const OLD = '2000000036';

  it('lists organizations of earlier releases that the current record does not name, with the release span', async () => {
    const p = await buildProfile(live(), rows(
      ['2026-05-08', [archived(ORG, 'EXAMPLE CLINIC'), archived(OLD, 'OLD PRACTICE'), archived(null, 'NAME ONLY GROUP'), archived(null, null)]],
      ['2026-08-20', [archived(OLD, 'OLD PRACTICE LLC'), archived(null, null)]],
      ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC'), archived(null, null)]],
    ));
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items).toEqual([
      { name: 'Old Practice LLC', npi: OLD, first_release: '2026-05-08', last_release: '2026-08-20', since: null, parent: null },
      { name: 'Name Only Group', npi: null, first_release: '2026-05-08', last_release: '2026-05-08', since: null, parent: null },
    ]);
    expect(prev.releases).toEqual(['2026-05-08', '2026-08-20', '2026-12-10']);
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).toContain("Listed in CMS's files from 2026-05-08 to 2026-08-20");
    expect(text).toContain("Listed in CMS's file of 2026-05-08");
    expect(text).toContain("This is not CMS's list of former affiliations");
    expect(text).not.toMatch(/former affiliations of/i);
  });

  it('leaves out organizations removed on request, by NPI and by name', async () => {
    const p = await buildProfile(live(), { ...removal(REMOVED), ...rows(
      ['2026-05-08', [archived(REMOVED, 'ROE SAM'), archived(null, 'Sam Roe MD'), archived(OLD, 'OLD PRACTICE')]],
      ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC')]],
    ) });
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items.map((o) => o.npi)).toEqual([OLD]);
    expect(sectionText(show(p, 'sheet'), 'affiliations-title')).not.toMatch(/roe/i);
  });

  it('is not checked when the archive, the removal list or the current roles were not read in full', async () => {
    const hist = rows(['2026-05-08', [archived(OLD, 'OLD PRACTICE')]]);
    for (const p of [
      await buildProfile(live(), { lookupDigest: async () => ({ checked: false }) }),
      await buildProfile(live(), { ...hist, ...screenDown }),
      await buildProfile(live({ roles_read: 'part' }), hist),
    ]) {
      expect(buildProfileView(p).previous_affiliations).toEqual({ checked: false });
    }
    expect(sectionText(show(await buildProfile(live({ roles_read: 'part' }), hist)), 'affiliations-title')).toContain('Could not be checked just now');
  });

  it('the page shows 20 and says how many more; the verify sheet shows all', async () => {
    const many = Array.from({ length: 23 }, (_, i) => archived(null, `PRACTICE ${String(i).padStart(2, '0')}`));
    const p = await buildProfile(live(), rows(['2026-05-08', many], ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC')]]));
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items).toHaveLength(23);
    expect(prev.total).toBe(23);
    const page = sectionText(show(p), 'affiliations-title');
    expect(page).toContain('and 3 more');
    expect(page).not.toContain('Practice 22');
    const sheet = sectionText(show(p, 'sheet'), 'affiliations-title');
    expect(sheet).toContain('Practice 22');
    expect(sheet).not.toContain('and 3 more');
  });

  it('a row whose role list cannot be read leaves the list not checked, never "none"', async () => {
    const p = await buildProfile(live(), rows(['2026-05-08', null as never], ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC')]]));
    expect(buildProfileView(p).previous_affiliations).toEqual({ checked: false });
  });

  it('an organization the current record gives by NPI alone is not previously listed', async () => {
    const person = cmsPerson({
      roles: [role(ORG), role(null, { organization: { identifier: npiId(ORG_B) } })],
      organizations: [{ resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC', identifier: [npiId(ORG)] }],
    });
    const p = await buildProfile(person, rows(['2026-05-08', [archived(ORG_B, 'OTHER PRACTICE')]], ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC')]]));
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items).toEqual([]);
  });

  it('an archived profile: an organization the newest release gives by NPI alone is not previously listed', async () => {
    const p = await buildProfile(CMS_DOWN, rows(['2026-05-08', [archived(ORG_B, 'OTHER PRACTICE')]], ['2026-12-10', [archived(ORG_B, null)]]));
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items).toEqual([]);
    // One it cannot match to anything makes the current list unknown.
    const q = await buildProfile(CMS_DOWN, rows(['2026-05-08', [archived(ORG_B, 'OTHER PRACTICE')]], ['2026-12-10', [archived(null, null)]]));
    expect(buildProfileView(q).previous_affiliations).toEqual({ checked: false });
  });

  it('for an archived profile, the newest release is the current list, not a previous one', async () => {
    const p = await buildProfile(CMS_DOWN, rows(
      ['2026-08-20', [archived(OLD, 'OLD PRACTICE'), archived(ORG, 'EXAMPLE CLINIC')]],
      ['2026-12-10', [archived(ORG, 'EXAMPLE CLINIC')]],
    ));
    const prev = buildProfileView(p).previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    expect(prev.items.map((o) => o.npi)).toEqual([OLD]);
    expect(prev.releases).toEqual(['2026-08-20']);
  });

  it('is null for an organization', async () => {
    expect(buildProfileView(await buildProfile(cmsOrg())).previous_affiliations).toBeNull();
  });
});

describe('the digest fields of the 2026-12-10 rebuild: role start date and parent', () => {
  const OLD = '2000000036';
  const PARENT = '2000000044';
  const withFields = (org: string | null, name: string | null, over: Record<string, unknown>) => ({ ...archived(org, name), ...over });

  it('shows the start date and parent when the newest listing carries them, and nothing when it does not', async () => {
    const p = await buildProfile(cmsPerson({ roles: [role(ORG)], organizations: [{ resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC', identifier: [npiId(ORG)] }] }), digest(
      digestRow({ release_date: '2026-05-08', role_orgs: [archived(OLD, 'OLD PRACTICE'), archived(ORG_B, 'OTHER PRACTICE')] }),
      digestRow({ release_date: '2026-11-03', role_orgs: [withFields(OLD, 'OLD PRACTICE', { period_start: '2015-04-01', parent_npi: null, parent_name: 'OLD HOLDINGS' })] }),
      digestRow({ release_date: '2026-12-10', role_orgs: [withFields(ORG, 'EXAMPLE CLINIC', { period_start: '2012-05-01', parent_npi: PARENT, parent_name: 'EXAMPLE HEALTH SYSTEM' })] }),
    ));
    const v = buildProfileView(p);
    expect(v.affiliations.items[0].parent).toBe(`part of Example Health System (NPI ${PARENT}), per CMS's file of 2026-12-10`);
    const prev = v.previous_affiliations;
    if (!prev || !prev.checked) throw new Error('unchecked');
    const byNpi = Object.fromEntries(prev.items.map((o) => [o.npi, o]));
    expect(byNpi[OLD]).toMatchObject({ since: '2015-04-01', parent: "part of Old Holdings, per CMS's file of 2026-11-03", last_release: '2026-11-03' });
    // A release without the keys says nothing about them.
    expect(byNpi[ORG_B]).toMatchObject({ since: null, parent: null });
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).toContain(`Part of Example Health System (NPI ${PARENT}), per CMS's file of 2026-12-10`);
    expect(text).toContain("Listed in CMS's files from 2026-05-08 to 2026-11-03; role start date 2015-04-01");
  });

  it('an archived profile prints the role start date and parent of its own release', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [withFields(ORG, 'EXAMPLE CLINIC', { period_start: '2012-05-01T00:00:00Z', parent_npi: PARENT, parent_name: 'EXAMPLE HEALTH SYSTEM' }), archived(ORG_B, 'OTHER PRACTICE')] })));
    const [a, b] = buildProfileView(p).affiliations.items;
    expect(a).toMatchObject({ detail: 'since 2012-05-01', parent: `part of Example Health System (NPI ${PARENT}), per CMS's file of 2026-12-10` });
    expect(b).toMatchObject({ detail: null, parent: null });
  });

  it('a parent removed on request goes, by NPI or by name, and the role stays', async () => {
    // The name is known from an older release that files the removed NPI under it.
    const rowWith = (parent_npi: string | null, parent_name: string) => digest(
      digestRow({ release_date: '2026-05-08', role_orgs: [archived(REMOVED, 'ROE SAM')] }),
      digestRow({ role_orgs: [withFields(ORG, 'EXAMPLE CLINIC', { parent_npi, parent_name })] }),
    );
    for (const d of [rowWith(REMOVED, 'SOME HOLDINGS'), rowWith(null, 'ROE SAM')]) {
      const p = await buildProfile(CMS_DOWN, { ...removal(REMOVED), ...d });
      const [a] = buildProfileView(p).affiliations.items;
      expect(a.name).toBe('Example Clinic');
      expect(a.parent).toBeNull();
      expect(JSON.stringify(p)).not.toMatch(/SOME HOLDINGS|ROE SAM/);
    }
  });
});
