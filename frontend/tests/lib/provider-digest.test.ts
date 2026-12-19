import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const { queryBigQuery } = vi.hoisted(() => ({ queryBigQuery: vi.fn() }));
vi.mock('@/lib/bigquery', () => ({
  queryBigQuery,
  getProjectId: () => 'proj',
  getDatasetId: () => 'ds',
}));

const { allowProfileQuery } = vi.hoisted(() => ({ allowProfileQuery: vi.fn(async () => true) }));
vi.mock('@/lib/profile-ceiling', () => ({ allowProfileQuery }));

async function load() {
  vi.resetModules();
  return import('@/lib/provider-digest');
}

function raw(over: Record<string, unknown> = {}) {
  return {
    npi: '1234567893', release_date: { value: '2026-10-07' }, kind: 'individual', active: true,
    names_json: JSON.stringify([{ use: 'official', family: 'Example', given: ['Ada'], period_end: null }]),
    addresses_json: JSON.stringify([{ use: null, type: 'physical', line: ['1 Main St'], city: 'Town', state: 'PA', postal_code: '15000' }]),
    taxonomy_codes: ['207R00000X'],
    role_orgs_json: JSON.stringify([{ org_npi: '2000000002', org_name: 'Example Clinic', active: true, new_patients: true }]),
    new_patients: true, identity_verified: false, medicare_enrolled: true,
    medicare_groups_json: JSON.stringify([{ org_pac_id: '1', org_name: 'G', city: 'Town', state: 'PA', zip: '15000', specialty: 'X' }]),
    medicare_accepts_assignment: 'Y', telehealth: null, gender: 'female', credentials: ['MD'],
    family_norm: 'EXAMPLE', given_norm: 'ADA', state: 'PA', city: 'TOWN', zip5: '15000', lat: 40.1, lng: -79.9,
    ...over,
  };
}

beforeEach(() => {
  queryBigQuery.mockReset();
  allowProfileQuery.mockReset();
  allowProfileQuery.mockResolvedValue(true);
});

describe('digestSql', () => {
  it('filters on npi and selects from provider_npi_digest', async () => {
    const { digestSql } = await load();
    const sql = digestSql('p', 'd');
    expect(sql).toContain('`p.d.provider_npi_digest`');
    expect(sql).toContain('WHERE npi_bucket = @npi_bucket AND npi = @npi');
    expect(sql).toContain('ORDER BY release_date');
  });
});

describe('npi bucket', () => {
  it('matches MOD(SAFE_CAST(npi AS INT64), N) and the Python constant', async () => {
    const { NPI_BUCKETS, npiBucket } = await load();
    const py = readFileSync(path.resolve(__dirname, '../../../analysis/publish_provider_digest.py'), 'utf8');
    const m = /^NPI_BUCKETS = (\d+)/m.exec(py);
    expect(m).not.toBeNull();
    expect(NPI_BUCKETS).toBe(Number(m![1]));
    expect(npiBucket('1234567893')).toBe(3393);
    expect(npiBucket('2000000002')).toBe(2000000002 % 3900);
    expect(npiBucket('not-a-number')).toBeNull();
  });
});

describe('lookupDigest', () => {
  it('a non-numeric NPI is checked:false and runs no query', async () => {
    const { lookupDigest } = await load();
    expect(await lookupDigest('abc')).toEqual({ checked: false });
    expect(queryBigQuery).not.toHaveBeenCalled();
  });

  it('a list column that is not an array is malformed (null), not empty', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockResolvedValue([raw({ taxonomy_codes: { list: [{ element: 'x' }] }, credentials: 'MD' })]);
    const r = await lookupDigest('1234567893');
    if (!r.checked) throw new Error();
    expect(r.rows[0].taxonomy_codes).toBeNull();
    expect(r.rows[0].credentials).toBeNull();
  });

  it('an empty array stays an empty list', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockResolvedValue([raw({ taxonomy_codes: [], credentials: ['MD'] })]);
    const r = await lookupDigest('1234567893');
    if (!r.checked) throw new Error();
    expect(r.rows[0].taxonomy_codes).toEqual([]);
    expect(r.rows[0].credentials).toEqual(['MD']);
  });

  it('passes maximumBytesBilled PROFILE_MAX_BYTES and parses rows', async () => {
    const { lookupDigest, PROFILE_MAX_BYTES } = await load();
    queryBigQuery.mockResolvedValue([raw()]);
    const r = await lookupDigest('1234567893');
    expect(queryBigQuery).toHaveBeenCalledWith(expect.any(String), { npi: '1234567893', npi_bucket: 3393 }, { maximumBytesBilled: PROFILE_MAX_BYTES });
    expect(PROFILE_MAX_BYTES).toBe(1_000_000_000);
    expect(r.checked).toBe(true);
    if (!r.checked) throw new Error();
    const row = r.rows[0];
    expect(row.release_date).toBe('2026-10-07');
    expect(row.names?.[0].family).toBe('Example');
    expect(row.role_orgs?.[0].org_npi).toBe('2000000002');
    expect(row.medicare_groups?.[0].org_pac_id).toBe('1');
    expect(row.telehealth).toBeNull();
  });

  it('error is checked:false and does not throw', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockImplementationOnce(async () => { throw new Error('boom'); });
    expect(await lookupDigest('1234567893')).toEqual({ checked: false });
  });

  it('a malformed JSON column nulls that field only', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockResolvedValue([raw({ names_json: '{not json', role_orgs_json: '{"a":1}' })]);
    const r = await lookupDigest('1234567893');
    if (!r.checked) throw new Error();
    expect(r.rows[0].names).toBeNull();
    expect(r.rows[0].role_orgs).toBeNull();
    expect(r.rows[0].addresses?.[0].city).toBe('Town');
  });

  it('caches checked results (including empty), never failures; coalesces concurrent calls', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockResolvedValue([]);
    const [a, b] = await Promise.all([lookupDigest('1234567893'), lookupDigest('1234567893')]);
    expect(a).toEqual({ checked: true, rows: [] });
    expect(b).toEqual(a);
    await lookupDigest('1234567893');
    expect(queryBigQuery).toHaveBeenCalledTimes(1);

    queryBigQuery.mockImplementationOnce(async () => { throw new Error('x'); });
    expect(await lookupDigest('2000000002')).toEqual({ checked: false });
    queryBigQuery.mockResolvedValueOnce([]);
    expect(await lookupDigest('2000000002')).toEqual({ checked: true, rows: [] });
  });

  it('bounds the cache at 5,000 entries', async () => {
    const { lookupDigest, DIGEST_CACHE_MAX } = await load();
    expect(DIGEST_CACHE_MAX).toBe(5000);
    queryBigQuery.mockResolvedValue([]);
    for (let i = 0; i < 5001; i++) await lookupDigest(String(i).padStart(10, '0'));
    queryBigQuery.mockClear();
    await lookupDigest('0000000000'); // evicted, oldest
    expect(queryBigQuery).toHaveBeenCalledTimes(1);
  });
});

describe('a query that never answers', () => {
  it('is given up after 20 seconds, so a later visit can ask again', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { lookupDigest } = await load();
      queryBigQuery.mockReturnValueOnce(new Promise(() => undefined));
      const first = lookupDigest('1234567893');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await first).toEqual({ checked: false });
      queryBigQuery.mockResolvedValueOnce([raw()]);
      expect((await lookupDigest('1234567893')).checked).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(JSON.stringify(spy.mock.calls)).not.toContain('1234567893');
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  });
});

describe('the daily ceiling', () => {
  it('a cache hit and a joined in-flight call never count; a refusal is checked:false, not cached', async () => {
    const { lookupDigest } = await load();
    queryBigQuery.mockResolvedValue([raw()]);
    const [a, b] = await Promise.all([lookupDigest('1234567893'), lookupDigest('1234567893')]);
    expect(a.checked && b.checked).toBe(true);
    await lookupDigest('1234567893'); // cache hit
    expect(allowProfileQuery).toHaveBeenCalledTimes(1);
    expect(queryBigQuery).toHaveBeenCalledTimes(1);

    allowProfileQuery.mockResolvedValue(false);
    queryBigQuery.mockClear();
    expect(await lookupDigest('2000000002')).toEqual({ checked: false, refused: true });
    expect(queryBigQuery).not.toHaveBeenCalled();
    allowProfileQuery.mockResolvedValue(true);
    queryBigQuery.mockResolvedValue([raw({ npi: '2000000002' })]);
    expect((await lookupDigest('2000000002')).checked).toBe(true); // refusal was not cached
  });
});

describe('the ceiling check inside the time limit', () => {
  it('a check that never answers allows the query, and nothing outlives the limit', async () => {
    vi.useFakeTimers();
    try {
      const { lookupDigest, CEILING_CHECK_MS } = await load();
      allowProfileQuery.mockReturnValueOnce(new Promise(() => undefined));
      queryBigQuery.mockResolvedValueOnce([raw()]);
      const p = lookupDigest('1234567893');
      await vi.advanceTimersByTimeAsync(CEILING_CHECK_MS);
      const r = await p;
      expect(r.checked).toBe(true);
      expect(queryBigQuery).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a check that throws allows the query', async () => {
    const { lookupDigest } = await load();
    allowProfileQuery.mockRejectedValueOnce(new Error('counter down'));
    queryBigQuery.mockResolvedValueOnce([raw()]);
    expect((await lookupDigest('1234567893')).checked).toBe(true);
  });

  it('a slow check followed by a query that never answers ends at 20 seconds in all', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { lookupDigest, CEILING_CHECK_MS } = await load();
      allowProfileQuery.mockImplementationOnce(() => new Promise((res) => setTimeout(() => res(true), CEILING_CHECK_MS - 1)));
      queryBigQuery.mockReturnValueOnce(new Promise(() => undefined));
      const first = lookupDigest('1234567893');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await first).toEqual({ checked: false });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  });
});

describe('role_orgs optional keys (2026-12-10 rebuild)', () => {
  const oldEntry = { org_npi: '2000000002', org_name: 'Example Clinic', active: true, new_patients: true };

  it('an old-release row without the keys parses unchanged', async () => {
    const { parseDigestRow } = await load();
    const row = parseDigestRow(raw());
    expect(row.role_orgs).toEqual([oldEntry]);
    const entry = row.role_orgs![0];
    expect('period_start' in entry).toBe(false);
    expect('parent_npi' in entry).toBe(false);
    expect('parent_name' in entry).toBe(false);
  });

  it('a rebuilt row keeps the keys, null included', async () => {
    const { parseDigestRow } = await load();
    const entries = [
      { ...oldEntry, period_start: '2012-05-01', parent_npi: null, parent_name: 'Example Health System' },
      { ...oldEntry, org_npi: '1999936853', period_start: null, parent_npi: null, parent_name: null },
    ];
    const row = parseDigestRow(raw({ release_date: { value: '2026-12-10' }, role_orgs_json: JSON.stringify(entries) }));
    expect(row.role_orgs).toEqual(entries);
    expect(row.role_orgs![1].period_start).toBeNull();
  });

  it('a malformed optional value is dropped (unknown), never turned into null', async () => {
    const { parseRoleOrgs } = await load();
    const out = parseRoleOrgs(JSON.stringify([{ ...oldEntry, period_start: 2012, parent_npi: { a: 1 }, parent_name: 'X' }]));
    expect(out).toEqual([{ ...oldEntry, parent_name: 'X' }]);
    expect(parseRoleOrgs('{"a":1}')).toBeNull();
    expect(parseRoleOrgs(JSON.stringify([null, 'x']))).toEqual([null, 'x']);
  });
});

describe('role_orgs keys written only where they apply', () => {
  it('keeps org_name_from and unnamed_org when well formed, and drops them when not', async () => {
    const { parseRoleOrgs } = await load();
    const base = { org_npi: null, org_name: null, active: true, new_patients: null, period_start: null, parent_npi: null, parent_name: null };
    const good = [{ ...base, org_name: 'Example Clinic', org_name_from: 'reference' }, { ...base, unnamed_org: 2 }];
    expect(parseRoleOrgs(JSON.stringify(good))).toEqual(good);
    const bad = [{ ...base, org_name_from: 'guess' }, { ...base, unnamed_org: 0 }, { ...base, unnamed_org: '1' }, { ...base, unnamed_org: 1.5 }];
    expect(parseRoleOrgs(JSON.stringify(bad))).toEqual([base, base, base, base]);
  });
});

