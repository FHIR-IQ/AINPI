/**
 * The one provider-profile builder, shared by the page, the API and the MCP
 * tool. Every source is one of three states (found, not found, not checked);
 * a source that throws or times out is "not checked", never "not found".
 * The only throw is the suppression lookup: that fails closed.
 */
import { fetchCmsRecord, resourceNpis, type CmsRecord } from '@/lib/cms-fhir';
import { fetchNppesDetail, type NppesDetail } from '@/lib/nppes-crosscheck';
import { DIGEST_RELEASES, lookupDigest, type DigestLookup, type DigestRow } from '@/lib/provider-digest';
import { lookupExclusions, type ExclusionLookup } from '@/lib/exclusions-index';
import { buildHistory, type History } from '@/lib/provider-history';
import { buildRecordCheck, type RecordCheck, type RecordCheckInput } from '@/lib/record-check';
import { loadOrgIndex } from '@/lib/org-index';
import {
  lookupOrganization,
  VENDOR_NPI_LIST_THRESHOLD,
  type LoadedIndex,
  type OrgIndex,
  type OrgLookupResult,
} from '@/lib/org-lookup';
import { getOrgSuppressedNpis, getSuppressedNpis, isValidNpi } from '@/lib/suppression';

export type EndpointTier = 'deterministic' | 'inferred';

export interface ProviderProfile {
  npi: string;
  kind: 'individual' | 'organization';
  /**
   * `live`: the CMS FHIR API was read just now and has the record.
   * `archive`: the newest digest release, used when the live read failed or
   * CMS has no current record.
   * `none`: neither supplied a record; the page rests on NPPES alone.
   */
  record_source:
    | { kind: 'live'; fetched_at: string }
    | { kind: 'archive'; release: string; reason: string }
    | { kind: 'none'; reason: string };
  cms: CmsRecord;
  nppes: NppesDetail;
  exclusions: ExclusionLookup;
  digest: DigestLookup;
  history: History | null;
  record_check: RecordCheck;
  endpoints: { url: string; source: string; tier: string }[];
  /** True when the org-suppression list could not be read, so no affiliation is shown. */
  affiliations_withheld: boolean;
  /** Fields the CMS page shows from data it does not publish (spec "Parity gap"). */
  parity_gaps: string[];
  cms_page_url: string;
}

export type ProfileOutcome =
  | { status: 'invalid' }
  | { status: 'suppressed' }
  | { status: 'not_found' }
  | { status: 'ok'; profile: ProviderProfile };

export interface ProfileDeps {
  getSuppressedNpis: () => Promise<Set<string>>;
  getOrgSuppressedNpis: () => Promise<Set<string>>;
  fetchCms: (npi: string) => Promise<CmsRecord>;
  fetchNppes: (npi: string) => Promise<NppesDetail>;
  lookupDigest: (npi: string) => Promise<DigestLookup>;
  lookupExclusions: (npi: string) => Promise<ExclusionLookup>;
  loadOrgIndex: () => Promise<LoadedIndex>;
  lookupOrg: (index: OrgIndex, npi: string) => OrgLookupResult;
  now: () => string;
}

const defaultDeps: ProfileDeps = {
  getSuppressedNpis,
  getOrgSuppressedNpis,
  fetchCms: (npi) => fetchCmsRecord(npi),
  fetchNppes: fetchNppesDetail,
  lookupDigest,
  lookupExclusions,
  loadOrgIndex,
  lookupOrg: (index, npi) => lookupOrganization(index, npi),
  now: () => new Date().toISOString(),
};

export const PARITY_GAPS = [
  'Former affiliations with dates: the CMS page shows these from data it does not publish.',
  'Active flags on affiliations: the CMS page shows these from data it does not publish.',
  'License numbers: the CMS page shows these from data it does not publish.',
];

const CMS_PAGE = 'https://directory.cms.gov';
// The organization page path is not confirmed anywhere in this repo, so
// organizations link to the CMS search page rather than a guessed URL.
const CMS_ORG_PAGE = `${CMS_PAGE}/search`;

/** A rejected dep is "not checked". */
async function settle<T>(call: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await call();
  } catch {
    return fallback;
  }
}

const TIER_RANK: Record<EndpointTier, number> = { deterministic: 0, inferred: 1 };

function tierOf(e: OrgLookupResult['endpoints'][number]): EndpointTier {
  if (e.source !== 'vendor_file') return 'deterministic';
  const n = e.vendor_file?.npis_on_url ?? null;
  // An unknown list length is not shown as deterministic.
  return n !== null && n <= VENDOR_NPI_LIST_THRESHOLD ? 'deterministic' : 'inferred';
}

function orgNpiOfRef(reference: unknown): string | null {
  if (typeof reference !== 'string') return null;
  const m = /(?:^|\/)Organization\/(\d{10})$/.exec(reference);
  return m ? m[1] : null;
}

/**
 * Organization NPIs an individual works for, or null when no source can say.
 * `incomplete` means some roles could not be turned into an organization (the
 * read was partial, or a reference is not `Organization/<NPI>`), so finding no
 * endpoint says nothing about those roles.
 */
function individualOrgNpis(cms: CmsRecord, digest: DigestLookup): { npis: string[]; incomplete: boolean } | null {
  if (cms.checked && cms.found) {
    const out = new Set<string>();
    let incomplete = cms.partial;
    for (const role of cms.roles) {
      if (role.active === false) continue;
      const ref = (role.organization as { reference?: unknown } | undefined)?.reference;
      const npi = orgNpiOfRef(ref);
      if (npi) out.add(npi);
      else if (ref !== undefined && ref !== null) incomplete = true;
    }
    return { npis: [...out], incomplete };
  }
  if (digest.checked && digest.rows.length) {
    const latest = digest.rows[digest.rows.length - 1];
    if (!latest.role_orgs) return null;
    const out = new Set<string>();
    let incomplete = false;
    for (const r of latest.role_orgs) {
      if (r.active === false) continue;
      if (r.org_npi && /^\d{10}$/.test(r.org_npi)) out.add(r.org_npi);
      else if (r.org_npi) incomplete = true;
    }
    return { npis: [...out], incomplete };
  }
  return null;
}

async function endpointsAndReach(
  npi: string,
  kind: 'individual' | 'organization',
  cms: CmsRecord,
  digest: DigestLookup,
  d: ProfileDeps,
  indexP: Promise<LoadedIndex | null>,
  hidden: Set<string> | null,
): Promise<{ endpoints: ProviderProfile['endpoints']; reach: RecordCheckInput['reach'] }> {
  const unchecked = { endpoints: [], reach: { checked: false as const, cause: 'index' as const } };
  const uncheckedAffiliations = { endpoints: [], reach: { checked: false as const, cause: 'affiliations' as const } };
  const found = kind === 'organization' ? { npis: [npi], incomplete: false } : individualOrgNpis(cms, digest);
  if (!found) return uncheckedAffiliations;
  const { npis: orgNpis, incomplete } = found;
  const loaded = await indexP;
  if (!loaded) return unchecked;
  if (!hidden) return uncheckedAffiliations; // fail closed: show no organization we could not screen
  let asOf: string | null = null;
  const byUrl = new Map<string, { url: string; source: string; tier: EndpointTier }>();
  try {
    for (const org of orgNpis) {
      if (hidden.has(org)) continue;
      const res = d.lookupOrg(loaded.index, org);
      asOf = asOf ?? (res.release_date || null);
      for (const e of res.endpoints) {
        const tier = tierOf(e);
        const cur = byUrl.get(e.base_url);
        if (!cur || TIER_RANK[tier] < TIER_RANK[cur.tier]) {
          byUrl.set(e.base_url, { url: e.base_url, source: e.source, tier });
        }
      }
    }
  } catch {
    return unchecked;
  }
  const endpoints = [...byUrl.values()].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
  const best = endpoints[0];
  asOf = asOf ?? loaded.index.h50?.release_date ?? null;
  // Nothing found over roles we could not fully read is "not checked", never "none".
  if (!best && incomplete) return uncheckedAffiliations;
  return {
    endpoints,
    reach: best ? { tier: best.tier, source: best.source, as_of: asOf } : { tier: 'none', source: '', as_of: asOf },
  };
}

/** Last path segment of a reference or id, with an `Organization-` prefix removed. */
function orgKeys(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  const last = value.replace(/^.*\//, '');
  const bare = last.replace(/^Organization-/, '');
  return bare === last ? [last] : [last, bare];
}

/**
 * Drop organizations hidden by a removal request; with no list, drop every affiliation.
 * Organization ids are a mix of NPIs and UUIDs, so an organization is hidden when its id
 * or any of its NPI identifiers is in the set, and every role pointing at one goes too.
 */
function scrubCms(cms: CmsRecord, hidden: Set<string> | null): CmsRecord {
  if (!(cms.checked && cms.found)) return cms;
  if (!hidden) return { ...cms, roles: [], organizations: [] };
  const hiddenIds = new Set<string>();
  const organizations = cms.organizations.filter((o) => {
    const ids = orgKeys(o.id);
    const isHidden = ids.some((k) => hidden.has(k)) || resourceNpis(o).some((n) => hidden.has(n));
    if (isHidden) for (const k of ids) hiddenIds.add(k);
    return !isHidden;
  });
  return {
    ...cms,
    roles: cms.roles.filter((r) => {
      const ref = (r.organization as { reference?: unknown } | undefined)?.reference;
      const keys = orgKeys(ref);
      return !keys.some((k) => hidden.has(k) || hiddenIds.has(k));
    }),
    organizations,
  };
}

function scrubRows(rows: DigestRow[], hidden: Set<string> | null): DigestRow[] {
  return rows.map((r) => ({
    ...r,
    role_orgs: !hidden ? null : r.role_orgs ? r.role_orgs.filter((o) => !(o.org_npi && hidden.has(o.org_npi))) : r.role_orgs,
  }));
}

function decideKind(cms: CmsRecord, nppes: NppesDetail, latest: DigestRow | null): 'individual' | 'organization' {
  if (cms.checked && cms.found) return cms.kind;
  if (nppes.checked && nppes.found) return nppes.enumeration_type === 'NPI-2' ? 'organization' : 'individual';
  if (latest?.kind === 'organization') return 'organization';
  return 'individual';
}

function recordSource(cms: CmsRecord, digest: DigestLookup, latest: DigestRow | null): ProviderProfile['record_source'] {
  const cmsMissing = cms.checked && !cms.found;
  const reason = cmsMissing
    ? 'The CMS directory has no current record of this NPI.'
    : 'The live CMS record could not be read.';
  if (cms.checked && cms.found) return { kind: 'live', fetched_at: cms.fetched_at };
  if (latest) {
    return {
      kind: 'archive',
      release: latest.release_date,
      reason: `${reason} This shows the ${latest.release_date} release of the CMS file.`,
    };
  }
  const archive = digest.checked
    ? 'No archived release holds this NPI either.'
    : 'The archive could not be read either.';
  return { kind: 'none', reason: `${reason} ${archive}` };
}

export async function getProviderProfile(npi: string, deps: Partial<ProfileDeps> = {}): Promise<ProfileOutcome> {
  const d: ProfileDeps = { ...defaultDeps, ...deps };
  if (!isValidNpi(npi)) return { status: 'invalid' };
  // Fail closed: a throwing suppression lookup propagates, before any outbound call.
  if ((await d.getSuppressedNpis()).has(npi)) return { status: 'suppressed' };

  const now = d.now();
  const cmsDown: CmsRecord = { checked: false, fetched_at: now, reason: 'network' };
  const indexP: Promise<LoadedIndex | null> = settle(() => d.loadOrgIndex(), null);
  const [rawCms, nppes, rawDigest, exclusions, hidden] = await Promise.all([
    settle(() => d.fetchCms(npi), cmsDown),
    settle(() => d.fetchNppes(npi), { checked: false, fetched_at: now, page_url: '' } as NppesDetail),
    settle<DigestLookup>(() => d.lookupDigest(npi), { checked: false }),
    settle<ExclusionLookup>(() => d.lookupExclusions(npi), { checked: false }),
    settle<Set<string> | null>(() => d.getOrgSuppressedNpis(), null),
  ]);
  const cms = scrubCms(rawCms, hidden);
  const digest: DigestLookup = rawDigest.checked ? { checked: true, rows: scrubRows(rawDigest.rows, hidden) } : rawDigest;

  const rows = digest.checked ? digest.rows : [];
  const latest = rows.length ? rows[rows.length - 1] : null;
  const cmsNone = cms.checked && !cms.found;
  const nppesNone = nppes.checked && !nppes.found;
  if (cmsNone && nppesNone && digest.checked && rows.length === 0) return { status: 'not_found' };

  const kind = decideKind(cms, nppes, latest);
  const { endpoints, reach } = await endpointsAndReach(npi, kind, cms, digest, d, indexP, hidden);
  const record_check = buildRecordCheck({
    npi,
    kind,
    cms,
    nppes,
    exclusions,
    digest: digest.checked ? { checked: true, latest } : { checked: false },
    reach,
    now,
  });

  return {
    status: 'ok',
    profile: {
      npi,
      kind,
      record_source: recordSource(cms, digest, latest),
      cms,
      nppes,
      exclusions,
      digest,
      history: rows.length ? buildHistory(rows, DIGEST_RELEASES) : null,
      record_check,
      endpoints,
      affiliations_withheld: hidden === null,
      parity_gaps: PARITY_GAPS,
      cms_page_url: kind === 'individual' ? `${CMS_PAGE}/provider/${npi}` : CMS_ORG_PAGE,
    },
  };
}
