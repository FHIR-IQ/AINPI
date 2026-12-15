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
 */

import { pickedName } from '@/lib/picked-name';

export const CMS_FHIR = 'https://directory.cms.gov/fhir';

const CALL_TIMEOUT_MS = 4000;
/** Everything one `fetchCmsRecord` does: first reads, retries, fallbacks and follow-up reads. */
const RECORD_TIMEOUT_MS = 8000;
const ROLE_COUNT = 200;
const MAX_ROUND2_READS = 25;
const MAX_ENDPOINT_READS = 10;
const BATCH_IDS = 50;
const MAX_BATCHES = 2;
const RETRY_BASE_MS = 500;
const RETRY_JITTER_MS = 250;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const PARTIAL_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 5000;
const SEARCH_COUNT = 20;

type Res = Record<string, unknown>;

export type CmsRecord =
  | { checked: false; fetched_at: string; reason: 'timeout' | 'http_error' | 'network' }
  | { checked: true; found: false; fetched_at: string }
  | {
      checked: true;
      found: true;
      fetched_at: string;
      kind: 'individual' | 'organization';
      resource: Res;
      roles: Res[];
      organizations: Res[];
      locations: Res[];
      endpoints: Res[];
      partial: boolean;
    };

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

function hasNext(body: Res): boolean {
  const links = Array.isArray(body.link) ? (body.link as Res[]) : [];
  return links.some((l) => l.relation === 'next');
}

const REF_TYPES = ['Organization', 'Location', 'Endpoint'] as const;
type RefType = (typeof REF_TYPES)[number];
const SAFE_ID = /^[A-Za-z0-9.-]{1,64}$/;

type Refs = { Organization: string[]; Location: string[]; Endpoint: string[]; invalid: number };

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
  const out: Refs = { Organization: [], Location: [], Endpoint: [], invalid: 0 };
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
        else out.invalid += 1;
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

function cachePut(key: string, value: CmsRecord): void {
  if (!value.checked) return;
  const partial = value.found && value.partial;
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

async function readRound2(
  refs: { type: RefType; id: string }[],
  get: Get,
): Promise<{ organizations: Res[]; locations: Res[]; endpoints: Res[]; partial: boolean }> {
  let partial = refs.length > MAX_ROUND2_READS;
  const wanted = refs.slice(0, MAX_ROUND2_READS);
  const results = await Promise.all(
    wanted.map((r) => get(`/${r.type}/${encodeURIComponent(r.id)}`)),
  );
  const organizations: Res[] = [];
  const locations: Res[] = [];
  const endpoints: Res[] = [];
  results.forEach((res, i) => {
    if (!res.ok) {
      partial = true;
      return;
    }
    const t = wanted[i].type;
    (t === 'Organization' ? organizations : t === 'Location' ? locations : endpoints).push(res.body);
  });
  return { organizations, locations, endpoints, partial };
}

async function organizationRecord(npi: string, get: Get): Promise<CmsRecord> {
  const search = await get(`/Organization?identifier=${npi}`);
  if (!search.ok) {
    return search.notFound ? { checked: true, found: false, fetched_at: new Date().toISOString() } : unchecked(search.reason);
  }
  const match = bundleResources(search.body).find(
    (r) => r.resourceType === 'Organization' && resourceNpis(r).includes(npi),
  );
  if (!match) return { checked: true, found: false, fetched_at: new Date().toISOString() };
  const epRefs = collectRefs([match], ['endpoint']);
  const round2 = await readRound2(
    epRefs.Endpoint.map((id) => ({ type: 'Endpoint' as const, id })),
    get,
  );
  return {
    checked: true,
    found: true,
    fetched_at: new Date().toISOString(),
    kind: 'organization',
    resource: match,
    roles: [],
    organizations: [],
    locations: [],
    endpoints: round2.endpoints,
    partial: round2.partial || epRefs.invalid > 0,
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
  const key = `${npi}:${kindHint ?? ''}`;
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
  if (kindHint === 'organization') return organizationRecord(npi, get);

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
    return organizationRecord(npi, get);
  }
  if (prac.body.resourceType !== 'Practitioner') return unchecked('http_error');

  // Only a 400 (the server refusing the includes) falls back; 429, 5xx and a
  // timeout do not, because the plain search would meet the same trouble.
  const roleRes =
    !withIncludes.ok && !withIncludes.notFound && withIncludes.status === 400
      ? await get(roleUrl)
      : withIncludes;

  let partial = false;
  let roles: Res[] = [];
  let included: Res[] = [];
  if (roleRes.ok) {
    const all = bundleResources(roleRes.body);
    roles = all.filter((r) => r.resourceType === 'PractitionerRole');
    included = all.filter((r) => r.resourceType === 'Organization' || r.resourceType === 'Location');
    if (hasNext(roleRes.body)) partial = true;
  } else {
    // A role search that 404s is a failed search, not an empty one.
    partial = true;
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
  const stillMissing = REF_TYPES.some((t) => refs[t].some((id) => !found[t].has(id)));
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
    partial: partial || refs.invalid > 0 || stillMissing,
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
}

const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const objects = (v: unknown): Res[] => (Array.isArray(v) ? v.filter(isRes) : isRes(v) ? [v] : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function practitionerHit(r: Res, npi: string, searchedState: string | undefined): CmsPractitionerHit {
  const name = pickedName(objects(r.name));
  const givens = (Array.isArray(name?.given) ? name.given : []).map(text).filter((g): g is string => !!g);
  const family = text(name?.family);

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
      if (/^[0-9]{3}[A-Z0-9]{6}X$/.test(code)) taxonomy.add(code);
      else if (text(c.system)?.toLowerCase().includes('credential')) credentials.add(code);
    }
  }
  return {
    npi,
    display_name: [...givens, family].filter(Boolean).join(' '),
    family,
    given: givens[0] ?? null,
    city: text(address?.city),
    state: text(address?.state)?.toUpperCase() ?? null,
    zip5: zip && zip.length === 5 ? zip : null,
    taxonomy_codes: [...taxonomy],
    credentials: [...credentials],
    active: typeof r.active === 'boolean' ? r.active : null,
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
    const res = await cmsGet(`/Practitioner?${params.toString()}`, fetchImpl, signal);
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
