/**
 * The one provider-profile builder, shared by the page, the API and the MCP
 * tool. Every source is one of three states (found, not found, not checked);
 * a source that throws or times out is "not checked", never "not found".
 * The only throw is the suppression lookup: that fails closed.
 */
import { cachedCmsRecord, fetchCmsRecord, resourceNpis, UNREAD_LIST, type CmsOrganization, type CmsPerson, type CmsRecord } from '@/lib/cms-fhir';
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
import { getOrgSuppressedNpis, getSuppressedNpis, isValidNpi, npisIn } from '@/lib/suppression';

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
 * live API, and an active flag on every role in its bulk file.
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
  const notAllAffiliations = { endpoints: [], reach: { checked: false as const, cause: 'affiliations' as const } };
  const noAffiliations = { endpoints: [], reach: { checked: false as const, cause: 'no_affiliations' as const } };
  const found = kind === 'organization' ? { npis: [npi], incomplete: false } : individualOrgNpis(cms, digest);
  if (!found) return noAffiliations;
  const { npis: orgNpis, incomplete } = found;
  const loaded = await indexP;
  if (!loaded) return unchecked;
  if (!hidden) return noAffiliations; // fail closed: show no organization we could not screen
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
  if (!best && incomplete) return notAllAffiliations;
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
function scrubCms(cms: CmsRecord, removed: Set<string>, hidden: Set<string> | null): CmsRecord {
  if (!(cms.checked && cms.found)) return cms;
  if (cms.kind === 'organization') return scrubOrganization(cms, removed, hidden ?? removed);
  if (!hidden) return { ...cms, roles: [], organizations: [], roles_read: 'unread' };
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

const PEOPLE_MAX = 50;
type Res = Record<string, unknown>;

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Titles, suffixes and credentials, which one record of a name carries and another does not. */
const NOT_A_NAME = new Set(
  'dr mr mrs ms prof jr sr ii iii iv md do dds dmd dpm dc od phd psyd np fnp dnp pa rn aprn crna cnm lcsw lpc pt dpt ot slp'.split(' '),
);

/**
 * The text carries both the first and the last word of the person's name. The
 * name is tried as written and without titles and initials, because "Do" and
 * "Pa" are also surnames.
 */
function namesPerson(value: unknown, person: string): boolean {
  if (typeof value !== 'string') return false;
  const has = new Set(words(value));
  const written = words(person);
  return [written, written.filter((w) => w.length > 1 && !NOT_A_NAME.has(w))].some(
    (name) => name.length > 1 && has.has(name[0]) && has.has(name[name.length - 1]),
  );
}

/** A resource without the fields, or the entries of a list field, that hold a hidden NPI. */
function withoutNpis(resource: Res, hidden: Set<string>): Res {
  const holds = (v: unknown) => npisIn(v).some((n) => hidden.has(n));
  const out: Res = {};
  for (const [k, v] of Object.entries(resource)) {
    if (Array.isArray(v)) out[k] = v.filter((x) => !holds(x));
    else if (!holds(v)) out[k] = v;
  }
  return out;
}

/**
 * An organization's record without anyone removed on request. The result must
 * look the same as if CMS had never listed that person: whole lists are
 * counted again, a longer list is cut to 50 after the removal so it is not
 * short, and a longer list that leaves nobody to show reads like one that was
 * not read. Nothing here may say that something was dropped.
 *
 * `removed` is the individual list and applies to people. `hidden` holds
 * confirmed removals only and applies to organization and location data: the
 * fields that hold such an NPI, and free text that carries the person's name.
 * The organization's own legal name stays.
 */
function scrubOrganization(cms: CmsOrganization, removed: Set<string>, hidden: Set<string>): CmsOrganization {
  const gone: string[] = [];
  const confirmed: string[] = [];
  const left: CmsPerson[] = [];
  for (const { npis_on_record, ...person } of cms.staff.items) {
    const on = (list: Set<string>) => [person.npi, ...(npis_on_record ?? [])].some((n) => n !== null && list.has(n));
    if (person.name && on(hidden)) confirmed.push(person.name);
    if (!on(removed)) left.push(person);
    else if (person.name) gone.push(person.name);
  }
  // The same person can be listed again without an NPI.
  const people = left.filter((p) => p.npi !== null || !gone.some((g) => namesPerson(p.name, g)));

  const { checked, complete, total } = cms.staff;
  const nobodyYet = checked && !complete && people.length === 0;
  const staff = nobodyYet
    ? UNREAD_LIST
    : { checked, complete, total: complete ? people.length : total, items: complete ? people : people.slice(0, PEOPLE_MAX) };

  const named = (v: unknown) => confirmed.some((c) => namesPerson(v, c));
  const withoutAliases = (r: Res): Res => (Array.isArray(r.alias) ? { ...r, alias: r.alias.filter((v) => !named(v)) } : r);
  const locations = cms.locations.items.map((l) => {
    const out = withoutNpis(l, hidden);
    for (const field of ['name', 'description']) if (named(out[field])) delete out[field];
    const manager = out.managingOrganization as Res | undefined;
    if (named(manager?.display)) {
      const { display: _display, ...rest } = manager as Res;
      out.managingOrganization = rest;
    }
    return withoutAliases(out);
  });
  // Contacts are named people with no NPI, so no removal could reach them. They are left out for everyone.
  const { contact: _contact, ...resource } = withoutAliases(withoutNpis(cms.resource, hidden));
  return { ...cms, resource, staff, locations: { ...cms.locations, items: locations }, partial: cms.partial || nobodyYet };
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
  const removed = await d.getSuppressedNpis();
  if (removed.has(npi)) return { status: 'suppressed' };

  const now = d.now();
  const cmsDown: CmsRecord = { checked: false, fetched_at: now, reason: 'network' };
  const indexP: Promise<LoadedIndex | null> = settle(() => d.loadOrgIndex(), null);
  const nppesP = settle(() => d.fetchNppes(npi), { checked: false, fetched_at: now, page_url: '' } as NppesDetail);
  const [rawCms, nppes, rawDigest, exclusions, hidden] = await Promise.all([
    settle(async () => d.cachedCms(npi) ?? d.fetchCms(npi, await organizationHint(nppesP)), cmsDown),
    nppesP,
    settle<DigestLookup>(() => d.lookupDigest(npi), { checked: false }),
    settle<ExclusionLookup>(() => d.lookupExclusions(npi), { checked: false }),
    settle<Set<string> | null>(() => d.getOrgSuppressedNpis(), null),
  ]);
  const cms = scrubCms(rawCms, removed, hidden);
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
      parity_gaps: PARITY_GAPS[kind],
      cms_page_url: kind === 'individual' ? `${CMS_PAGE}/provider/${npi}` : CMS_ORG_PAGE,
    },
  };
}
