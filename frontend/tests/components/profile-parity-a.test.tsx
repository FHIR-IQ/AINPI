import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { CmsRecord } from '@/lib/cms-fhir';
import {
  NPI, ORG, ORG_B, REMOVED, archived, buildProfile, cmsOrg, cmsPerson, digest, digestRow, direct, fhirAt, npiId, nppes, nppesOrg, place, refs, removal, role, screenDown,
} from '../profile-fixtures';

// Wrong outputs found by the field-by-field comparison with CMS's own page.

/** One page in the document at a time: an id lookup over two of them finds nothing. */
const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const sectionOf = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!.textContent!;
const headerOf = (c: HTMLElement) => [...c.querySelectorAll('header dl > *')].map((x) => x.textContent).join('|');
const reach = (p: ProviderProfile) => p.record_check.rows.find((r) => r.fact === 'reachable')!;
const NO_ENDPOINT = /No (electronic )?endpoint was found/;
const CLINIC = { resourceType: 'Organization', id: ORG, name: 'SHOWN CLINIC', identifier: [npiId(ORG)] };

describe('Direct secure messaging addresses', () => {
  const ADDRESS = 'jane.example@direct.example';
  const withDirect = (over = {}) =>
    cmsPerson({ roles: [role(ORG, { endpoint: refs('Endpoint', 'e1') })], organizations: [CLINIC], endpoints: [direct('e1', ADDRESS)], ...over });

  it('are shown apart from FHIR addresses, with the organization they belong to', async () => {
    const p = await buildProfile(withDirect());
    expect(p.direct_addresses).toEqual([{ address: ADDRESS, organization: 'SHOWN CLINIC', organization_npi: ORG, active: true }]);
    expect(reach(p)).toMatchObject({ verdict: 'ok', summary: 'CMS lists a Direct secure messaging address. No FHIR endpoint was found in the sources checked.' });
    const text = sectionOf(show(p), 'endpoints-title');
    expect(text).toContain('Direct address (secure messaging)');
    expect(text).toContain(ADDRESS);
    expect(text).toContain('Shown Clinic');
  });

  it('never stand beside "no endpoint was found", whatever else was or was not read', async () => {
    for (const over of [{}, { loadOrgIndex: async () => { throw new Error('x'); } }]) {
      for (const cms of [withDirect(), withDirect({ roles_read: 'part', partial: true })]) {
        const c = show(await buildProfile(cms, over));
        expect(c.textContent).toContain(ADDRESS);
        expect(c.textContent).not.toMatch(NO_ENDPOINT);
      }
    }
  });

  it('leave a found FHIR endpoint as it was, and both are listed', async () => {
    const p = await buildProfile(withDirect(), fhirAt('https://fhir.example/r4'));
    expect(reach(p).summary).toBe('An electronic endpoint is published for this provider through a direct link.');
    const text = sectionOf(show(p), 'endpoints-title');
    expect(text).toContain('https://fhir.example/r4');
    expect(text).toContain(ADDRESS);
  });

  it('a FHIR address CMS lists on the role itself counts as a FHIR endpoint', async () => {
    const p = await buildProfile(withDirect({ endpoints: [{ resourceType: 'Endpoint', id: 'e1', status: 'active', connectionType: { code: 'hl7-fhir-rest' }, address: 'https://role.example/r4' }] }));
    expect(p.endpoints).toEqual([{ url: 'https://role.example/r4', source: 'ndh', tier: 'deterministic' }]);
    expect(p.direct_addresses).toEqual([]);
    expect(reach(p).verdict).toBe('ok');
  });

  it('an address on an inactive role is listed as inactive and does not make the provider reachable', async () => {
    const p = await buildProfile(withDirect({ roles: [role(ORG, { active: false, endpoint: refs('Endpoint', 'e1') })] }));
    expect(p.direct_addresses[0].active).toBe(false);
    expect(reach(p).verdict).toBe('none_found');
    const c = show(p);
    expect(sectionOf(c, 'endpoints-title')).toContain('marked inactive');
    expect(c.textContent).not.toMatch(NO_ENDPOINT);
  });

  it('a referenced address that could not be read leaves the row unchecked', async () => {
    const p = await buildProfile(withDirect({ endpoints: [], partial: true }));
    expect(reach(p).verdict).toBe('not_checked');
    expect(show(p).textContent).not.toMatch(NO_ENDPOINT);
  });

  it('an organization whose record names addresses that were not read is not told there are none', async () => {
    const p = await buildProfile(cmsOrg({}, { endpoint: refs('Endpoint', 'e1', 'e2') }));
    expect(reach(p).verdict).toBe('not_checked');
    expect(show(p).textContent).not.toMatch(NO_ENDPOINT);
  });

  it('one under a withheld organization is withheld, by its role and by its owner, and leaves no trace', async () => {
    const hiddenOrg = { resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] };
    const base = withDirect({ locations: [] });
    const clean = await buildProfile(base, removal(REMOVED));
    const viaRole = await buildProfile(
      { ...base, roles: [role(REMOVED, { endpoint: refs('Endpoint', 'e2') }), ...base.roles], organizations: [hiddenOrg, CLINIC], endpoints: [direct('e2', 'sam.roe@direct.example'), ...base.endpoints] },
      removal(REMOVED),
    );
    expect(JSON.stringify(viaRole)).toBe(JSON.stringify(clean));
    const owned = await buildProfile(
      { ...base, roles: [role(ORG, { endpoint: refs('Endpoint', 'e1', 'e2') })], endpoints: [...base.endpoints, direct('e2', 'sam.roe@direct.example', { managingOrganization: { reference: `Organization/${REMOVED}` } })] },
      removal(REMOVED),
    );
    expect(JSON.stringify(owned)).not.toContain('sam.roe');
    expect(JSON.stringify(owned)).not.toContain(REMOVED);
  });

  it('none is shown when the organizations could not be screened', async () => {
    const p = await buildProfile(withDirect({ locations: [place('l1', '1 Test St', { name: 'ROE SAM OFFICE', managingOrganization: refs('Organization', ORG)[0] })] }), screenDown);
    expect(p.direct_addresses).toEqual([]);
    expect(JSON.stringify(p)).not.toMatch(/direct\.example|ROE SAM/);
    expect(reach(p).verdict).toBe('not_checked');
  });
});

describe('organizations in the newest file that the live record leaves out', () => {
  const live = () => cmsPerson({ roles: [role(ORG)], organizations: [CLINIC] });
  const LABEL = 'In the 2026-12-10 CMS file, not in today\'s live record';
  const orgs = (...role_orgs: ReturnType<typeof archived>[]) => digest(digestRow({ release_date: '2026-11-03', role_orgs: [archived('2000000036', 'OLDER CLINIC')] }), digestRow({ role_orgs }));
  // The current list only: the first list in the section. Earlier releases have their own list below it.
  const items = (c: HTMLElement) => [...c.querySelector('#affiliations-title')!.closest('section')!.querySelector('ul')!.querySelectorAll(':scope > li')].map((l) => l.textContent!);

  it('are added below the live ones, labelled, and once each', async () => {
    const c = show(await buildProfile(live(), orgs(archived(ORG, 'SHOWN CLINIC LLC'), archived(null, 'Shown Clinic'), archived(ORG_B, 'FILE CLINIC'), archived(ORG_B, 'FILE CLINIC'), archived('2000000028', 'GONE CLINIC', false))));
    const li = items(c);
    expect(li).toHaveLength(3);
    expect(li[0]).toContain('Shown Clinic');
    expect(li[0]).not.toContain('not in today');
    expect(li[1]).toContain('File Clinic');
    expect(li[1]).toContain(LABEL);
    expect(li[1]).not.toContain('inactive');
    expect(li[2]).toContain(LABEL);
    expect(li[2]).toContain('marked inactive');
    expect(li.join()).not.toContain('Older Clinic');
    // It is listed apart, as an earlier release's.
    expect(c.querySelector('#affiliations-title')!.closest('section')!.textContent).toContain("Older Clinic NPI 2000000036Listed in CMS's file of 2026-11-03");
  });

  it('alone, the page does not say that no practice is named', async () => {
    const c = show(await buildProfile(cmsPerson(), orgs(archived(ORG_B, 'FILE CLINIC'))));
    expect(sectionOf(c, 'affiliations-title')).toContain('File Clinic');
    expect(sectionOf(c, 'affiliations-title')).not.toContain('No practice or group is named');
  });

  it('do not reach the header, the record check or the endpoint lookup', async () => {
    const asked: string[] = [];
    const lookupOrg = ((_i: unknown, npi: string) => { asked.push(npi); return { npi, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' }; }) as never;
    const p = await buildProfile(live(), { ...orgs(archived(ORG_B, 'FILE CLINIC')), lookupOrg });
    const q = await buildProfile(live());
    expect(asked).toEqual([ORG]);
    expect(p.record_check.rows.filter((r) => r.fact !== 'medicare' && r.fact !== 'practice_location')).toEqual(q.record_check.rows.filter((r) => r.fact !== 'medicare' && r.fact !== 'practice_location'));
    expect(JSON.stringify(p.record_check)).not.toContain('FILE CLINIC');
    expect(show(p).querySelector('header')!.textContent).not.toContain('File Clinic');
  });

  it('are not said to be missing from a live record that was not read whole', async () => {
    for (const cms of [{ ...live(), roles_read: 'part' as const, partial: true }, { ...live(), roles: [], roles_read: 'unread' as const, partial: true }]) {
      const text = sectionOf(show(await buildProfile(cms, orgs(archived(ORG_B, 'FILE CLINIC')))), 'affiliations-title');
      expect(text).toContain("In the 2026-12-10 CMS file; today's live record was not read in full");
      expect(text).not.toContain("not in today's live record");
    }
  });

  it('a withheld organization does not come back through them, by NPI or by name', async () => {
    const hiddenOrg = { resourceType: 'Organization', id: REMOVED, name: 'ROE SAM', identifier: [npiId(REMOVED)] };
    const cms = { ...live(), roles: [role(REMOVED), role(ORG)], organizations: [hiddenOrg, CLINIC] };
    const p = await buildProfile(cms, { ...removal(REMOVED), ...orgs(archived(REMOVED, 'ROE SAM'), archived(null, 'Sam Roe MD'), archived(ORG_B, 'FILE CLINIC')) });
    const clean = await buildProfile(live(), { ...removal(REMOVED), ...orgs(archived(ORG_B, 'FILE CLINIC')) });
    expect(JSON.stringify(p)).toBe(JSON.stringify(clean));
    expect(show(p).textContent).not.toMatch(/\broe\b/i);
    // The name is known from the file alone when the live record does not carry it.
    const q = await buildProfile(live(), { ...removal(REMOVED), ...orgs(archived(REMOVED, 'ROE SAM'), archived(null, 'ROE SAM')) });
    expect(JSON.stringify(q)).not.toMatch(/ROE/);
    const down = await buildProfile(live(), { ...screenDown, ...orgs(archived(ORG_B, 'FILE CLINIC')) });
    expect(show(down).textContent).not.toContain('File Clinic');
  });
});

describe('header', () => {
  const tax = (code: string, display: string) => ({ code: { coding: [{ code, display }] } });
  const primary = { code: '207R00000X', desc: 'Internal Medicine', state: 'PA' };

  it('specialty is the NPPES primary one when the CMS record lists it too, else the first CMS one', async () => {
    const resource = { qualification: [tax('207Q00000X', 'Family Medicine'), tax('207R00000X', 'Internal Medicine')] };
    const both = await buildProfile(cmsPerson({}, resource), { fetchNppes: async () => nppes({ primary_taxonomy: primary }) });
    expect(headerOf(show(both))).toContain('Specialty|Internal Medicine');
    const other = await buildProfile(cmsPerson({}, resource), { fetchNppes: async () => nppes({ primary_taxonomy: { ...primary, code: '363L00000X', desc: 'Nurse Practitioner' } }) });
    expect(headerOf(show(other))).toContain('Specialty|Family Medicine');
  });

  it('a code that only labels a license is not the specialty while CMS lists another', async () => {
    const license = { ...tax('1041C0700X', 'Clinical Social Worker'), identifier: [{ value: 'T-1' }], issuer: { reference: 'Organization/State-PA' } };
    const p = await buildProfile(cmsPerson({}, { qualification: [license, tax('207Q00000X', 'Family Medicine')] }));
    expect(headerOf(show(p))).toContain('Specialty|Family Medicine');
  });

  const billing = { use: 'billing', type: 'postal', line: ['PO Box 1'], city: 'Billtown', state: 'NJ', postalCode: '07030' };
  const physical = { use: 'work', type: 'physical', line: ['3 Own St'], city: 'Testville', state: 'PA', postalCode: '19000' };
  const registry = { practice_location: { line: '8 Registry Rd', city: 'Testville', state: 'PA', postal_code: '19000', phone: '2155550111' } };

  it('practice location: an active role location, then a physical address, then NPPES, then a mail address called what it is', async () => {
    const withRole = cmsPerson(
      { roles: [role(ORG, { active: false, location: refs('Location', 'l0') }), role(ORG, { location: refs('Location', 'l1') })], locations: [place('l0', '9 Old Rd', { status: 'active' }), place('l1', '1 Test St', { status: 'active' })], organizations: [CLINIC] },
      { address: [billing, physical] },
    );
    const at = async (cms: CmsRecord, n = nppes(registry)) => headerOf(show(await buildProfile(cms, { fetchNppes: async () => n })));
    expect(await at(withRole)).toContain('Practice location|1 Test St, Testville, PA 19000');
    expect(await at(cmsPerson({}, { address: [billing, physical] }))).toContain('Practice location|3 Own St, Testville, PA 19000');
    expect(await at(cmsPerson({}, { address: [billing] }))).toContain('Practice location in NPPES|8 Registry Rd, Testville, PA 19000|Phone in NPPES|(215) 555-0111');
    expect(await at(cmsPerson({}, { address: [billing] }), nppes())).toContain('Address on the record|PO Box 1, Billtown, NJ 07030');
  });

  it('the same order holds for an organization, with a managed location before a mail address', async () => {
    const at = async (cms: CmsRecord, n = nppesOrg(registry)) => headerOf(show(await buildProfile(cms, { fetchNppes: async () => n })));
    expect(await at(cmsOrg({}, { address: [billing] }))).toContain('Practice location in NPPES|8 Registry Rd');
    expect(await at(cmsOrg({}, { address: [billing] }), nppesOrg())).toContain('Address on the record|PO Box 1');
    expect(await at(cmsOrg({ locations: { checked: true, complete: true, total: 1, items: [place('l1', '5 Org Way', { status: 'active' })] } }, { address: [billing] }), nppesOrg())).toContain('A location it manages|5 Org Way');
  });

  it('an archived record follows the same rule', async () => {
    const a = (over: object) => ({ use: null, type: null, line: ['x'], city: 'Testville', state: 'PA', postal_code: '19000', ...over });
    const p = await buildProfile({ checked: false, fetched_at: 'x', reason: 'timeout' }, digest(digestRow({ addresses: [a({ use: 'billing', line: ['PO Box 1'] }), a({ type: 'physical', line: ['3 Own St'] })] })));
    expect(headerOf(show(p))).toContain('Practice location|3 Own St');
  });

  it('a phone is "not listed" only when the locations that could carry one were read', async () => {
    const unread = await buildProfile(cmsPerson({ roles_read: 'whole', locations_read: 'unread', partial: true }));
    expect(headerOf(show(unread))).toContain('Phone on the record|Could not be read just now');
    expect(headerOf(show(await buildProfile(cmsPerson())))).toContain('Phone on the record|Not listed');
    const orgUnread = cmsOrg({ locations: { checked: false, complete: false, total: null, items: [] }, partial: true });
    expect(headerOf(show(await buildProfile(orgUnread)))).toContain('Phone on the record|Could not be read just now');
  });
});

describe('credentials', () => {
  const FACET = 'http://hl7.org/fhir/us/ndh/CodeSystem/FaCeT-credentialCS';
  const coded = (code: string, display: string) => ({ code: { coding: [{ system: FACET, code, display }] } });
  const listed = (c: HTMLElement) => [...[...c.querySelectorAll('dt')].find((d) => d.textContent === 'Credentials')!.nextElementSibling!.children].map((x) => x.textContent);

  it('one entry for each, whatever the punctuation, with the full name where the record gives one', async () => {
    const p = await buildProfile(cmsPerson({}, { qualification: [coded('MD', 'Doctor of Medicine')] }), {
      fetchNppes: async () => nppes({ credential: 'M.D., Ph.D.' }), ...digest(digestRow({ credentials: ['MD', 'm. d.'] })),
    });
    const c = show(p);
    expect(listed(c)).toEqual(['MD (Doctor of Medicine)', 'PhD']);
    expect(c.querySelector('h1')!.textContent).toBe('Jane Example, MD, PhD');
  });

  it('a credential CMS writes as text with no code is shown; squashed text that is not a known credential is not', async () => {
    const p = await buildProfile(cmsPerson({}, { qualification: [{ code: { text: 'FNP' } }, { code: { text: 'PAC' } }, { code: { text: 'MEDICALDOCTOR' } }, { code: { text: 'PACSOMETHINGELSE' } }] }));
    expect(listed(show(p))).toEqual(['FNP', 'PA-C', 'MD']);
  });
});

describe('CMS page link', () => {
  it('opens the NPI on the CMS site for both kinds', async () => {
    const link = (p: ProviderProfile) => {
      const a = show(p).querySelector('#parity-title')!.closest('section')!.querySelector('a')!;
      return [a.textContent, a.getAttribute('href')];
    };
    expect(link(await buildProfile(cmsPerson()))).toEqual(['Open this NPI on the CMS site', `https://directory.cms.gov/provider/${NPI}`]);
    expect(link(await buildProfile(cmsOrg()))).toEqual(['Open this NPI on the CMS site', `https://directory.cms.gov/organization/${ORG}`]);
  });
});

describe('what a removal leaves behind', () => {
  const loc = (over: object) => cmsOrg({ locations: { checked: true, complete: true, total: 1, items: [place('l1', '1 Test St', over as never)] } });
  const roe = { checked: true, complete: true, total: 1, items: [{ npi: REMOVED, name: 'SAM ROE', active: true, specialties: [], npis_on_record: [REMOVED] }] };
  it('is the same as if it had never been listed: no empty list, no empty object', async () => {
    const clean = JSON.stringify(await buildProfile(loc({}), removal(REMOVED)));
    const aliases = { ...loc({ alias: ['Office of Sam Roe'], managingOrganization: { display: 'SAM ROE MD PC' } }), staff: roe };
    aliases.resource = { ...aliases.resource, alias: ['Roe, Sam'] };
    expect(JSON.stringify(await buildProfile(aliases, removal(REMOVED)))).toBe(clean);
    const ids = { ...loc({ identifier: [npiId(REMOVED)] }), staff: roe };
    expect(JSON.stringify(await buildProfile(ids, removal(REMOVED)))).toBe(clean);
  });
});

describe('tax identifiers', () => {
  it('never leave the builder, on an organization, a practice of a person or a location', async () => {
    const tax = [
      { system: 'https://npd.cms.gov/fhir/sid/us-pseudo-ein', value: 'HASH-1' },
      { type: { coding: [{ code: 'TAX' }] }, value: 'HASH-2' },
      { system: 'urn:oid:2.16.840.1.113883.4.4', value: 'HASH-3' },
    ];
    const org = { ...CLINIC, identifier: [npiId(ORG), ...tax] };
    const one = await buildProfile(cmsOrg({ locations: { checked: true, complete: true, total: 1, items: [place('l1', '1 Test St', { identifier: tax })] } }, { identifier: org.identifier }));
    const two = await buildProfile(cmsPerson({ roles: [role(ORG)], organizations: [org] }));
    const three = await buildProfile(cmsPerson({ roles: [role(ORG)], organizations: [org] }), screenDown);
    for (const p of [one, two, three]) expect(JSON.stringify(p)).not.toMatch(/HASH|pseudo-ein/);
    expect(JSON.stringify(one)).toContain(ORG);
  });
});
