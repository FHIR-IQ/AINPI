/**
 * The one provider-profile builder, shared by the page, the API and the MCP
 * tool. Every source is one of three states (found, not found, not checked);
 * a source that throws or times out is "not checked", never "not found".
 * The only throw is the suppression lookup: that fails closed.
 */
import { cachedCmsRecord, fetchCmsRecord, resourceNpis, type CmsRecord } from '@/lib/cms-fhir';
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
import { applyRemovals, orgKeys, refIds } from '@/lib/profile-removals';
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
  /** FHIR base URLs. Direct addresses are apart, in `direct_addresses`. */
  endpoints: { url: string; source: string; tier: string }[];
  /** Direct (secure messaging) addresses on the person's CMS roles. */
  direct_addresses: DirectAddress[];
  /** True when the org-suppression list could not be read, so no affiliation is shown. */
  affiliations_withheld: boolean;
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
  loadOrgIndex,
  lookupOrg: (index, npi) => lookupOrganization(index, npi),
  now: () => new Date().toISOString(),
};

const NOT_SHOWN = 'the CMS page shows these and this profile does not.';
/**
 * Measured field by field against CMS's pages on 2026-12-15, in
 * docs/methodology/runs/2026-12-15-provider-lookup-parity.md. The page prints
 * the part before the colon. Only say "does not publish" where the public
 * records were checked: CMS publishes license numbers for some providers in its
 * live API, and an active flag on roles in its bulk file.
 */
export const PARITY_GAPS: Record<'individual' | 'organization', string[]> = {
  individual: [
    'Former affiliations with dates: the CMS page shows these from data it does not publish.',
    `Active or inactive status of each affiliation: ${NOT_SHOWN}`,
    'License numbers: CMS publishes these for some providers, and this profile does not show them.',
    `Other names, gender, enumeration date and the full name of each credential: ${NOT_SHOWN}`,
    `Taxonomy codes, Medicare specialties, board certifications and sole proprietor status: ${NOT_SHOWN}`,
    `NPI, start date, specialty and managing organization for each affiliation: ${NOT_SHOWN}`,
    `Fax numbers, location status and dates, and which address is for mail: ${NOT_SHOWN}`,
    `FHIR endpoints and Direct addresses that CMS lists for the provider: ${NOT_SHOWN}`,
    `Attestation status and the names of data networks: ${NOT_SHOWN}`,
    `License dates and federal license portability: ${NOT_SHOWN}`,
    `License states, languages, practices, locations and phone numbers that are only on the CMS page: ${NOT_SHOWN}`,
  ],
  organization: [
    `Authorized official: ${NOT_SHOWN}`,
    `Other names, specialties and taxonomy codes: ${NOT_SHOWN}`,
    `Subpart status, parent organization and billing affiliations: ${NOT_SHOWN}`,
    `Further practice addresses, mailing addresses, fax numbers and other phone numbers: ${NOT_SHOWN}`,
    `Enumeration date, last verified date and attestation status: ${NOT_SHOWN}`,
    `CLIA certificate and the names of data networks: ${NOT_SHOWN}`,
  ],
};

const CMS_PAGE = 'https://directory.cms.gov';

/** A rejected dep is "not checked". */
async function settle<T>(call: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await call();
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), KIND_WAIT_MS);
  });
  const n = await Promise.race([nppes, late]);
  clearTimeout(timer);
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
function individualOrgNpis(cms: CmsRecord, digest: DigestLookup): { npis: string[]; incomplete: boolean } | null {
  if (cms.checked && cms.found) {
    if (cms.kind !== 'individual' || cms.roles_read === 'unread') return null;
    const out = new Set<string>();
    let incomplete = cms.roles_read !== 'whole';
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
  direct_addresses: DirectAddress[];
  reach: RecordCheckInput['reach'];
  direct: RecordCheckInput['direct'];
}

async function endpointsAndReach(
  npi: string,
  kind: 'individual' | 'organization',
  cms: CmsRecord,
  digest: DigestLookup,
  d: ProfileDeps,
  indexP: Promise<LoadedIndex | null>,
  hidden: Set<string> | null,
): Promise<Reach> {
  const onRecord = cmsAddresses(cms);
  const direct = onRecord.direct.some((a) => a.active) ? 'listed' : onRecord.unread ? 'unread' : onRecord.direct.length ? 'inactive' : undefined;
  const asOfNow = cms.fetched_at.slice(0, 10);
  const byUrl = new Map<string, { url: string; source: string; tier: EndpointTier }>();
  for (const url of onRecord.fhir) byUrl.set(url, { url, source: 'ndh', tier: 'deterministic' });
  let asOf: string | null = byUrl.size ? asOfNow : null;

  const answer = (reach: RecordCheckInput['reach']): Reach => {
    const endpoints = [...byUrl.values()].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
    const best = endpoints[0];
    return {
      endpoints,
      direct_addresses: onRecord.direct,
      direct,
      reach: best ? { tier: best.tier, source: best.source, as_of: asOf } : reach,
    };
  };

  const found = kind === 'organization' ? { npis: [npi], incomplete: false } : individualOrgNpis(cms, digest);
  if (!found) return answer({ checked: false, cause: 'no_affiliations' });
  const loaded = await indexP;
  if (!loaded) return answer({ checked: false, cause: 'index' });
  if (!hidden) return answer({ checked: false, cause: 'no_affiliations' }); // fail closed: show no organization we could not screen
  try {
    const fromIndex = new Map(byUrl);
    for (const org of found.npis) {
      if (hidden.has(org)) continue;
      const res = d.lookupOrg(loaded.index, org);
      asOf = asOf ?? (res.release_date || null);
      for (const e of res.endpoints) {
        const tier = tierOf(e);
        const cur = fromIndex.get(e.base_url);
        if (!cur || TIER_RANK[tier] < TIER_RANK[cur.tier]) fromIndex.set(e.base_url, { url: e.base_url, source: e.source, tier });
      }
    }
    for (const [url, e] of fromIndex) byUrl.set(url, e);
  } catch {
    return answer({ checked: false, cause: 'index' });
  }
  asOf = asOf ?? loaded.index.h50?.release_date ?? null;
  // Nothing found over roles we could not fully read is "not checked", never "none".
  return answer(found.incomplete ? { checked: false, cause: 'affiliations' } : { tier: 'none', source: '', as_of: asOf });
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
  const removed = await d.getSuppressedNpis();
  if (removed.has(npi)) return { status: 'suppressed' };

  const now = d.now();
  const cmsDown: CmsRecord = { checked: false, fetched_at: now, reason: 'network' };
  const indexP: Promise<LoadedIndex | null> = settle(() => d.loadOrgIndex(), null);
  const nppesP = settle(() => d.fetchNppes(npi), { checked: false, fetched_at: now, page_url: '' } as NppesDetail);
  const [rawCms, rawNppes, rawDigest, exclusions, hidden] = await Promise.all([
    settle(async () => d.cachedCms(npi) ?? d.fetchCms(npi, await organizationHint(nppesP)), cmsDown),
    nppesP,
    settle<DigestLookup>(() => d.lookupDigest(npi), { checked: false }),
    settle<ExclusionLookup>(() => d.lookupExclusions(npi), { checked: false }),
    settle<Set<string> | null>(() => d.getOrgSuppressedNpis(), null),
  ]);
  const { cms, nppes, digest } = applyRemovals({ cms: rawCms, nppes: rawNppes, digest: rawDigest }, removed, hidden);

  const rows = digest.checked ? digest.rows : [];
  const latest = rows.length ? rows[rows.length - 1] : null;
  const cmsNone = cms.checked && !cms.found;
  const nppesNone = nppes.checked && !nppes.found;
  if (cmsNone && nppesNone && digest.checked && rows.length === 0) return { status: 'not_found' };

  const kind = decideKind(cms, nppes, latest);
  const { endpoints, direct_addresses, reach, direct } = await endpointsAndReach(npi, kind, cms, digest, d, indexP, hidden);
  const record_check = buildRecordCheck({
    npi,
    kind,
    cms,
    nppes,
    exclusions,
    digest: digest.checked ? { checked: true, latest } : { checked: false },
    reach,
    direct,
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
      direct_addresses,
      affiliations_withheld: hidden === null,
      parity_gaps: PARITY_GAPS[kind],
      // A constant path and an NPI that passed its check digit above.
      cms_page_url: `${CMS_PAGE}/${kind === 'individual' ? 'provider' : 'organization'}/${npi}`,
    },
  };
}
