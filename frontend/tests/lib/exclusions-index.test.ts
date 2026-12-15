import { describe, it, expect } from 'vitest';
import { createExclusionsLoader } from '@/lib/exclusions-index';

const HEADER = 'npi,source,date,excl_type,sam_first,sam_last,sam_agency';
const CSV = [
  HEADER,
  '1234567893,leie,2019-04-01,1128a1,,,',
  '1234567893,sam,2020-02-03,,Ada,Example,HHS',
  '',
].join('\n');
const SIDE = JSON.stringify({ generated_at: '2026-12-14T00:00:00+00:00', leie_rows: 1, sam_rows: 1 });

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
    expect(hits[0]).toEqual({ source: 'leie', date: '2019-04-01', excl_type: '1128a1', sam_first: null, sam_last: null, sam_agency: null });
    expect(hits[1].sam_last).toBe('Example');
  });

  it('miss: an NPI not in the index has no entry', async () => {
    const idx = await loaderWith(FILES)();
    expect(idx.byNpi.get('1245319599')).toBeUndefined();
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
