/**
 * Per-NPI digest history from `cms_npd.provider_npi_digest` (one row per NPI
 * per CMS release; schema in analysis/provider_digest.py, loaded by
 * analysis/publish_provider_digest.py). Partitioned by npi_bucket (a range
 * partition) and clustered by npi, so a lookup that filters on both reads one
 * bucket. Filtering on npi alone billed about 300 MB across five releases.
 *
 * `lookupDigest` never throws. A query failure is `{ checked: false }`, which
 * is not a "no history" answer. Only checked results are cached.
 */
import { getDatasetId, getProjectId, queryBigQuery } from '@/lib/bigquery';
import { LOAD_ABORT_MS, withDeadline } from '@/lib/deadline';
import { NPI_BUCKETS } from '@/lib/npi-buckets';
import { allowProfileQuery } from '@/lib/profile-ceiling';

/** Re-exported for callers and the Python pin test; defined in `npi-buckets.ts`. */
export { NPI_BUCKETS };

export const PROFILE_MAX_BYTES = 1_000_000_000;
export const DIGEST_CACHE_MAX = 5000;

/** MOD(SAFE_CAST(npi AS INT64), NPI_BUCKETS); null where the cast would be NULL. */
export function npiBucket(npi: string): number | null {
  if (!/^\d{1,15}$/.test(npi)) return null;
  return Number(npi) % NPI_BUCKETS;
}
/**
 * Releases loaded into `cms_npd.provider_npi_digest`, oldest first. Add a date
 * here when a release is loaded into the table, or history cannot tell
 * "absent from that release" from "release not loaded".
 */
export const DIGEST_RELEASES: readonly string[] = ['2026-05-08', '2026-08-20', '2026-10-07', '2026-11-03', '2026-12-10'];
const DIGEST_TTL_MS = 24 * 60 * 60 * 1000;

export interface DigestName { use: string | null; family: string | null; given: string[]; period_end: string | null }
export interface DigestAddress {
  use: string | null; type: string | null; line: string[];
  city: string | null; state: string | null; postal_code: string | null;
}
export interface DigestRoleOrg {
  org_npi: string | null;
  org_name: string | null;
  active: boolean | null;
  new_patients: boolean | null;
  /**
   * The next three are in rows built since 2026-12-19, which is the 2026-12-10
   * release only; older releases were not rebuilt. A missing key is unknown,
   * never "none". null is "none shown": the record states none (no
   * `period.start`, no `partOf`, or a `partOf` that names nothing in the same
   * release), or the parent was withheld by a removal request or its name was
   * only a social security number. The two cases read the same on purpose.
   * `period_start` is `PractitionerRole.period.start` as an ISO date
   * (YYYY, YYYY-MM or YYYY-MM-DD). `parent_npi` and `parent_name` are the
   * organization the role's organization names in `Organization.partOf`.
   */
  period_start?: string | null;
  parent_npi?: string | null;
  parent_name?: string | null;
  /**
   * Written only where it applies (absent everywhere else, on every release):
   * 'reference' when `org_name` is the role reference's own `display`, for a
   * role that names its organization with no reference and so no NPI.
   */
  org_name_from?: 'reference';
  /**
   * Written only where it applies: on an entry whose organization reference
   * gives neither a name nor an NPI in the release, the number (1..n, per row)
   * of that distinct reference, so a reader counts organizations, not roles.
   * The reference itself is never stored.
   */
  unnamed_org?: number;
}

const ROLE_ORG_OPTIONAL = ['period_start', 'parent_npi', 'parent_name'] as const;

/**
 * Entries as stored, except that an optional key holding anything but a
 * string or null is dropped: a malformed value is unknown, not "none". A row
 * from a release built before these keys existed comes back unchanged.
 */
export function parseRoleOrgs(v: unknown): DigestRoleOrg[] | null {
  const list = parseJsonArray<DigestRoleOrg>(v);
  if (!list) return null;
  return list.map((o) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
    const badFrom = 'org_name_from' in o && o.org_name_from !== 'reference';
    const badNo = 'unnamed_org' in o && !(Number.isInteger(o.unnamed_org) && (o.unnamed_org as number) > 0);
    if (!badFrom && !badNo && !ROLE_ORG_OPTIONAL.some((k) => k in o && o[k] !== null && typeof o[k] !== 'string')) return o;
    const out: DigestRoleOrg = { ...o };
    for (const k of ROLE_ORG_OPTIONAL) if (k in out && out[k] !== null && typeof out[k] !== 'string') delete out[k];
    if (badFrom) delete out.org_name_from;
    if (badNo) delete out.unnamed_org;
    return out;
  });
}
export interface DigestMedicareGroup {
  org_pac_id: string | null; org_name: string | null; city: string | null;
  state: string | null; zip: string | null; specialty: string | null;
}

export interface DigestRow {
  npi: string;
  release_date: string; // YYYY-MM-DD
  kind: 'individual' | 'organization' | string;
  active: boolean | null;
  /** null when the JSON column was missing or malformed on this row. */
  names: DigestName[] | null;
  addresses: DigestAddress[] | null;
  /** null when the column was not an array of strings. */
  taxonomy_codes: string[] | null;
  role_orgs: DigestRoleOrg[] | null;
  new_patients: boolean | null;
  identity_verified: boolean | null;
  medicare_enrolled: boolean | null;
  medicare_groups: DigestMedicareGroup[] | null;
  medicare_accepts_assignment: string | null;
  telehealth: boolean | null;
  gender: string | null;
  credentials: string[] | null;
  family_norm: string | null;
  given_norm: string | null;
  state: string | null;
  city: string | null;
  zip5: string | null;
  lat: number | null;
  lng: number | null;
}

/**
 * `refused`: the daily ceiling stopped the query, so nothing was asked. Any
 * other `checked: false` is a query that failed or was late.
 */
export type DigestLookup = { checked: false; refused?: true } | { checked: true; rows: DigestRow[] }; // oldest first

export function digestSql(project: string, dataset: string): string {
  return (
    'SELECT npi, release_date, kind, active, names_json, addresses_json, taxonomy_codes, ' +
    'role_orgs_json, new_patients, identity_verified, medicare_enrolled, medicare_groups_json, ' +
    'medicare_accepts_assignment, telehealth, gender, credentials, family_norm, given_norm, ' +
    'state, city, zip5, lat, lng ' +
    `FROM \`${project}.${dataset}.provider_npi_digest\` ` +
    'WHERE npi_bucket = @npi_bucket AND npi = @npi ORDER BY release_date'
  );
}

function parseJsonArray<T>(v: unknown): T[] | null {
  if (typeof v !== 'string') return null;
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? (x as T[]) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** A non-array (including the RECORD{list} shape) or a non-string element is malformed: null, never []. */
const strList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;

/** DATE comes back as a BigQueryDate ({ value: 'YYYY-MM-DD' }) or a string. */
function dateOf(v: unknown): string {
  if (typeof v === 'string') return v.slice(0, 10);
  if (v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string') {
    return (v as { value: string }).value.slice(0, 10);
  }
  return '';
}

export function parseDigestRow(r: Record<string, unknown>): DigestRow {
  return {
    npi: String(r.npi),
    release_date: dateOf(r.release_date),
    kind: str(r.kind) ?? '',
    active: bool(r.active),
    names: parseJsonArray<DigestName>(r.names_json),
    addresses: parseJsonArray<DigestAddress>(r.addresses_json),
    taxonomy_codes: strList(r.taxonomy_codes),
    role_orgs: parseRoleOrgs(r.role_orgs_json),
    new_patients: bool(r.new_patients),
    identity_verified: bool(r.identity_verified),
    medicare_enrolled: bool(r.medicare_enrolled),
    medicare_groups: parseJsonArray<DigestMedicareGroup>(r.medicare_groups_json),
    medicare_accepts_assignment: str(r.medicare_accepts_assignment),
    telehealth: bool(r.telehealth),
    gender: str(r.gender),
    credentials: strList(r.credentials),
    family_norm: str(r.family_norm),
    given_norm: str(r.given_norm),
    state: str(r.state),
    city: str(r.city),
    zip5: str(r.zip5),
    lat: num(r.lat),
    lng: num(r.lng),
  };
}

/** How long the ceiling check may take. Past it the query is allowed, as when the counter cannot be read. */
export const CEILING_CHECK_MS = 2000;

const cache = new Map<string, { at: number; value: DigestLookup & { checked: true } }>();
const inflight = new Map<string, Promise<DigestLookup>>();

async function fetchDigest(npi: string, bucket: number): Promise<DigestLookup> {
  try {
    // The ceiling check and the query share one limit, so this in-flight entry never outlives LOAD_ABORT_MS.
    const raw = await withDeadline(async () => {
      // Counted here, so a cache hit or a joined in-flight query never uses it. A check that fails or
      // is late allows the query (fail open), as a counter that cannot be read does.
      const allowed = await withDeadline(() => allowProfileQuery(), CEILING_CHECK_MS).catch(() => true);
      if (!allowed) return null;
      return queryBigQuery<Record<string, unknown>>(
        digestSql(getProjectId(), getDatasetId()),
        { npi, npi_bucket: bucket },
        { maximumBytesBilled: PROFILE_MAX_BYTES },
      );
    }, LOAD_ABORT_MS);
    if (raw === null) return { checked: false, refused: true }; // a refusal is not cached
    const value = { checked: true as const, rows: raw.map(parseDigestRow) };
    cache.delete(npi);
    cache.set(npi, { at: Date.now(), value });
    while (cache.size > DIGEST_CACHE_MAX) {
      const oldest = cache.keys().next().value as string;
      cache.delete(oldest);
    }
    return value;
  } catch {
    // No error detail: BigQuery messages can echo query parameters (an NPI).
    console.error('provider digest lookup failed');
    return { checked: false };
  }
}

export async function lookupDigest(npi: string): Promise<DigestLookup> {
  const bucket = npiBucket(npi);
  if (bucket === null) return { checked: false };
  const hit = cache.get(npi);
  if (hit && Date.now() - hit.at < DIGEST_TTL_MS) return hit.value;
  let p = inflight.get(npi);
  if (!p) {
    p = fetchDigest(npi, bucket).finally(() => inflight.delete(npi));
    inflight.set(npi, p);
  }
  return p;
}
