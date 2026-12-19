/**
 * The one provider-profile builder, shared by the page, the API and the MCP
 * tool. Every source is one of three states (found, not found, not checked);
 * a source that throws or times out is "not checked", never "not found".
 * The only throw is the suppression lookup, late or failed: that fails closed.
 */
import { cachedCmsRecord, fetchCmsRecord, resourceNpis, type CmsRecord } from '@/lib/cms-fhir';
import { withDeadline } from '@/lib/deadline';
import { NUCC } from '@/lib/provider-format';
import { fetchNppesDetail, type NppesDetail } from '@/lib/nppes-crosscheck';
import { DIGEST_RELEASES, lookupDigest, type DigestLookup, type DigestRow } from '@/lib/provider-digest';
import { lookupExclusions, type ExclusionLookup } from '@/lib/exclusions-index';
import lookupEnrichmentDefault, { type EnrichmentLookup } from '@/lib/provider-enrichment';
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
import { orgKeys, refIds, screenSources } from '@/lib/profile-removals';
import { withoutSsn } from '@/lib/ssn';
import { getOrgSuppressedNpis, getSuppressedNpis, isValidNpi } from '@/lib/suppression';

export type EndpointTier = 'deterministic' | 'inferred';

export interface DirectAddress {
  address: string;
  /** The organization of the role that lists the address, as CMS writes it. */
  organization: string | null;
  organization_npi: string | null;
  /** false when CMS marks the address, or every role that lists it, as inactive. */
  active: boolean;
}

/** FHIR base URLs AINPI's endpoint index lists for one organization a person has an active role with. */
export interface AffiliationEndpoints {
  org_npi: string;
  /**
   * As the CMS record or the archived release names it. Only when neither does, the endpoint
   * index's name for that NPI (`name_from: 'endpoint_index'`), which can name a sibling department
   * on a vendor's practice-wide list. Both pass the removal name screen. null when no source names it.
   */
  name: string | null;
  name_from: 'record' | 'endpoint_index' | null;
  /** Distinct base URLs the index lists for this organization. */
  total: number;
  /** The first `ENDPOINTS_PER_AFFILIATION`, direct links first. */
  items: { url: string; source: string; tier: EndpointTier }[];
}

/**
 * Per affiliated organization, for a person. `checked: false` when the roles,
 * the index or the removal list could not be read: never an empty list.
 * `index_release` is the CMS release the index's own endpoints come from.
 */
export type AffiliationEndpointList =
  /** `no_roles`: there is no CMS record and no archived row, so there are no roles to read (not a failed read). */
  | { checked: false; reason?: 'no_roles' }
  | {
      checked: true; index_release: string | null; items: AffiliationEndpoints[];
      /** false when some roles could not be turned into an organization, so the list may be short. */
      complete: boolean;
    };

export const ENDPOINTS_PER_AFFILIATION = 5;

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
  /** Public-data context for the places on the record (Task 5 renders it). */
  enrichment: EnrichmentLookup;
  history: History | null;
  record_check: RecordCheck;
  /** FHIR base URLs. Direct addresses are apart, in `direct_addresses`. */
  endpoints: { url: string; source: string; tier: string }[];
  /** Direct (secure messaging) addresses on the person's CMS roles. */
  direct_addresses: DirectAddress[];
  /** A person's: the endpoints of each organization of an active role. null for an organization. */
  affiliation_endpoints: AffiliationEndpointList | null;
  /** True when the org-suppression list could not be read, so no affiliation is shown. */
  affiliations_withheld: boolean;
  /**
   * True when the CMS record references electronic addresses that were not
   * read (an organization's endpoints, or a role's that did not come back), so
   * `direct_addresses` may be incomplete.
   */
  addresses_unread: boolean;
  /** Fields the CMS page shows and this profile does not (spec "Parity gap"), for this kind of provider. */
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
  /** The CMS record already held for this NPI, if any. */
  cachedCms: (npi: string) => CmsRecord | undefined;
  fetchCms: (npi: string, kind?: 'organization') => Promise<CmsRecord>;
  fetchNppes: (npi: string) => Promise<NppesDetail>;
  lookupDigest: (npi: string) => Promise<DigestLookup>;
  lookupExclusions: (npi: string) => Promise<ExclusionLookup>;
  lookupEnrichment: (npi: string, zips: string[], taxonomies?: string[]) => Promise<EnrichmentLookup>;
  loadOrgIndex: () => Promise<LoadedIndex>;
  lookupOrg: (index: OrgIndex, npi: string) => OrgLookupResult;
  now: () => string;
}

const defaultDeps: ProfileDeps = {
  getSuppressedNpis,
  getOrgSuppressedNpis,
  cachedCms: cachedCmsRecord,
  fetchCms: (npi, kind) => fetchCmsRecord(npi, kind),
  fetchNppes: fetchNppesDetail,
  lookupDigest,
  lookupExclusions,
  lookupEnrichment: lookupEnrichmentDefault,
  loadOrgIndex,
  lookupOrg: (index, npi) => lookupOrganization(index, npi),
  now: () => new Date().toISOString(),
};

const NOT_PUBLIC = 'not in the public data this page reads.';
/**
 * What CMS's own page shows and a profile does not, each with the reason, as
 * the page prints it. Measured field by field against CMS's pages on
 * 2026-12-15: docs/methodology/runs/2026-12-15-provider-lookup-parity.md.
 * Only "not in the public data" where the public records were checked.
 */
export const PARITY_GAPS: Record<'individual' | 'organization', string[]> = {
  individual: [
    "Former affiliations and their end dates: CMS's public records give no end date and may not list the former affiliations CMS's page shows (on the one page compared, they did not); this page lists the releases of CMS's file that named each one.",
    'Managing organization of an affiliation: shown when the public record names a parent organization.',
    'Full name of a credential: shown only when the public record gives it.',
    `Board certifications: ${NOT_PUBLIC}`,
    `License dates and federal license portability: ${NOT_PUBLIC}`,
    "End dates of a location: not in CMS's public records. A location shows the start date of the role that lists it.",
    `Attestation status and the names of data networks: ${NOT_PUBLIC}`,
    "FHIR endpoints of an affiliated organization: this page shows up to 5 for each, from AINPI's endpoint index of an earlier CMS release and EHR vendors' lists, not from CMS's live record.",
    'Some license states and numbers, Medicare specialties, languages, dates and specialties of affiliations, addresses, location status and phone numbers: they are on the CMS page and not in the public record.',
  ],
  organization: [
    'Authorized official: left out, because a removal request could not be matched to it.',
    "Billing affiliations: CMS's page builds them from its own records; the Medicare enrollment and reassignment files this page could read list different organizations and people, so they are not shown here.",
    `Last verified date and attestation status: ${NOT_PUBLIC}`,
    `Names of data networks: ${NOT_PUBLIC}`,
    'Some phone and fax numbers: they are on the CMS page and not in the public record.',
    'CLIA certificate: shown only when the public record carries its number.',
  ],
};

const CMS_PAGE = 'https://directory.cms.gov';

/**
 * How long each source may hold the page. CMS and NPPES end their own reads
 * (8 s after the wait for `KIND_WAIT_MS`, and 4 s); the limit here covers
 * whatever those do not.
 */
const LIMIT_MS = { removals: 5000, cms: 10_000, nppes: 6000, digest: 5000, files: 8000, enrichment: 4000 };

/** A dep that rejects, or is late, is "not checked". Its work goes on and can still fill a cache. */
async function settle<T>(call: () => Promise<T>, ms: number, fallback: T): Promise<T> {
  try {
    return await withDeadline(call, ms);
  } catch {
    return fallback;
  }
}

const KIND_WAIT_MS = 700;

/**
 * 'organization' when NPPES says so in time. It saves the CMS read two
 * practitioner lookups, which is what leaves room for the two list counts.
 */
async function organizationHint(nppes: Promise<NppesDetail>): Promise<'organization' | undefined> {
  const n = await withDeadline(() => nppes, KIND_WAIT_MS).catch(() => null);
  return n?.checked && n.found && n.enumeration_type === 'NPI-2' ? 'organization' : undefined;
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
 * `incomplete` means some roles could not be turned into an organization (not
 * every role was read, or a reference is not `Organization/<NPI>`), so finding
 * no endpoint says nothing about those roles.
 */
function individualOrgNpis(cms: CmsRecord, digest: DigestLookup): { npis: string[]; incomplete: boolean } | 'no_roles' | null {
  if (cms.checked && cms.found) {
    if (cms.kind !== 'individual' || cms.roles_read === 'unread') return null;
    const out = new Set<string>();
    let incomplete = cms.roles_read !== 'whole';
    for (const role of cms.roles) {
      if (role.active === false) continue;
      const ref = (role.organization as { reference?: unknown } | undefined)?.reference;
      const npi = orgNpiOfRef(ref) ?? identifierNpi(role.organization);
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
      // Any other entry is an organization this list cannot look up by NPI.
      else incomplete = true;
    }
    return { npis: [...out], incomplete };
  }
  // CMS answered that it has no record and the archive holds no row: there are no roles to read.
  if (cms.checked && !cms.found && digest.checked) return 'no_roles';
  return null;
}

/** The NPI a role's organization reference carries in its own identifier, when it is one. */
function identifierNpi(org: unknown): string | null {
  const id = isRes(org) && isRes(org.identifier) ? org.identifier.value : null;
  return typeof id === 'string' && isValidNpi(id) ? id : null;
}

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

interface CmsAddresses {
  direct: DirectAddress[];
  /** FHIR base URLs on active roles. */
  fhir: string[];
  /** The record names addresses that were not read: some of a person's, or any of an organization's. */
  unread: boolean;
}

/** The electronic addresses on the CMS record itself. An organization's are references that are not read. */
function cmsAddresses(cms: CmsRecord): CmsAddresses {
  const out: CmsAddresses = { direct: [], fhir: [], unread: false };
  if (!(cms.checked && cms.found)) return out;
  if (cms.kind === 'organization') return { ...out, unread: refIds(cms.resource.endpoint).length > 0 };
  const read = new Set(cms.endpoints.map((e) => e.id));
  out.unread = cms.roles.some((r) => r.active !== false && refIds(r.endpoint).some((id) => !read.has(id)));
  for (const e of cms.endpoints) {
    const address = text(e.address)?.replace(/^mailto:/i, '');
    if (!address) continue;
    const roles = cms.roles.filter((r) => refIds(r.endpoint).includes(String(e.id)));
    const role = roles.find((r) => r.active !== false) ?? roles[0];
    const active = !['suspended', 'error', 'off', 'entered-in-error'].includes(String(e.status)) && (!role || role.active !== false);
    const type = (Array.isArray(e.connectionType) ? e.connectionType : [e.connectionType]).filter(isRes).map((c) => String(c.code));
    if (type.some((c) => c.startsWith('hl7-fhir'))) {
      if (active) out.fhir.push(address);
      continue;
    }
    if (!type.some((c) => c.startsWith('direct'))) continue;
    const owner = role && isRes(role.organization) ? role.organization : isRes(e.managingOrganization) ? e.managingOrganization : {};
    const record = cms.organizations.find((o) => orgKeys(owner.reference).some((k) => orgKeys(o.id).includes(k)));
    out.direct.push({
      address,
      organization: text(record?.name) ?? text(owner.display),
      organization_npi: orgNpiOfRef(owner.reference) ?? (record ? resourceNpis(record)[0] : null) ?? null,
      active,
    });
  }
  return out;
}

interface Reach {
  endpoints: ProviderProfile['endpoints'];
  by_affiliation: AffiliationEndpointList | null;
  direct_addresses: DirectAddress[];
  reach: RecordCheckInput['reach'];
  direct: RecordCheckInput['direct'];
  addresses_unread: boolean;
}

/** Organization NPI to its name, as the live record or the newest archived release writes it. */
function affiliationNames(cms: CmsRecord, digest: DigestLookup): Map<string, string> {
  const out = new Map<string, string>();
  if (cms.checked && cms.found && cms.kind === 'individual') {
    for (const o of cms.organizations) {
      const name = text(o.name);
      if (name) for (const n of [...orgKeys(o.id), ...resourceNpis(o)]) if (/^\d{10}$/.test(n) && !out.has(n)) out.set(n, name);
    }
    for (const r of cms.roles) {
      const org = isRes(r.organization) ? r.organization : null;
      const npi = orgNpiOfRef(org?.reference);
      const name = text(org?.display);
      if (npi && name && !out.has(npi)) out.set(npi, name);
    }
  }
  if (digest.checked && digest.rows.length) {
    for (const r of digest.rows[digest.rows.length - 1].role_orgs ?? []) {
      if (r.org_npi && r.org_name && !out.has(r.org_npi)) out.set(r.org_npi, r.org_name);
    }
  }
  return out;
}

/**
 * The record's own name first. The index's only when the record names none, and never when any name the
 * index holds for that NPI is a removed one: the organization may then be filed under that person's name.
 */
function affiliationName(
  own: string | undefined,
  index: { name: string }[],
  named: (v: unknown) => boolean,
): Pick<AffiliationEndpoints, 'name' | 'name_from'> {
  if (own) return { name: own, name_from: 'record' };
  const cleaned = index.map((n) => withoutSsn(n.name).trim());
  if (index.some((n) => named(n.name)) || cleaned.some((n) => named(n))) return { name: null, name_from: null };
  const first = cleaned.find(Boolean);
  return first ? { name: first, name_from: 'endpoint_index' } : { name: null, name_from: null };
}

async function endpointsAndReach(
  npi: string,
  kind: 'individual' | 'organization',
  cms: CmsRecord,
  digest: DigestLookup,
  d: ProfileDeps,
  indexP: Promise<LoadedIndex | null>,
  hidden: Set<string> | null,
  named: (v: unknown) => boolean,
): Promise<Reach> {
  const onRecord = cmsAddresses(cms);
  const direct = onRecord.direct.some((a) => a.active) ? 'listed' : onRecord.direct.length ? 'inactive' : undefined;
  const asOfNow = cms.fetched_at.slice(0, 10);
  const byUrl = new Map<string, { url: string; source: string; tier: EndpointTier }>();
  for (const url of onRecord.fhir) byUrl.set(url, { url, source: 'ndh', tier: 'deterministic' });
  let asOf: string | null = byUrl.size ? asOfNow : null;
  let byAffiliation: AffiliationEndpointList = { checked: false };

  const answer = (reach: RecordCheckInput['reach']): Reach => {
    const endpoints = [...byUrl.values()].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
    const best = endpoints[0];
    return {
      endpoints,
      by_affiliation: kind === 'organization' ? null : byAffiliation,
      direct_addresses: onRecord.direct,
      direct,
      addresses_unread: onRecord.unread,
      reach: best ? { tier: best.tier, source: best.source, as_of: asOf } : reach,
    };
  };

  const found = kind === 'organization' ? { npis: [npi], incomplete: false } : individualOrgNpis(cms, digest);
  if (found === 'no_roles') {
    byAffiliation = { checked: false, reason: 'no_roles' };
    return answer({ checked: false, cause: 'no_affiliations' });
  }
  if (!found) return answer({ checked: false, cause: 'no_affiliations' });
  const loaded = await indexP;
  if (!loaded) return answer({ checked: false, cause: 'index' });
  if (!hidden) return answer({ checked: false, cause: 'no_affiliations' }); // fail closed: show no organization we could not screen
  try {
    const fromIndex = new Map(byUrl);
    const names = kind === 'individual' ? affiliationNames(cms, digest) : new Map<string, string>();
    const perOrg: AffiliationEndpoints[] = [];
    for (const org of found.npis) {
      if (hidden.has(org)) continue;
      const res = d.lookupOrg(loaded.index, org);
      asOf = asOf ?? (res.release_date || null);
      const own: AffiliationEndpoints['items'] = [];
      for (const e of res.endpoints) {
        const tier = tierOf(e);
        own.push({ url: e.base_url, source: e.source, tier });
        const cur = fromIndex.get(e.base_url);
        if (!cur || TIER_RANK[tier] < TIER_RANK[cur.tier]) fromIndex.set(e.base_url, { url: e.base_url, source: e.source, tier });
      }
      // Stable: within a tier, the index's own order.
      own.sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
      perOrg.push({ org_npi: org, ...affiliationName(names.get(org), res.names, named), total: own.length, items: own.slice(0, ENDPOINTS_PER_AFFILIATION) });
    }
    for (const [url, e] of fromIndex) byUrl.set(url, e);
    // Over roles that were not all read, a list here is not the whole of them, and says so.
    byAffiliation = { checked: true, index_release: loaded.index.h50?.release_date ?? null, items: perOrg, complete: !found.incomplete };
  } catch {
    return answer({ checked: false, cause: 'index' });
  }
  asOf = asOf ?? loaded.index.h50?.release_date ?? null;
  // Nothing found over roles we could not fully read is "not checked", never "none".
  return answer(found.incomplete ? { checked: false, cause: 'affiliations' } : { tier: 'none', source: '', as_of: asOf });
}

const ZIP5 = /^\d{5}$/;
const zip5Of = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const z = v.trim().slice(0, 5);
  return ZIP5.test(z) ? z : null;
};

/**
 * Every ZIP on the record, five digits each, deduplicated, in the order found:
 * CMS addresses (the record's own and its locations), the NPPES practice and
 * mailing addresses, and the newest digest row's ZIP and address ZIPs (an
 * archived profile's header takes its ZIP from those addresses).
 */
export function candidateZips(cms: CmsRecord, nppes: NppesDetail, digest: DigestLookup): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => { const z = zip5Of(v); if (z) out.add(z); };
  const fromAddresses = (list: unknown) => {
    for (const a of Array.isArray(list) ? list : []) if (isRes(a)) add(a.postalCode);
  };
  if (cms.checked && cms.found) {
    fromAddresses(cms.resource.address);
    const locs = cms.kind === 'individual' ? cms.locations : cms.locations.items;
    for (const l of locs) {
      if (isRes(l.address)) add(l.address.postalCode);
    }
  }
  if (nppes.checked && nppes.found) {
    add(nppes.practice_location?.postal_code);
    add(nppes.mailing_address?.postal_code);
  }
  if (digest.checked && digest.rows.length) {
    const latest = digest.rows[digest.rows.length - 1];
    add(latest.zip5);
    for (const a of latest.addresses ?? []) if (isRes(a)) add(a.postal_code);
  }
  return [...out];
}

/**
 * Every NUCC taxonomy code on a person's record, for the crosswalk lookup: the
 * CMS record's qualifications and role specialties, NPPES, and the newest
 * digest row. A superset of the codes the page lists, so each has its entry.
 */
export function candidateTaxonomies(cms: CmsRecord, nppes: NppesDetail, digest: DigestLookup): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => { if (typeof v === 'string' && NUCC.test(v.trim())) out.add(v.trim()); };
  const codings = (cc: unknown) => { if (isRes(cc) && Array.isArray(cc.coding)) for (const c of cc.coding) if (isRes(c)) add(c.code); };
  if (cms.checked && cms.found && cms.kind === 'individual') {
    for (const q of Array.isArray(cms.resource.qualification) ? cms.resource.qualification : []) if (isRes(q)) codings(q.code);
    for (const r of cms.roles) for (const sp of Array.isArray(r.specialty) ? r.specialty : []) codings(sp);
  }
  if (nppes.checked && nppes.found) {
    for (const t of nppes.taxonomies ?? []) add(t.code);
    add(nppes.primary_taxonomy?.code);
  }
  if (digest.checked && digest.rows.length) for (const c of digest.rows[digest.rows.length - 1].taxonomy_codes ?? []) add(c);
  return [...out];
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

/** The deactivation the NPPES report gives, when the report was read and is inside its age limit. */
function deactivatedFromReport(e: EnrichmentLookup): { date: string; as_of: string } | null {
  if (!e.configured || !e.checked || !e.enrollment) return null;
  const dx = e.enrollment.deactivated;
  return dx.state === 'found' ? { date: dx.value, as_of: dx.as_of } : null;
}

export async function getProviderProfile(npi: string, deps: Partial<ProfileDeps> = {}): Promise<ProfileOutcome> {
  const d: ProfileDeps = { ...defaultDeps, ...deps };
  if (!isValidNpi(npi)) return { status: 'invalid' };
  // Fail closed: a suppression lookup that throws or is late propagates, before any outbound call.
  const removed = await withDeadline(() => d.getSuppressedNpis(), LIMIT_MS.removals);
  if (removed.has(npi)) return { status: 'suppressed' };

  const now = d.now();
  const cmsDown: CmsRecord = { checked: false, fetched_at: now, reason: 'network' };
  const indexP: Promise<LoadedIndex | null> = settle(() => d.loadOrgIndex(), LIMIT_MS.files, null);
  const nppesP = settle(() => d.fetchNppes(npi), LIMIT_MS.nppes, { checked: false, fetched_at: now, page_url: '' } as NppesDetail);
  const [rawCms, rawNppes, rawDigest, exclusions, hidden] = await Promise.all([
    settle(async () => d.cachedCms(npi) ?? d.fetchCms(npi, await organizationHint(nppesP)), LIMIT_MS.cms, cmsDown),
    nppesP,
    settle<DigestLookup>(() => d.lookupDigest(npi), LIMIT_MS.digest, { checked: false }),
    settle<ExclusionLookup>(() => d.lookupExclusions(npi), LIMIT_MS.files, { checked: false }),
    settle<Set<string> | null>(() => d.getOrgSuppressedNpis(), LIMIT_MS.removals, null),
  ]);
  const screened = screenSources({ cms: rawCms, nppes: rawNppes, digest: rawDigest }, removed, hidden);
  const { cms, nppes, digest } = screened.sources;

  const rows = digest.checked ? digest.rows : [];
  const latest = rows.length ? rows[rows.length - 1] : null;
  const cmsNone = cms.checked && !cms.found;
  const nppesNone = nppes.checked && !nppes.found;
  // A digest the daily ceiling refused asked nothing; with CMS and NPPES both silent the answer is the
  // same as for an unknown NPI, so a removed NPI and an unknown one still cannot be told apart.
  const archiveNone = digest.checked ? rows.length === 0 : digest.refused === true;
  if (cmsNone && nppesNone && archiveNone) return { status: 'not_found' };

  const kind = decideKind(cms, nppes, latest);
  // After the removal check and the three record sources, so a suppressed NPI never reaches it.
  const [enrichment, { endpoints, by_affiliation, direct_addresses, reach, direct, addresses_unread }] = await Promise.all([
    settle<EnrichmentLookup>(
      () => d.lookupEnrichment(npi, candidateZips(cms, nppes, digest), kind === 'individual' ? candidateTaxonomies(cms, nppes, digest) : []),
      LIMIT_MS.enrichment,
      { configured: true, checked: false },
    ),
    endpointsAndReach(npi, kind, cms, digest, d, indexP, hidden, screened.named),
  ]);
  const record_check = buildRecordCheck({
    npi,
    kind,
    cms,
    nppes,
    exclusions,
    digest: digest.checked ? { checked: true, latest } : { checked: false },
    reach,
    direct,
    addresses_unread,
    // Only a current report counts; an unread or old one leaves today's wording.
    deactivated: deactivatedFromReport(enrichment),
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
      // The refusal marker decides not_found above and is not part of the published profile.
      digest: digest.checked ? digest : { checked: false },
      enrichment,
      history: rows.length ? buildHistory(rows, DIGEST_RELEASES) : null,
      record_check,
      endpoints,
      direct_addresses,
      affiliation_endpoints: by_affiliation,
      affiliations_withheld: hidden === null,
      addresses_unread,
      parity_gaps: PARITY_GAPS[kind],
      // A constant path and an NPI that passed its check digit above.
      cms_page_url: `${CMS_PAGE}/${kind === 'individual' ? 'provider' : 'organization'}/${npi}`,
    },
  };
}
