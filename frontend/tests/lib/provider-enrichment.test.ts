import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { gzipSync } from 'zlib';
import { createEnrichmentReader } from '@/lib/provider-enrichment';

const ENV = {
  R2_ACCOUNT_ID: 'acct',
  R2_ENRICH_BUCKET: 'bkt',
  R2_ENRICH_RO_KEY_ID: 'kid',
  R2_ENRICH_RO_SECRET: 'sec',
};
const BUILD = '20261218T1719Z';
const P = `/bkt/enrichment/${BUILD}`;
const NPI = '1234567893';
const NPI2 = '2000000002';
const bucketOf = (npi: string) => Number(npi) % 3900;
const gz = (o: unknown) => gzipSync(Buffer.from(JSON.stringify(o)));
const json = (o: unknown) => Buffer.from(JSON.stringify(o));

const src = (extra = {}) => ({ as_of: '2026-12-01', rows: 5, url: 'https://x', ...extra });
function manifest(drop: string[] = []) {
  const all: Record<string, unknown> = {
    facility_affiliation: src(), hospital_general: src(), medicare_by_provider: src({ year: 2023 }),
    rucc: src(), hpsa: src(), zip_county: src(), hospital_ownership: src(),
  };
  for (const k of drop) delete all[k];
  return { build: BUILD, created: '2026-12-18', counts: {}, npis: 2, hospitals: 2, zips: 1, sources: all };
}

function files(over: Record<string, Buffer | number> = {}): Record<string, Buffer | number> {
  return {
    '/bkt/enrichment/current.json': json({ build: BUILD }),
    [`${P}/manifest.json`]: json(manifest()),
    [`${P}/npi/${bucketOf(NPI)}.json.gz`]: gz({
      [NPI]: { aff: ['010001', '999999'], mc: { benes: 120, services: null, avg_age: 71.5, dual_pct: 0.2, risk: 1.1 } },
    }),
    [`${P}/npi/${bucketOf(NPI2)}.json.gz`]: gz({ [NPI2]: { own: ['010001', '010002'] } }),
    [`${P}/hospitals.json.gz`]: gz({
      '010001': { name: 'A HOSP', city: 'X', state: 'MA', type: 'Acute', ownership: 'Nonprofit', rating: 4, owners: [{ name: 'O', role: 'r', pct: '5%' }], individual_owners: 2 },
      '010002': { name: 'B HOSP', city: 'Y', state: 'MA', type: 'CAH', ownership: null, rating: null },
    }),
    [`${P}/zip-area.json.gz`]: gz({
      '02134': { fips: '25025', county: 'Suffolk', state: 'MA', share: 1, rucc: 1, rucc_text: 'Metro', hpsa: { primary_care: 'whole', mental_health: 'part', dental: 'none' } },
    }),
    ...over,
  };
}

function fake(f: Record<string, Buffer | number>) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    expect(init?.headers).toBeTruthy();
    const v = f[path];
    if (v === undefined || typeof v === 'number') return new Response('', { status: typeof v === 'number' ? v : 404 });
    return new Response(new Uint8Array(v), { status: 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { spy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => spy.mockRestore());

describe('createEnrichmentReader', () => {
  it('is unconfigured without every env var, and fetches nothing', async () => {
    const { fn, calls } = fake(files());
    for (const k of Object.keys(ENV)) {
      const env = { ...ENV, [k]: undefined };
      const r = await createEnrichmentReader({ env, fetch: fn })(NPI, ['02134']);
      expect(r).toEqual({ configured: false });
    }
    expect(calls).toEqual([]);
  });

  it('returns hospitals, Medicare stats, areas and sources', async () => {
    const { fn } = fake(files());
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(NPI, ['02134']);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(r.build).toBe(BUILD);
    expect(r.sources.medicare_by_provider?.year).toBe(2023);
    // 999999 is not in hospitals.json: kept as an unknown hospital, never dropped.
    expect(r.hospitals).toHaveLength(2);
    expect(r.hospitals[0]).toMatchObject({ ccn: '010001', known: true, name: 'A HOSP', rating: '4', ownership: 'Nonprofit' });
    expect(r.hospitals[1]).toEqual({ ccn: '999999', known: false, name: null, city: null, state: null, type: null, ownership: null, rating: null });
    expect(r.medicare).toEqual({ benes: 120, services: null, avg_age: 71.5, dual_pct: 0.2, risk: 1.1 });
    expect(r.hospital_facts).toEqual([]);
    expect(r.areas['02134']).toMatchObject({ zip: '02134', fips: '25025', rucc: 1, hpsa: { dental: 'none' } });
  });

  it('maps owned CCNs to facts, null when owners are unknown', async () => {
    const { fn } = fake(files());
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(NPI2, []);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(r.hospital_facts.map((h) => h.ccn)).toEqual(['010001', '010002']);
    expect(r.hospital_facts[0].owners).toEqual([{ name: 'O', role: 'r', pct: '5%' }]);
    expect(r.hospital_facts[0].individual_owners).toBe(2);
    expect(r.hospital_facts[1].owners).toBeNull();
    expect(r.hospital_facts[1].individual_owners).toBeNull();
    expect(r.hospital_facts[1].rating).toBeNull();
    expect(r.hospitals).toEqual([]);
  });

  it('keeps an owned CCN missing from hospitals.json as unknown facts', async () => {
    const f = files({ [`${P}/npi/${bucketOf(NPI2)}.json.gz`]: gz({ [NPI2]: { own: ['888888'] } }) });
    const r = await createEnrichmentReader({ env: ENV, fetch: fake(f).fn })(NPI2, []);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(r.hospital_facts).toEqual([
      { ccn: '888888', known: false, name: null, city: null, state: null, type: null, ownership: null, rating: null, owners: null, individual_owners: null },
    ]);
  });

  it('an NPI absent from a present bucket file is empty, not unchecked', async () => {
    const { fn } = fake(files());
    const absent = String(Number(NPI) + 3900); // same bucket, not in the file
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(absent, ['99999']);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(r.hospitals).toEqual([]);
    expect(r.medicare).toBeNull();
    expect(r.hospital_facts).toEqual([]);
    expect(r.areas['99999']).toBeNull();
  });

  it('a 404 on the bucket file is checked:false', async () => {
    const f = files();
    delete f[`${P}/npi/${bucketOf(NPI)}.json.gz`];
    const { fn } = fake(f);
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(NPI, []);
    expect(r).toEqual({ configured: true, checked: false });
  });

  it('omits a source missing from the manifest and nulls what depends on it', async () => {
    const { fn } = fake(files({ [`${P}/manifest.json`]: json(manifest(['medicare_by_provider', 'hpsa', 'rucc'])) }));
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(NPI, ['02134']);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(r.sources.medicare_by_provider).toBeUndefined();
    expect(r.areas['02134']?.hpsa).toBeNull();
    expect(r.areas['02134']?.rucc).toBeNull();
    expect(r.areas['02134']?.rucc_text).toBeNull();
  });

  it('a fetch rejection is checked:false and is not retried for 60 s', async () => {
    let t = 1_000_000;
    const fn = vi.fn(async () => { throw new Error('boom'); }) as unknown as typeof fetch;
    const read = createEnrichmentReader({ env: ENV, fetch: fn, now: () => t });
    expect(await read(NPI, [])).toEqual({ configured: true, checked: false });
    const n = (fn as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(n).toBeGreaterThan(0);
    t += 30_000;
    expect(await read(NPI, [])).toEqual({ configured: true, checked: false });
    expect((fn as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(n);
    t += 40_000;
    await read(NPI, []);
    expect((fn as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(n);
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).toContain('provider enrichment read failed');
    expect(logged).not.toContain(NPI);
    expect(logged).not.toContain('sec');
  });

  it('normalises ZIP+4 to five digits', async () => {
    const { fn } = fake(files());
    const r = await createEnrichmentReader({ env: ENV, fetch: fn })(NPI, ['02134-1234']);
    if (!r.configured || !r.checked) throw new Error('expected checked');
    expect(Object.keys(r.areas)).toEqual(['02134']);
    expect(r.areas['02134']).not.toBeNull();
  });

  it('a second lookup in the same bucket makes no new bucket fetch', async () => {
    const { fn, calls } = fake(files());
    const read = createEnrichmentReader({ env: ENV, fetch: fn });
    await read(NPI, []);
    await read(NPI2, []);
    const bucketPath = `${P}/npi/${bucketOf(NPI)}.json.gz`;
    expect(bucketOf(NPI2)).not.toBe(bucketOf(NPI)); // different bucket: sanity for the next line
    expect(calls.filter((c) => c === bucketPath)).toHaveLength(1);
    await read(NPI, []);
    expect(calls.filter((c) => c === bucketPath)).toHaveLength(1);
  });

  it('a synchronous throw from fetch does not poison the in-flight map', async () => {
    let t = 1_000_000;
    const good = fake(files()).fn;
    let first = true;
    const fn = ((...a: Parameters<typeof fetch>) => {
      if (first) { first = false; throw new Error('sync boom'); }
      return good(...a);
    }) as typeof fetch;
    const read = createEnrichmentReader({ env: ENV, fetch: fn, now: () => t });
    expect(await read(NPI, [])).toEqual({ configured: true, checked: false });
    t += 61_000;
    const r = await read(NPI, []);
    expect(r.configured && r.checked).toBe(true);
  });

  it('asks for no-store on every read, so no private object enters the data cache', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const base = fake(files()).fn;
    const fn = ((url: Parameters<typeof fetch>[0], init?: RequestInit) => { inits.push(init); return base(url, init); }) as typeof fetch;
    await createEnrichmentReader({ env: ENV, fetch: fn })(NPI, ['02134']);
    expect(inits.length).toBeGreaterThan(0);
    for (const i of inits) expect(i?.cache).toBe('no-store');
  });

  it('reads the bucket file and the ZIP areas at the same time', async () => {
    const f = files();
    const started: string[] = [];
    const waiting: (() => void)[] = [];
    const slow = new Set([`${P}/npi/${bucketOf(NPI)}.json.gz`, `${P}/zip-area.json.gz`]);
    const fn = (async (url: Parameters<typeof fetch>[0]) => {
      const path = new URL(String(url)).pathname;
      started.push(path);
      if (slow.has(path)) await new Promise<void>((res) => waiting.push(res));
      const v = f[path];
      return v === undefined || typeof v === 'number' ? new Response('', { status: 404 }) : new Response(new Uint8Array(v), { status: 200 });
    }) as typeof fetch;
    const p = createEnrichmentReader({ env: ENV, fetch: fn })(NPI, ['02134']);
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    expect(started).toEqual(expect.arrayContaining([...slow]));
    waiting.forEach((w) => w());
    const r = await p;
    expect(r.configured && r.checked).toBe(true);
  });

  it('keeps BigQuery out of its import graph', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const read = (f: string) => readFileSync(path.resolve(__dirname, '../../src/lib', f), 'utf8');
    expect(read('provider-enrichment.ts')).not.toMatch(/from '@\/lib\/(provider-digest|bigquery)'/);
    expect(read('npi-buckets.ts')).not.toMatch(/^import /m);
  });
});
