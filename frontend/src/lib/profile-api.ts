/**
 * The provider profile as /api/npd/search?npi= returns it. Pure.
 *
 * By default the answer carries CMS's raw FHIR records as counts, not as
 * records: the read state (checked, fetched_at, roles_read, partial) stays,
 * and every list keeps how many entries were read, under `*_omitted` keys, so
 * an omitted list can never read as an empty one. The raw records were most of
 * the answer (1.77 MB of 1.87 MB for a person linked to 63 organizations,
 * 2026-12-20), and CMS serves them itself. `include=cms` returns them to a
 * caller with an API key, charged RAW_UNIT_BYTES at a time (rawCmsUnits).
 *
 * The /provider/<npi> page builds from the full profile on the server and is
 * not affected.
 */
import type { CmsRecord } from '@/lib/cms-fhir';
import type { ProviderProfile } from '@/lib/provider-profile';

/** One rate-limit unit per this many bytes of raw CMS records, rounded up. */
export const RAW_UNIT_BYTES = 256 * 1024;

export const INCLUDE_CMS_NEEDS_KEY =
  'include=cms returns CMS\'s raw FHIR records and needs an API key. Without it the profile is returned with those records counted, not included. The same records are on CMS\'s own API, https://directory.cms.gov/fhir.';

/** What `include` asked for. Unknown values are ignored, as in most APIs that take `include`. */
export function wantsRawCms(include: string | null): boolean {
  return (include ?? '').split(',').some((v) => v.trim().toLowerCase() === 'cms');
}

type Res = Record<string, unknown>;

function rawParts(cms: CmsRecord): Res[][] {
  if (!(cms.checked && cms.found)) return [];
  if (cms.kind === 'individual') return [[cms.resource], cms.roles, cms.organizations, cms.locations, cms.endpoints];
  return [[cms.resource], cms.locations.items];
}

/** Units to charge for returning the raw records: at least 1 when there are any. */
export function rawCmsUnits(cms: CmsRecord): number {
  const bytes = rawParts(cms).reduce((n, list) => n + list.reduce((m, r) => m + JSON.stringify(r).length, 0), 0);
  return bytes === 0 ? 0 : Math.ceil(bytes / RAW_UNIT_BYTES);
}

/** The CMS part of the default answer: read state and counts, no raw records. */
export function cmsCounts(cms: CmsRecord): Record<string, unknown> {
  if (!(cms.checked && cms.found)) return cms;
  if (cms.kind === 'individual') {
    const { resource: _r, roles, organizations, locations, endpoints, ...state } = cms;
    return {
      ...state,
      raw_records: 'omitted',
      roles_omitted: roles.length,
      organizations_omitted: organizations.length,
      locations_omitted: locations.length,
      endpoints_omitted: endpoints.length,
    };
  }
  const { resource: _r, locations, ...state } = cms;
  const { items, ...listState } = locations;
  return { ...state, raw_records: 'omitted', locations: { ...listState, items_omitted: items.length } };
}

/** A profile as the API returns it: `cms` is the full record or its counted form. */
export type ApiProfile = Omit<ProviderProfile, 'cms'> & { cms: CmsRecord | Record<string, unknown> };

/** The profile the API returns: whole with include=cms (keyed callers only), else with CMS's raw records counted. */
export function apiProfile(profile: ProviderProfile, includeRawCms: boolean): ApiProfile {
  return includeRawCms ? profile : { ...profile, cms: cmsCounts(profile.cms) };
}
