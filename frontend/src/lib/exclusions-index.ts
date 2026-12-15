/**
 * NPI -> federal exclusion hits (OIG LEIE and SAM), from the published
 * `exclusions-index.csv` and its `.json` sidecar (analysis/build_exclusions_index.py).
 *
 * Fetched from the site's own CDN, like org-lookup.ts, because public/api/v1
 * is not in the lambda bundle. Shares that module's loader shape: one shared
 * in-flight promise, 6 h TTL, stale copy served when a refresh fails, and a
 * failed first load not tried again for a minute.
 *
 * Silent-zero rule: a failed fetch, a missing column, a CSV with no rows or a
 * sidecar reporting `leie_rows === 0` rejects. `lookupExclusions` turns that
 * into `{ checked: false }`, never into "no hits".
 *
 * The two lists are loaded at different times, so each carries its own date.
 * A copy older than `EXCLUSIONS_MAX_AGE_DAYS`, or one with no readable date,
 * does not count as a check: a hit in it is still a hit, but no hit says
 * nothing. Age is measured when the file is read, never when it was built, so
 * a copy kept in memory, or served because a refresh fails, ages like any
 * other. `generated_at` is when the file was built, not the date of a list.
 */
import { FAILED_LOAD_MS, fetchText } from '@/lib/deadline';
import { parseCsv } from '@/lib/org-lookup';

export type ExclusionHit = {
  source: 'leie' | 'sam';
  date: string;
  excl_type: string | null;
  sam_first: string | null;
  sam_last: string | null;
  sam_agency: string | null;
  /** The SAM `name` column, which holds the name of a firm. */
  sam_name: string | null;
};
export interface ExclusionSource {
  /** The date of our copy of this list, YYYY-MM-DD; null when it has none that can be read. */
  as_of: string | null;
  /** Recent enough that "no match" in it counts as a check. */
  current: boolean;
}
export type ExclusionSources = Record<ExclusionHit['source'], ExclusionSource>;
export type ExclusionLookup =
  | { checked: false }
  | { checked: true; hits: ExclusionHit[]; generated_at: string; sources: ExclusionSources };

/** Past this age a copy of a list no longer counts as a check of it. */
export const EXCLUSIONS_MAX_AGE_DAYS = 45;

export const EXCLUSIONS_CSV_PATH = '/api/v1/exclusions-index.csv';
export const EXCLUSIONS_JSON_PATH = '/api/v1/exclusions-index.json';

const COLUMNS = ['npi', 'source', 'date', 'excl_type', 'sam_first', 'sam_last', 'sam_agency', 'sam_name'];

export class ExclusionsSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExclusionsSourceError';
  }
}

interface LoadedExclusions {
  byNpi: Map<string, ExclusionHit[]>;
  generated_at: string;
  as_of: Record<ExclusionHit['source'], string | null>;
  stale: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A real calendar day written YYYY-MM-DD, or null. */
function isoDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v) ? v : null;
}

/** A date in the future is a fault in the file, so it does not count either. */
function dated(as_of: string | null, now: number): ExclusionSource {
  const age = as_of === null ? NaN : Math.floor((now - Date.parse(`${as_of}T00:00:00Z`)) / DAY_MS);
  return { as_of, current: age >= 0 && age <= EXCLUSIONS_MAX_AGE_DAYS };
}

const orNull = (v: string | undefined) => (v ? v : null);

function build(csv: string, sidecar: string): Omit<LoadedExclusions, 'stale'> {
  let side: { generated_at?: unknown; leie_as_of?: unknown; sam_as_of?: unknown; leie_rows?: unknown; sam_rows?: unknown; suppressed_rows?: unknown };
  try {
    side = JSON.parse(sidecar);
  } catch {
    throw new ExclusionsSourceError('exclusions-index.json is not valid JSON');
  }
  if (typeof side.leie_rows !== 'number' || side.leie_rows <= 0) {
    throw new ExclusionsSourceError('exclusions index reports leie_rows of zero or none');
  }
  const first = csv.slice(0, csv.indexOf('\n') === -1 ? undefined : csv.indexOf('\n'));
  const header = first.replace(/\r$/, '').split(',');
  for (const c of COLUMNS) {
    if (!header.includes(c)) throw new ExclusionsSourceError(`exclusions index is missing column ${c}`);
  }
  const rows = parseCsv(csv);
  if (rows.length === 0) throw new ExclusionsSourceError('exclusions index has no rows');
  const byNpi = new Map<string, ExclusionHit[]>();
  let leieKept = 0;
  for (const r of rows) {
    // An unknown source value means the generator changed; skipping the row
    // would leave an empty index that reads as "checked, no hits".
    if (r.source !== 'leie' && r.source !== 'sam') {
      throw new ExclusionsSourceError('exclusions index has a row with an unknown source value');
    }
    if (!r.npi) throw new ExclusionsSourceError('exclusions index has a row with no npi');
    if (r.source === 'leie') leieKept++;
    const hit: ExclusionHit = {
      source: r.source, date: r.date ?? '', excl_type: orNull(r.excl_type),
      sam_first: orNull(r.sam_first), sam_last: orNull(r.sam_last), sam_agency: orNull(r.sam_agency),
      sam_name: orNull(r.sam_name),
    };
    const list = byNpi.get(r.npi);
    if (list) list.push(hit);
    else byNpi.set(r.npi, [hit]);
  }
  // The sidecar counts are written with the CSV; `suppressed_rows` (added by
  // analysis/suppression.py --apply) counts rows removed from the CSV after
  // that, so kept rows plus suppressed rows must equal what the generator wrote.
  const suppressed = typeof side.suppressed_rows === 'number' ? side.suppressed_rows : 0;
  const samRows = typeof side.sam_rows === 'number' ? side.sam_rows : null;
  if (samRows === null) throw new ExclusionsSourceError('exclusions index sidecar has no sam_rows');
  if (rows.length + suppressed !== side.leie_rows + samRows || leieKept + suppressed < side.leie_rows) {
    throw new ExclusionsSourceError('exclusions index rows do not agree with the sidecar counts');
  }
  return {
    byNpi,
    generated_at: typeof side.generated_at === 'string' ? side.generated_at : '',
    as_of: { leie: isoDay(side.leie_as_of), sam: isoDay(side.sam_as_of) },
  };
}

export function createExclusionsLoader(opts: {
  base: string;
  fetchText: (url: string) => Promise<string>;
  now?: () => number;
  ttlMs?: number;
}): () => Promise<LoadedExclusions> {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? 6 * 60 * 60 * 1000;
  let cached: (LoadedExclusions & { loadedAt: number }) | null = null;
  let inflight: Promise<LoadedExclusions & { loadedAt: number }> | null = null;
  let failed: { at: number; error: ExclusionsSourceError } | null = null;

  async function refresh() {
    const get = async (path: string) => {
      try {
        return await opts.fetchText(`${opts.base}${path}`);
      } catch (e) {
        throw new ExclusionsSourceError(
          `could not fetch ${path}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    };
    const [csv, sidecar] = await Promise.all([get(EXCLUSIONS_CSV_PATH), get(EXCLUSIONS_JSON_PATH)]);
    return { ...build(csv, sidecar), stale: false, loadedAt: now() };
  }

  return async function load() {
    if (cached && now() - cached.loadedAt < ttl) return cached;
    if (!cached && failed && now() - failed.at < FAILED_LOAD_MS) throw failed.error;
    if (!inflight) {
      inflight = refresh()
        .then((fresh) => (cached = fresh))
        .catch((err) => {
          if (cached) {
            // Serve what we had; back off one TTL before the next attempt.
            cached = { ...cached, stale: true, loadedAt: now() };
            return cached;
          }
          const error = err instanceof ExclusionsSourceError
            ? err
            : new ExclusionsSourceError(err instanceof Error ? err.message : String(err));
          failed = { at: now(), error };
          throw error;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };
}

const loadDefault = createExclusionsLoader({
  base: 'https://ainpi.dev',
  // no-store: Next 14's patched fetch would otherwise cache the file past the TTL.
  fetchText: (url) => fetchText(url, { cache: 'no-store' }),
});

/** Never throws. Any load problem is `checked: false`, never an empty hit list. */
export function createExclusionsLookup(
  load: () => Promise<LoadedExclusions>,
  now: () => number = Date.now,
): (npi: string) => Promise<ExclusionLookup> {
  return async (npi) => {
    try {
      const idx = await load();
      const t = now();
      return {
        checked: true,
        hits: idx.byNpi.get(npi) ?? [],
        generated_at: idx.generated_at,
        sources: { leie: dated(idx.as_of.leie, t), sam: dated(idx.as_of.sam, t) },
      };
    } catch {
      return { checked: false };
    }
  };
}

export const lookupExclusions = createExclusionsLookup(loadDefault);
