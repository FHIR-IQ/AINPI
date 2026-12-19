/**
 * Watch alerts: what one cron run reads about one NPI. Cheap sources only:
 *
 *  - the exclusions index (LEIE, SAM), in memory after the first read;
 *  - the enrichment shard on R2 (order and referring, FISS attending, opt-out,
 *    revalidation, deactivation), one bucket file per NPI, cached for the run;
 *  - NPPES status from the live registry, through fetchNppes (8 at a time,
 *    6-hour cache, stops at the run's deadline);
 *  - the CMS directory digest, only when DIGEST_RELEASES has a release newer
 *    than the one the NPI was last compared at, through lookupDigest (capped
 *    query, shared daily ceiling), at most once per NPI per release.
 *
 * Every reader returns nothing for a source it could not read, or whose copy
 * is too old to count; the comparison then leaves that source alone.
 *
 * The shard is read here rather than through lookupEnrichment because that
 * reader does not return the raw shard record (the Part A fields `or`, `ar`,
 * `oo`, `rv`, `dx`), and adding them to its answer would also add them to the
 * public profile answer. Same bucket, same keys, same signed GET.
 */
import { gunzipSync } from 'zlib';

import type { ExclusionHit, ExclusionLookup } from '@/lib/exclusions-index';
import type { DigestLookup, DigestRow } from '@/lib/provider-digest';
import { buildHistory } from '@/lib/provider-history';
import { applyRemovals } from '@/lib/profile-removals';
import type { CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import { NPI_BUCKETS } from '@/lib/npi-buckets';
import { signS3Get } from '@/lib/r2-sign';
import type { NppesResult } from '@/lib/roster';
import {
  ENROLL_KEYS,
  ENROLL_SOURCES,
  canonical,
  type EnrollKey,
  type EnrollValue,
  type ListValue,
  type NppesValue,
  type WatchReading,
  type WatchSnapshot,
} from '@/lib/watch';

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Exclusions
// ---------------------------------------------------------------------------

function leieText(h: ExclusionHit): string {
  return [`exclusion date ${h.date || 'not stated'}`, h.excl_type ? `type ${h.excl_type}` : null].filter(Boolean).join(', ');
}

function samText(h: ExclusionHit): string {
  const name = h.sam_name || [h.sam_first, h.sam_last].filter(Boolean).join(' ');
  return [
    `active date ${h.date || 'not stated'}`,
    h.sam_agency ? `agency ${h.sam_agency}` : null,
    name ? `name on the record ${name}` : null,
  ].filter(Boolean).join(', ');
}

/**
 * LEIE and SAM from one exclusions lookup. A list is in the reading only when
 * its copy is current (EXCLUSIONS_MAX_AGE_DAYS): an old copy cannot say that
 * a hit went away, and a new hit in an old copy is not new.
 */
export function exclusionsReading(x: ExclusionLookup): Pick<WatchReading, 'leie' | 'sam'> {
  if (!x.checked) return {};
  const out: Pick<WatchReading, 'leie' | 'sam'> = {};
  const list = (source: 'leie' | 'sam', text: (h: ExclusionHit) => string): ListValue | undefined => {
    const s = x.sources[source];
    if (!s.current || !s.as_of) return undefined;
    const hits = [...new Set(x.hits.filter((h) => h.source === source).map(text))].sort();
    return { as_of: s.as_of, hits };
  };
  const leie = list('leie', leieText);
  const sam = list('sam', samText);
  if (leie) out.leie = leie;
  if (sam) out.sam = sam;
  return out;
}

// ---------------------------------------------------------------------------
// NPPES
// ---------------------------------------------------------------------------

export function nppesReading(r: NppesResult | undefined, today: string): NppesValue | undefined {
  if (!r || !r.checked) return undefined;
  if (!r.found) return { read_on: today, found: false, status: null };
  return { read_on: today, found: true, status: r.status };
}

// ---------------------------------------------------------------------------
// Enrichment shard
// ---------------------------------------------------------------------------

export interface ShardSource { as_of?: unknown }
export type ShardRead =
  | { checked: false }
  | { checked: true; sources: Record<string, ShardSource>; record: Record<string, unknown> | null };

function isoDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = v.slice(0, 10);
  return Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? null : d;
}

/**
 * The Part A fields whose source the build carries and whose copy is inside
 * its age limit. A field of a source the build does not carry, or of an old
 * copy, is left out (not compared). Within a carried, current source, an NPI
 * the file does not list has the value null.
 */
export function enrollReading(s: ShardRead, now: number): Partial<Record<EnrollKey, EnrollValue>> | undefined {
  if (!s.checked) return undefined;
  const out: Partial<Record<EnrollKey, EnrollValue>> = {};
  for (const k of ENROLL_KEYS) {
    const { source, maxAgeDays } = ENROLL_SOURCES[k];
    const asOf = isoDay(s.sources[source]?.as_of);
    if (!asOf) continue;
    const age = Math.floor((now - Date.parse(`${asOf}T00:00:00Z`)) / DAY_MS);
    if (age < 0 || age > maxAgeDays) continue;
    const raw = s.record && Object.prototype.hasOwnProperty.call(s.record, k) ? s.record[k] : null;
    out[k] = { as_of: asOf, value: raw === undefined ? null : canonical(raw) };
  }
  return Object.keys(out).length ? out : undefined;
}

const SHARD_FETCH_MS = 8_000;

/**
 * Reads the shard record of an NPI. One instance per run: objects are cached
 * in it for the run only. Never throws; never logs an NPI, key or URL.
 */
export function createShardReader(o: {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  now?: () => number;
}): (npi: string) => Promise<ShardRead> {
  const now = o.now ?? Date.now;
  const cache = new Map<string, Promise<unknown>>();
  const { R2_ACCOUNT_ID: acct, R2_ENRICH_BUCKET: bucket, R2_ENRICH_RO_KEY_ID: id, R2_ENRICH_RO_SECRET: secret } = o.env;

  function get(key: string, gz: boolean): Promise<unknown> {
    let p = cache.get(key);
    if (!p) {
      p = (async () => {
        const host = `${acct}.r2.cloudflarestorage.com`;
        const path = `/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
        const headers = signS3Get({
          host, path, region: 'auto', accessKeyId: id!, secretAccessKey: secret!, date: new Date(now()),
        });
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), SHARD_FETCH_MS);
        try {
          const res = await o.fetch(`https://${host}${path}`, { headers, signal: ctl.signal, cache: 'no-store' });
          if (!res.ok) throw new Error(`status ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          return JSON.parse((gz ? gunzipSync(buf) : buf).toString('utf8'));
        } finally {
          clearTimeout(timer);
        }
      })();
      cache.set(key, p);
      // A failed read is not kept: the next NPI in the run tries again.
      const mine = p;
      mine.catch(() => {
        if (cache.get(key) === mine) cache.delete(key);
      });
    }
    return p;
  }

  return async (npi) => {
    if (!acct || !bucket || !id || !secret || !/^\d{10}$/.test(npi)) return { checked: false };
    try {
      const cur = (await get('enrichment/current.json', false)) as { build?: unknown };
      if (!cur || typeof cur.build !== 'string' || !/^[\w-]+$/.test(cur.build)) throw new Error('bad current.json');
      const base = `enrichment/${cur.build}`;
      const manifest = (await get(`${base}/manifest.json`, false)) as { sources?: Record<string, ShardSource> };
      const file = (await get(`${base}/npi/${Number(npi) % NPI_BUCKETS}.json.gz`, true)) as Record<string, unknown>;
      const rec = Object.prototype.hasOwnProperty.call(file, npi) ? file[npi] : null;
      return {
        checked: true,
        sources: manifest?.sources ?? {},
        record: rec && typeof rec === 'object' ? (rec as Record<string, unknown>) : null,
      };
    } catch {
      return { checked: false };
    }
  };
}

// ---------------------------------------------------------------------------
// CMS directory digest
// ---------------------------------------------------------------------------

/** The newest release loaded into the digest table; the cron compares against it. */
export function newestRelease(releases: readonly string[]): string | null {
  return releases.length ? [...releases].sort()[releases.length - 1] : null;
}

/**
 * True when a digest query is due: the NPI has a stored release and a newer
 * one is loaded. With no stored release the newest one is recorded as the
 * baseline without a query.
 */
export function digestDue(prev: WatchSnapshot | null, newest: string | null): boolean {
  return Boolean(newest && prev?.digest && prev.digest.release < newest);
}

/** The baseline digest reading: the newest release, nothing compared. */
export function digestBaseline(newest: string): NonNullable<WatchReading['digest']> {
  return { release: newest, previous: null, was_present: null, present: null, changes: [] };
}

/**
 * The digest rows as the profile shows them: the same applyRemovals pass
 * (social security numbers dropped from names, organizations hidden by a
 * removal request and the names they were filed under taken out of
 * affiliations, Medicare groups and address lines; with the confirmed list
 * unread, `hidden` is null and no affiliation is kept). An emailed line
 * cannot be recalled, so it never says more than the profile would.
 */
export function scrubDigest(lookup: DigestLookup, removed: Set<string>, hidden: Set<string> | null): DigestLookup {
  if (!lookup.checked) return lookup;
  const at = new Date(0).toISOString();
  const cms = { checked: false, fetched_at: at, reason: 'network' } as CmsRecord;
  const nppes = { checked: false, fetched_at: at, page_url: '' } as NppesDetail;
  return applyRemovals({ cms, nppes, digest: lookup }, removed, hidden).digest;
}

/**
 * The digest part of a reading. For the first snapshot no query is needed:
 * the newest release is recorded as the baseline. Later, one query returns
 * every release of the NPI, and the stored release is compared with the newest
 * through buildHistory. A failed or refused query returns undefined, so the
 * release is not recorded as done.
 */
export function digestReading(
  prevRelease: string | null,
  newest: string,
  lookup: DigestLookup,
  releases: readonly string[],
): WatchReading['digest'] | undefined {
  if (!lookup.checked) return undefined;
  if (!prevRelease) return digestBaseline(newest);
  const rows = lookup.rows;
  const from = rows.find((r) => r.release_date === prevRelease) ?? null;
  const to = rows.find((r) => r.release_date === newest) ?? null;
  const loaded = new Set(releases);
  // A release no longer listed cannot tell "absent" from "not loaded": record the new baseline only.
  if (!loaded.has(prevRelease)) return digestBaseline(newest);
  const changes = from && to ? (buildHistory([from, to] as DigestRow[], releases).entries[0]?.changes ?? []) : [];
  return { release: newest, previous: prevRelease, was_present: from !== null, present: to !== null, changes };
}
