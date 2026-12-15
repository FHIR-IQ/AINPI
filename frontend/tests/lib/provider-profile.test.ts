import { describe, expect, it, vi } from 'vitest';
import { getProviderProfile, type ProfileDeps } from '@/lib/provider-profile';
import { DIGEST_RELEASES, type DigestRow } from '@/lib/provider-digest';
import type { CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { OrgIndex } from '@/lib/org-lookup';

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
    organizations: [], locations: [], endpoints: [], partial: false,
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
const noHits = { checked: true as const, hits: [], generated_at: NOW };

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

  it('cms_page_url uses the NPI for individuals and the search page for organizations', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
    expect(p.cms_page_url).toBe(`https://directory.cms.gov/provider/${NPI}`);
    const o = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-2')) }), ORG);
    expect(o.cms_page_url).toBe('https://directory.cms.gov/search');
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
      const partial = { ...(cmsInd() as Extract<CmsRecord, { found: true }>), partial: true };
      const p = await ok(deps({
        fetchCms: vi.fn(async () => partial), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      expect(reachVerdict(p)).toBe('not_checked');
    });

    it('a partial CMS record that does reach an endpoint keeps it', async () => {
      const partial = { ...(cmsInd() as Extract<CmsRecord, { found: true }>), partial: true };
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
      if (cms.checked && cms.found) cms.organizations = [{ id: ORG, name: 'Shown Clinic' }, { id: ORG_B, name: 'Hidden Clinic' }];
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
      if (cms.checked && cms.found) {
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
      if (p.cms.checked && p.cms.found) {
        expect(p.cms.organizations).toHaveLength(1);
        expect(p.cms.roles).toHaveLength(1);
      }
    });
    it('drops an Organization-<NPI> id form of a hidden organization and its roles', async () => {
      const cms = cmsInd([ORG, ORG_B]);
      if (cms.checked && cms.found) {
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
      if (p.cms.checked && p.cms.found) expect(p.cms.roles).toHaveLength(1);
    });
    it('shows no affiliations and no organization history when the lookup fails', async () => {
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cmsInd([ORG, ORG_B])), loadOrgIndex: vi.fn(async () => index),
        lookupDigest: vi.fn(async () => ({ checked: true as const, rows })),
        getOrgSuppressedNpis: vi.fn(async () => { throw new Error('x'); }),
      }));
      expect(p.affiliations_withheld).toBe(true);
      if (p.cms.checked && p.cms.found) expect(p.cms.roles).toEqual([]);
      expect(JSON.stringify(p)).not.toContain('Hidden Clinic');
      expect(JSON.stringify(p)).not.toContain('Shown Clinic');
      expect(p.history?.entries.some((e) => e.changes.some((c) => c.field === 'affiliation'))).toBe(false);
    });
    it('a partial CMS read leaves reach unchecked because of the practices, not the index', async () => {
      const cms = cmsInd([ORG]);
      if (cms.checked && cms.found) cms.partial = true;
      const p = await ok(deps({
        fetchCms: vi.fn(async () => cms), loadOrgIndex: vi.fn(async () => index),
        lookupOrg: (() => orgResult(ORG, [])) as never,
      }));
      const r = p.record_check.rows.find((x) => x.fact === 'reachable')!;
      expect(r.verdict).toBe('not_checked');
      expect(r.summary).toBe('Not every practice for this provider could be read, so this was not checked.');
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

  it('parity_gaps names the fields CMS shows from data it does not publish', async () => {
    const p = await ok(deps({ fetchNppes: vi.fn(async () => nppesFound('NPI-1')) }));
    expect(p.parity_gaps.join(' ')).toMatch(/former affiliations/i);
    expect(p.parity_gaps.join(' ')).toMatch(/license numbers/i);
    expect(p.parity_gaps.join(' ')).toMatch(/active/i);
  });
});
