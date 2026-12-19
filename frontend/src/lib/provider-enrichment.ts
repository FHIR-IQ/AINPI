/**
 * Context about a provider from the private R2 bucket `ainpi-enrichment`
 * (built by the Python enrichment build): hospital affiliations, Medicare
 * patient counts, county rural and shortage-area context, hospital ownership,
 * and the Medicare enrollment files (order and referring, attending and
 * rendering, opt-out, revalidation, NPPES deactivation, missing digital
 * contact, and the public provider enrollment file PPEF), plus CMS's
 * taxonomy crosswalk, read only for the taxonomy codes a lookup names.
 *
 * Server-only: it holds a read-only R2 key. Objects are read with a SigV4
 * signed GET (`r2-sign.ts`), gzip JSON decoded with `zlib.gunzipSync`.
 *
 * Three states, never two: a source is found, not found, or not checked.
 * Any read that fails (network, status, parse) is `checked: false`; an NPI
 * that is simply not in a bucket file that was read is an empty answer.
 * A hospital with no `owners` key has unknown ownership (null), never zero.
 * An enrollment file older than its age limit (`ENROLLMENT_MAX_AGE_DAYS`,
 * compared with the reader's clock on every lookup) is not checked, never
 * "not listed": these files change often, so an old copy is worse than none.
 *
 * Caching, per reader: `current.json` and the manifest 1 h, hospitals and
 * zip-area 6 h, NPI bucket files in an LRU of 500 for 24 h. A failed load is
 * remembered 60 s so a fault is not fetched again on every view. A stale copy
 * is served when a refresh fails. Nothing here logs an NPI, URL, key or header.
 *
 * `reader.enrollment(npis)` reads the enrollment facts for a list of NPIs
 * (roster verification, the `check_medicare_enrollment` MCP tool): the
 * manifest once, then each shard (`NPI % NPI_BUCKETS`) once for the whole
 * list, under a time budget. An NPI whose shard was not read in time, or
 * failed, gets `null`, never the facts of an NPI absent from a file. A
 * roster passes `isolated`, so its shards never enter the shared cache.
 */
import { gunzipSync } from 'zlib';
import { FAILED_LOAD_MS, withDeadline } from '@/lib/deadline';
import { NPI_BUCKETS } from '@/lib/npi-buckets';
import { signS3Get } from '@/lib/r2-sign';

/** The six files roster verification and the `check_medicare_enrollment` tool answer for. */
export type EnrollmentSourceKey =
  | 'order_referring' | 'fiss_attending' | 'opt_out' | 'revalidation' | 'deactivated' | 'no_digital_contact';
/**
 * Every file read into `Enrollment`: the six, and PPEF, which gives the
 * Medicare provider type of each enrollment and is shown on the profile only.
 */
export type EnrollmentFactKey = EnrollmentSourceKey | 'ppef';
export type EnrichmentSourceKey =
  | 'facility_affiliation' | 'hospital_general' | 'medicare_by_provider' | 'rucc' | 'hpsa' | 'zip_county' | 'hospital_ownership'
  | 'taxonomy_crosswalk'
  | EnrollmentFactKey;
export interface EnrichmentSource { as_of: string; rows: number; url: string; year?: number }
export interface Hospital { ccn: string; /** false: the CCN is not in Hospital General Information, so every other field is null. */ known: boolean; name: string | null; city: string | null; state: string | null; type: string | null; ownership: string | null; rating: string | null }
export interface HospitalFacts extends Hospital {
  /** null when the build has no ownership entry for this hospital: unknown, not none. */
  owners: { name: string; role: string; pct: string | null }[] | null;
  individual_owners: number | null;
}
export interface MedicareStats { benes: number | null; services: number | null; avg_age: number | null; dual_pct: number | null; risk: number | null }
export interface Area {
  zip: string; fips: string; county: string | null; state: string | null; share: number;
  rucc: number | null; rucc_text: string | null;
  /**
   * null when the build has no HPSA source, or when the county was not matched
   * (the ZIP file's 2010 county code has no current code in RUCC and HRSA).
   */
  hpsa: Record<'primary_care' | 'mental_health' | 'dental', 'whole' | 'part' | 'none'> | null;
}
/** Days after its own data date that each enrollment file is still relied on. */
export const ENROLLMENT_MAX_AGE_DAYS: Record<EnrollmentFactKey, number> = {
  order_referring: 30,
  fiss_attending: 30,
  // 75, not 60: CMS has gone 59 days between opt-out updates, then about 4 days to publish and up to 7 to our weekly build.
  opt_out: 75,
  revalidation: 60,
  deactivated: 60,
  no_digital_contact: 150,
  // Quarterly, measured: file dates 2026-04-01, 2026-07-17 and 2026-09-29 were 107 and 74 days apart, and the
  // 2026-04-01 file was uploaded 40 days after its date (Last-Modified 2026-05-11). 107 + 40 + up to 7 days of
  // build lag is 154, so 160.
  ppef: 160,
};
/** How long one lookup waits for the crosswalk file before reading it as not checked; the whole lookup has 4 s. */
export const CROSSWALK_READ_MS = 2_000;

/** Days after its date that CMS's taxonomy crosswalk is relied on: CMS revises it about once a year. */
export const CROSSWALK_MAX_AGE_DAYS = 400;

/**
 * One enrollment file's answer for one NPI. `not_checked` says why: the build
 * has no such source (`missing`), its date is past the age limit (`old`), its
 * date is unreadable or in the future (`undated`), or the build has the file
 * but this NPI's entry cannot be read from it (`unread`, PPEF only).
 */
export type FileFact<T> =
  | { state: 'not_checked'; reason: 'missing' | 'old' | 'undated' | 'unread'; as_of: string | null }
  | { state: 'none'; as_of: string }
  | { state: 'found'; as_of: string; value: T };
/** Which of the five Order and Referring columns read Y. */
export interface OrderReferring { b: boolean; d: boolean; h: boolean; p: boolean; s: boolean }
export interface OptOut { start: string | null; end: string | null; order_refer: boolean | null }
/** `due` is an ISO date, or "TBD" when CMS lists none (it lists one only within six months). */
export interface RevalidationEntry { due: string; state: string; type: string }
/** A Medicare provider or specialty type: CMS's code and its description, as the file writes them. */
export interface MedicareType { code: string; desc: string }
export interface Enrollment {
  order_referring: FileFact<OrderReferring>;
  fiss_attending: FileFact<true>;
  opt_out: FileFact<OptOut>;
  revalidation: FileFact<RevalidationEntry[]>;
  /** The deactivation date the NPPES report gives. */
  deactivated: FileFact<string>;
  no_digital_contact: FileFact<true>;
  /** The provider types PPEF lists for this NPI's Medicare enrollments. */
  ppef: FileFact<MedicareType[]>;
}

/**
 * What CMS's taxonomy crosswalk maps each taxonomy code to. A code the
 * crosswalk does not list maps to an empty list. These are derived from the
 * taxonomy code, never CMS's statement about the provider.
 */
export type CrosswalkAnswer =
  | { state: 'not_checked'; reason: 'missing' | 'old' | 'undated' | 'unread'; as_of: string | null }
  | { state: 'checked'; as_of: string; url: string; by_taxonomy: Record<string, MedicareType[]> };

const DAY_MS = 24 * 60 * 60 * 1000;

/** A real calendar day written YYYY-MM-DD, or null. */
function isoDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v) ? v : null;
}

/** Whether a source's copy may be relied on at `now`: missing, undated (or dated ahead of the clock), old, or its date. */
function ageOf(src: EnrichmentSource | undefined, maxDays: number, now: number):
  | { ok: false; reason: 'missing' | 'old' | 'undated'; as_of: string | null }
  | { ok: true; as_of: string } {
  if (!src) return { ok: false, reason: 'missing', as_of: null };
  const as_of = isoDay(src.as_of);
  if (!as_of) return { ok: false, reason: 'undated', as_of: null };
  const age = Math.floor((now - Date.parse(`${as_of}T00:00:00Z`)) / DAY_MS);
  if (age < 0) return { ok: false, reason: 'undated', as_of };
  if (age > maxDays) return { ok: false, reason: 'old', as_of };
  return { ok: true, as_of };
}

/** `[[code, description], ...]` as the build writes it, or null when there is no usable pair. */
function medicareTypes(v: unknown): MedicareType[] | null {
  if (!Array.isArray(v)) return null;
  const list = v
    .filter((e): e is [string, unknown] => Array.isArray(e) && typeof e[0] === 'string' && !!e[0].trim())
    .map(([code, desc]) => ({ code: code.trim(), desc: typeof desc === 'string' ? desc.trim() : '' }));
  return list.length ? list : null;
}

/** A taxonomy code as NUCC writes it: ten characters ending in X. */
const NUCC_CODE = /^[0-9A-Z]{9}X$/;

/** The crosswalk's entries for the codes asked for, with its age checked against `now`. Pure. */
export function crosswalkAnswer(
  ref: unknown,
  sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>,
  taxonomies: string[],
  now: number,
): CrosswalkAnswer {
  const src = sources.taxonomy_crosswalk;
  const age = ageOf(src, CROSSWALK_MAX_AGE_DAYS, now);
  if (!age.ok) return { state: 'not_checked', reason: age.reason, as_of: age.as_of };
  if (!ref || typeof ref !== 'object') return { state: 'not_checked', reason: 'unread', as_of: age.as_of };
  const by_taxonomy: Record<string, MedicareType[]> = {};
  for (const t of taxonomies) {
    const code = t.trim().toUpperCase();
    if (!NUCC_CODE.test(code) || code in by_taxonomy) continue;
    const raw = Object.prototype.hasOwnProperty.call(ref, code) ? (ref as Raw)[code] : undefined;
    by_taxonomy[code] = medicareTypes(raw) ?? [];
  }
  return { state: 'checked', as_of: age.as_of, url: src!.url, by_taxonomy };
}

/**
 * The enrollment facts for one NPI's shard record, with each file's age
 * checked against `now`. Pure, so a test can pin the clock.
 */
export function enrollmentFacts(
  rec: Record<string, any> | undefined,
  sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>,
  now: number,
  /** The manifest's `ppef_types`: `[[code, description], ...]`, which a shard's `pt` indexes. */
  ppefTypes?: unknown,
): Enrollment {
  function fact<T>(key: EnrollmentFactKey, raw: unknown, read: (v: any) => T | null): FileFact<T> {
    const age = ageOf(sources[key], ENROLLMENT_MAX_AGE_DAYS[key], now);
    if (!age.ok) return { state: 'not_checked', reason: age.reason, as_of: age.as_of };
    const { as_of } = age;
    const value = raw === undefined || raw === null ? null : read(raw);
    return value === null ? { state: 'none', as_of } : { state: 'found', as_of, value };
  }
  const flag = (v: unknown): true | null => (v === 1 || v === true ? true : null);
  return {
    order_referring: fact('order_referring', rec?.or, (v) =>
      v && typeof v === 'object' ? { b: v.b === true, d: v.d === true, h: v.h === true, p: v.p === true, s: v.s === true } : null),
    fiss_attending: fact('fiss_attending', rec?.ar, flag),
    opt_out: fact('opt_out', rec?.oo, (v) =>
      v && typeof v === 'object'
        ? { start: isoDay(v.start), end: isoDay(v.end), order_refer: typeof v.order_refer === 'boolean' ? v.order_refer : null }
        : null),
    revalidation: fact('revalidation', rec?.rv, (v) => {
      if (!Array.isArray(v)) return null;
      const list = v
        .filter((e) => e && typeof e === 'object' && (e.due === 'TBD' || isoDay(e.due)))
        .map((e) => ({ due: String(e.due), state: typeof e.state === 'string' ? e.state : '', type: typeof e.type === 'string' ? e.type : '' }));
      return list.length ? list : null;
    }),
    deactivated: fact('deactivated', rec?.dx, (v) => isoDay(v)),
    no_digital_contact: fact('no_digital_contact', rec?.ndc, flag),
    ppef: ppefFact(rec?.pt, sources, now, ppefTypes),
  };
}

/**
 * A shard's `pt` is a list of indexes into the manifest's PPEF type table. An index the table cannot
 * answer (no table, or one too short) means this entry cannot be read: not checked (`unread`), never "not listed",
 * and never "not in the build", because the build does carry the file.
 */
function ppefFact(
  raw: unknown,
  sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>,
  now: number,
  types: unknown,
): FileFact<MedicareType[]> {
  const age = ageOf(sources.ppef, ENROLLMENT_MAX_AGE_DAYS.ppef, now);
  if (!age.ok) return { state: 'not_checked', reason: age.reason, as_of: age.as_of };
  if (raw === undefined || raw === null) return { state: 'none', as_of: age.as_of };
  // Anything but a list of indexes (a malformed entry, the old pair form) cannot be read: never "not listed".
  const ids = Array.isArray(raw) && raw.length && raw.every((i) => Number.isInteger(i) && i >= 0) ? (raw as number[]) : null;
  const table = medicareTable(types);
  if (!ids || !table || ids.some((i) => i >= table.length)) return { state: 'not_checked', reason: 'unread', as_of: age.as_of };
  return { state: 'found', as_of: age.as_of, value: ids.map((i) => table[i]) };
}

/** The PPEF type table, every entry a `[code, description]`, or null when it cannot be read whole. */
function medicareTable(v: unknown): MedicareType[] | null {
  if (!Array.isArray(v)) return null;
  const out: MedicareType[] = [];
  for (const e of v) {
    if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[0].trim()) return null;
    out.push({ code: e[0].trim(), desc: typeof e[1] === 'string' ? e[1].trim() : '' });
  }
  return out;
}

export type EnrichmentLookup =
  | { configured: false }
  | { configured: true; checked: false }
  | {
      configured: true; checked: true; build: string;
      sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>;
      hospitals: Hospital[]; medicare: MedicareStats | null; hospital_facts: HospitalFacts[];
      areas: Record<string, Area | null>;
      enrollment: Enrollment;
      /** Asked for the taxonomy codes the lookup named; checked with an empty `by_taxonomy` when none were named. Absent reads as not checked. */
      crosswalk?: CrosswalkAnswer;
    };

/**
 * The enrollment facts for a list of NPIs. `facts` holds one entry per NPI
 * asked for: its facts, or null when its shard could not be read in time.
 * `now` is the clock the ages were measured against.
 */
export type EnrollmentBatch =
  | { configured: false }
  | { configured: true; checked: false }
  | {
      configured: true; checked: true; build: string; now: number;
      sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>;
      facts: Map<string, Enrollment | null>;
      shards_read: number; shards_failed: number;
    };

export interface EnrollmentBatchOptions {
  /** Time for the whole read, manifest included. Shards not read by then are null. */
  budgetMs?: number;
  /**
   * Read the shards into a map that lives for this call only, never the
   * shared LRU, so a large roster cannot evict the profile's objects or hold
   * hundreds of shards in memory after it returns. The manifest still comes
   * through the shared cache.
   */
  isolated?: boolean;
}

export type EnrichmentReader = ((npi: string, zips: string[], taxonomies?: string[]) => Promise<EnrichmentLookup>) & {
  enrollment: (npis: string[], opts?: EnrollmentBatchOptions) => Promise<EnrollmentBatch>;
  /** Objects held in the shared cache: for tests and diagnostics. */
  cacheSize: () => number;
};

const ENROLLMENT_BUDGET_MS = 8_000;
const SHARD_CONCURRENCY = 16;
// A shard is not started with less than this left. A timed-out read keeps its
// fetch running, and a timer can fire a millisecond before the budget's clock
// reads zero, so a worker could start a 17th fetch beside the abandoned one
// (seen in CI 2026-12-19). A read started this late cannot finish anyway.
const MIN_SHARD_READ_MS = 25;

const HOUR = 3_600_000;
const TTL_ROOT = HOUR;
const TTL_REF = 6 * HOUR;
const TTL_BUCKET = 24 * HOUR;
const LRU_MAX = 500;
const FETCH_MS = 8_000;

type Raw = Record<string, any>;

interface Entry { value: unknown; at: number }

export function createEnrichmentReader(o: {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  now?: () => number;
}): EnrichmentReader {
  const now = o.now ?? Date.now;
  const cache = new Map<string, Entry>(); // insertion order = LRU order
  const inflight = new Map<string, Promise<unknown>>();
  const failed = new Map<string, number>();

  /** One signed read of one object, decoded. No cache: `get` adds that. */
  async function fetchObject(key: string, gz: boolean, cfg: { host: string; bucket: string; id: string; secret: string }): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_MS);
    try {
      const path = `/${cfg.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
      const headers = signS3Get({
        host: cfg.host, path, region: 'auto', accessKeyId: cfg.id, secretAccessKey: cfg.secret, date: new Date(now()),
      });
      // no-store: Next.js must not keep a private object in its data cache.
      const res = await o.fetch(`https://${cfg.host}${path}`, { headers, signal: ctl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`enrichment object status ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return JSON.parse((gz ? gunzipSync(buf) : buf).toString('utf8'));
    } finally {
      clearTimeout(timer);
    }
  }

  async function get(
    key: string, ttl: number, gz: boolean,
    cfg: { host: string; bucket: string; id: string; secret: string },
  ): Promise<unknown> {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) {
      cache.delete(key); cache.set(key, hit);
      return hit.value;
    }
    const failedAt = failed.get(key);
    if (failedAt !== undefined && now() - failedAt < FAILED_LOAD_MS) {
      if (hit) return hit.value;
      throw new Error('enrichment object not read');
    }
    let p = inflight.get(key);
    if (!p) {
      p = (async () => {
        try {
          const value = await fetchObject(key, gz, cfg);
          cache.set(key, { value, at: now() });
          failed.delete(key);
          while (cache.size > LRU_MAX) cache.delete(cache.keys().next().value as string);
          return value;
        } catch (e) {
          failed.set(key, now());
          if (hit) return hit.value; // stale beats nothing
          throw e;
        }
      })();
      inflight.set(key, p);
      // After the set: a throw before the first await settles p early, and a delete inside it would run first.
      const done = () => { inflight.delete(key); };
      p.then(done, done);
    }
    return p;
  }

  type Cfg = { host: string; bucket: string; id: string; secret: string };
  function config(): Cfg | null {
    const { R2_ACCOUNT_ID: acct, R2_ENRICH_BUCKET: bucket, R2_ENRICH_RO_KEY_ID: id, R2_ENRICH_RO_SECRET: secret } = o.env;
    if (!acct || !bucket || !id || !secret) return null;
    return { host: `${acct}.r2.cloudflarestorage.com`, bucket, id, secret };
  }

  /** The current build and its manifest's sources. Throws when either cannot be read. */
  async function root(cfg: Cfg) {
    const cur = (await get('enrichment/current.json', TTL_ROOT, false, cfg)) as { build?: string };
    if (!cur || typeof cur.build !== 'string' || !/^[\w-]+$/.test(cur.build)) throw new Error('bad current.json');
    const build = cur.build;
    const base = `enrichment/${build}`;
    const manifest = (await get(`${base}/manifest.json`, TTL_ROOT, false, cfg)) as {
      sources?: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>; ppef_types?: unknown;
    };
    // The PPEF type table stays here: `sources` goes out with every profile, the table is only for reading shards.
    return { build, base, sources: manifest.sources ?? {}, ppefTypes: manifest.ppef_types };
  }

  async function enrollment(npis: string[], opts: EnrollmentBatchOptions = {}): Promise<EnrollmentBatch> {
    const cfg = config();
    if (!cfg) return { configured: false };
    // The real clock, because withDeadline's timer runs on it.
    const end = Date.now() + (opts.budgetMs ?? ENROLLMENT_BUDGET_MS);
    const left = () => end - Date.now();
    let r: Awaited<ReturnType<typeof root>>;
    try {
      r = await withDeadline(() => root(cfg), Math.max(left(), 0));
    } catch (e) {
      console.error('provider enrichment read failed', e instanceof Error ? e.name : 'unknown');
      return { configured: true, checked: false };
    }
    const at = now();
    const facts = new Map<string, Enrollment | null>();
    const shards = new Map<number, string[]>();
    for (const npi of npis) {
      if (facts.has(npi)) continue;
      facts.set(npi, null);
      if (!/^\d{10}$/.test(npi)) continue; // until its shard is read
      const shard = Number(npi) % NPI_BUCKETS;
      const list = shards.get(shard);
      if (list) list.push(npi); else shards.set(shard, [npi]);
    }
    const queue = [...shards.entries()];
    let readShards = 0;
    let failedShards = 0;
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const [shard, members] = job;
        // Past the budget a shard is not started; its NPIs stay null (not checked).
        if (left() < MIN_SHARD_READ_MS) { failedShards++; continue; }
        try {
          const key = `${r.base}/npi/${shard}.json.gz`;
          // Isolated: a plain read, held only by this call's `facts`; each shard is read once because NPIs are grouped.
          const file = (await withDeadline(
            () => (opts.isolated ? fetchObject(key, true, cfg) : get(key, TTL_BUCKET, true, cfg)), left(),
          )) as Raw;
          readShards++;
          for (const npi of members) {
            const rec: Raw | undefined = Object.prototype.hasOwnProperty.call(file, npi) ? file[npi] : undefined;
            facts.set(npi, enrollmentFacts(rec, r.sources, at, r.ppefTypes));
          }
        } catch {
          failedShards++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SHARD_CONCURRENCY, queue.length) }, worker));
    return { configured: true, checked: true, build: r.build, now: at, sources: r.sources, facts, shards_read: readShards, shards_failed: failedShards };
  }

  /**
   * The crosswalk entries for the codes named, read only when the manifest names a current copy.
   * A failed or slow read is not checked for the crosswalk alone; the rest of the lookup stands.
   */
  async function crosswalk(base: string, sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>, taxonomies: string[], cfg: Cfg): Promise<CrosswalkAnswer> {
    const at = now();
    const pre = crosswalkAnswer({}, sources, [], at);
    if (pre.state === 'not_checked') return pre;
    // Nothing to look up: answered without reading the file.
    if (!taxonomies.length) return pre;
    try {
      // Its own limit, under the lookup's, so a slow crosswalk never takes the shard down with it.
      const ref = await withDeadline(() => get(`${base}/taxonomy-medicare.json.gz`, TTL_REF, true, cfg), CROSSWALK_READ_MS);
      return crosswalkAnswer(ref, sources, taxonomies, at);
    } catch {
      return { state: 'not_checked', reason: 'unread', as_of: pre.as_of };
    }
  }

  async function lookup(npi: string, zips: string[], taxonomies: string[] = []): Promise<EnrichmentLookup> {
    const cfg = config();
    if (!cfg) return { configured: false };
    if (!/^\d{10}$/.test(npi)) return { configured: true, checked: false };
    try {
      const { build, base, sources, ppefTypes } = await root(cfg);

      const keys = [...new Set(zips.map((z) => String(z).trim().slice(0, 5)))];
      // The bucket file, the ZIP areas and the crosswalk do not depend on each other: read them at once.
      const [bucketFile, zipRef, xwalk] = (await Promise.all([
        get(`${base}/npi/${Number(npi) % NPI_BUCKETS}.json.gz`, TTL_BUCKET, true, cfg),
        keys.length ? get(`${base}/zip-area.json.gz`, TTL_REF, true, cfg) : Promise.resolve(null),
        crosswalk(base, sources, taxonomies, cfg),
      ])) as [Raw, Raw | null, CrosswalkAnswer];
      const rec: Raw | undefined = Object.prototype.hasOwnProperty.call(bucketFile, npi) ? bucketFile[npi] : undefined;
      const aff: string[] = Array.isArray(rec?.aff) ? rec!.aff : [];
      const own: string[] = Array.isArray(rec?.own) ? rec!.own : [];

      let hospitalsRef: Raw = {};
      if (aff.length || own.length) hospitalsRef = (await get(`${base}/hospitals.json.gz`, TTL_REF, true, cfg)) as Raw;
      const toHospital = (ccn: string): Hospital => {
        const h = Object.prototype.hasOwnProperty.call(hospitalsRef, ccn) ? hospitalsRef[ccn] : undefined;
        // An unknown CCN is still an affiliation in the source file: kept, never dropped.
        if (!h) return { ccn, known: false, name: null, city: null, state: null, type: null, ownership: null, rating: null };
        return {
          ccn, known: true, name: h.name ?? null, city: h.city ?? null, state: h.state ?? null, type: h.type ?? null,
          ownership: h.ownership ?? null, rating: h.rating == null ? null : String(h.rating),
        };
      };
      const hospitals = aff.map(toHospital);
      const hospital_facts: HospitalFacts[] = [];
      for (const ccn of own) {
        const h = toHospital(ccn);
        const raw = h.known ? hospitalsRef[ccn] : {};
        hospital_facts.push({
          ...h,
          owners: Array.isArray(raw.owners) ? raw.owners : null,
          individual_owners: typeof raw.individual_owners === 'number' ? raw.individual_owners : null,
        });
      }

      const mc = rec?.mc;
      const medicare: MedicareStats | null = mc && typeof mc === 'object'
        ? { benes: mc.benes ?? null, services: mc.services ?? null, avg_age: mc.avg_age ?? null, dual_pct: mc.dual_pct ?? null, risk: mc.risk ?? null }
        : null;

      const areas: Record<string, Area | null> = {};
      if (zipRef) {
        for (const zip of keys) {
          const a = Object.prototype.hasOwnProperty.call(zipRef, zip) ? zipRef[zip] : undefined;
          areas[zip] = !a ? null : {
            zip, fips: a.fips, county: a.county ?? null, state: a.state ?? null, share: a.share,
            rucc: sources.rucc ? (a.rucc ?? null) : null,
            rucc_text: sources.rucc ? (a.rucc_text ?? null) : null,
            hpsa: sources.hpsa && a.hpsa ? a.hpsa : null,
          };
        }
      }
      const enrollment = enrollmentFacts(rec, sources, now(), ppefTypes);
      return { configured: true, checked: true, build, sources, hospitals, medicare, hospital_facts, areas, enrollment, crosswalk: xwalk };
    } catch (e) {
      console.error('provider enrichment read failed', e instanceof Error ? e.name : 'unknown');
      return { configured: true, checked: false };
    }
  }

  return Object.assign(lookup, { enrollment, cacheSize: () => cache.size });
}

const lookupEnrichment = createEnrichmentReader({
  env: process.env,
  fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
});
export default lookupEnrichment;
/** Enrollment facts for a list of NPIs, sharing the profile reader's cache. */
export const lookupEnrollmentBatch = lookupEnrichment.enrollment;
