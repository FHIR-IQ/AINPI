/**
 * One provider and one organization, built through the real profile builder.
 * Synthetic, check-digit-valid NPIs and made-up names only. No network.
 */
import { getProviderProfile, type ProfileDeps, type ProviderProfile } from '@/lib/provider-profile';
import type { CmsIndividual, CmsOrganization, CmsPerson, CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { DigestRow } from '@/lib/provider-digest';
import type { ExclusionHit, ExclusionLookup, ExclusionSource } from '@/lib/exclusions-index';

export const NPI = '1234567893';
export const ORG = '2000000002';
export const ORG_B = '2000000010';
export const REMOVED = '1234567802';
export const NOW = '2026-12-15T12:00:00.000Z';

export type Res = Record<string, unknown>;
export type NppesFound = Extract<NppesDetail, { found: true }>;

export const npiId = (value: string): Res => ({ system: 'http://hl7.org/fhir/sid/us-npi', value });
export const place = (id: string, street: string, over: Res = {}): Res => ({
  resourceType: 'Location', id, address: { line: [street], city: 'Testville', state: 'PA', postalCode: '19000' }, ...over,
});
export const role = (org: string | null, over: Res = {}): Res => ({
  resourceType: 'PractitionerRole', active: true, ...(org ? { organization: { reference: `Organization/${org}` } } : {}), ...over,
});
export const refs = (type: string, ...ids: string[]) => ids.map((id) => ({ reference: `${type}/${id}` }));
export const direct = (id: string, address: string, over: Res = {}): Res => ({
  resourceType: 'Endpoint', id, status: 'active', connectionType: { code: 'direct-project' }, address, ...over,
});

export function cmsPerson(over: Partial<CmsIndividual> = {}, resource: Res = {}): CmsIndividual {
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'individual',
    resource: { resourceType: 'Practitioner', id: NPI, identifier: [npiId(NPI)], name: [{ use: 'official', family: 'EXAMPLE', given: ['JANE'] }], ...resource },
    roles: [], organizations: [], locations: [], endpoints: [], partial: false, roles_read: 'whole', locations_read: 'whole', ...over,
  };
}
export const whole = <T,>(items: T[]) => ({ checked: true, complete: true, total: items.length, items });
export const worker = (npi: string | null, name: string | null): CmsPerson => ({ npi, name, active: true, specialties: [], npis_on_record: npi ? [npi] : [] });
export function cmsOrg(over: Partial<CmsOrganization> = {}, resource: Res = {}): CmsOrganization {
  return {
    checked: true, found: true, fetched_at: NOW, kind: 'organization',
    resource: { resourceType: 'Organization', id: ORG, name: 'EXAMPLE CLINIC', identifier: [npiId(ORG)], ...resource },
    staff: whole<CmsPerson>([]), locations: whole<Res>([]), partial: false, ...over,
  };
}
export function nppes(over: Partial<NppesFound> = {}): NppesDetail {
  return {
    checked: true, found: true, fetched_at: NOW, page_url: 'https://npiregistry.example/x', enumeration_type: 'NPI-1', status: 'A',
    name: { first: 'JANE', middle: null, last: 'EXAMPLE', type: null }, credential: null, other_names: [], enumeration_date: null,
    last_updated: null, practice_location: null, primary_taxonomy: null, organization_name: null, license_states: [], ...over,
  };
}
export const nppesOrg = (over: Partial<NppesFound> = {}) =>
  nppes({ enumeration_type: 'NPI-2', name: { first: null, middle: null, last: null, type: null }, organization_name: 'EXAMPLE CLINIC', ...over });
export function digestRow(over: Partial<DigestRow> = {}): DigestRow {
  return {
    npi: NPI, release_date: '2026-12-10', kind: 'individual', active: true, names: [], addresses: [], taxonomy_codes: [], role_orgs: [],
    new_patients: null, identity_verified: null, medicare_enrolled: null, medicare_groups: [], medicare_accepts_assignment: null,
    telehealth: null, gender: null, credentials: [], family_norm: null, given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null, ...over,
  };
}
export const digest = (...rows: DigestRow[]) => ({ lookupDigest: async () => ({ checked: true as const, rows }) });
export const archived = (org_npi: string | null, org_name: string | null, active: boolean | null = true) => ({ org_npi, org_name, active, new_patients: null });
export const fhirAt = (url: string) => ({
  lookupOrg: ((_i: unknown, npi: string) => ({
    npi, found: true, names: [], state: null, states: [], release_date: '', notes: '',
    endpoints: [{ base_url: url, vendor: null, source: 'ndh', sources: ['ndh'], ndh: null, vendor_file: null }],
  })) as never,
});

/** Both exclusion lists read, each with its own date; current unless a test says otherwise. */
export const lists = (hits: ExclusionHit[] = [], over: { leie?: ExclusionSource; sam?: ExclusionSource } = {}): ExclusionLookup => ({
  checked: true, hits, generated_at: NOW,
  sources: { leie: { as_of: '2026-12-14', current: true }, sam: { as_of: '2026-12-01', current: true }, ...over },
});
export const OLD_SAM: ExclusionSource = { as_of: '2026-04-30', current: false };
export const OLD_LEIE: ExclusionSource = { as_of: '2026-09-01', current: false };
export const exclusionHit = (source: 'leie' | 'sam', over: Partial<ExclusionHit> = {}): ExclusionHit => ({
  source, date: '2020-01-01', excl_type: null, sam_first: null, sam_last: null, sam_agency: null, sam_name: null, ...over,
});

export async function buildProfile(cms: CmsRecord, over: Partial<ProfileDeps> = {}): Promise<ProviderProfile> {
  const org = cms.checked && cms.found && cms.kind === 'organization';
  const out = await getProviderProfile(org ? ORG : NPI, {
    getSuppressedNpis: async () => new Set<string>(),
    getOrgSuppressedNpis: async () => new Set<string>(),
    cachedCms: () => undefined,
    fetchCms: async () => cms,
    fetchNppes: async () => (org ? nppesOrg() : nppes()),
    lookupDigest: async () => ({ checked: true, rows: [] }),
    lookupExclusions: async () => lists(),
    loadOrgIndex: async () => ({ index: {} as never, stale: false, loadedAt: 0 }),
    lookupOrg: (_i, npi) => ({ npi, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' }),
    now: () => NOW,
    ...over,
  });
  if (out.status !== 'ok') throw new Error('fixture: ' + out.status);
  return out.profile;
}
/** The confirmed removal of one person, as both lists carry it. */
export const removal = (...npis: string[]): Partial<ProfileDeps> => ({
  getSuppressedNpis: async () => new Set(npis),
  getOrgSuppressedNpis: async () => new Set(npis),
});
export const screenDown: Partial<ProfileDeps> = { getOrgSuppressedNpis: async () => { throw new Error('x'); } };
