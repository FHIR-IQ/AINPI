/**
 * Live client for the documented public CMS National Provider Directory FHIR
 * API. This is the only CMS source the provider pages use; never the
 * directory.cms.gov/api/search routes.
 *
 * Measured with curl on 2026-12-15 (a handful of requests, no credentials):
 * - `Organization?identifier=<NPI>` with the bare 10 digits returns the record;
 *   so does `<us-npi system>|<NPI>`. The `terminology.hl7.org/NamingSystem/npi`
 *   system form returns an empty bundle, so the bare form is pinned here.
 *   Organization ids are the bare NPI (`Organization/<NPI>`), so a read by id
 *   also works, but the identifier search is the documented contract.
 * - `Practitioner/Practitioner-<NPI>` and `Practitioner/<NPI>` both read the
 *   record; the stored id is the bare NPI. A missing one answers 404 with an
 *   OperationOutcome.
 * - `PractitionerRole?practitioner=<NPI>` (bare) works. A role references its
 *   practitioner as `Practitioner/<bare NPI>`, its practice as
 *   `organization.reference = Organization/<NPI>`, and its sites as
 *   `location[].reference = Location/<uuid>`. A role may carry none of them
 *   (the network-reference extension points at network organizations, which
 *   are not read here). `_count` is honoured and paging adds a `next` link.
 * - Location and Organization reads answer 200 with the resource.
 * - `PractitionerRole?organization=<resource id>` with
 *   `_include=PractitionerRole:practitioner` returns an organization's roles and
 *   their people in one call, and `Location?organization=<resource id>` its
 *   locations. Neither carries a total; the same search with `_summary=count` does.
 */

import { pickedName } from '@/lib/picked-name';
import { isValidNpi, npisIn } from '@/lib/suppression';

export const CMS_FHIR = 'https://directory.cms.gov/fhir';

const CALL_TIMEOUT_MS = 4000;
/** Everything one `fetchCmsRecord` does: first reads, retries, fallbacks and follow-up reads. */
const RECORD_TIMEOUT_MS = 8000;
const ROLE_COUNT = 200;
const MAX_ENDPOINT_READS = 10;
const BATCH_IDS = 50;
const MAX_BATCHES = 2;
const RETRY_BASE_MS = 500;
const RETRY_JITTER_MS = 250;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const PARTIAL_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 5000;
const SEARCH_COUNT = 20;
const ORG_LIST_COUNT = 100;

type Res = Record<string, unknown>;

/** A list CMS holds about an organization. Not checked means it could not be read, never that it is empty. */
export interface CmsList<T> {
  checked: boolean;
  /** Everything CMS lists was read. */
  complete: boolean;
  /**
   * Complete: how many items there are. Not complete: how many entries CMS
   * counts (for staff that is roles, not people), or null when CMS gave no count.
   */
  total: number | null;
  items: T[];
}

/** One person with a role at an organization, from all of that person's roles there. */
export interface CmsPerson {
  npi: string | null;
  /** As CMS writes it; null when CMS did not return the person's record. */
  name: string | null;
  /** false when every role is marked inactive; null when no role says. */
  active: boolean | null;
  specialties: { code: string; display: string | null }[];
  /**
   * Every NPI-shaped number on the person's record and roles. The profile
   * builder checks these against the removal list and then drops the field.
   */
  npis_on_record?: string[];
}

/** How much of a list was read. Only a whole list can show that something is not on it. */
export type ReadState = 'whole' | 'part' | 'unread';

export interface CmsIndividual {
  checked: true;
  found: true;
  fetched_at: string;
  kind: 'individual';
  resource: Res;
  roles: Res[];
  organizations: Res[];
  locations: Res[];
  endpoints: Res[];
  partial: boolean;
  roles_read: ReadState;
  /** The locations the roles point to; never more complete than the roles. */
  locations_read: ReadState;
}

export interface CmsOrganization {
  checked: true;
  found: true;
  fetched_at: string;
  kind: 'organization';
  /** Endpoints it names stay references here: the profile's endpoints come from the endpoint files. */
  resource: Res;
  /** People with a role at the organization. */
  staff: CmsList<CmsPerson>;
  /** Locations that name the organization as their manager. */
  locations: CmsList<Res>;
  /** A read failed or ran out of time. A list that is only longer than one page is not partial. */
  partial: boolean;
}

export type CmsRecord =
  | { checked: false; fetched_at: string; reason: 'timeout' | 'http_error' | 'network' }
  | { checked: true; found: false; fetched_at: string }
  | CmsIndividual
  | CmsOrganization;

type Unchecked = Extract<CmsRecord, { checked: false }>;
type FailReason = Unchecked['reason'];

export type CmsGet =
  | { ok: true; body: Res }
  | { ok: false; notFound: true }
  | { ok: false; notFound: false; reason: FailReason; status?: number };

/**
 * One GET against the CMS FHIR API. 404 and 410 are "not found"; a 200 whose
 * body is not JSON, or is an OperationOutcome, is http_error. Never throws.
 * HTTP 429 (the API sends no Retry-After) is retried once after 500 ms plus up
 * to 250 ms of jitter; nothing else is retried. The 4 s limit applies per attempt.
 * `signal` lets a caller with a shorter limit end the whole call, retry included.
 */
export async function cmsGet(path: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<CmsGet> {
  const first = await cmsGetOnce(path, fetchImpl, signal);
  if (first.ok || first.notFound || first.status !== 429) return first;
  await pause(RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS, signal);
  return cmsGetOnce(path, fetchImpl, signal);
}

/** Waits, or returns at once when the signal aborts. Leaves no timer or listener behind. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function cmsGetOnce(path: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<CmsGet> {
  if (signal?.aborted) return { ok: false, notFound: false, reason: 'timeout' };
  const ctl = new AbortController();
  let giveUp = () => {};
  const timeout = new Promise<'timeout'>((resolve) => {
    giveUp = () => {
      ctl.abort();
      resolve('timeout');
    };
  });
  const timer = setTimeout(giveUp, CALL_TIMEOUT_MS);
  signal?.addEventListener('abort', giveUp, { once: true });
  try {
    const call = fetchImpl(`${CMS_FHIR}${path}`, {
      headers: { Accept: 'application/fhir+json' },
      signal: ctl.signal,
      // Next 14 defaults server-side GETs to force-cache; that would outlive our own
      // 6 h / 5 min lifetimes and could pin a not-found or partial record.
      cache: 'no-store',
    }).then(async (res) => {
      if (res.status === 404 || res.status === 410) return { notFound: true as const };
      if (!res.ok) return { reason: 'http_error' as const, status: res.status };
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { reason: 'http_error' as const };
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { reason: 'http_error' as const };
      }
      if ((body as Res).resourceType === 'OperationOutcome') return { reason: 'http_error' as const };
      return { body: body as Res };
    });
    // The call's own rejection after a timeout must not become unhandled.
    call.catch(() => undefined);
    const out = await Promise.race([call, timeout]);
    if (out === 'timeout') return { ok: false, notFound: false, reason: 'timeout' };
    if ('body' in out && out.body) return { ok: true, body: out.body };
    if ('notFound' in out) return { ok: false, notFound: true };
    return {
      ok: false,
      notFound: false,
      reason: 'reason' in out && out.reason ? out.reason : 'http_error',
      status: 'status' in out ? out.status : undefined,
    };
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return { ok: false, notFound: false, reason: aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', giveUp);
  }
}

const NPI_SYSTEMS = new Set([
  'http://hl7.org/fhir/sid/us-npi',
  'http://terminology.hl7.org/NamingSystem/npi',
]);

/** Same three-way match the repo uses elsewhere: either system URL, or a type coded NPI. */
export function resourceNpis(resource: Res): string[] {
  const ids = Array.isArray(resource.identifier) ? (resource.identifier as Res[]) : [];
  const out: string[] = [];
  for (const id of ids) {
    const value = typeof id.value === 'string' ? id.value : '';
    if (!/^\d{10}$/.test(value)) continue;
    const type = (id.type ?? {}) as Res;
    const codings = Array.isArray(type.coding) ? (type.coding as Res[]) : [];
    const coded = codings.some((c) => c.code === 'NPI') || type.text === 'NPI';
    if ((typeof id.system === 'string' && NPI_SYSTEMS.has(id.system)) || coded) out.push(value);
  }
  return out;
}

function bundleResources(body: Res): Res[] {
  const entries = Array.isArray(body.entry) ? (body.entry as Res[]) : [];
  return entries
    .map((e) => e.resource as Res | undefined)
    .filter((r): r is Res => !!r && typeof r === 'object');
}

const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Res[] => (Array.isArray(v) ? v.filter(isRes) : isRes(v) ? [v] : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const NUCC = /^[0-9]{3}[A-Z0-9]{6}X$/;

/** A search that answers 200 with something other than a Bundle has not answered. */
const searchResult = (res: CmsGet): CmsGet =>
  res.ok && res.body.resourceType !== 'Bundle' ? { ok: false, notFound: false, reason: 'http_error' } : res;

function hasNext(body: Res): boolean {
  const links = Array.isArray(body.link) ? (body.link as Res[]) : [];
  return links.some((l) => l.relation === 'next');
}

const REF_TYPES = ['Organization', 'Location', 'Endpoint'] as const;
type RefType = (typeof REF_TYPES)[number];
const SAFE_ID = /^[A-Za-z0-9.-]{1,64}$/;

type Refs = Record<RefType, string[]> & { invalid: Record<RefType, number> };

/** `Type/id` or an absolute URL ending in it; anything else is ignored. */
function parseRef(ref: unknown): { type: RefType; id: string } | null {
  if (!ref || typeof ref !== 'object') return null;
  const r = (ref as Res).reference;
  if (typeof r !== 'string') return null;
  const m = /(?:^|\/)(Organization|Location|Endpoint)\/([^/]*)$/.exec(r);
  return m ? { type: m[1] as RefType, id: m[2] } : null;
}

function refsOf(resource: Res, field: string): unknown[] {
  const v = resource[field];
  return Array.isArray(v) ? v : v ? [v] : [];
}

/** Distinct referenced ids by type, in reference order. An id with unsafe characters is counted, not kept. */
function collectRefs(sources: Res[], fields: string[]): Refs {
  const out: Refs = { Organization: [], Location: [], Endpoint: [], invalid: { Organization: 0, Location: 0, Endpoint: 0 } };
  const seen = new Set<string>();
  for (const s of sources) {
    for (const f of fields) {
      for (const raw of refsOf(s, f)) {
        const p = parseRef(raw);
        if (!p) continue;
        const k = `${p.type}/${p.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        if (SAFE_ID.test(p.id)) out[p.type].push(p.id);
        else out.invalid[p.type] += 1;
      }
    }
  }
  return out;
}

// ---- cache -----------------------------------------------------------------

const cache = new Map<string, { at: number; ttl: number; value: CmsRecord }>();

export function clearCmsCache(): void {
  cache.clear();
}

function cacheGet(key: string): CmsRecord | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > hit.ttl) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

/** The record held for an NPI, if any. Lets a caller skip work that only serves a new read. */
export const cachedCmsRecord = (npi: string): CmsRecord | undefined => cacheGet(npi);

/** A longer list read without its count: worth keeping only until a read that can count. */
const uncounted = (l: CmsList<unknown>): boolean => l.checked && !l.complete && l.total === null;

function cachePut(key: string, value: CmsRecord): void {
  if (!value.checked) return;
  const partial =
    value.found && (value.partial || (value.kind === 'organization' && (uncounted(value.staff) || uncounted(value.locations))));
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), ttl: partial ? PARTIAL_TTL_MS : CACHE_TTL_MS, value });
}

// ---- record ----------------------------------------------------------------

function unchecked(reason: FailReason): Unchecked {
  return { checked: false, fetched_at: new Date().toISOString(), reason };
}

/** `cmsGet` bound to one record's fetch and its overall time limit. */
type Get = (path: string) => Promise<CmsGet>;

/** A list that could not be read. */
export const UNREAD_LIST = { checked: false, complete: false, total: null, items: [] };

/**
 * The first page of a list, plus CMS's own count when there is more than a
 * page. A page with no next link is the whole list, so it needs no count.
 */
async function readList<T>(
  search: string,
  include: string,
  withCount: boolean,
  parse: (resources: Res[]) => { items: T[]; missing: boolean },
  get: Get,
): Promise<{ list: CmsList<T>; failed: boolean }> {
  const page = searchResult(await get(`/${search}&_count=${ORG_LIST_COUNT}${include}`));
  if (!page.ok) return { list: UNREAD_LIST, failed: true };
  const { items, missing } = parse(bundleResources(page.body));
  if (!hasNext(page.body)) {
    return { list: { checked: true, complete: !missing, total: missing ? null : items.length, items }, failed: missing };
  }
  if (!withCount) return { list: { checked: true, complete: false, total: null, items }, failed: missing };
  const count = await get(`/${search}&_summary=count`);
  const total = count.ok && typeof count.body.total === 'number' ? count.body.total : null;
  return { list: { checked: true, complete: false, total, items }, failed: missing || total === null };
}

/** The id in a reference or on a resource, without its path or a `Practitioner-` prefix. */
const practitionerId = (v: unknown): string | null =>
  typeof v === 'string' ? v.replace(/^.*\//, '').replace(/^Practitioner-/, '') || null : null;

/**
 * One entry per person, people with an active role first, otherwise in CMS's
 * order. A person whose record CMS did not return and whom no NPI identifies
 * cannot be checked against the removal list, so that person is `missing`, not listed.
 */
function staffOf(resources: Res[]): { items: CmsPerson[]; missing: boolean } {
  let missing = false;
  const records = new Map<string, Res>();
  for (const r of resources) {
    const id = r.resourceType === 'Practitioner' ? practitionerId(r.id) : null;
    if (id) records.set(id, r);
  }
  const roles = resources.filter((r) => r.resourceType === 'PractitionerRole');
  const people = new Map<string, CmsPerson & { npis_on_record: string[] }>();
  for (const role of [...roles.filter((r) => r.active !== false), ...roles.filter((r) => r.active === false)]) {
    const ref = isRes(role.practitioner) ? role.practitioner : {};
    const id = practitionerId(ref.reference);
    const record = id ? records.get(id) : undefined;
    const npi = [...(record ? resourceNpis(record) : []), id, ...npisIn(ref.identifier)].find(isValidNpi) ?? null;
    const name = (record ? practitionerName(record).display_name : '') || text(ref.display);
    const key = npi ?? id;
    if (!key || !(npi || (record && name))) {
      if (Object.keys(ref).length > 0) missing = true; // otherwise the role names nobody
      continue;
    }
    const known = people.get(key);
    const p = known ?? { npi, name, active: null, specialties: [], npis_on_record: [] };
    people.set(key, p);
    p.name ??= name;
    p.npis_on_record.push(...[role.id, role.identifier, ref, record?.id, record?.identifier].flatMap(npisIn));
    // Active roles come first, so an inactive one only counts for a person with no other.
    if (role.active === false && known && known.active !== false) continue;
    if (role.active === true) p.active = true;
    if (role.active === false) p.active = false;
    for (const c of objects(role.specialty).flatMap((s) => objects(s.coding))) {
      const code = text(c.code);
      if (code && NUCC.test(code) && !p.specialties.some((s) => s.code === code)) {
        p.specialties.push({ code, display: text(c.display) });
      }
    }
  }
  return { items: [...people.values()], missing };
}

/**
 * CMS can hold several organizations under one NPI, such as a group that lists
 * the NPIs of all its sites. The record that carries the NPI as its id is the
 * NPI's own; failing that, the one that lists the fewest NPIs is the closest to it.
 */
function ownRecord(matches: Res[], npi: string): Res | undefined {
  return (
    matches.find((r) => r.id === npi || r.id === `Organization-${npi}`) ??
    [...matches].sort((a, b) => resourceNpis(a).length - resourceNpis(b).length)[0]
  );
}

/**
 * An organization with its people and locations: three reads, and one more for
 * each list longer than a page when `withCounts` is set.
 */
async function organizationRecord(npi: string, withCounts: boolean, get: Get): Promise<CmsRecord> {
  const search = searchResult(await get(`/Organization?identifier=${npi}`));
  if (!search.ok) {
    return search.notFound ? { checked: true, found: false, fetched_at: new Date().toISOString() } : unchecked(search.reason);
  }
  const match = ownRecord(bundleResources(search.body).filter((r) => r.resourceType === 'Organization' && resourceNpis(r).includes(npi)), npi);
  if (!match) return { checked: true, found: false, fetched_at: new Date().toISOString() };
  const id = typeof match.id === 'string' && SAFE_ID.test(match.id) ? match.id : null;
  const unread = { list: UNREAD_LIST, failed: true };
  const [staff, locations] = await Promise.all([
    id
      ? readList(`PractitionerRole?organization=${id}`, '&_include=PractitionerRole:practitioner', withCounts, staffOf, get)
      : unread,
    id
      ? readList(`Location?organization=${id}`, '', withCounts, (rs) => ({ items: rs.filter((r) => r.resourceType === 'Location'), missing: false }), get)
      : unread,
  ]);
  return {
    checked: true,
    found: true,
    fetched_at: new Date().toISOString(),
    kind: 'organization',
    resource: match,
    staff: staff.list,
    locations: locations.list,
    partial: staff.failed || locations.failed,
  };
}

export async function fetchCmsRecord(
  npi: string,
  kindHint?: 'individual' | 'organization',
  fetchImpl: typeof fetch = fetch,
): Promise<CmsRecord> {
  if (typeof npi !== 'string' || !/^\d{10}$/.test(npi)) {
    throw new TypeError('fetchCmsRecord needs a 10-digit NPI; validate before calling');
  }
  // One entry for one NPI, whatever the hint. Only a person-only lookup stands
  // apart: its "not found" says nothing about an organization.
  const key = kindHint === 'individual' ? `${npi}:individual` : npi;
  const cached = cacheGet(key);
  if (cached) return cached;

  // Past the limit every open read ends and no new one starts, so what was read
  // by then comes back partial, or unchecked when that is not even the main record.
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), RECORD_TIMEOUT_MS);
  try {
    const record = await load(npi, kindHint, (path) => cmsGet(path, fetchImpl, limit.signal));
    cachePut(key, record);
    return record;
  } finally {
    clearTimeout(timer);
  }
}

async function load(
  npi: string,
  kindHint: 'individual' | 'organization' | undefined,
  get: Get,
): Promise<CmsRecord> {
  if (kindHint === 'organization') {
    const org = await organizationRecord(npi, true, get);
    // NPPES and CMS can disagree on the kind. "Not found" needs both answers.
    return org.checked && !org.found ? load(npi, 'individual', get) : org;
  }

  const roleUrl = `/PractitionerRole?practitioner=${npi}&_count=${ROLE_COUNT}`;
  const [prac, withIncludes] = await Promise.all([
    get(`/Practitioner/Practitioner-${npi}`),
    get(`${roleUrl}&_include=PractitionerRole:organization&_include=PractitionerRole:location`),
  ]);

  if (!prac.ok) {
    if (!prac.notFound) return unchecked(prac.reason);
    if (kindHint === 'individual') {
      return { checked: true, found: false, fetched_at: new Date().toISOString() };
    }
    // Two reads went to the practitioner, so the counts are left out: CMS starts
    // refusing after a short burst, and a profile keeps to five reads.
    return organizationRecord(npi, false, get);
  }
  if (prac.body.resourceType !== 'Practitioner') return unchecked('http_error');

  // Only a 400 (the server refusing the includes) falls back; 429, 5xx and a
  // timeout do not, because the plain search would meet the same trouble.
  const roleRes = searchResult(
    !withIncludes.ok && !withIncludes.notFound && withIncludes.status === 400 ? await get(roleUrl) : withIncludes,
  );

  // A role search that 404s is a failed search, not an empty one.
  const roles_read: ReadState = !roleRes.ok ? 'unread' : hasNext(roleRes.body) ? 'part' : 'whole';
  let roles: Res[] = [];
  let included: Res[] = [];
  if (roleRes.ok) {
    const all = bundleResources(roleRes.body);
    roles = all.filter((r) => r.resourceType === 'PractitionerRole');
    included = all.filter((r) => r.resourceType === 'Organization' || r.resourceType === 'Location');
  }

  const refs = collectRefs(roles, ['organization', 'location', 'endpoint']);
  const found: Record<RefType, Map<string, Res>> = {
    Organization: new Map(),
    Location: new Map(),
    Endpoint: new Map(),
  };
  const wantedIds = {
    Organization: new Set(refs.Organization),
    Location: new Set(refs.Location),
    Endpoint: new Set(refs.Endpoint),
  };
  // Only referenced resources are kept, matched by type and id.
  for (const r of included) {
    const t = r.resourceType as RefType;
    if (typeof r.id === 'string' && wantedIds[t].has(r.id) && !found[t].has(r.id)) found[t].set(r.id, r);
  }

  const tasks: Promise<void>[] = [];
  for (const t of ['Organization', 'Location'] as const) {
    const missing = refs[t].filter((id) => !found[t].has(id));
    for (let i = 0; i < missing.length && i < BATCH_IDS * MAX_BATCHES; i += BATCH_IDS) {
      tasks.push(batchRead(t, missing.slice(i, i + BATCH_IDS), wantedIds[t], found[t], get));
    }
  }
  for (const id of refs.Endpoint.slice(0, MAX_ENDPOINT_READS)) {
    tasks.push(
      get(`/Endpoint/${encodeURIComponent(id)}`).then((res) => {
        if (res.ok) found.Endpoint.set(id, res.body);
      }),
    );
  }
  await Promise.all(tasks);

  const pick = (t: RefType): Res[] =>
    refs[t].flatMap((id) => {
      const r = found[t].get(id);
      return r ? [r] : [];
    });
  // Anything referenced and still missing, for any reason, makes the record partial.
  const isMissing = (t: RefType) => refs.invalid[t] > 0 || refs[t].some((id) => !found[t].has(id));
  const noLocation = isMissing('Location') && found.Location.size === 0;
  return {
    checked: true,
    found: true,
    fetched_at: new Date().toISOString(),
    kind: 'individual',
    resource: prac.body,
    roles,
    organizations: pick('Organization'),
    locations: pick('Location'),
    endpoints: pick('Endpoint'),
    partial: roles_read !== 'whole' || REF_TYPES.some(isMissing),
    roles_read,
    locations_read: roles_read === 'unread' || noLocation ? 'unread' : roles_read === 'part' || isMissing('Location') ? 'part' : 'whole',
  };
}

/** One `_id` search for up to 50 ids. A failed or short answer just leaves ids unfound. */
async function batchRead(
  type: 'Organization' | 'Location',
  ids: string[],
  wanted: Set<string>,
  into: Map<string, Res>,
  get: Get,
): Promise<void> {
  const res = await get(`/${type}?_id=${ids.map(encodeURIComponent).join(',')}&_count=100`);
  if (!res.ok) return;
  for (const r of bundleResources(res.body)) {
    if (r.resourceType === type && typeof r.id === 'string' && wanted.has(r.id) && !into.has(r.id)) {
      into.set(r.id, r);
    }
  }
}

/** One practitioner from a name search, read from the search result itself. */
export interface CmsPractitionerHit {
  npi: string;
  /** Every given name and the family name of the picked name; '' when the record has none. */
  display_name: string;
  family: string | null;
  /** The first given name. */
  given: string | null;
  city: string | null;
  state: string | null;
  zip5: string | null;
  taxonomy_codes: string[];
  credentials: string[];
  /** null when the record does not say. */
  active: boolean | null;
  /** Every NPI on the record. To screen it for removals only; never shown or returned. */
  npis_on_record: string[];
}

/** The picked name: every given name and the family name, plus its parts. */
function practitionerName(r: Res): { display_name: string; family: string | null; given: string | null } {
  const name = pickedName(objects(r.name));
  const givens = (Array.isArray(name?.given) ? name.given : []).map(text).filter((g): g is string => !!g);
  const family = text(name?.family);
  return { display_name: [...givens, family].filter(Boolean).join(' '), family, given: givens[0] ?? null };
}

function practitionerHit(r: Res, npi: string, searchedState: string | undefined): CmsPractitionerHit {
  const addresses = objects(r.address);
  const inState = addresses.find((a) => text(a.state)?.toUpperCase() === searchedState?.toUpperCase());
  const address = (searchedState ? inState : undefined) ?? addresses[0];
  const zip = text(address?.postalCode)?.replace(/\D/g, '').slice(0, 5);

  const taxonomy = new Set<string>();
  const credentials = new Set<string>();
  for (const q of objects(r.qualification)) {
    for (const c of isRes(q.code) ? objects(q.code.coding) : []) {
      const code = text(c.code);
      if (!code) continue;
      if (NUCC.test(code)) taxonomy.add(code);
      else if (text(c.system)?.toLowerCase().includes('credential')) credentials.add(code);
    }
  }
  return {
    npi,
    ...practitionerName(r),
    city: text(address?.city),
    state: text(address?.state)?.toUpperCase() ?? null,
    zip5: zip && zip.length === 5 ? zip : null,
    taxonomy_codes: [...taxonomy],
    credentials: [...credentials],
    active: typeof r.active === 'boolean' ? r.active : null,
    npis_on_record: [...new Set([...resourceNpis(r), ...npisIn([r.id, r.identifier])])],
  };
}

export interface CmsPractitionerSearch {
  checked: boolean;
  npis: string[];
  practitioners: CmsPractitionerHit[];
  /** The server holds more matches than the page that was read. */
  more: boolean;
}

/** Name search over practitioners, first page only. Any failure is { checked: false }; never throws. */
export async function searchCmsPractitioners(
  q: { family: string; given?: string; state?: string },
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<CmsPractitionerSearch> {
  const failed: CmsPractitionerSearch = { checked: false, npis: [], practitioners: [], more: false };
  try {
    const params = new URLSearchParams({ family: q.family });
    if (q.given) params.set('given', q.given);
    if (q.state) params.set('address-state', q.state);
    params.set('_count', String(SEARCH_COUNT));
    const res = searchResult(await cmsGet(`/Practitioner?${params.toString()}`, fetchImpl, signal));
    if (!res.ok) return failed;
    const npis = new Set<string>();
    const practitioners: CmsPractitionerHit[] = [];
    for (const r of bundleResources(res.body)) {
      if (r.resourceType !== 'Practitioner') continue;
      const own = resourceNpis(r);
      if (own.length && !npis.has(own[0])) practitioners.push(practitionerHit(r, own[0], q.state));
      for (const n of own) npis.add(n);
    }
    return { checked: true, npis: [...npis], practitioners, more: hasNext(res.body) };
  } catch {
    return failed;
  }
}
