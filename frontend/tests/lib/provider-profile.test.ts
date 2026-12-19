import { describe, expect, it, vi } from 'vitest';
import { getProviderProfile, PARITY_GAPS, type ProfileDeps } from '@/lib/provider-profile';
import { DIGEST_RELEASES, type DigestRow } from '@/lib/provider-digest';
import type { CmsIndividual, CmsOrganization, CmsPerson, CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { OrgIndex } from '@/lib/org-lookup';
import { lists } from '../profile-fixtures';
import { candidateZips } from '@/lib/provider-profile';
import { buildProfileView } from '@/lib/provider-view';

// Synthetic, check-digit-valid NPIs and made-up names only.
const NPI = '1234567893';
const ORG = '2000000002';
const ORG_B = '2000000010';
const NOW = '2026-12-15T12:00:00.000Z';

type Res = Record<string, unknown>;

const cmsMissing: CmsRecord = { checked: true, found: false, fetched_at: NOW };
const cmsDown: CmsRecord = { checked: false, fetched_at: NOW, reason: 'timeout' };
function cmsInd(orgs: string[] = [ORG], extraRoles: Res[] = []): CmsRecord {
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'individual',
    resource: { resourceType: 'Practitioner', id: NPI, identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: NPI }] },
    roles: [
      ...orgs.map((o) => ({ resourceType: 'PractitionerRole', active: true, organization: { reference: `Organization/${o}` } })),
      ...extraRoles,
    ],
    organizations: [], locations: [], endpoints: [], partial: false, roles_read: 'whole', locations_read: 'whole',
  };
}
const nppesMissing: NppesDetail = { checked: true, found: false, fetched_at: NOW, page_url: 'p' };
const nppesDown: NppesDetail = { checked: false, fetched_at: NOW, page_url: 'p' };
function nppesFound(type: 'NPI-1' | 'NPI-2'): NppesDetail {
  return {
    checked: true, found: true, fetched_at: NOW, page_url: 'p', enumeration_type: type, status: 'A',
    name: { first: 'JANE', middle: null, last: 'SMITH', type: null }, credential: null, other_names: [],
    enumeration_date: null, last_updated: null, practice_location: null, primary_taxonomy: null,
    organization_name: type === 'NPI-2' ? 'EXAMPLE CLINIC' : null, license_states: [],
  };
}
function row(release: string, over: Partial<DigestRow> = {}): DigestRow {
  return {
    npi: NPI, release_date: release, kind: 'individual', active: true, names: [], addresses: [],
    taxonomy_codes: [], role_orgs: [], new_patients: null, identity_verified: null, medicare_enrolled: null,
    medicare_groups: [], medicare_accepts_assignment: null, telehealth: null, gender: null, credentials: [],
    family_norm: null, given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null, ...over,
  };
}
const noHits = lists();

function fakeIndex(): OrgIndex {
  return {} as OrgIndex;
}

function deps(over: Partial<ProfileDeps> = {}): ProfileDeps {
  return {
    getSuppressedNpis: vi.fn(async () => new Set<string>()),
    getOrgSuppressedNpis: vi.fn(async () => new Set<string>()),
    fetchCms: vi.fn(async () => cmsMissing),
    fetchNppes: vi.fn(async () => nppesMissing),
    lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [] })),
    lookupExclusions: vi.fn(async () => noHits),
    lookupEnrichment: vi.fn(async () => ({ configured: false as const })),
    loadOrgIndex: vi.fn(async () => ({ index: fakeIndex(), stale: false, loadedAt: 0 })),
    lookupOrg: vi.fn(() => ({ npi: ORG, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' })),
    now: () => NOW,
    ...over,
  } as ProfileDeps;
}

function ep(url: string, source: 'ndh' | 'vendor_file', npis: number | null) {
  return {
    base_url: url, vendor: null, source, sources: [source], ndh: null,
    vendor_file: source === 'vendor_file' ? { label: 'l', vendor: 'v', url, in_ndh: null, ndh_has_owner: null, npis_on_url: npis, practice_wide_list: null } : null,
  };
}
function orgResult(npi: string, endpoints: ReturnType<typeof ep>[]) {
  return { npi, found: endpoints.length > 0, names: [], state: null, states: [], endpoints, release_date: '', notes: '' };
}

async function ok(d: ProfileDeps, npi = NPI) {
  const out = await getProviderProfile(npi, d);
  if (out.status !== 'ok') throw new Error('expected ok, got ' + out.status);
  return out.profile;
}

describe('getProviderProfile', () => {
  it('invalid and suppressed make no outbound calls', async () => {
    const d = deps({ getSuppressedNpis: vi.fn(async () => new Set([NPI])) });
    expect(await getProviderProfile('1234567890', d)).toEqual({ status: 'invalid' });
    expect(d.getSuppressedNpis).not.toHaveBeenCalled();
    expect(await getProviderProfile(NPI, d)).toEqual({ status: 'suppressed' });
    for (const k of ['fetchCms', 'fetchNppes', 'lookupDigest', 'lookupExclusions', 'loadOrgIndex'] as const) {
      expect(d[k]).not.toHaveBeenCalled();
    }
  });

  it('a throwing suppression lookup rethrows and makes no outbound calls', async () => {
    const d = deps({ getSuppressedNpis: vi.fn(async () => { throw new Error('db down'); }) });
    await expect(getProviderProfile(NPI, d)).rejects.toThrow('db down');
    expect(d.fetchCms).not.toHaveBeenCalled();
  });

  it('falls back to digest when CMS is unchecked', async () => {
    const d = deps({
      fetchCms: vi.fn(async () => cmsDown),
      lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [row('2026-10-07'), row('2026-12-10')] })),
    });
    const p = await ok(d);
    expect(p.record_source.kind).toBe('archive');
    if (p.record_source.kind === 'archive') {
      expect(p.record_source.release).toBe('2026-12-10');
      expect(p.record_source.reason).toMatch(/live CMS record could not be read/i);
    }
    expect(p.history).not.toBeNull();
  });

  it('archive reason says the CMS directory has no current record when CMS answered not found', async () => {
    const d = deps({ lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [row('2026-12-10')] })) });
    const p = await ok(d);
    expect(p.record_source.kind).toBe('archive');
    if (p.record_source.kind === 'archive') expect(p.record_source.reason).toMatch(/no current record/i);
  });

  it('renders NPPES-only provider', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
    expect(p.kind).toBe('individual');
    expect(p.nppes.checked && p.nppes.checked && 'found' in p.nppes && p.nppes.found).toBe(true);
    expect(p.history).toBeNull();
    const identity = p.record_check.rows.find((r) => r.fact === 'identity');
    expect(identity?.summary).toMatch(/not in the CMS directory/i);
  });

  it('record_source is none for NPPES only, with the reason separating not-found, unread and archive-unread', async () => {
    const nppes = vi.fn(async () => nppesFound('NPI-1'));
    const a = await ok(deps({ fetchNppes: nppes }));
    expect(a.record_source.kind).toBe('none');
    if (a.record_source.kind === 'none') {
      expect(a.record_source.reason).toMatch(/no current record/i);
      expect(a.record_source.reason).toMatch(/no archived release/i);
    }
    const b = await ok(deps({ fetchNppes: nppes, fetchCms: vi.fn(async () => cmsDown) }));
    expect(b.record_source.kind).toBe('none');
    if (b.record_source.kind === 'none') expect(b.record_source.reason).toMatch(/could not be read/i);
    const c = await ok(deps({ fetchNppes: nppes, lookupDigest: vi.fn(async () => ({ checked: false as const })) }));
    expect(c.record_source.kind).toBe('none');
    if (c.record_source.kind === 'none') {
      expect(c.record_source.reason).toMatch(/archive could not be read/i);
      expect(c.record_source.reason).not.toMatch(/no archived release/i);
    }
  });

  it('record_source is live only when CMS was read and found', async () => {
    const p = await ok(deps({ fetchCms: vi.fn(async () => cmsInd()) }));
    expect(p.record_source).toEqual({ kind: 'live', fetched_at: NOW });
  });

  it('404 only when every source checked and found nothing', async () => {
    expect(await getProviderProfile(NPI, deps())).toEqual({ status: 'not_found' });
  });

  it('a digest refused by the daily ceiling, with CMS and NPPES both silent, is not_found like an unknown NPI', async () => {
    const d = deps({ lookupDigest: vi.fn(async () => ({ checked: false as const, refused: true as const })) });
    expect(await getProviderProfile(NPI, d)).toEqual({ status: 'not_found' });
    expect(d.lookupEnrichment).not.toHaveBeenCalled();
  });

  it('a refused digest with a record elsewhere is a profile, and the marker is not published', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')), lookupDigest: vi.fn(async () => ({ checked: false as const, refused: true as const })) }));
    expect(p.digest).toEqual({ checked: false });
    // CMS unread and a refusal: not every source answered, so no 404.
    const out = await getProviderProfile(NPI, deps({ fetchCms: vi.fn(async () => cmsDown), lookupDigest: vi.fn(async () => ({ checked: false as const, refused: true as const })) }));
    expect(out.status).toBe('ok');
  });

  it('unchecked sources do not 404', async () => {
    for (const over of [
      { fetchCms: vi.fn(async () => cmsDown) },
      { fetchNppes: vi.fn(async () => nppesDown) },
      { lookupDigest: vi.fn(async () => ({ checked: false as const })) },
    ]) {
      const out = await getProviderProfile(NPI, deps(over));
      expect(out.status).toBe('ok');
    }
  });

  it('organization kind from NPPES NPI-2', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-2')) }), ORG);
    expect(p.kind).toBe('organization');
  });

  it('cms_page_url opens the NPI on the CMS site for both kinds', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
    expect(p.cms_page_url).toBe(`https://directory.cms.gov/provider/${NPI}`);
    const o = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-2')) }), ORG);
    expect(o.cms_page_url).toBe(`https://directory.cms.gov/organization/${ORG}`);
  });

  it('any other dep that throws is not checked, never a 404 or a failure', async () => {
    const d = deps({
      fetchCms: vi.fn(async () => { throw new Error('x'); }),
      fetchNppes: vi.fn(async () => { throw new Error('x'); }),
      lookupDigest: vi.fn(async () => { throw new Error('x'); }),
      lookupExclusions: vi.fn(async () => { throw new Error('x'); }),
      loadOrgIndex: vi.fn(async () => { throw new Error('x'); }),
    });
    const p = await ok(d);
    expect(p.cms.checked).toBe(false);
    expect(p.digest.checked).toBe(false);
    expect(p.exclusions.checked).toBe(false);
    expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('not_checked');
  });

  it('history is null when the digest has no rows and is built with DIGEST_RELEASES', async () => {
    expect(DIGEST_RELEASES).toEqual(['2026-05-08', '2026-08-20', '2026-10-07', '2026-11-03', '2026-12-10']);
    const p = await ok(deps({ fetchCms: vi.fn(async () => cmsInd()) }));
    expect(p.history).toBeNull();
    const q = await ok(deps({
      fetchCms: vi.fn(async () => cmsInd()),
      lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [row('2026-10-07')] })),
    }));
    expect(q.history?.absent_from).toEqual(DIGEST_RELEASES.filter((r) => r !== '2026-10-07'));
  });

  it('record_check digest input: unchecked when the lookup failed, latest row otherwise', async () => {
    const down = await ok(deps({ fetchCms: vi.fn(async () => cmsInd()), lookupDigest: vi.fn(async () => ({ checked: false as const })) }));
    expect(down.record_check.rows.find((r) => r.fact === 'medicare')?.verdict).toBe('not_checked');
    const up = await ok(deps({
      fetchCms: vi.fn(async () => cmsInd()),
      lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [row('2026-12-10', { medicare_enrolled: true })] })),
    }));
    expect(up.record_check.rows.find((r) => r.fact === 'medicare')?.verdict).not.toBe('not_checked');
    const none = await ok(deps({ fetchCms: vi.fn(async () => cmsInd()) }));
    expect(none.record_check.rows.find((r) => r.fact === 'medicare')?.verdict).not.toBe('not_checked');
  });

  describe('endpoints and reach', () => {
    const index = { index: fakeIndex(), stale: false, loadedAt: 0 };
    it('uses distinct organization NPIs of active CMS roles, labels tiers, dedupes, deterministic first', async () => {
      const lookupOrg = vi.fn((_i: OrgIndex, npi: string) =>
        npi === ORG
          ? orgResult(ORG, [ep('https://big.example/fhir', 'vendor_file', 50), ep('https://ndh.example/fhir', 'ndh', null)])
          : orgResult(ORG_B, [ep('https://ndh.example/fhir', 'vendor_file', 50), ep('https://small.example/fhir', 'vendor_file', 3)]),
      );
      const inactive = { resourceType: 'PractitionerRole', active: false, organization: { reference: 'Organization/2000000028' } };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG, ORG, ORG_B], [inactive])),
        loadOrgIndex: vi.fn(async () => index), lookupOrg: lookupOrg as never,
      }));
      expect(lookupOrg).toHaveBeenCalledTimes(2);
      expect(p.endpoints.map((e) => [e.url, e.tier])).toEqual([
        ['https://ndh.example/fhir', 'deterministic'],
        ['https://small.example/fhir', 'deterministic'],
        ['https://big.example/fhir', 'inferred'],
      ]);
      expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('ok');
    });

    it('a practice-wide list alone is inferred', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd()), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [ep('https://big.example/fhir', 'vendor_file', 11)])) as never,
      }));
      expect(p.endpoints[0].tier).toBe('inferred');
      expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('review');
    });

    const reachVerdict = (p: Awaited<ReturnType<typeof ok>>) => p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict;

    it('a partial CMS record with no endpoint found is not checked, not none_found', async () => {
      const partial: CmsIndividual = { ...(cmsInd() as CmsIndividual), partial: true, roles_read: 'part' };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => partial), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      expect(reachVerdict(p)).toBe('not_checked');
    });

    it('a partial CMS record that does reach an endpoint keeps it', async () => {
      const partial: CmsIndividual = { ...(cmsInd() as CmsIndividual), partial: true, roles_read: 'part' };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => partial), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [ep('https://a.example/fhir', 'ndh', null)])) as never,
      }));
      expect(reachVerdict(p)).toBe('ok');
      expect(p.endpoints).toHaveLength(1);
    });

    it('an active role with an unreadable organization reference and no endpoint is not checked', async () => {
      const odd = { resourceType: 'PractitionerRole', active: true, organization: { reference: 'urn:uuid:abc' } };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([], [odd])), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      expect(reachVerdict(p)).toBe('not_checked');
    });

    it('an unreadable reference beside a readable one keeps the endpoints found', async () => {
      const odd = { resourceType: 'PractitionerRole', active: true, organization: { reference: 'urn:uuid:abc' } };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG], [odd])), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [ep('https://a.example/fhir', 'ndh', null)])) as never,
      }));
      expect(reachVerdict(p)).toBe('ok');
    });

    it('a role with no organization reference does not make reach unreadable', async () => {
      const bare = { resourceType: 'PractitionerRole', active: true };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG], [bare])), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      expect(reachVerdict(p)).toBe('none_found');
    });

    it('an organization is not affected by either rule', async () => {
      const p = await ok(deps({
        fetchNppes: vi.fn(async () => nppesFound('NPI-2')), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }), ORG);
      expect(reachVerdict(p)).toBe('none_found');
    });

    it('checked with nothing found is none_found', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd()), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      expect(p.endpoints).toEqual([]);
      expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('none_found');
    });

    it('organization uses its own NPI', async () => {
      const lookupOrg = vi.fn(() => orgResult(ORG, [ep('https://ndh.example/fhir', 'ndh', null)]));
      const p = await ok(deps({
        fetchNppes: vi.fn(async () => nppesFound('NPI-2')), loadOrgIndex: vi.fn(async () => index), lookupOrg: lookupOrg as never,
      }), ORG);
      expect(lookupOrg).toHaveBeenCalledWith(index.index, ORG);
      expect(p.endpoints).toHaveLength(1);
    });

    it('falls back to the newest digest row role_orgs when CMS was not read', async () => {
      const lookupOrg = vi.fn((_i: OrgIndex, npi: string) => orgResult(npi, [ep(`https://${npi}.example/fhir`, 'ndh', null)]));
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsDown), loadOrgIndex: vi.fn(async () => index), lookupOrg: lookupOrg as never,
        lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [
          row('2026-10-07', { role_orgs: [{ org_npi: ORG_B, org_name: null, active: true, new_patients: null }] }),
          row('2026-12-10', { role_orgs: [{ org_npi: ORG, org_name: null, active: true, new_patients: null }, { org_npi: ORG_B, org_name: null, active: false, new_patients: null }] }),
        ] })),
      }));
      expect(p.endpoints.map((e) => e.url)).toEqual([`https://${ORG}.example/fhir`]);
    });

    it('reach is not checked when the index fails or no source says which organizations apply', async () => {
      const a = await ok(deps({ fetchCms: vi.fn(async () => cmsInd()), loadOrgIndex: vi.fn(async () => { throw new Error('x'); }) }));
      expect(a.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('not_checked');
      const b = await ok(deps({
        fetchCms: vi.fn(async () => cmsDown), fetchNppes: vi.fn(async () => nppesFound('NPI-1')),
        loadOrgIndex: vi.fn(async () => index),
      }));
      expect(b.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('not_checked');
    });

    it('filters organization NPIs under a full-scope removal request', async () => {
      const lookupOrg = vi.fn((_i: OrgIndex, npi: string) => orgResult(npi, [ep(`https://${npi}.example/fhir`, 'ndh', null)]));
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG, ORG_B])), loadOrgIndex: vi.fn(async () => index), lookupOrg: lookupOrg as never,
        getOrgSuppressedNpis: vi.fn(async () => new Set([ORG_B])),
      }));
      expect(lookupOrg).toHaveBeenCalledTimes(1);
      expect(p.endpoints.map((e) => e.url)).toEqual([`https://${ORG}.example/fhir`]);
    });

    it('a failing org suppression lookup shows no endpoints and reach not checked', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd()), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [ep('https://a.example/fhir', 'ndh', null)])) as never,
        getOrgSuppressedNpis: vi.fn(async () => { throw new Error('x'); }),
      }));
      expect(p.endpoints).toEqual([]);
      expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.verdict).toBe('not_checked');
    });
  });

  describe('hidden organizations are removed from the whole profile', () => {
    const index = { index: fakeIndex(), stale: false, loadedAt: 0 };
    const roleOrgs = [
      { org_npi: ORG, org_name: 'Shown Clinic', active: true, new_patients: null },
      { org_npi: ORG_B, org_name: 'Hidden Clinic', active: true, new_patients: null },
    ];
    const rows = [
      row('2026-11-03', { role_orgs: [roleOrgs[0]] }),
      row('2026-12-10', { role_orgs: roleOrgs }),
    ];
    it('drops them from CMS roles and organizations, digest role_orgs and history', async () => {
      const cms = cmsInd([ORG, ORG_B]);
      if (cms.checked && cms.found && cms.kind === 'individual') cms.organizations = [{ id: ORG, name: 'Shown Clinic' }, { id: ORG_B, name: 'Hidden Clinic' }];
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index),
        lookupDigest: vi.fn(async () => ({ checked: true as const, rows })),
        getOrgSuppressedNpis: vi.fn(async () => new Set([ORG_B])),
      }));
      const text = JSON.stringify(p);
      expect(text).not.toContain(ORG_B);
      expect(text).not.toContain('Hidden Clinic');
      expect(p.affiliations_withheld).toBe(false);
    });
    it('drops an organization held under a UUID id when its NPI identifier is hidden', async () => {
      const UUID_HIDDEN = 'a1b2c3d4-0000-4000-8000-000000000001';
      const UUID_OTHER = 'a1b2c3d4-0000-4000-8000-000000000002';
      const cms = cmsInd([UUID_HIDDEN, UUID_OTHER]);
      if (cms.checked && cms.found && cms.kind === 'individual') {
        cms.organizations = [
          { id: UUID_HIDDEN, name: 'Uuid Hidden Clinic', identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: ORG_B }] },
          { id: UUID_OTHER, name: 'Uuid Other Clinic', identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: ORG }] },
        ];
      }
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index),
        getOrgSuppressedNpis: vi.fn(async () => new Set([ORG_B])),
      }));
      const text = JSON.stringify(p);
      expect(text).not.toContain('Uuid Hidden Clinic');
      expect(text).not.toContain(UUID_HIDDEN);
      expect(text).toContain('Uuid Other Clinic');
      if (p.cms.checked && p.cms.found && p.cms.kind === 'individual') {
        expect(p.cms.organizations).toHaveLength(1);
        expect(p.cms.roles).toHaveLength(1);
      }
    });
    it('drops an Organization-<NPI> id form of a hidden organization and its roles', async () => {
      const cms = cmsInd([ORG, ORG_B]);
      if (cms.checked && cms.found && cms.kind === 'individual') {
        cms.organizations = [{ id: `Organization-${ORG_B}`, name: 'Prefixed Hidden Clinic' }, { id: ORG, name: 'Shown Clinic' }];
        cms.roles = [
          { resourceType: 'PractitionerRole', active: true, organization: { reference: `Organization/Organization-${ORG_B}` } },
          { resourceType: 'PractitionerRole', active: true, organization: { reference: `Organization/${ORG}` } },
        ];
      }
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index),
        getOrgSuppressedNpis: vi.fn(async () => new Set([ORG_B])),
      }));
      expect(JSON.stringify(p)).not.toContain('Prefixed Hidden Clinic');
      if (p.cms.checked && p.cms.found && p.cms.kind === 'individual') expect(p.cms.roles).toHaveLength(1);
    });
    it('shows no affiliations and no organization history when the lookup fails', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG, ORG_B])), loadOrgIndex: vi.fn(async () => index),
        lookupDigest: vi.fn(async () => ({ checked: true as const, rows })),
        getOrgSuppressedNpis: vi.fn(async () => { throw new Error('x'); }),
      }));
      expect(p.affiliations_withheld).toBe(true);
      if (p.cms.checked && p.cms.found && p.cms.kind === 'individual') expect(p.cms.roles).toEqual([]);
      expect(JSON.stringify(p)).not.toContain('Hidden Clinic');
      expect(JSON.stringify(p)).not.toContain('Shown Clinic');
      expect(p.history?.entries.some((e) => e.changes.some((c) => c.field === 'affiliation'))).toBe(false);
    });
    it('a partial CMS read leaves reach unchecked because of the practices, not the index', async () => {
      const cms = cmsInd([ORG]);
      if (cms.checked && cms.found && cms.kind === 'individual') Object.assign(cms, { partial: true, roles_read: 'part' });
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      const r = p.record_check.rows.find((x) => x.fact === 'reachable')!;
      expect(r.verdict).toBe('not_checked');
      expect(r.summary).toBe('Not every practice for this provider could be read, so this was not checked.');
    });
    it('unread roles say the practices were not read; a missing location says nothing about practices', async () => {
      const at = async (over: Partial<CmsIndividual>) => {
        const cms = { ...(cmsInd(over.roles_read === 'unread' ? [] : [ORG]) as CmsIndividual), partial: true, ...over };
        const p = await ok(deps({ fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index), lookupOrg: (() => orgResult(ORG, [])) as never }));
        return p.record_check.rows.find((x) => x.fact === 'reachable')!;
      };
      expect(await at({ roles_read: 'unread', locations_read: 'unread' })).toMatchObject({
        verdict: 'not_checked', summary: 'The practices for this provider could not be read, so this was not checked.',
      });
      expect((await at({ locations_read: 'unread' })).verdict).toBe('none_found');
    });
    it('roles withheld because they could not be screened are not read as "none"', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG])), fetchNppes: vi.fn(async () => nppesFound('NPI-1')),
        getOrgSuppressedNpis: vi.fn(async () => { throw new Error('x'); }),
      }));
      expect(p.record_check.rows.find((x) => x.fact === 'new_patients')!.verdict).toBe('not_checked');
      expect(p.cms).toMatchObject({ roles: [], roles_read: 'unread' });
    });
    it('an unreadable index keeps the endpoint lookup wording', async () => {
      const p = await ok(deps({ fetchCms: vi.fn(async () => cmsInd([ORG])), loadOrgIndex: vi.fn(async () => { throw new Error('x'); }) }));
      expect(p.record_check.rows.find((x) => x.fact === 'reachable')!.summary).toMatch(/endpoint lookup could not be read/);
    });
    it('reach carries the endpoint file date', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG])), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => ({ ...orgResult(ORG, [ep('https://a.example/fhir', 'ndh', null)]), release_date: '2026-10-07' })) as never,
      }));
      expect(p.record_check.rows.find((r) => r.fact === 'reachable')?.sources[0].as_of).toBe('2026-10-07');
    });
  });

  describe('an organization: people and locations', () => {
    const REMOVED = '1234567802';
    const index = { index: fakeIndex(), stale: false, loadedAt: 0 };
    const full = <T,>(items: T[]) => ({ checked: true, complete: true, total: items.length, items });
    const paged = <T,>(items: T[], total: number | null) => ({ checked: true, complete: false, total, items });
    const someone = (npi: string | null, name: string | null, over: Partial<CmsPerson> = {}): CmsPerson => ({
      npi, name, active: true, specialties: [], npis_on_record: npi ? [npi] : [], ...over,
    });
    /** Check-digit validity is not needed here: these stand for people who stay on the list. */
    const crowd = (n: number) => Array.from({ length: n }, (_, i) => someone(String(3000000000 + i), `PERSON ${i}`));
    function org(over: Partial<CmsOrganization> = {}): CmsOrganization {
      return {
        checked: true, found: true, fetched_at: NOW, kind: 'organization',
        resource: { resourceType: 'Organization', id: `Organization-${ORG}`, name: 'EXAMPLE CLINIC', identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: ORG }] },
        staff: full<CmsPerson>([]), locations: full<Res>([]), partial: false, ...over,
      };
    }
    async function build(cms: CmsRecord, removed: string[] = [REMOVED], over: Partial<ProfileDeps> = {}) {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), fetchNppes: vi.fn(async () => nppesFound('NPI-2')),
        loadOrgIndex: vi.fn(async () => index), getSuppressedNpis: vi.fn(async () => new Set(removed)), ...over,
      }), ORG);
      if (!(p.cms.checked && p.cms.found && p.cms.kind === 'organization')) throw new Error('expected an organization');
      return { p, cms: p.cms, json: JSON.stringify(p) };
    }

    const confirmed = { getOrgSuppressedNpis: vi.fn(async () => new Set([REMOVED])) };

    it('organization practitioner list drops suppressed NPIs', async () => {
      const { cms, json } = await build(org({ staff: full([someone(NPI, 'PAT DOE'), someone(REMOVED, 'SAM ROE'), someone('2000000036', 'KIM POE')]) }));
      expect(cms.staff.items.map((s) => s.name)).toEqual(['PAT DOE', 'KIM POE']);
      expect(cms.staff.total).toBe(2);
      expect(json).not.toContain(REMOVED);
      expect(json).not.toContain('ROE');
      expect(json).not.toContain('npis_on_record');
    });

    it('an organization whose only role is a removed person is the same as one with no roles', async () => {
      const a = await build(org({ staff: full([someone(REMOVED, 'SAM ROE')]) }));
      const b = await build(org());
      expect(a.json).toBe(b.json);
    });

    it('a removal does not shorten a longer list, and the total stays the count CMS gives', async () => {
      const people = crowd(99);
      people.splice(3, 0, someone(REMOVED, 'SAM ROE'));
      const a = await build(org({ staff: paged(people, 658) }));
      const b = await build(org({ staff: paged(crowd(99), 658) }));
      expect(a.cms.staff.items).toHaveLength(50);
      expect(a.cms.staff).toMatchObject({ checked: true, complete: false, total: 658 });
      expect(a.json).toBe(b.json);
    });

    it('a whole list keeps everyone who is left, and counts them', async () => {
      const { cms } = await build(org({ staff: full([...crowd(60), someone(REMOVED, 'SAM ROE')]) }));
      expect(cms.staff.items).toHaveLength(60);
      expect(cms.staff.total).toBe(60);
    });

    it('a longer list that leaves nobody to show reads like a list that was not read', async () => {
      const unread = { checked: false, complete: false, total: null, items: [] };
      const a = await build(org({ staff: paged([someone(REMOVED, 'SAM ROE')], 120) }));
      const b = await build(org({ staff: unread, partial: true }));
      expect(a.json).toBe(b.json);
    });

    it('matches any NPI on the person or the role, and a second entry under the same name with no NPI', async () => {
      const { cms, json } = await build(org({ staff: full([
        someone(NPI, 'SAM ROE', { npis_on_record: [NPI, REMOVED] }),
        someone(null, 'Sam Roe'),
        someone(null, 'KIM POE'),
      ]) }));
      expect(cms.staff.items).toEqual([{ npi: null, name: 'KIM POE', active: true, specialties: [] }]);
      expect(json).not.toMatch(/roe/i);
    });

    it('a location named after a removed person keeps its address and loses the name', async () => {
      const at = { line: ['1 Test St'], city: 'Testville', state: 'PA', postalCode: '19000' };
      const { cms, json } = await build(org({
        staff: full([someone(REMOVED, 'SAM Q ROE')]),
        locations: full<Res>([
          { resourceType: 'Location', id: 'l1', name: 'ROE, SAM MD', description: 'Office of Sam Roe', address: at },
          { resourceType: 'Location', id: 'l2', name: 'SAMPLE ROAD OFFICE', address: at },
        ]),
      }), [REMOVED], confirmed);
      expect(json).not.toMatch(/\broe\b/i);
      expect(cms.locations.items).toEqual([
        { resourceType: 'Location', id: 'l1', address: at },
        { resourceType: 'Location', id: 'l2', name: 'SAMPLE ROAD OFFICE', address: at },
      ]);
    });

    it('a title, suffix or credential on either side does not hide the match, and other names of a location are screened too', async () => {
      const { cms, json } = await build(org({
        staff: full([someone(REMOVED, 'DR. SAM Q ROE JR., M.D.'), someone(null, 'Sam Roe'), someone(null, 'ROE, SAM DO')]),
        locations: full<Res>([{ resourceType: 'Location', id: 'l1', name: 'Sam Roe MD PC', alias: ['Office of Sam Roe', 'Test Street'] }]),
      }), [REMOVED], confirmed);
      expect(json).not.toMatch(/\broe\b/i);
      expect(cms.staff).toMatchObject({ total: 0, items: [] });
      expect(cms.locations.items).toEqual([{ resourceType: 'Location', id: 'l1', alias: ['Test Street'] }]);
      // A surname that is also a credential still counts as a name.
      const b = await build(org({ staff: full([someone(REMOVED, 'KIM L DO'), someone(null, 'Kim Do'), someone(null, 'Kim L Poe')]) }));
      expect(b.cms.staff.items.map((x) => x.name)).toEqual(['Kim L Poe']);
    });

    it('contact names on the organization record never leave the builder, and an identifier holding a removed NPI is dropped', async () => {
      const npiSystem = 'http://hl7.org/fhir/sid/us-npi';
      const { json } = await build(
        org({ resource: {
          resourceType: 'Organization', id: `Organization-${ORG}`, name: 'EXAMPLE CLINIC',
          identifier: [{ system: npiSystem, value: ORG }, { system: npiSystem, value: REMOVED }],
          contact: [{ name: { family: 'OFFICIAL', given: ['AUTHORIZED'] } }],
        } }),
        [REMOVED],
        { getOrgSuppressedNpis: vi.fn(async () => new Set([REMOVED])) },
      );
      expect(json).not.toContain(REMOVED);
      expect(json).not.toMatch(/contact|OFFICIAL/);
      expect(json).toContain(ORG);
    });

    it('an unconfirmed removal hides the person but not organization data', async () => {
      const ids = [{ system: 'x', value: ORG }, { system: 'x', value: REMOVED }];
      const { cms } = await build(org({ resource: { resourceType: 'Organization', id: 'o', identifier: ids }, staff: full([someone(REMOVED, 'SAM ROE')]) }));
      expect(cms.staff.items).toEqual([]);
      expect(cms.resource.identifier).toEqual(ids);
    });

    describe('free text on organization and location data', () => {
      const PLACE: Res = {
        resourceType: 'Location', id: 'l1', name: 'Sam Roe MD PC', description: 'Office of Sam Roe', alias: ['Dr Sam Roe', 'Test Street'],
        managingOrganization: { reference: `Organization/${ORG}`, display: 'SAM ROE MD PC' },
      };
      const record = () => org({
        resource: { resourceType: 'Organization', id: 'o', name: 'SAM ROE MD PC', alias: ['Roe, Sam', 'Testville Family Care'] },
        staff: full([someone(REMOVED, 'SAM ROE'), someone(null, 'Sam Roe')]), locations: full<Res>([PLACE]),
      });

      it('a confirmed removal clears the name everywhere but the legal name', async () => {
        const { cms } = await build(record(), [REMOVED], confirmed);
        expect(cms.staff.items).toEqual([]);
        expect(cms.locations.items).toEqual([{ resourceType: 'Location', id: 'l1', alias: ['Test Street'], managingOrganization: { reference: `Organization/${ORG}` } }]);
        expect(cms.resource).toEqual({ resourceType: 'Organization', id: 'o', name: 'SAM ROE MD PC', alias: ['Testville Family Care'] });
      });

      it('an unconfirmed removal touches the people and nothing else', async () => {
        const { cms } = await build(record(), [REMOVED]);
        expect(cms.staff.items).toEqual([]);
        expect(cms.locations.items).toEqual([PLACE]);
        expect(cms.resource).toEqual(record().resource);
      });
    });

    it('reads the removal list once and leaves the cached CMS record as it was', async () => {
      const cached = org({ staff: full([someone(REMOVED, 'SAM ROE')]) });
      const before = JSON.stringify(cached);
      const getSuppressedNpis = vi.fn(async () => new Set([REMOVED]));
      await build(cached, [], { getSuppressedNpis });
      expect(getSuppressedNpis).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(cached)).toBe(before);
    });

    it('reads CMS as an organization when NPPES says it is one', async () => {
      const fetchCms = vi.fn(async () => org() as CmsRecord);
      await build(org(), [], { fetchCms });
      expect(fetchCms).toHaveBeenCalledWith(ORG, 'organization');
      const individual = vi.fn(async () => cmsInd() as CmsRecord);
      await ok(deps({ fetchCms: individual, fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
      expect(individual).toHaveBeenCalledWith(NPI, undefined);
    });

    it('a cached CMS record is used without waiting for NPPES', async () => {
      vi.useFakeTimers();
      try {
        const fetchCms = vi.fn(async () => cmsMissing);
        const cachedCms = vi.fn(() => cmsInd());
        let answer: (n: NppesDetail) => void = () => undefined;
        const done = getProviderProfile(NPI, deps({ fetchCms, cachedCms, fetchNppes: () => new Promise<NppesDetail>((res) => (answer = res)) }));
        await vi.advanceTimersByTimeAsync(0);
        expect(cachedCms).toHaveBeenCalledWith(NPI);
        // Only the time limit on NPPES itself: the CMS read is not waiting for it.
        expect(vi.getTimerCount()).toBe(1);
        answer(nppesFound('NPI-1'));
        const out = await done;
        expect(out.status === 'ok' && out.profile.record_source.kind).toBe('live');
        expect(fetchCms).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a slow NPPES answer holds the CMS read for 700 ms at most', async () => {
      vi.useFakeTimers();
      try {
        const fetchCms = vi.fn(async () => org() as CmsRecord);
        let answer: (n: NppesDetail) => void = () => undefined;
        const done = getProviderProfile(ORG, deps({ fetchCms, fetchNppes: () => new Promise<NppesDetail>((res) => (answer = res)) }));
        await vi.advanceTimersByTimeAsync(699);
        expect(fetchCms).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(fetchCms).toHaveBeenCalledWith(ORG, undefined);
        answer(nppesFound('NPI-2'));
        expect((await done).status).toBe('ok');
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    const reachSummary = (p: Awaited<ReturnType<typeof ok>>) => p.record_check.rows.find((r) => r.fact === 'reachable')!.summary;

    it('an endpoint row that could not be screened speaks of the organization', async () => {
      const { p } = await build(org(), [], { getOrgSuppressedNpis: vi.fn(async () => { throw new Error('x'); }) });
      expect(reachSummary(p)).toBe('The endpoints of this organization could not be checked just now.');
    });

    it('a provider with no practice list read at all is told so', async () => {
      const p = await ok(deps({ fetchCms: vi.fn(async () => cmsDown), loadOrgIndex: vi.fn(async () => index) }));
      expect(reachSummary(p)).toBe('The practices for this provider could not be read, so this was not checked.');
    });
  });

  it('parity_gaps names only fields this profile does not show, each with its reason', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
    expect(p.parity_gaps.join(' ')).toMatch(/former affiliations/i);
    expect(p.parity_gaps.join(' ')).not.toMatch(/license numbers|other names|gender|fax|taxonomy/i);
    // A field, a colon and the reason.
    for (const g of [...PARITY_GAPS.individual, ...PARITY_GAPS.organization]) expect(g.split(':')).toHaveLength(2);
  });
});

describe('enrichment', () => {
  const cmsZip: CmsRecord = {
    ...(cmsInd() as CmsIndividual),
    resource: { resourceType: 'Practitioner', address: [{ postalCode: '02134-1234' }, { postalCode: '1234' }, { postalCode: '02134' }] },
    locations: [{ address: { postalCode: '15213' } }],
  };
  it('a suppressed NPI never reaches it', async () => {
    const d = deps({ getSuppressedNpis: vi.fn(async () => new Set([NPI])) });
    const out = await getProviderProfile(NPI, d);
    expect(out.status).toBe('suppressed');
    expect(d.lookupEnrichment).not.toHaveBeenCalled();
  });
  it('is called with five-digit ZIPs, leading zeros kept, deduplicated', async () => {
    const d = deps({
      fetchCms: vi.fn(async () => cmsZip),
      lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [row('2026-12-10', { zip5: '90210' })] })),
    });
    const out = await getProviderProfile(NPI, d);
    expect(out.status).toBe('ok');
    expect(d.lookupEnrichment).toHaveBeenCalledWith(NPI, ['02134', '15213', '90210'], expect.any(Array));
    if (out.status === 'ok') expect(out.profile.enrichment).toEqual({ configured: false });
  });
  it('a late or failing read settles to configured, not checked', async () => {
    const d = deps({ fetchCms: vi.fn(async () => cmsInd()), lookupEnrichment: vi.fn(async () => { throw new Error('x'); }) });
    const out = await getProviderProfile(NPI, d);
    if (out.status !== 'ok') throw new Error(out.status);
    expect(out.profile.enrichment).toEqual({ configured: true, checked: false });
  });
  it('candidateZips adds every address ZIP of the newest digest row, which an archived header shows', () => {
    const latest = row('2026-12-10', {
      zip5: '15213',
      addresses: [
        { use: 'work', type: 'physical', line: ['1 Main St'], city: 'Town', state: 'MA', postal_code: '02134-1234' },
        { use: null, type: 'postal', line: [], city: null, state: null, postal_code: '1234' },
        { use: null, type: null, line: [], city: null, state: null, postal_code: null },
      ],
    });
    const older = row('2026-10-07', { addresses: [{ use: null, type: null, line: [], city: null, state: null, postal_code: '90210' }] });
    const z = candidateZips(cmsMissing, { checked: false, fetched_at: NOW, page_url: '' }, { checked: true, rows: [older, latest] });
    expect(z).toEqual(['15213', '02134']);
  });
  it('an archived profile looks up the ZIP its header shows, from the address and not zip5', async () => {
    const latest = row('2026-12-10', {
      zip5: '15213',
      addresses: [{ use: 'work', type: 'physical', line: ['1 Main St'], city: 'Boston', state: 'MA', postal_code: '02134-1111' }],
    });
    const d = deps({ lookupDigest: vi.fn(async () => ({ checked: true as const, rows: [latest] })) });
    const p = await ok(d);
    expect(p.record_source.kind).toBe('archive');
    const zip = buildProfileView(p).header.zip;
    expect(zip).toBe('02134');
    const zips = (d.lookupEnrichment as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as string[];
    expect(zips).toContain(zip);
  });
  it('enrichment and endpoints are read at the same time', async () => {
    let releaseEnrichment: () => void = () => {};
    const gate = new Promise<void>((res) => { releaseEnrichment = res; });
    const lookupOrg = vi.fn(() => ({ npi: ORG, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' }));
    const d = deps({
      fetchCms: vi.fn(async () => cmsInd()),
      lookupEnrichment: vi.fn(async () => { await gate; return { configured: false as const }; }),
      lookupOrg,
    });
    const out = getProviderProfile(NPI, d);
    // The endpoint lookup runs while the enrichment read is still open.
    await vi.waitFor(() => expect(lookupOrg).toHaveBeenCalled());
    releaseEnrichment();
    expect((await out).status).toBe('ok');
  });
  it('candidateZips drops blanks and non-ZIPs', () => {
    const z = candidateZips(cmsMissing, { checked: false, fetched_at: NOW, page_url: '' }, { checked: true, rows: [row('2026-12-10', { zip5: '' })] });
    expect(z).toEqual([]);
  });
});
