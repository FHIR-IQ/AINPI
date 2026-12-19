import { describe, expect, it } from 'vitest';
import { buildRecordCheck, type RecordCheckInput, type Fact, type CheckRow } from '@/lib/record-check';
import type { CmsIndividual, CmsOrganization, CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { ExclusionLookup } from '@/lib/exclusions-index';
import type { DigestRow } from '@/lib/provider-digest';
import { exclusionHit, lists, nppesOrg, OLD_LEIE, OLD_SAM } from '../profile-fixtures';

// Synthetic people and organizations; check-digit-valid test NPIs only.
const NPI = '1234567893';
const ORG_NPI = '2000000002';
const NOW = '2026-12-15T12:00:00.000Z';

type Res = Record<string, unknown>;

function nppesInd(over: Record<string, unknown> = {}): NppesDetail {
  return {
    checked: true,
    found: true,
    fetched_at: NOW,
    page_url: 'https://npiregistry.cms.hhs.gov/provider-view/' + NPI,
    enumeration_type: 'NPI-1',
    status: 'A',
    name: { first: 'JANE', middle: null, last: 'SMITH', type: null },
    credential: 'MD',
    other_names: [{ first: 'JANE', middle: null, last: 'DOE', type: 'Former Name' }],
    enumeration_date: '2009-05-21',
    last_updated: '2025-08-26',
    practice_location: { line: '400 Main St', city: 'Springfield', state: 'CA', postal_code: '941031234', phone: null },
    primary_taxonomy: { code: '207Q00000X', desc: 'Family Medicine', state: 'CA' },
    organization_name: null,
    license_states: ['CA'],
    ...over,
  } as NppesDetail;
}

const NPPES_UNCHECKED: NppesDetail = { checked: false, fetched_at: NOW, page_url: 'x' };
const NPPES_NOTFOUND: NppesDetail = { checked: true, found: false, fetched_at: NOW, page_url: 'x' };

function cmsInd(over: Partial<Res> = {}, extra: Partial<CmsIndividual> = {}): CmsRecord {
  const resource: Res = {
    resourceType: 'Practitioner',
    extension: [
      { url: 'https://directory.cms.gov/fhir/StructureDefinition/base-ext-cms-identity-verified', valueBoolean: false },
      { url: 'https://directory.cms.gov/fhir/StructureDefinition/base-ext-cms_medicare_enrollment', valueBoolean: true },
    ],
    name: [{ use: 'official', family: 'SMITH', given: ['JANE'] }],
    address: [{ use: 'work', type: 'physical', line: ['400 Main St'], city: 'Springfield', state: 'CA', postalCode: '94103-1234' }],
    qualification: [
      { code: { coding: [{ system: 'http://nucc.org/provider-taxonomy', code: '207Q00000X' }] } },
      {
        identifier: [{ value: 'L-1' }],
        code: { coding: [{ system: 'http://nucc.org/provider-taxonomy', code: '207Q00000X' }] },
        issuer: { reference: 'Organization/State-CA' },
      },
    ],
    meta: { lastUpdated: '2026-12-10T00:00:00Z' },
    ...over,
  };
  return {
    checked: true,
    found: true,
    fetched_at: NOW,
    kind: 'individual',
    resource,
    roles: [
      {
        resourceType: 'PractitionerRole',
        active: true,
        extension: [
          {
            url: 'http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-newpatients',
            extension: [{ url: 'acceptingPatients', valueCodeableConcept: { coding: [{ code: 'newpt' }] } }],
          },
        ],
      },
    ],
    organizations: [],
    locations: [],
    endpoints: [],
    partial: false,
    roles_read: 'whole',
    locations_read: 'whole',
    ...extra,
  };
}

function cmsOrg(resource: Res = {}, locations: Partial<CmsOrganization['locations']> = {}): CmsOrganization {
  const items = locations.items ?? [];
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'organization',
    resource: { resourceType: 'Organization', name: 'Test Clinic', ...resource },
    staff: { checked: true, complete: true, total: 0, items: [] },
    locations: { checked: true, complete: true, total: items.length, items, ...locations },
    partial: false,
  };
}

const CMS_UNCHECKED: CmsRecord = { checked: false, fetched_at: NOW, reason: 'timeout' };
const CMS_NOTFOUND: CmsRecord = { checked: true, found: false, fetched_at: NOW };

function digestRow(over: Partial<DigestRow> = {}): DigestRow {
  return {
    npi: NPI, release_date: '2026-10-07', kind: 'individual', active: true, names: [], addresses: [],
    taxonomy_codes: [], role_orgs: [], new_patients: null, identity_verified: null, medicare_enrolled: true,
    medicare_groups: [{ org_pac_id: '1', org_name: 'Test Group', city: 'Springfield', state: 'CA', zip: '94103', specialty: null }],
    medicare_accepts_assignment: null, telehealth: null, gender: null, credentials: [], family_norm: null,
    given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null, ...over,
  };
}

const EXCL_NONE = lists();

function input(over: Partial<RecordCheckInput> = {}): RecordCheckInput {
  return {
    npi: NPI,
    kind: 'individual',
    cms: cmsInd(),
    nppes: nppesInd(),
    exclusions: EXCL_NONE,
    digest: { checked: true, latest: digestRow() },
    reach: { tier: 'deterministic', source: 'ndh' },
    now: NOW,
    ...over,
  };
}

const row = (over: Partial<RecordCheckInput>, fact: Fact): CheckRow => {
  const r = buildRecordCheck(input(over)).rows.find((x) => x.fact === fact);
  if (!r) throw new Error('no row ' + fact);
  return r;
};

describe('record check shape', () => {
  it('individual gets nine rows in spec order', () => {
    expect(buildRecordCheck(input()).rows.map((r) => r.fact)).toEqual([
      'identity', 'name', 'practice_location', 'specialty', 'license', 'exclusions', 'medicare', 'reachable', 'new_patients',
    ]);
  });

  it('organization rows omit individual-only facts', () => {
    const org = buildRecordCheck(
      input({
        npi: ORG_NPI,
        kind: 'organization',
        cms: cmsOrg({ name: 'Test Clinic LLC', address: [{ line: ['9 Elm St'], state: 'CA', postalCode: '94103' }] }),
        nppes: nppesInd({ enumeration_type: 'NPI-2', organization_name: 'TEST CLINIC', practice_location: { line: '9 Elm St', city: 'X', state: 'CA', postal_code: '94103', phone: null } }),
      }),
    );
    expect(org.kind).toBe('organization');
    expect(org.rows.map((r) => r.fact)).toEqual(['identity', 'name', 'practice_location', 'exclusions', 'reachable']);
    expect(org.rows.find((r) => r.fact === 'name')!.verdict).toBe('ok');
    expect(org.rows.find((r) => r.fact === 'practice_location')!.verdict).toBe('ok');
  });

  describe('organization practice location', () => {
    const at = (state: string, postalCode: string) => ({ resourceType: 'Location', address: { line: ['9 Elm St'], state, postalCode } });
    const there = nppesInd({ enumeration_type: 'NPI-2', organization_name: 'TEST CLINIC', practice_location: { line: '9 Elm St', city: 'X', state: 'CA', postal_code: '941031234', phone: null } });
    const loc = (cms: CmsRecord, nppes: NppesDetail = there) => row({ npi: ORG_NPI, kind: 'organization', cms, nppes }, 'practice_location');

    it('organization record check has five rows', () => {
      const facts = buildRecordCheck(input({ npi: ORG_NPI, kind: 'organization', cms: cmsOrg(), nppes: there })).rows.map((x) => x.fact);
      expect(facts).toEqual(['identity', 'name', 'practice_location', 'exclusions', 'reachable']);
    });

    it('a managed location in the same state and ZIP is ok, even when the list is not whole', () => {
      expect(loc(cmsOrg({}, { items: [at('NY', '10001'), at('CA', '94103-9999')] })).verdict).toBe('ok');
      expect(loc(cmsOrg({}, { items: [at('CA', '94103')], complete: false, total: 293 })).verdict).toBe('ok');
    });

    it('its own address in the same state and ZIP is ok when the locations could not be read', () => {
      expect(loc(cmsOrg({ address: [{ state: 'CA', postalCode: '94103' }] }, { checked: false, complete: false, total: null })).verdict).toBe('ok');
    });

    it('no match over the whole list differs', () => {
      const r = loc(cmsOrg({ address: [{ state: 'NY', postalCode: '10001' }] }, { items: [at('NY', '10001')] }));
      expect(r.verdict).toBe('review');
      expect(r.summary).toBe('The NPPES practice location is not among the addresses the CMS directory lists for this organization.');
    });

    it('no match over part of the list, or with no list, is not checked', () => {
      const part = loc(cmsOrg({}, { items: [at('NY', '10001')], complete: false, total: 293 }));
      expect(part.verdict).toBe('not_checked');
      expect(part.summary).toBe('Not every location of this organization was read, and none that was matches NPPES, so this was not checked.');
      const own = loc(cmsOrg({ address: [{ state: 'NY', postalCode: '10001' }] }, { checked: false, complete: false, total: null }));
      expect(own.verdict).toBe('not_checked');
      expect(own.summary).toBe('The locations this organization manages could not be read, so this was not checked.');
      expect(loc(cmsOrg({}, { checked: false, complete: false, total: null })).verdict).toBe('not_checked');
    });

    it('no address anywhere is not stated', () => {
      expect(loc(cmsOrg()).verdict).toBe('not_stated');
      expect(loc(cmsOrg({}, { items: [{ resourceType: 'Location', name: 'Annex' }] })).verdict).toBe('not_stated');
    });

    it('an unread source is not checked, and a missing record is a review', () => {
      expect(loc(CMS_UNCHECKED).verdict).toBe('not_checked');
      expect(loc(cmsOrg(), NPPES_UNCHECKED).verdict).toBe('not_checked');
      expect(loc(CMS_NOTFOUND).verdict).toBe('review');
      expect(loc(cmsOrg({ address: [{ state: 'CA', postalCode: '94103' }] }), NPPES_NOTFOUND).verdict).toBe('review');
    });
  });

  it('organization reach sentences speak of the organization', () => {
    const reach = (r: RecordCheckInput['reach']) => row({ npi: ORG_NPI, kind: 'organization', cms: cmsOrg(), reach: r }, 'reachable').summary;
    for (const r of [
      { tier: 'deterministic', source: 'ndh' }, { tier: 'inferred', source: 'vendor_file' }, { tier: 'none', source: '' },
      { checked: false, cause: 'no_affiliations' },
    ] as RecordCheckInput['reach'][]) {
      expect(reach(r)).toContain('organization');
      expect(reach(r)).not.toContain('provider');
    }
    expect(reach({ tier: 'inferred', source: 'vendor_file' })).not.toContain('through the');
  });

  it('organization name that differs is review', () => {
    const o = buildRecordCheck(
      input({
        npi: ORG_NPI,
        kind: 'organization',
        cms: cmsOrg({ name: 'Alpha Clinic' }),
        nppes: nppesInd({ enumeration_type: 'NPI-2', organization_name: 'Beta Hospital' }),
      }),
    );
    const n = o.rows.find((r) => r.fact === 'name')!;
    expect(n.verdict).toBe('review');
    expect(n.fix_at).toEqual(['nppes', 'cms_npd']);
  });

  it('positive control: every row is not_checked when every source is unchecked', () => {
    const c = buildRecordCheck(
      input({
        cms: CMS_UNCHECKED, nppes: NPPES_UNCHECKED, exclusions: { checked: false },
        digest: { checked: false }, reach: { checked: false },
      }),
    );
    expect(c.rows.length).toBe(9);
    for (const r of c.rows) expect(r.verdict, r.fact).toBe('not_checked');
    expect(c.rows.some((r) => r.verdict === 'ok')).toBe(false);
  });

  it('records checked_at and sources with dates', () => {
    const c = buildRecordCheck(input());
    expect(c.checked_at).toBe(NOW);
    const ex = c.rows.find((r) => r.fact === 'exclusions')!;
    expect(ex.sources.some((s) => s.as_of === '2026-12-01')).toBe(true);
    const med = c.rows.find((r) => r.fact === 'medicare')!;
    // The clinician file is named by the CMS release it was joined to, which is not its own date.
    expect(med.sources.find((s) => s.name === 'CMS Doctors and Clinicians file')).toEqual({
      name: 'CMS Doctors and Clinicians file', as_of: null, joined_to: '2026-10-07', url: null,
    });
  });
});

describe('identity', () => {
  it('active in NPPES and listed by CMS is ok', () => {
    expect(row({}, 'identity')).toMatchObject({ verdict: 'ok', fix_at: ['nppes'] });
  });
  it('NPPES not found for an NPI CMS lists is problem, naming deactivation', () => {
    const r = row({ nppes: NPPES_NOTFOUND }, 'identity');
    expect(r.verdict).toBe('problem');
    expect(r.summary).toMatch(/deactivated/i);
  });
  it('deactivated status is problem', () => {
    expect(row({ nppes: nppesInd({ status: 'D' }) }, 'identity').verdict).toBe('problem');
  });
  it('in NPPES but not in the CMS directory is review', () => {
    const r = row({ cms: CMS_NOTFOUND }, 'identity');
    expect(r.verdict).toBe('review');
    expect(r.summary).toMatch(/not in the CMS directory/i);
  });
  it('NPPES unchecked while CMS answers is not_checked and names NPPES', () => {
    const r = row({ nppes: NPPES_UNCHECKED }, 'identity');
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toMatch(/NPPES/);
  });
  it('CMS unchecked is not_checked and names CMS', () => {
    const r = row({ cms: CMS_UNCHECKED }, 'identity');
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toMatch(/CMS/);
  });
  it('known deactivation is problem even when CMS could not be read, and says so', () => {
    const r = row({ cms: CMS_UNCHECKED, nppes: nppesInd({ status: 'D' }) }, 'identity');
    expect(r.verdict).toBe('problem');
    expect(r.fix_at).toEqual(['nppes']);
    expect(r.detail).toMatch(/CMS directory could not be read/i);
  });
  it('active in NPPES with CMS unread stays not_checked', () => {
    expect(row({ cms: CMS_UNCHECKED }, 'identity').verdict).toBe('not_checked');
  });
  it('states the identity-verified flag only when present, never as failure', () => {
    expect(row({}, 'identity').detail).toMatch(/identity-verified/i);
    const noFlag = cmsInd({ extension: [] });
    const r = row({ cms: noFlag }, 'identity');
    expect(r.verdict).toBe('ok');
    expect(r.detail ?? '').not.toMatch(/identity-verified/i);
  });
});

describe('name', () => {
  it('matching name is ok', () => {
    expect(row({}, 'name')).toMatchObject({ verdict: 'ok', fix_at: ['nppes', 'cms_npd'] });
  });
  it('former name shown is problem with fix_at nppes then cms_npd', () => {
    const cms = cmsInd({ name: [{ use: 'official', family: 'DOE', given: ['JANE'] }] });
    const r = row({ cms }, 'name');
    expect(r.verdict).toBe('problem');
    expect(r.fix_at).toEqual(['nppes', 'cms_npd']);
  });
  it('other NPPES name is review', () => {
    const n = nppesInd({ other_names: [{ first: 'JANE', middle: null, last: 'ROE', type: 'Professional Name' }] });
    const cms = cmsInd({ name: [{ use: 'official', family: 'ROE', given: ['JANE'] }] });
    expect(row({ cms, nppes: n }, 'name').verdict).toBe('review');
  });
  it('different name is review', () => {
    const cms = cmsInd({ name: [{ use: 'official', family: 'BROWN', given: ['ALEX'] }] });
    expect(row({ cms }, 'name').verdict).toBe('review');
  });
  it('NPPES unchecked is not_checked', () => {
    expect(row({ nppes: NPPES_UNCHECKED }, 'name').verdict).toBe('not_checked');
  });
});

describe('practice_location', () => {
  it('NPPES location in CMS and Medicare agrees is ok', () => {
    expect(row({}, 'practice_location').verdict).toBe('ok');
  });
  it('NPPES location not among CMS addresses is review naming CMS, fix at nppes only', () => {
    const cms = cmsInd({ address: [{ use: 'work', line: ['1 Other Rd'], state: 'NV', postalCode: '89101' }] });
    const r = row({ cms, digest: { checked: true, latest: digestRow({ medicare_groups: [] }) } }, 'practice_location');
    expect(r.verdict).toBe('review');
    expect(r.summary + (r.detail ?? '')).toMatch(/CMS/);
    expect(r.fix_at).toEqual(['nppes']);
  });
  it('Location resource address counts as a CMS address', () => {
    const base = cmsInd({ address: [] }) as CmsIndividual;
    const cms = { ...base, locations: [{ resourceType: 'Location', address: { line: ['400 Main St'], state: 'CA', postalCode: '94103' } }] };
    expect(row({ cms }, 'practice_location').verdict).toBe('ok');
  });
  it('Medicare group elsewhere is review and adds pecos', () => {
    const d = digestRow({ medicare_groups: [{ org_pac_id: '9', org_name: 'G', city: 'Reno', state: 'NV', zip: '89101', specialty: null }] });
    const r = row({ digest: { checked: true, latest: d } }, 'practice_location');
    expect(r.verdict).toBe('review');
    expect(r.fix_at).toEqual(['pecos']);
  });
  it('CMS missing the NPPES address and Medicare differing lists nppes then pecos', () => {
    const cms = cmsInd({ address: [{ use: 'work', line: ['1 Other Rd'], state: 'NV', postalCode: '89101' }] });
    const d = digestRow({ medicare_groups: [{ org_pac_id: '9', org_name: 'G', city: 'Reno', state: 'WA', zip: '98001', specialty: null }] });
    expect(row({ cms, digest: { checked: true, latest: d } }, 'practice_location').fix_at).toEqual(['nppes', 'pecos']);
  });
  it('CMS read and lists no address anywhere is not_stated with nothing to fix', () => {
    const base = cmsInd({ address: [] }) as CmsIndividual;
    const r = row({ cms: { ...base, locations: [] } }, 'practice_location');
    expect(r).toMatchObject({
      verdict: 'not_stated',
      summary: 'The CMS directory lists no address for this NPI, so there is nothing to compare.',
      fix_at: [],
    });
  });
  it('CMS unchecked is not_checked and digest data is not used instead', () => {
    const r = row({ cms: CMS_UNCHECKED }, 'practice_location');
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toMatch(/CMS/);
  });
});

describe('specialty', () => {
  it('NPPES primary among CMS codes is ok', () => {
    expect(row({}, 'specialty').verdict).toBe('ok');
  });
  it('role specialty code also counts', () => {
    const base = cmsInd({ qualification: [] }) as CmsIndividual;
    const cms = { ...base, roles: [{ specialty: [{ coding: [{ code: '207Q00000X' }] }] }] };
    expect(row({ cms }, 'specialty').verdict).toBe('ok');
  });
  it('NPPES primary absent from CMS is review', () => {
    const cms = cmsInd({ qualification: [{ code: { coding: [{ code: '208D00000X' }] } }] });
    expect(row({ cms }, 'specialty').verdict).toBe('review');
  });
  it('NPPES unchecked is not_checked', () => {
    expect(row({ nppes: NPPES_UNCHECKED }, 'specialty').verdict).toBe('not_checked');
  });
});

describe('license', () => {
  it('equal state sets are ok and say states, not numbers', () => {
    const r = row({}, 'license');
    expect(r.verdict).toBe('ok');
    expect(r.detail).toMatch(/states, not license numbers/i);
    expect(r.fix_at).toEqual(['state_board', 'nppes']);
  });
  it('any difference is review naming the states', () => {
    const r = row({ nppes: nppesInd({ license_states: ['CA', 'NV'] }) }, 'license');
    expect(r.verdict).toBe('review');
    expect(r.summary + (r.detail ?? '')).toMatch(/NV/);
  });
  it('CMS lists no license state is not_stated (the source was read)', () => {
    const cms = cmsInd({ qualification: [] });
    expect(row({ cms }, 'license').verdict).toBe('not_stated');
  });
  it('NPPES lists no license state is not_stated', () => {
    expect(row({ nppes: nppesInd({ license_states: [] }) }, 'license').verdict).toBe('not_stated');
  });
});

describe('the exclusion flag CMS puts on its own record', () => {
  const flagged = (valueBoolean: boolean) =>
    cmsInd({ extension: [{ url: 'https://directory.cms.gov/fhir/StructureDefinition/base-ext-hhs-in-exclusion-list', valueBoolean }] });
  const FLAG = 'The CMS record is flagged as on an HHS exclusion list.';
  const CLEAR = 'The CMS record states that this provider is not on an HHS exclusion list.';
  const hit = exclusionHit('leie');
  const at = (cms: CmsRecord, exclusions: ExclusionLookup = EXCL_NONE) => row({ cms, exclusions }, 'exclusions');

  it('true is at least a review, also when the lists were not read', () => {
    const read = at(flagged(true));
    expect(read).toMatchObject({ verdict: 'review', summary: FLAG, fix_at: ['oig', 'sam'] });
    expect(read.detail).toContain('No match for this NPI in OIG LEIE as of 2026-12-14 or in SAM as of 2026-12-01.');
    const unread = at(flagged(true), { checked: false });
    expect(unread).toMatchObject({ verdict: 'review', summary: FLAG });
    expect(unread.detail).toContain('could not be read');
  });
  it('true does not soften a hit, and is named beside it', () => {
    const r = at(flagged(true), lists([hit]));
    expect(r.verdict).toBe('problem');
    expect(r.detail).toContain(FLAG);
  });
  it('true with an unconfirmed SAM entry stays a review and says both', () => {
    const sam = { ...hit, source: 'sam' as const, sam_first: 'JANE', sam_last: 'JONES' };
    const r = at(flagged(true), lists([sam]));
    expect(r.verdict).toBe('review');
    expect(`${r.summary} ${r.detail}`).toContain(FLAG);
    expect(`${r.summary} ${r.detail}`).toContain('needs a manual check');
  });
  it('false is reported as what CMS says and changes no verdict', () => {
    expect(at(flagged(false))).toMatchObject({ verdict: 'none_found', detail: expect.stringContaining(CLEAR) });
    const unread = at(flagged(false), { checked: false });
    expect(unread.verdict).toBe('not_checked');
    expect(unread.detail).toContain(CLEAR);
    expect(at(flagged(false), lists([hit])).verdict).toBe('problem');
  });
  it('absent, or a record that was not read, says nothing', () => {
    for (const cms of [cmsInd(), CMS_UNCHECKED, CMS_NOTFOUND]) expect(JSON.stringify(at(cms))).not.toContain('HHS');
  });
});

describe('a Direct secure messaging address', () => {
  const none = { tier: 'none' as const, source: '' };
  const at = (over: Partial<RecordCheckInput>) => row(over, 'reachable');
  it('alone is ok, and says no FHIR endpoint was found', () => {
    expect(at({ reach: none, direct: 'listed' })).toMatchObject({
      verdict: 'ok', summary: 'CMS lists a Direct secure messaging address. No FHIR endpoint was found in the sources checked.',
    });
  });
  it('with a FHIR endpoint the row stays as it was', () => {
    expect(at({ direct: 'listed' })).toEqual(at({}));
  });
  it('with a FHIR lookup that was not read, does not say none was found', () => {
    for (const cause of ['index', 'affiliations', 'no_affiliations'] as const) {
      const r = at({ reach: { checked: false, cause }, direct: 'listed' });
      expect(r).toMatchObject({ verdict: 'ok', summary: 'CMS lists a Direct secure messaging address. FHIR endpoints could not be checked.' });
      expect(JSON.stringify(r)).not.toMatch(/No FHIR|no .*found/i);
    }
  });
  it('a listed address that was not read is not "none"', () => {
    expect(at({ reach: none, addresses_unread: true })).toMatchObject({ verdict: 'not_checked' });
    expect(at({ reach: none, addresses_unread: true, kind: 'organization' })).toMatchObject({ verdict: 'not_checked' });
    expect(at({ reach: none, direct: 'inactive', addresses_unread: true })).toMatchObject({ verdict: 'not_checked' });
    expect(at({ addresses_unread: true })).toEqual(at({}));
  });
  it('listed beside one that was not read: the Direct address counts, and FHIR was not checked', () => {
    expect(at({ reach: none, direct: 'listed', addresses_unread: true })).toMatchObject({
      verdict: 'ok', summary: 'CMS lists a Direct secure messaging address. FHIR endpoints could not be checked.',
    });
  });
  it('one that CMS marks inactive does not make a provider reachable', () => {
    expect(at({ reach: none, direct: 'inactive' })).toMatchObject({ verdict: 'none_found', summary: expect.stringContaining('marked inactive') });
  });
  it('neither stays as it was', () => {
    expect(at({ reach: none })).toMatchObject({ verdict: 'none_found', summary: 'No electronic endpoint was found for this provider in the sources checked.' });
  });
});

describe('exclusions', () => {
  const leie = exclusionHit('leie', { excl_type: '1128a1' });
  const sam = (last: string, date = '2021-02-02') => exclusionHit('sam', { date, sam_first: 'JANE', sam_last: last, sam_agency: 'HHS' });
  const BY_NPI = 'Only the NPI was matched. Most entries in both lists carry no NPI, so also search both by name.';
  const OLD = 'A copy more than 45 days old does not count as a check.';
  const at = (exclusions: ExclusionLookup, over: Partial<RecordCheckInput> = {}) => row({ exclusions, ...over }, 'exclusions');
  const dates = (r: CheckRow) => r.sources.slice(0, 2).map((s) => s.as_of);

  it('no hits in two current copies is none_found, and each list is named with its own date', () => {
    const r = at(lists());
    expect(r).toMatchObject({
      verdict: 'none_found', summary: 'No match for this NPI in OIG LEIE as of 2026-12-14 or in SAM as of 2026-12-01.', detail: BY_NPI,
    });
    expect(dates(r)).toEqual(['2026-12-14', '2026-12-01']);
  });
  it('an old SAM copy is not a check, and the row says what was checked', () => {
    const r = at(lists([], { sam: OLD_SAM }));
    expect(r).toMatchObject({
      verdict: 'not_checked',
      summary: 'No match for this NPI in OIG LEIE as of 2026-12-14. SAM was not checked, because our copy is from 2026-04-30.',
      detail: `${OLD} ${BY_NPI}`,
    });
    expect(dates(r)).toEqual(['2026-12-14', '2026-04-30']);
  });
  it('an old LEIE copy, and two old copies', () => {
    expect(at(lists([], { leie: OLD_LEIE }))).toMatchObject({
      verdict: 'not_checked', summary: 'No match for this NPI in SAM as of 2026-12-01. OIG LEIE was not checked, because our copy is from 2026-09-01.',
    });
    expect(at(lists([], { leie: OLD_LEIE, sam: OLD_SAM }))).toMatchObject({
      verdict: 'not_checked',
      summary: 'OIG LEIE was not checked, because our copy is from 2026-09-01. SAM was not checked, because our copy is from 2026-04-30.',
    });
  });
  it('a copy with no date is not a check and prints no date', () => {
    const r = at(lists([], { sam: { as_of: null, current: false } }));
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toContain('SAM was not checked, because our copy has no date.');
    expect(dates(r)).toEqual(['2026-12-14', null]);
    expect(JSON.stringify(r)).not.toContain(NOW.slice(0, 10));
  });
  it('a hit in an old copy stays a hit, with the date of that copy', () => {
    const r = at(lists([sam('SMITH')], { sam: OLD_SAM }));
    expect(r).toMatchObject({ verdict: 'problem', fix_at: ['sam'] });
    expect(r.detail).toContain('SAM as of 2026-04-30: listed 2021-02-02 as JANE SMITH (HHS)');
    expect(at(lists([leie], { leie: OLD_LEIE })).detail).toContain('OIG LEIE as of 2026-09-01: listed 2020-01-01');
    expect(at(lists([sam('JONES')], { sam: OLD_SAM })).verdict).toBe('review');
  });
  it('a hit in one list does not hide that the other was not checked', () => {
    const r = at(lists([leie], { sam: OLD_SAM }));
    expect(r.verdict).toBe('problem');
    expect(r.detail).toContain('SAM was not checked, because our copy is from 2026-04-30.');
    expect(at(lists([sam('SMITH')], { sam: OLD_SAM })).detail).not.toContain('was not checked');
  });
  it('every result links both name searches, also when the lists could not be read', () => {
    for (const ex of [lists(), lists([], { sam: OLD_SAM }), lists([leie]), { checked: false } as const]) {
      expect(at(ex).links?.map((l) => l.url)).toEqual(['https://exclusions.oig.hhs.gov/', 'https://sam.gov/search/?index=ex']);
    }
    expect(row({}, 'identity').links).toBeUndefined();
  });
  it('two SAM names under one NPI: one match is enough, and both are printed', () => {
    const r = at(lists([sam('JONES', '2015-01-01'), sam('SMITH', '2022-01-01')]));
    expect(r).toMatchObject({ verdict: 'problem', fix_at: ['sam'] });
    expect(r.detail).toContain('JANE JONES');
    expect(r.detail).toContain('JANE SMITH');
  });
  it('a firm matches by its SAM name', () => {
    const org = (sam_name: string) => at(lists([exclusionHit('sam', { sam_name })]), { kind: 'organization', cms: cmsOrg(), nppes: nppesOrg({ organization_name: 'Test Clinic' }) });
    const r = org('TEST CLINIC, LLC');
    expect(r).toMatchObject({ verdict: 'problem', fix_at: ['sam'] });
    expect(r.detail).toContain('as TEST CLINIC, LLC');
    expect(org('OTHER CLINIC').verdict).toBe('review');
  });
  it('LEIE hit is problem at oig', () => {
    const r = row({ exclusions: lists([leie]) }, 'exclusions');
    expect(r).toMatchObject({ verdict: 'problem', fix_at: ['oig'] });
  });
  it('SAM hit whose name matches NPPES is problem at sam', () => {
    const r = row({ exclusions: lists([sam('SMITH')]) }, 'exclusions');
    expect(r).toMatchObject({ verdict: 'problem', fix_at: ['sam'] });
  });
  it('SAM hit without NPPES name match is review', () => {
    const r = row({ exclusions: lists([sam('JONES')]) }, 'exclusions');
    expect(r.verdict).toBe('review');
  });
  it('SAM hit with NPPES unchecked is review', () => {
    const r = row({ nppes: NPPES_UNCHECKED, exclusions: lists([sam('SMITH')]) }, 'exclusions');
    expect(r.verdict).toBe('review');
  });
  it('LEIE outranks SAM but detail mentions both', () => {
    const r = row({ exclusions: lists([sam('JONES'), leie]) }, 'exclusions');
    expect(r.verdict).toBe('problem');
    expect(r.detail).toMatch(/LEIE/);
    expect(r.detail).toMatch(/SAM/);
  });
  it('unchecked index is not_checked', () => {
    expect(row({ exclusions: { checked: false } }, 'exclusions').verdict).toBe('not_checked');
  });
});

describe('medicare', () => {
  it('CMS enrolled and a clinician-file group is ok', () => {
    expect(row({}, 'medicare')).toMatchObject({ verdict: 'ok', fix_at: ['pecos'] });
  });
  it('CMS enrolled but no group is review with neutral wording', () => {
    const r = row({ digest: { checked: true, latest: digestRow({ medicare_groups: [] }) } }, 'medicare');
    expect(r.verdict).toBe('review');
    expect(r.summary + (r.detail ?? '')).toMatch(/does not list every enrolled clinician/i);
  });
  it('group but CMS not enrolled is review', () => {
    const cms = cmsInd({ extension: [{ url: 'x/base-ext-cms_medicare_enrollment', valueBoolean: false }] });
    expect(row({ cms }, 'medicare').verdict).toBe('review');
  });
  it('neither is none_found', () => {
    const cms = cmsInd({ extension: [{ url: 'x/base-ext-cms_medicare_enrollment', valueBoolean: false }] });
    const r = row({ cms, digest: { checked: true, latest: null } }, 'medicare');
    expect(r.verdict).toBe('none_found');
  });
  it('failed digest lookup never reads as no Medicare record', () => {
    const r = row({ digest: { checked: false } }, 'medicare');
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toMatch(/Medicare/);
  });
  it('CMS unchecked is not_checked even with a digest group', () => {
    expect(row({ cms: CMS_UNCHECKED }, 'medicare').verdict).toBe('not_checked');
  });
});

describe('reachable', () => {
  it('names the endpoint source in words, never as a code', () => {
    expect(row({ reach: { tier: 'deterministic', source: 'vendor_file' } }, 'reachable').detail).toBe('Source: EHR vendor file (the vendor’s own claim).');
    expect(row({ reach: { tier: 'deterministic', source: 'ndh' } }, 'reachable').detail).toBe('Source: CMS directory.');
  });
  it('deterministic is ok', () => {
    expect(row({ reach: { tier: 'deterministic', source: 'ndh' } }, 'reachable')).toMatchObject({ verdict: 'ok', fix_at: ['organization'] });
  });
  it('inferred is review', () => {
    expect(row({ reach: { tier: 'inferred', source: 'vendor file' } }, 'reachable').verdict).toBe('review');
  });
  it('none is none_found', () => {
    expect(row({ reach: { tier: 'none', source: '' } }, 'reachable').verdict).toBe('none_found');
  });
  it('unchecked is not_checked', () => {
    expect(row({ reach: { checked: false } }, 'reachable').verdict).toBe('not_checked');
  });
});

describe('new_patients', () => {
  it('accepting stated by a role is ok with the stated value', () => {
    const r = row({}, 'new_patients');
    expect(r.verdict).toBe('ok');
    expect(r.summary).toMatch(/accepting/i);
    expect(r.fix_at).toEqual(['practice']);
  });
  it('a non-accepting code is ok and says so', () => {
    const base = cmsInd() as CmsIndividual;
    const cms = {
      ...base,
      roles: [{ active: true, extension: [{ url: 'x/base-ext-newpatients', extension: [{ url: 'acceptingPatients', valueCodeableConcept: { coding: [{ code: 'existptonly' }] } }] }] }],
    };
    const r = row({ cms }, 'new_patients');
    expect(r.verdict).toBe('ok');
    expect(r.summary).toMatch(/not accepting/i);
  });
  it('no record carrying it is not_stated', () => {
    const base = cmsInd() as CmsIndividual;
    expect(row({ cms: { ...base, roles: [] } }, 'new_patients').verdict).toBe('not_stated');
  });
  it('conflicting values are review', () => {
    const base = cmsInd() as CmsIndividual;
    const ext = (code: string) => ({ active: true, extension: [{ url: 'x/base-ext-newpatients', extension: [{ url: 'acceptingPatients', valueCodeableConcept: { coding: [{ code }] } }] }] });
    const r = row({ cms: { ...base, roles: [ext('newpt'), ext('existptonly')] } }, 'new_patients');
    expect(r.verdict).toBe('review');
    expect(r.summary).toMatch(/disagree|conflict/i);
  });
  it('CMS unchecked is not_checked', () => {
    expect(row({ cms: CMS_UNCHECKED }, 'new_patients').verdict).toBe('not_checked');
  });
});

describe('a person whose roles or locations were not all read', () => {
  const elsewhere = { address: [{ state: 'NV', postalCode: '89101' }], qualification: [] };
  const part = (roles_read: 'whole' | 'part' | 'unread', locations_read: 'whole' | 'part' | 'unread', over: Partial<CmsIndividual> = {}, resource: Res = elsewhere) =>
    ({ cms: cmsInd(resource, { roles: [], roles_read, locations_read, partial: true, ...over }) });
  const noGroups = { digest: { checked: true as const, latest: digestRow({ medicare_groups: [] }) } };

  it('no match, or nothing stated, over an unread list is not checked and says what was not read', () => {
    const c = part('unread', 'unread');
    expect(row(c, 'practice_location')).toMatchObject({ verdict: 'not_checked', summary: 'The locations of this provider could not be read, so this was not checked.' });
    expect(row(c, 'specialty')).toMatchObject({ verdict: 'not_checked', summary: 'The roles of this provider could not be read, so this was not checked.' });
    expect(row(c, 'new_patients')).toMatchObject({ verdict: 'not_checked', summary: 'The roles of this provider could not be read, so this was not checked.' });
    expect(row(part('unread', 'unread', {}, { address: [], qualification: [] }), 'practice_location').verdict).toBe('not_checked');
  });

  it('the same over a list read in part', () => {
    const c = part('part', 'part');
    expect(row(c, 'practice_location')).toMatchObject({ verdict: 'not_checked', summary: 'Not every location of this provider was read, and none that was matches NPPES, so this was not checked.' });
    expect(row(c, 'specialty')).toMatchObject({ verdict: 'not_checked', summary: 'Not every role of this provider was read, and no specialty that was matches NPPES, so this was not checked.' });
    expect(row(c, 'new_patients')).toMatchObject({ verdict: 'not_checked', summary: 'Not every role and location of this provider was read, and those that were do not say, so this was not checked.' });
  });

  it('whole roles with missing locations: the specialty is compared, the other two are not', () => {
    const c = part('whole', 'unread');
    expect(row(c, 'specialty').verdict).toBe('review');
    expect(row(c, 'practice_location').verdict).toBe('not_checked');
    expect(row(c, 'new_patients').verdict).toBe('not_checked');
    expect(row(part('whole', 'whole'), 'practice_location').verdict).toBe('review');
    expect(row(part('whole', 'whole'), 'new_patients').verdict).toBe('not_stated');
  });

  it('a match, and a stated answer, stand whatever was not read', () => {
    const roles = (cmsInd() as CmsIndividual).roles;
    const c = { ...part('part', 'part', { roles }, {}), ...noGroups };
    for (const f of ['practice_location', 'specialty', 'new_patients'] as const) expect(row(c, f).verdict).toBe('ok');
  });

  it('a Medicare address that matches nothing read is no difference while locations are missing', () => {
    const digest = { checked: true as const, latest: digestRow({ medicare_groups: [{ org_pac_id: '1', org_name: 'Test Group', city: 'Reno', state: 'NV', zip: '89501', specialty: null }] }) };
    expect(row({ ...part('whole', 'whole', {}, {}), digest }, 'practice_location').verdict).toBe('review');
    expect(row({ ...part('whole', 'part', {}, {}), digest }, 'practice_location')).toMatchObject({
      verdict: 'ok', detail: 'Not every location of this provider was read, so the Medicare clinician file was not compared.',
    });
    expect(row({ ...part('whole', 'part'), digest }, 'practice_location').verdict).toBe('not_checked');
  });

  it('rows that rest on the main record alone keep their verdict', () => {
    for (const f of ['identity', 'name', 'license', 'medicare', 'exclusions'] as const) {
      expect(row(part('unread', 'unread', {}, {}), f)).toEqual(row({ cms: cmsInd() }, f));
    }
  });
});

describe('copy rules', () => {
  it('no em dashes, no accuracy-score or endorsement wording in any row', () => {
    const variants = [input(), input({ nppes: NPPES_NOTFOUND }), input({ cms: CMS_NOTFOUND }), input({ cms: CMS_UNCHECKED }),
      input({ exclusions: lists([exclusionHit('leie')]) })];
    for (const v of variants) {
      for (const r of buildRecordCheck(v).rows) {
        const text = r.summary + ' ' + (r.detail ?? '');
        expect(text).not.toMatch(/—/);
        expect(text).not.toMatch(/accuracy score|verified by CMS|endorse/i);
      }
    }
  });
});

describe('source dates and wording (live-smoke fixes)', () => {
  it('NPPES as_of is the fetch date, not the record last-updated date', () => {
    const r = row({}, 'identity');
    const src = r.sources.find((x) => x.name === 'NPPES registry')!;
    expect(src.as_of).toBe(NOW.slice(0, 10));
    expect(src.as_of).not.toBe('2025-08-26');
  });
  it('reach carries the endpoint file date; unread source keeps no date', () => {
    const r = row({ reach: { tier: 'none', source: '', as_of: '2026-10-07' } }, 'reachable');
    expect(r.sources[0].as_of).toBe('2026-10-07');
    expect(row({ reach: { checked: false } }, 'reachable').sources[0].as_of).toBeNull();
  });
  it('a sentence that starts with a source name is capitalised', () => {
    const r = row({ exclusions: { checked: false } }, 'exclusions');
    expect(r.summary.startsWith('The exclusion lists')).toBe(true);
    const n = row({ cms: CMS_UNCHECKED }, 'identity');
    expect(n.summary[0]).toBe(n.summary[0].toUpperCase());
    expect(n.detail?.[0]).toBe(n.detail?.[0].toUpperCase());
  });
});

describe('reach unchecked cause', () => {
  it('affiliations cause blames the practices, not the endpoint lookup', () => {
    const r = row({ reach: { checked: false, cause: 'affiliations' } }, 'reachable');
    expect(r.verdict).toBe('not_checked');
    expect(r.summary).toBe('Not every practice for this provider could be read, so this was not checked.');
  });
  it('index cause, or none, keeps the endpoint lookup wording', () => {
    expect(row({ reach: { checked: false, cause: 'index' } }, 'reachable').summary).toMatch(/endpoint lookup could not be read/);
    expect(row({ reach: { checked: false } }, 'reachable').summary).toMatch(/endpoint lookup could not be read/);
  });
});

describe('CMS source date', () => {
  it('a failed CMS read names the source with no date, never the time of the attempt', () => {
    const failed = buildRecordCheck(input({ cms: { checked: false, fetched_at: NOW, reason: 'timeout' } }));
    const refs = failed.rows.flatMap((r) => r.sources).filter((s) => s.name === 'CMS National Provider Directory');
    expect(refs.length).toBeGreaterThan(0);
    for (const s of refs) expect(s.as_of).toBeNull();
    const read = buildRecordCheck(input()).rows.flatMap((r) => r.sources).filter((s) => s.name === 'CMS National Provider Directory');
    expect(read.length).toBeGreaterThan(0);
    for (const s of read) expect(s.as_of).toBe('2026-12-15');
  });
});
