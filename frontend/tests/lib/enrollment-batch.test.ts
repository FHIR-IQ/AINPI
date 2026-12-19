/**
 * The batch enrollment reader (`reader.enrollment`) and the per-file answers
 * built from it (`enrollment-answer.ts`). Synthetic, check-digit-valid NPIs
 * only; every clock is pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'zlib';
import {
  createEnrichmentReader,
  enrollmentFacts,
  type EnrichmentSource,
  type EnrollmentSourceKey,
} from '@/lib/provider-enrichment';
import {
  ENROLLMENT_FILES,
  ENROLLMENT_FILE_SOURCES,
  enrollmentAnswers,
  enrollmentFileState,
  enrollmentNotLookedUp,
} from '@/lib/enrollment-answer';
import { NPI_BUCKETS } from '@/lib/npi-buckets';
import { isValidNpi } from '@/lib/suppression';

const ENV = { R2_ACCOUNT_ID: 'acct', R2_ENRICH_BUCKET: 'bkt', R2_ENRICH_RO_KEY_ID: 'kid', R2_ENRICH_RO_SECRET: 'sec' };
const BUILD = '20261218T1719Z';
const P = `/bkt/enrichment/${BUILD}`;
const T = Date.parse('2026-12-15T12:00:00Z');
const daysAgo = (n: number) => new Date(T - n * 86_400_000).toISOString().slice(0, 10);
const S = (as_of: string): EnrichmentSource => ({ as_of, rows: 1, url: `https://files.test/${as_of}.csv` });
const fresh = (over: Partial<Record<EnrollmentSourceKey, EnrichmentSource>> = {}) =>
  ({ ...Object.fromEntries(ENROLLMENT_FILES.map((k) => [k, S(daysAgo(5))])), ...over }) as Record<EnrollmentSourceKey, EnrichmentSource>;

// Check-digit-valid NPIs. A and B share a shard (B = A + 3900 * 22, both valid); C is in another.
const A = '1234567893';
const B = '1234653693';
const C = '1999907946';
const shard = (npi: string) => Number(npi) % NPI_BUCKETS;

const REC = {
  or: { b: true, d: false, h: true, p: false, s: false },
  ar: 1,
  oo: { start: '2026-01-01', end: '2028-01-01', order_refer: true },
  rv: [{ due: '2027-05-31', state: 'PA', type: 'Non-DME Part B' }, { due: 'TBD', state: 'NJ', type: 'DME' }],
  dx: '2026-12-01',
  ndc: 1,
};

const gz = (o: unknown) => gzipSync(Buffer.from(JSON.stringify(o)));
const json = (o: unknown) => Buffer.from(JSON.stringify(o));

function files(sources: Record<string, EnrichmentSource> = fresh(), over: Record<string, Buffer | number> = {}) {
  return {
    '/bkt/enrichment/current.json': json({ build: BUILD }),
    [`${P}/manifest.json`]: json({ build: BUILD, sources }),
    [`${P}/npi/${shard(A)}.json.gz`]: gz({ [A]: REC }),
    [`${P}/npi/${shard(C)}.json.gz`]: gz({ [C]: { ar: 1 } }),
    ...over,
  } as Record<string, Buffer | number>;
}

function fake(f: Record<string, Buffer | number>, hang?: string) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (hang && path === hang) return new Promise<Response>(() => {});
    const v = f[path];
    if (v === undefined || typeof v === 'number') return new Response('', { status: typeof v === 'number' ? v : 404 });
    return new Response(new Uint8Array(v), { status: 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const reader = (f: Record<string, Buffer | number>, hang?: string) => {
  const io = fake(f, hang);
  return { ...io, read: createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T }).enrollment };
};

let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { spy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => spy.mockRestore());

describe('reader.enrollment', () => {
  it('the test NPIs sit where the test needs them', () => {
    expect(shard(A)).toBe(shard(B));
    expect(shard(A)).not.toBe(shard(C));
  });

  it('reads the manifest once and each shard once for the whole list', async () => {
    const { read, calls } = reader(files());
    const b = await read([A, B, C, A]);
    expect(b.configured && b.checked).toBe(true);
    if (!b.configured || !b.checked) return;
    const shardCalls = calls.filter((c) => c.includes('/npi/'));
    expect(shardCalls.sort()).toEqual([`${P}/npi/${shard(A)}.json.gz`, `${P}/npi/${shard(C)}.json.gz`].sort());
    expect(calls.filter((c) => c.endsWith('manifest.json'))).toHaveLength(1);
    expect(b.shards_read).toBe(2);
    expect([...b.facts.keys()]).toEqual([A, B, C]);
    expect(b.facts.get(A)).toEqual(enrollmentFacts(REC, fresh(), T));
    // B shares A's shard file and is not in it: none on every file, never not checked.
    for (const k of ENROLLMENT_FILES) expect(b.facts.get(B)![k]).toEqual({ state: 'none', as_of: daysAgo(5) });
    expect(b.facts.get(C)!.fiss_attending).toEqual({ state: 'found', as_of: daysAgo(5), value: true });
  });

  it('a shard that fails leaves its NPIs null and the others read', async () => {
    const { read } = reader(files(fresh(), { [`${P}/npi/${shard(C)}.json.gz`]: 500 }));
    const b = await read([A, C]);
    if (!b.configured || !b.checked) throw new Error('expected a read');
    expect(b.facts.get(C)).toBeNull();
    expect(b.facts.get(A)?.order_referring.state).toBe('found');
    expect(b.shards_failed).toBe(1);
  });

  it('a shard still out at the budget leaves its NPIs null, and the call returns', async () => {
    const { read } = reader(files(), `${P}/npi/${shard(C)}.json.gz`);
    const t0 = Date.now();
    const b = await read([A, C], { budgetMs: 300 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    if (!b.configured || !b.checked) throw new Error('expected a read');
    expect(b.facts.get(A)?.order_referring.state).toBe('found');
    expect(b.facts.get(C)).toBeNull();
  });

  it('a failed manifest is checked:false, and no shard is read', async () => {
    const { read, calls } = reader(files(fresh(), { [`${P}/manifest.json`]: 503 }));
    expect(await read([A])).toEqual({ configured: true, checked: false });
    expect(calls.some((c) => c.includes('/npi/'))).toBe(false);
  });

  it('is unconfigured without every env var, and fetches nothing', async () => {
    const io = fake(files());
    const b = await createEnrichmentReader({ env: { ...ENV, R2_ENRICH_RO_SECRET: undefined }, fetch: io.fn }).enrollment([A]);
    expect(b).toEqual({ configured: false });
    expect(io.calls).toEqual([]);
  });

  it('isolated: a batch leaves the shared cache unchanged and still reads each shard once', async () => {
    const io = fake(files());
    const r = createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T });
    // Fill the shared cache the way a profile does: root objects plus A's shard.
    await r(A, []);
    const before = r.cacheSize();
    expect(before).toBe(3);
    io.calls.length = 0;
    const b = await r.enrollment([A, B, C], { isolated: true });
    if (!b.configured || !b.checked) throw new Error('expected a read');
    expect(r.cacheSize()).toBe(before);
    // A's shard is in the shared cache, and the isolated batch still reads it, once, itself.
    expect(io.calls.filter((c) => c.includes('/npi/')).sort()).toEqual([`${P}/npi/${shard(A)}.json.gz`, `${P}/npi/${shard(C)}.json.gz`].sort());
    expect(b.facts.get(A)).toEqual(enrollmentFacts(REC, fresh(), T));
    expect(b.facts.get(C)?.fiss_attending.state).toBe('found');
  });

  it('not isolated: the shards go through the shared cache', async () => {
    const io = fake(files());
    const r = createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T });
    await r.enrollment([A, C]);
    expect(r.cacheSize()).toBe(4);
  });

  it('isolated: a failed shard is null, never none', async () => {
    const io = fake(files(fresh(), { [`${P}/npi/${shard(C)}.json.gz`]: 500 }));
    const b = await createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T }).enrollment([A, C], { isolated: true });
    if (!b.configured || !b.checked) throw new Error('expected a read');
    expect(b.facts.get(C)).toBeNull();
    expect(b.facts.get(A)?.order_referring.state).toBe('found');
  });
});

describe('reader.enrollment at roster scale', () => {
  // 500 synthetic NPIs over 500 shards, each read answering after a fake latency.
  const MANY = (() => {
    const out: string[] = [];
    for (let n = 1999000000; out.length < 500; n += 1) {
      const s = String(n);
      if (isValidNpi(s) && !out.some((o) => shard(o) === shard(s))) out.push(s);
    }
    return out;
  })();

  function slowR2(latencyMs: number) {
    let inFlight = 0;
    let peak = 0;
    const shardReads: string[] = [];
    const objects: Record<string, Buffer> = {
      '/bkt/enrichment/current.json': json({ build: BUILD }),
      [`${P}/manifest.json`]: json({ build: BUILD, sources: fresh() }),
    };
    const fn = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      if (path.includes('/npi/')) shardReads.push(path);
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, path.includes('/npi/') ? latencyMs : 0));
      inFlight--;
      const v = objects[path] ?? (path.includes('/npi/') ? gz({}) : undefined);
      return v ? new Response(new Uint8Array(v), { status: 200 }) : new Response('', { status: 404 });
    });
    return { fn: fn as unknown as typeof fetch, shardReads, peak: () => peak };
  }

  it('the fixture spreads 500 NPIs over 500 shards', () => {
    expect(new Set(MANY.map(shard)).size).toBe(500);
  });

  it('500 NPIs at 20 ms a shard finish inside the 10 s budget, 16 at a time, each shard once', async () => {
    const io = slowR2(20);
    const t0 = Date.now();
    const b = await createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T }).enrollment(MANY, { budgetMs: 10_000, isolated: true });
    const took = Date.now() - t0;
    if (!b.configured || !b.checked) throw new Error('expected a read');
    expect(took).toBeLessThan(10_000);
    expect(b.shards_read).toBe(500);
    expect(new Set(io.shardReads).size).toBe(500);
    expect(io.shardReads).toHaveLength(500);
    expect(io.peak()).toBeLessThanOrEqual(16);
    expect([...b.facts.values()].every((f) => f !== null)).toBe(true);
  });

  it('a budget too short for the batch degrades the unread shards to null, never none, and returns on time', async () => {
    const io = slowR2(100);
    const t0 = Date.now();
    const b = await createEnrichmentReader({ env: ENV, fetch: io.fn, now: () => T }).enrollment(MANY, { budgetMs: 500, isolated: true });
    const took = Date.now() - t0;
    if (!b.configured || !b.checked) throw new Error('expected a read');
    // 16 at a time and 100 ms a read: about 4 rounds fit in 500 ms, far short of 32.
    expect(took).toBeLessThan(1_500);
    expect(b.shards_read).toBeGreaterThan(0);
    expect(b.shards_read).toBeLessThan(500);
    expect(b.shards_read + b.shards_failed).toBe(500);
    const values = [...b.facts.values()];
    expect(values.filter((f) => f === null)).toHaveLength(b.shards_failed);
    // Every NPI whose shard was read is none on every file; no unread one is.
    for (const f of values) if (f) expect(f.order_referring.state).toBe('none');
    expect(io.peak()).toBeLessThanOrEqual(16);
  });
});

describe('enrollment answers', () => {
  it('a found record gives every fact, with the file name, page and file URL', () => {
    const a = enrollmentAnswers(enrollmentFacts(REC, fresh(), T), fresh());
    expect(a.map((x) => x.file)).toEqual(ENROLLMENT_FILES);
    const by = Object.fromEntries(a.map((x) => [x.file, x]));
    for (const x of a) {
      expect(x).toMatchObject({ status: 'found', reason: null, as_of: daysAgo(5), source: ENROLLMENT_FILE_SOURCES[x.file].name, source_url: ENROLLMENT_FILE_SOURCES[x.file].url, file_url: `https://files.test/${daysAgo(5)}.csv` });
      expect(x.summary).not.toMatch(/\u2014/);
    }
    expect(by.order_referring.fact).toEqual({ on_list: true, part_b: true, dme: false, home_health: true, power_mobility: false, hospice: false });
    expect(by.order_referring.summary).toMatch(/Part B services, home health/);
    expect(by.opt_out.fact).toEqual({ on_list: true, start: '2026-01-01', end: '2028-01-01', order_refer: true, timing: 'in_force' });
    expect(by.revalidation.fact).toEqual({ on_list: true, enrollments: REC.rv });
    expect(by.revalidation.summary).toMatch(/TBD means CMS lists no date yet/);
    expect(by.deactivated.fact).toEqual({ on_list: true, deactivation_date: '2026-12-01' });
    expect(by.fiss_attending.fact).toEqual({ on_list: true });
    expect(by.no_digital_contact.summary).toMatch(/no Direct address or FHIR endpoint/);
  });

  it('an ended opt-out says so, never in force', () => {
    const en = enrollmentFacts({ oo: { start: '2020-01-01', end: '2022-01-01', order_refer: false } }, fresh(), T);
    const oo = enrollmentAnswers(en, fresh()).find((x) => x.file === 'opt_out')!;
    expect(oo.fact).toMatchObject({ timing: 'ended', order_refer: false });
    expect(oo.summary).toMatch(/ended by the list date/);
  });

  it('none on a read file, with its date', () => {
    const a = enrollmentAnswers(enrollmentFacts(undefined, fresh(), T), fresh());
    for (const x of a) expect(x).toMatchObject({ status: 'none', reason: null, as_of: daysAgo(5), fact: { on_list: false } });
    expect(a[0].summary).toBe(`Not on CMS Order and Referring dated ${daysAgo(5)}.`);
  });

  it('an old copy is not checked, never none, on each file at its own limit', () => {
    const limits: Record<EnrollmentSourceKey, number> = {
      order_referring: 30, fiss_attending: 30, opt_out: 75, revalidation: 60, deactivated: 60, no_digital_contact: 150,
    };
    for (const k of ENROLLMENT_FILES) {
      const atLimit = enrollmentFacts(REC, fresh({ [k]: S(daysAgo(limits[k])) }), T);
      expect(enrollmentFileState(k, atLimit[k]).status, `${k} at its limit`).toBe('found');
      const old = enrollmentFacts(REC, fresh({ [k]: S(daysAgo(limits[k] + 1)) }), T);
      const s = enrollmentAnswers(old, fresh()).find((x) => x.file === k)!;
      expect(s).toMatchObject({ status: 'not_checked', reason: 'copy_too_old', as_of: daysAgo(limits[k] + 1), fact: null });
      expect(s.summary).toMatch(new RegExp(`more than ${limits[k]} days old`));
    }
  });

  it('a file missing from the build, or undated, is not checked', () => {
    const missing = enrollmentFacts(REC, {}, T);
    expect(enrollmentFileState('opt_out', missing.opt_out)).toEqual({ status: 'not_checked', reason: 'file_not_in_build', as_of: null, fact: null });
    const undated = enrollmentFacts(REC, fresh({ revalidation: S('not a date') }), T);
    expect(enrollmentFileState('revalidation', undated.revalidation)).toEqual({ status: 'not_checked', reason: 'copy_undated', as_of: null, fact: null });
    expect(enrollmentAnswers(missing, {})[0].file_url).toBeNull();
  });

  it('a copy dated after today says so, with its date, and is not relied on', () => {
    const future = enrollmentFacts(REC, fresh({ opt_out: S(daysAgo(-1)) }), T);
    const oo = enrollmentAnswers(future, fresh()).find((x) => x.file === 'opt_out')!;
    expect(oo).toMatchObject({ status: 'not_checked', reason: 'copy_dated_in_future', as_of: daysAgo(-1), fact: null });
    expect(oo.summary).toBe(`Not checked: AINPI's copy of CMS Opt Out Affidavits is dated ${daysAgo(-1)}, after today, so it is not relied on.`);
    expect(oo.summary).not.toMatch(/no usable date/);
  });

  it('a removed NPI: every file not looked up, with no date or file URL', () => {
    for (const x of enrollmentNotLookedUp()) {
      expect(x).toMatchObject({ status: 'not_checked', reason: 'not_looked_up', as_of: null, fact: null, file_url: null });
      expect(x.summary).toMatch(/^This NPI was not looked up in /);
    }
    expect(enrollmentNotLookedUp().map((x) => x.file)).toEqual(ENROLLMENT_FILES);
  });

  it('facts that could not be read are not checked on every file, with no date', () => {
    const a = enrollmentAnswers(null, fresh());
    for (const x of a) expect(x).toMatchObject({ status: 'not_checked', reason: 'source_unavailable', as_of: null, fact: null });
    expect(a[0].summary).toMatch(/could not be read just now\. This is not an empty result\./);
  });
});
