/**
 * Context about a provider from the private R2 bucket `ainpi-enrichment`
 * (built by the Python enrichment build): hospital affiliations, Medicare
 * patient counts, county rural and shortage-area context, hospital ownership.
 *
 * Server-only: it holds a read-only R2 key. Objects are read with a SigV4
 * signed GET (`r2-sign.ts`), gzip JSON decoded with `zlib.gunzipSync`.
 *
 * Three states, never two: a source is found, not found, or not checked.
 * Any read that fails (network, status, parse) is `checked: false`; an NPI
 * that is simply not in a bucket file that was read is an empty answer.
 * A hospital with no `owners` key has unknown ownership (null), never zero.
 *
 * Caching, per reader: `current.json` and the manifest 1 h, hospitals and
 * zip-area 6 h, NPI bucket files in an LRU of 500 for 24 h. A failed load is
 * remembered 60 s so a fault is not fetched again on every view. A stale copy
 * is served when a refresh fails. Nothing here logs an NPI, URL, key or header.
 */
import { gunzipSync } from 'zlib';
import { FAILED_LOAD_MS } from '@/lib/deadline';
import { NPI_BUCKETS } from '@/lib/provider-digest';
import { signS3Get } from '@/lib/r2-sign';

export type EnrichmentSourceKey =
  | 'facility_affiliation' | 'hospital_general' | 'medicare_by_provider' | 'rucc' | 'hpsa' | 'zip_county' | 'hospital_ownership';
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
export type EnrichmentLookup =
  | { configured: false }
  | { configured: true; checked: false }
  | {
      configured: true; checked: true; build: string;
      sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>;
      hospitals: Hospital[]; medicare: MedicareStats | null; hospital_facts: HospitalFacts[];
      areas: Record<string, Area | null>;
    };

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
}): (npi: string, zips: string[]) => Promise<EnrichmentLookup> {
  const now = o.now ?? Date.now;
  const cache = new Map<string, Entry>(); // insertion order = LRU order
  const inflight = new Map<string, Promise<unknown>>();
  const failed = new Map<string, number>();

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
          const value = JSON.parse((gz ? gunzipSync(buf) : buf).toString('utf8'));
          cache.set(key, { value, at: now() });
          failed.delete(key);
          while (cache.size > LRU_MAX) cache.delete(cache.keys().next().value as string);
          return value;
        } catch (e) {
          failed.set(key, now());
          if (hit) return hit.value; // stale beats nothing
          throw e;
        } finally {
          clearTimeout(timer);
        }
      })();
      inflight.set(key, p);
      // After the set: a throw before the first await settles p early, and a delete inside it would run first.
      const done = () => { inflight.delete(key); };
      p.then(done, done);
    }
    return p;
  }

  return async function lookup(npi, zips) {
    const { R2_ACCOUNT_ID: acct, R2_ENRICH_BUCKET: bucket, R2_ENRICH_RO_KEY_ID: id, R2_ENRICH_RO_SECRET: secret } = o.env;
    if (!acct || !bucket || !id || !secret) return { configured: false };
    if (!/^\d{10}$/.test(npi)) return { configured: true, checked: false };
    const cfg = { host: `${acct}.r2.cloudflarestorage.com`, bucket, id, secret };
    try {
      const cur = (await get('enrichment/current.json', TTL_ROOT, false, cfg)) as { build?: string };
      if (!cur || typeof cur.build !== 'string' || !/^[\w-]+$/.test(cur.build)) throw new Error('bad current.json');
      const build = cur.build;
      const base = `enrichment/${build}`;
      const manifest = (await get(`${base}/manifest.json`, TTL_ROOT, false, cfg)) as { sources?: Partial<Record<EnrichmentSourceKey, EnrichmentSource>> };
      const sources = manifest.sources ?? {};

      const keys = [...new Set(zips.map((z) => String(z).trim().slice(0, 5)))];
      // The bucket file and the ZIP areas do not depend on each other: read both at once.
      const [bucketFile, zipRef] = (await Promise.all([
        get(`${base}/npi/${Number(npi) % NPI_BUCKETS}.json.gz`, TTL_BUCKET, true, cfg),
        keys.length ? get(`${base}/zip-area.json.gz`, TTL_REF, true, cfg) : Promise.resolve(null),
      ])) as [Raw, Raw | null];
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
      return { configured: true, checked: true, build, sources, hospitals, medicare, hospital_facts, areas };
    } catch (e) {
      console.error('provider enrichment read failed', e instanceof Error ? e.name : 'unknown');
      return { configured: true, checked: false };
    }
  };
}

const lookupEnrichment = createEnrichmentReader({
  env: process.env,
  fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
});
export default lookupEnrichment;
