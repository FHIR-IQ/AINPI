import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import {
  NOW, ORG, ORG_B, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, npiId, place, refs, removal, role, screenDown,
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
  it('are not counted as affiliations, and the page does not mention them', async () => {
    const networkOnly = archived(null, null);
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG, 'EXAMPLE CLINIC'), networkOnly, networkOnly, networkOnly] })));
    const v = buildProfileView(p);
    expect(v.affiliations.unnamed_roles).toBe(0);
    expect(v.affiliations.unread_orgs).toBe(0);
    expect(v.affiliations.items.map((i) => i.name)).toEqual(['Example Clinic']);
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).not.toMatch(/names? no\s+organization/);
  });

  it('still reports a role whose organization has an NPI and no name', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG_B, null), archived(null, null)] })));
    const v = buildProfileView(p);
    expect(v.affiliations.unread_orgs).toBe(1);
    expect(v.affiliations.unnamed_roles).toBe(0);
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
