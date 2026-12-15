import { describe, it, expect, vi } from 'vitest';
import { createExclusionsLoader, createExclusionsLookup, EXCLUSIONS_MAX_AGE_DAYS } from '@/lib/exclusions-index';

const HEADER = 'npi,source,date,excl_type,sam_first,sam_last,sam_agency,sam_name';
const CSV = [
  HEADER,
  '1234567893,leie,2019-04-01,1128a1,,,,',
  '1234567893,sam,2020-02-03,,Ada,Example,HHS,',
  '',
].join('\n');
const SIDE = JSON.stringify({ generated_at: '2026-12-14T00:00:00+00:00', leie_as_of: '2026-12-14', sam_as_of: '2026-12-01', leie_rows: 1, sam_rows: 1 });

function loaderWith(files: Record<string, string | Error>) {
  return createExclusionsLoader({
    base: 'https://example.test',
    fetchText: async (url) => {
      const v = files[url.replace('https://example.test', '')];
      if (v === undefined) throw new Error('404');
      if (v instanceof Error) throw v;
      return v;
    },
  });
}
const FILES = { '/api/v1/exclusions-index.csv': CSV, '/api/v1/exclusions-index.json': SIDE };

describe('exclusions loader', () => {
  it('hit: groups rows by NPI', async () => {
    const idx = await loaderWith(FILES)();
    expect(idx.generated_at).toBe('2026-12-14T00:00:00+00:00');
    const hits = idx.byNpi.get('1234567893')!;
    expect(hits).toHaveLength(2);
    expect(hits[0]).toEqual({ source: 'leie', date: '2019-04-01', excl_type: '1128a1', sam_first: null, sam_last: null, sam_agency: null, sam_name: null });
    expect(hits[1].sam_last).toBe('Example');
  });

  it('miss: an NPI not in the index has no entry', async () => {
    const idx = await loaderWith(FILES)();
    expect(idx.byNpi.get('2000000002')).toBeUndefined();
  });

  it('fetch failure rejects (lookup maps it to checked:false)', async () => {
    await expect(loaderWith({})()).rejects.toThrow();
  });

  it('zero-row sidecar rejects', async () => {
    const side = JSON.stringify({ generated_at: 'x', leie_rows: 0, sam_rows: 5 });
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.json': side })()).rejects.toThrow(/leie_rows/);
  });

  it('missing column and zero data rows reject', async () => {
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.csv': 'npi,source\n1234567893,leie\n' })()).rejects.toThrow(/column/);
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.csv': HEADER + '\n' })()).rejects.toThrow(/no rows/);
  });

  it('an unknown source value rejects rather than being skipped', async () => {
    const csv = CSV + '1234567893,oig,2020-01-01,,,,,\n';
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.csv': csv })()).rejects.toThrow(/source/);
  });

  it('a row with no NPI rejects', async () => {
    const csv = CSV + ',leie,2020-01-01,1128a1,,,,\n';
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.csv': csv })()).rejects.toThrow(/npi/i);
  });

  it('rejects when kept rows disagree with the sidecar counts', async () => {
    const side = JSON.stringify({ generated_at: 'x', leie_rows: 5, sam_rows: 1 });
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.json': side })()).rejects.toThrow(/rows/);
  });

  it('allows for exactly suppressed_rows removed after the sidecar was written', async () => {
    // sidecar written with 3 LEIE + 1 SAM; suppression removed 2 LEIE rows.
    const side = JSON.stringify({ generated_at: 'x', leie_rows: 3, sam_rows: 1, suppressed_rows: 2 });
    const idx = await loaderWith({ ...FILES, '/api/v1/exclusions-index.json': side })();
    expect(idx.byNpi.get('1234567893')).toHaveLength(2);
  });

  it('rejects when more rows are missing than suppressed_rows explains', async () => {
    const side = JSON.stringify({ generated_at: 'x', leie_rows: 4, sam_rows: 1, suppressed_rows: 2 });
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.json': side })()).rejects.toThrow(/rows/);
  });

  it('serves stale after a refresh failure, and caches within the TTL', async () => {
    let t = 0;
    let calls = 0;
    let fail = false;
    const load = createExclusionsLoader({
      base: 'https://example.test', now: () => t, ttlMs: 100,
      fetchText: async (url) => {
        calls++;
        if (fail) throw new Error('down');
        return url.endsWith('.csv') ? CSV : SIDE;
      },
    });
    const a = await load();
    await load();
    expect(calls).toBe(2);
    expect(a.stale).toBe(false);
    t = 200; fail = true;
    const b = await load();
    expect(b.stale).toBe(true);
    expect(b.byNpi.get('1234567893')).toHaveLength(2);
  });
});

describe('the date of each list, and whether a copy counts as a check', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const side = (over: Record<string, unknown>) =>
    JSON.stringify({ generated_at: '2026-12-15T09:00:00+00:00', leie_rows: 1, sam_rows: 1, leie_as_of: '2026-12-14', sam_as_of: '2026-12-01', ...over });
  const lookup = async (over: Record<string, unknown> = {}, npi = '2000000002', now = NOW) => {
    const r = await createExclusionsLookup(loaderWith({ ...FILES, '/api/v1/exclusions-index.json': side(over) }), () => now)(npi);
    if (!r.checked) throw new Error('not checked');
    return r;
  };

  it('two recent copies are current, each with its own date', async () => {
    expect((await lookup()).sources).toEqual({
      leie: { as_of: '2026-12-14', current: true }, sam: { as_of: '2026-12-01', current: true },
    });
  });

  it('an old copy of one list does not touch the other, and a fresh build date does not help', async () => {
    const sam = await lookup({ sam_as_of: '2026-04-30' });
    expect(sam.sources).toEqual({ leie: { as_of: '2026-12-14', current: true }, sam: { as_of: '2026-04-30', current: false } });
    const leie = await lookup({ leie_as_of: '2026-04-30' });
    expect(leie.sources.leie.current).toBe(false);
    expect(leie.sources.sam.current).toBe(true);
  });

  it('45 days is current and 46 is not', async () => {
    expect(EXCLUSIONS_MAX_AGE_DAYS).toBe(45);
    const at = async (days: number) => (await lookup({ sam_as_of: '2026-11-01' }, '2000000002', Date.parse('2026-11-01T23:59:00Z') + days * DAY)).sources.sam.current;
    expect(await at(45)).toBe(true);
    expect(await at(46)).toBe(false);
  });

  it.each([undefined, null, '', 'yesterday', '2026-02-31', '12/01/2026', 20261201, '2031-01-01'])('a date of %j is not current', async (sam_as_of) => {
    const r = await lookup({ sam_as_of });
    expect(r.sources.sam.current).toBe(false);
    expect(r.sources.leie.current).toBe(true);
    if (sam_as_of !== '2031-01-01') expect(r.sources.sam.as_of).toBeNull();
  });

  it('a hit in an old copy is still returned', async () => {
    const r = await lookup({ leie_as_of: '2020-01-01', sam_as_of: '2020-01-01' }, '1234567893');
    expect(r.hits).toHaveLength(2);
    expect(r.sources.leie.current || r.sources.sam.current).toBe(false);
  });

  it('a copy served because the refresh fails ages out by its own date', async () => {
    let t = NOW;
    let fail = false;
    const load = createExclusionsLoader({
      base: '', now: () => t, ttlMs: DAY,
      fetchText: async (url) => {
        if (fail) throw new Error('down');
        return url.endsWith('.csv') ? CSV : side({});
      },
    });
    const look = createExclusionsLookup(load, () => t);
    expect(await look('2000000002')).toMatchObject({ checked: true, sources: { sam: { current: true } } });
    fail = true;
    t = NOW + 40 * DAY;
    expect((await load()).stale).toBe(true);
    expect(await look('2000000002')).toMatchObject({ checked: true, sources: { leie: { current: true }, sam: { as_of: '2026-12-01', current: false } } });
  });

  it('a file that cannot be read is checked:false', async () => {
    expect(await createExclusionsLookup(loaderWith({}), () => NOW)('2000000002')).toEqual({ checked: false });
  });

  it('keeps every SAM name under one NPI, and the name of a firm', async () => {
    const csv = [HEADER, '1234567893,leie,2019-04-01,1128a1,,,,', '1234567893,sam,2015-01-01,,JOHN,ROE,HHS,', '1234567893,sam,2022-01-01,,JANE,DOE,HHS,',
      '2000000002,sam,2021-01-01,,,,HHS,"EXAMPLE CLINIC, LLC"', ''].join('\n');
    const idx = await loaderWith({ '/api/v1/exclusions-index.csv': csv, '/api/v1/exclusions-index.json': side({ sam_rows: 3 }) })();
    expect(idx.byNpi.get('1234567893')!.map((h) => h.sam_last)).toEqual([null, 'ROE', 'DOE']);
    expect(idx.byNpi.get('2000000002')![0].sam_name).toBe('EXAMPLE CLINIC, LLC');
  });

  it('a file with no sam_name column is refused', async () => {
    const csv = CSV.replace(/,sam_name/, '').replace(/,$/gm, '');
    await expect(loaderWith({ ...FILES, '/api/v1/exclusions-index.csv': csv })()).rejects.toThrow(/sam_name/);
  });
});

describe('a failed load is remembered for a minute', () => {
  it('is not tried again for 60 seconds, then is', async () => {
    let t = 0;
    let up = false;
    const fetchText = vi.fn(async (url: string) => {
      if (!up) throw new Error('503');
      return url.endsWith('.csv') ? CSV : SIDE;
    });
    const load = createExclusionsLoader({ base: 'https://example.test', fetchText, now: () => t });
    await expect(load()).rejects.toThrow('503');
    const first = fetchText.mock.calls.length;
    up = true;
    t = 59_999;
    await expect(load()).rejects.toThrow('503');
    expect(fetchText).toHaveBeenCalledTimes(first);
    t = 60_000;
    expect((await load()).byNpi.size).toBe(1);
    expect(fetchText.mock.calls.length).toBeGreaterThan(first);
  });

  it('counts the minute from the failure, not from the start of a slow load', async () => {
    let t = 0;
    const fetchText = vi.fn(async () => { t += 20_000; throw new Error('slow'); });
    const load = createExclusionsLoader({ base: 'https://example.test', fetchText, now: () => t });
    await expect(load()).rejects.toThrow('slow');
    const failed = t;
    const calls = fetchText.mock.calls.length;
    t = failed + 59_000;
    await expect(load()).rejects.toThrow('slow');
    expect(fetchText).toHaveBeenCalledTimes(calls);
  });
});
