/**
 * Per-NPI digest history from `cms_npd.provider_npi_digest` (one row per NPI
 * per CMS release; schema in analysis/provider_digest.py, loaded by
 * analysis/publish_provider_digest.py). Partitioned by release_date and
 * clustered by npi, so an `npi = @npi` lookup is a capped clustered read.
 *
 * `lookupDigest` never throws. A query failure is `{ checked: false }`, which
 * is not a "no history" answer. Only checked results are cached.
 */
import { getDatasetId, getProjectId, queryBigQuery } from '@/lib/bigquery';

export const PROFILE_MAX_BYTES = 1_000_000_000;
export const DIGEST_CACHE_MAX = 5000;
const DIGEST_TTL_MS = 24 * 60 * 60 * 1000;

export interface DigestName { use: string | null; family: string | null; given: string[]; period_end: string | null }
export interface DigestAddress {
  use: string | null; type: string | null; line: string[];
  city: string | null; state: string | null; postal_code: string | null;
}
export interface DigestRoleOrg { org_npi: string | null; org_name: string | null; active: boolean | null; new_patients: boolean | null }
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
  taxonomy_codes: string[];
  role_orgs: DigestRoleOrg[] | null;
  new_patients: boolean | null;
  identity_verified: boolean | null;
  medicare_enrolled: boolean | null;
  medicare_groups: DigestMedicareGroup[] | null;
  medicare_accepts_assignment: string | null;
  telehealth: boolean | null;
  gender: string | null;
  credentials: string[];
  family_norm: string | null;
  given_norm: string | null;
  state: string | null;
  city: string | null;
  zip5: string | null;
  lat: number | null;
  lng: number | null;
}

export type DigestLookup = { checked: false } | { checked: true; rows: DigestRow[] }; // oldest first

export function digestSql(project: string, dataset: string): string {
  return (
    'SELECT npi, release_date, kind, active, names_json, addresses_json, taxonomy_codes, ' +
    'role_orgs_json, new_patients, identity_verified, medicare_enrolled, medicare_groups_json, ' +
    'medicare_accepts_assignment, telehealth, gender, credentials, family_norm, given_norm, ' +
    'state, city, zip5, lat, lng ' +
    `FROM \`${project}.${dataset}.provider_npi_digest\` ` +
    'WHERE npi = @npi ORDER BY release_date'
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
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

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
    role_orgs: parseJsonArray<DigestRoleOrg>(r.role_orgs_json),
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

const cache = new Map<string, { at: number; value: DigestLookup & { checked: true } }>();
const inflight = new Map<string, Promise<DigestLookup>>();

async function fetchDigest(npi: string): Promise<DigestLookup> {
  try {
    const raw = await queryBigQuery<Record<string, unknown>>(
      digestSql(getProjectId(), getDatasetId()),
      { npi },
      { maximumBytesBilled: PROFILE_MAX_BYTES },
    );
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
  const hit = cache.get(npi);
  if (hit && Date.now() - hit.at < DIGEST_TTL_MS) return hit.value;
  let p = inflight.get(npi);
  if (!p) {
    p = fetchDigest(npi).finally(() => inflight.delete(npi));
    inflight.set(npi, p);
  }
  return p;
}
