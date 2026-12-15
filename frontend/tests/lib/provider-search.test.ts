import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseOneBox,
  resolveSearch,
  SEARCH_MAX_BYTES,
  searchIndexSql,
  searchProviders,
  SearchRefused,
  type SearchDeps,
  type SearchQuery,
} from '@/lib/provider-search';
import type { ExclusionHit } from '@/lib/exclusions-index';
import { taxonomyText } from '@/lib/provider-view';

const base = { type: 'all', limit: 25 } as const;
const q = (over: Partial<SearchQuery>): SearchQuery => ({ ...base, ...over });

function refusal(over: Partial<SearchQuery>): SearchRefused {
  try {
    resolveSearch(q(over));
  } catch (e) {
    expect(e).toBeInstanceOf(SearchRefused);
    return e as SearchRefused;
  }
  throw new Error('expected a refusal');
}

describe('taxonomyText', () => {
  it('names a code from the CMS file before falling back to the bare code', () => {
    expect(taxonomyText('261QE0700X')).toBe('End-Stage Renal Disease (ESRD) Treatment');
    expect(taxonomyText('999Z00000X')).toBe('Taxonomy code 999Z00000X');
    expect(taxonomyText('999Z00000X', 'Given text')).toBe('Given text');
  });
});

describe('parseOneBox', () => {
  it.each([
    ['1234567893', { npi: '1234567893' }],
    ['  1234567893 ', { npi: '1234567893' }],
    ['15213', { zip: '15213' }],
    ['15213-1234', { zip: '15213' }],
    ['DOE, JANE', { family: 'DOE', given: 'JANE' }],
    ['Doe, Jane PA', { family: 'Doe', given: 'Jane', state: 'PA' }],
    ['Doe, Jane, PA', { family: 'Doe', given: 'Jane', state: 'PA' }],
    ['Van Der Berg, Anna PA', { family: 'Van Der Berg', given: 'Anna', state: 'PA' }],
    ['Jane Doe PA', { text: 'Jane Doe', state: 'PA' }],
    ['jane doe pa', { text: 'jane doe', state: 'PA' }],
    ['Pittsburgh PA', { text: 'Pittsburgh', state: 'PA' }],
    ['Pittsburgh, PA', { text: 'Pittsburgh', state: 'PA' }],
    ['Pittsburgh, Pennsylvania', { text: 'Pittsburgh', state: 'PA' }],
    ['Pittsburgh PA 15213', { text: 'Pittsburgh', state: 'PA', zip: '15213' }],
    ['Example Clinic PA', { text: 'Example Clinic', state: 'PA' }],
    ['Charleston West Virginia', { text: 'Charleston', state: 'WV' }],
    ['New York NY', { text: 'New York', state: 'NY' }],
    ['San Juan PR', { text: 'San Juan', state: 'PR' }],
    ['Washington D.C.', { text: 'Washington', state: 'DC' }],
    ['Jane Doe', { text: 'Jane Doe' }],
    ['Example Clinic, Inc.', { text: 'Example Clinic, Inc.' }],
    ['PA', { state: 'PA' }],
    ['', {}],
  ])('%s', (input, want) => {
    expect(parseOneBox(input)).toEqual(want);
  });

  it('reads a trailing MD or PA as the degree when the state is given separately', () => {
    expect(parseOneBox('Jane Doe MD', { state: 'NY' })).toEqual({ text: 'Jane Doe' });
    expect(parseOneBox('Jane Doe, M.D.', { state: 'NY' })).toEqual({ text: 'Jane Doe' });
    expect(parseOneBox('Jane Doe PA', { state: 'PA' })).toEqual({ text: 'Jane Doe' });
    expect(parseOneBox('Doe, Jane PA', { state: 'NY' })).toEqual({ family: 'Doe', given: 'Jane' });
  });

  it('reads MD before a state as the degree', () => {
    expect(parseOneBox('Jane Doe MD PA')).toEqual({ text: 'Jane Doe', state: 'PA' });
    expect(parseOneBox('Doe, Jane, MD, PA')).toEqual({ family: 'Doe', given: 'Jane', state: 'PA' });
  });

  it('drops a degree after a comma instead of reading it as a first name', () => {
    expect(parseOneBox('Jane Doe, NP', { state: 'NY' })).toEqual({ text: 'Jane Doe' });
  });

  it('keeps a surname that looks like another state when the state is given separately', () => {
    expect(parseOneBox('Jane Ma', { state: 'CA' })).toEqual({ text: 'Jane Ma' });
    expect(parseOneBox('Boston MA', { state: 'MA' })).toEqual({ text: 'Boston' });
  });
});

describe('resolveSearch', () => {
  it('notes how MD was read when no state was given', () => {
    const r = resolveSearch(q({ q: 'Jane Doe MD' }));
    expect(r.query).toMatchObject({ text: 'Jane Doe', state: 'MD' });
    expect(r.notes).toContain('Read MD as Maryland. If you meant the degree, choose a state.');
    expect(resolveSearch(q({ q: 'Jane Doe MD', state: 'ny' })).notes.join(' ')).not.toContain('Read MD');
    expect(resolveSearch(q({ q: 'Jane Doe MD', state: 'ny' })).query).toMatchObject({ text: 'Jane Doe', state: 'NY' });
  });

  it('takes full state names and normalizes the echoed query', () => {
    const r = resolveSearch(q({ family: ' Doe ', state: 'pennsylvania', zip: '15213-0001', limit: 500 }));
    expect(r.query).toEqual({ type: 'individual', family: 'Doe', state: 'PA', zip: '15213', limit: 50 });
  });

  it('name without geography is refused', () => {
    for (const over of [{ q: 'Jane Doe' }, { family: 'Doe' }, { q: 'DOE, JANE' }, { given: 'Jane' }]) {
      const r = refusal(over);
      expect(r.code).toBe('needs_place');
      expect(r.message).toMatch(/Add a state or a ZIP code/);
    }
  });

  it.each([
    [{}, 'empty', /Enter a name, an NPI or a place/],
    [{ q: '  ' }, 'empty', /Enter a name/],
    [{ q: 'PA' }, 'needs_more', /Add a name, a city, a ZIP code or a specialty/],
    [{ state: 'PA', exact: true }, 'needs_more', /Add a name/],
    [{ city: 'Pittsburgh' }, 'needs_place', /Add a state/],
    [{ specialty: 'cardiology' }, 'needs_place', /Add a state or a ZIP code/],
    [{ family: 'Doe', state: 'Ontario' }, 'bad_state', /US state or territory/],
    [{ zip: '152' }, 'bad_zip', /five digits/],
    [{ zip: '96501' }, 'unknown_zip', /Choose a state/],
    [{ near: { zip: '00000', miles: 5 } }, 'unknown_zip', /no mapped area/],
    [{ near: { zip: '15213', miles: 51 } }, 'bad_miles', /1 to 50/],
    [{ near: { zip: '15213', miles: 0 } }, 'bad_miles', /1 to 50/],
    [{ near: { zip: '15213', miles: NaN } }, 'bad_miles', /1 to 50/],
    [{ specialty: 'zzzz', state: 'PA' }, 'unknown_specialty', /No specialty/],
    [{ gender: 'x', state: 'PA' }, 'bad_gender', /female or male/],
    [{ q: '12345678', state: 'PA' }, 'bad_name', /letters/],
    [{ family: '---', state: 'PA' }, 'bad_name', /letters/],
    [{ city: '123', state: 'PA' }, 'bad_name', /letters/],
    [{ credential: '..', state: 'PA' }, 'bad_name', /letters/],
    [{ type: 'organization', family: 'Doe', state: 'PA' }, 'people_only', /apply to people/],
    [{ q: 'a'.repeat(201), state: 'PA' }, 'too_long', /200 characters/],
    [{ npi: '1234567893' }, 'npi', /NPI/],
    [{ q: 'Jane Doe PA', family: 'Roe' }, 'two_names', /Use one of them/],
  ] as [Partial<SearchQuery>, string, RegExp][])('refuses %j as %s', (over, code, message) => {
    const r = refusal(over);
    expect(r.code).toBe(code);
    expect(r.message).toMatch(message);
    expect(r.message).not.toContain('—');
  });
});

const sqlFor = (over: Partial<SearchQuery>) => searchIndexSql(q(over), 'p', 'd');
/** Collapse whitespace so assertions do not depend on layout. */
const flat = (over: Partial<SearchQuery>) => sqlFor(over).sql.replace(/\s+/g, ' ');

describe('searchIndexSql', () => {
  it('index SQL filters on state or zip and passes SEARCH_MAX_BYTES', () => {
    expect(SEARCH_MAX_BYTES).toBe(5_000_000_000);
    const name = sqlFor({ q: 'Jane Doe PA' });
    expect(name.sql).toContain('`p.d.practitioner_search`');
    expect(name.sql).toContain('state IN UNNEST(@states)');
    expect(name.params.states).toEqual(['PA']);
    const zip = sqlFor({ zip: '15213' });
    expect(zip.sql).toContain('zip5 = @zip');
    expect(zip.sql).toContain('state IN UNNEST(@states)');
    expect(zip.params).toMatchObject({ zip: '15213', states: ['PA'] });
    expect(sqlFor({ zip: '20500', family: 'Doe' }).params.states).toEqual(['DC', 'VA']);
  });

  it('a ZIP search with a state chosen filters on that state', () => {
    const s = sqlFor({ zip: '20500', state: 'DC' });
    expect(s.params).toMatchObject({ zip: '20500', states: ['DC'] });
    expect(s.sql).toContain('state IN UNNEST(@states)');
  });

  it('every shape carries the state filter and a per-kind limit of one extra row', () => {
    const shapes: Partial<SearchQuery>[] = [
      { q: 'Jane Doe PA' }, { family: 'Doe', state: 'PA' }, { zip: '15213' }, { near: { zip: '15213', miles: 3 } },
      { city: 'Pittsburgh', state: 'PA' }, { specialty: 'family medicine', state: 'PA' }, { credential: 'M.D.', state: 'PA' },
      { gender: 'female', state: 'PA' }, { newPatients: true, state: 'PA' }, { q: 'Example Clinic PA', type: 'organization' },
    ];
    for (const s of shapes) {
      const { sql, params } = sqlFor({ ...s, limit: 10 });
      expect(sql, JSON.stringify(s)).toContain('state IN UNNEST(@states)');
      expect(sql).toMatch(/PARTITION BY kind/);
      expect(params.per_kind).toBe(11);
      // The client cannot infer a type for null or an empty array.
      for (const v of Object.values(params)) {
        expect(v).not.toBeNull();
        expect(v).not.toBeUndefined();
        if (Array.isArray(v)) expect(v.length).toBeGreaterThan(0);
      }
      // Every parameter named in the SQL is supplied, and none is unused.
      const named = new Set([...sql.matchAll(/@([a-z0-9_]+)/g)].map((m) => m[1]));
      expect([...named].sort()).toEqual(Object.keys(params).sort());
    }
  });

  it('exact disables soundex and turns organization contains into equality', () => {
    expect(flat({ q: 'Jane Doe PA' })).toContain('SOUNDEX(@family0)');
    const exact = flat({ q: 'Jane Doe PA', exact: true });
    expect(exact.toUpperCase()).not.toContain('SOUNDEX');
    expect(exact).not.toContain('STRPOS');
    expect(exact).toContain("kind = 'organization' AND family_norm = @letters");
    expect(exact).not.toContain('STARTS_WITH(given_norm');
    expect(flat({ family: 'Doe', state: 'PA', exact: true }).toUpperCase()).not.toContain('SOUNDEX');
  });

  it('text is tried as a person both ways round, an organization and a city, in rank order', () => {
    const { params } = sqlFor({ q: 'Jane Doe PA' });
    expect(params).toMatchObject({ family0: 'DOE', given0: 'JANE', family1: 'JANE', given1: 'DOE', letters: 'JANEDOE' });
    const sql = flat({ q: 'Jane Doe PA' });
    const at = (s: string) => {
      const i = sql.indexOf(s);
      expect(i, s).toBeGreaterThan(-1);
      return i;
    };
    const order = [
      at("kind = 'organization' AND family_norm = @letters THEN 0"),
      at("kind = 'organization' AND STARTS_WITH(family_norm, @letters) THEN 1"),
      at("kind = 'organization' AND STRPOS(family_norm, @letters) > 0 THEN 2"),
      at('THEN 3'),
      at('= @letters THEN 4'),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Ranking happens before the limit, so the limit keeps the best rows.
    expect(sql).toMatch(/ROW_NUMBER\(\) OVER \(PARTITION BY kind ORDER BY match_rank/);
  });

  it('soundex applies to individuals only', () => {
    for (const part of flat({ q: 'Jane Doe PA' }).split(/(?=WHEN |OR \(kind)/)) {
      if (part.includes('SOUNDEX')) expect(part).not.toContain("kind = 'organization'");
    }
  });

  it('one word is a family name, an organization or a city', () => {
    const { params } = sqlFor({ q: 'Pittsburgh PA' });
    expect(params).toMatchObject({ family0: 'PITTSBURGH', letters: 'PITTSBURGH' });
    expect(params).not.toHaveProperty('given0');
    expect(params).not.toHaveProperty('family1');
  });

  it('tries a two-word surname, and a trailing degree both as a degree and as a name', () => {
    expect(Object.values(sqlFor({ q: 'Anna Van Der Berg PA' }).params)).toContain('VANDERBERG');
    const p = sqlFor({ q: 'Jane Doe DO', state: 'PA' }).params;
    expect(p).toMatchObject({ family0: 'DOE', given0: 'JANE' });
    expect(Object.values(p)).toContain('DO');
    // A surname typed alone, in two words: matched as written, never by sound.
    const sur = sqlFor({ q: 'Van Dyke PA' });
    const key = Object.entries(sur.params).find(([k, v]) => k.startsWith('family') && v === 'VANDYKE')![0];
    expect(sur.sql).toContain(`family_norm = @${key}`);
    expect(sur.sql).not.toContain(`SOUNDEX(@${key})`);
  });

  it('text under three letters never searches organization names', () => {
    const two = flat({ q: 'Ng', state: 'PA' });
    expect(two).not.toContain("kind = 'organization' AND");
    expect(sqlFor({ q: 'Ng', state: 'PA' }).params.family0).toBe('NG');
  });

  it('folds accents the way the CMS file writes names', () => {
    expect(sqlFor({ family: 'Peña', state: 'TX' }).params.family0).toBe('PENA');
  });

  it('matches people with no state only when both names and a state are known', () => {
    for (const s of [{ q: 'Jane Doe PA' }, { q: 'Doe, Jane PA' }, { family: 'Doe', given: 'Jane', state: 'PA' }]) {
      expect(flat(s), JSON.stringify(s)).toContain("state IS NULL AND kind = 'individual'");
    }
    for (const s of [
      { family: 'Doe', state: 'PA' }, { q: 'Doe PA' }, { given: 'Jane', state: 'PA' }, { city: 'Pittsburgh', state: 'PA' },
      { zip: '15213' }, { family: 'Doe', given: 'Jane', zip: '15213' }, { family: 'Doe', given: 'Jane', state: 'PA', city: 'Pittsburgh' },
      { q: 'Jane Doe', near: { zip: '15213', miles: 5 } }, { q: 'Jane Doe PA', type: 'organization' as const },
    ]) {
      expect(flat(s), JSON.stringify(s)).not.toContain('state IS NULL');
    }
    // They rank after every row that has the place.
    expect(flat({ family: 'Doe', given: 'Jane', state: 'PA' })).toMatch(/WHEN state IS NULL THEN .*5.*6/);
  });

  it('near me lists the ZIPs inside the radius, nearest first, with their states', () => {
    const { sql, params } = sqlFor({ near: { zip: '15213', miles: 3 } });
    const zips = params.near_zips as string[];
    expect(zips[0]).toBe('15213');
    expect(zips).toContain('15219');
    expect(zips).not.toContain('19103');
    expect(params.states).toEqual(['PA']);
    expect(sql).toContain('zip5 IN UNNEST(@near_zips)');
    expect(sql.replace(/\s+/g, ' ')).toMatch(/PARTITION BY kind ORDER BY near_rank, match_rank/);
    expect(sql).not.toMatch(/\blat\b|\blng\b/);
    const wide = sqlFor({ near: { zip: '10001', miles: 25 } }).params;
    expect(wide.states).toEqual(['NJ', 'NY']);
    expect((wide.near_zips as string[]).length).toBeGreaterThan(zips.length);
  });

  it('specialty takes a code or words, in any order and case', () => {
    expect(sqlFor({ specialty: '207q00000x', state: 'PA' }).params.specialty_codes).toEqual(['207Q00000X']);
    const codes = sqlFor({ specialty: 'medicine FAMILY', state: 'PA' }).params.specialty_codes as string[];
    expect(codes).toContain('207Q00000X');
    expect(codes).not.toContain('207R00000X');
    expect(sqlFor({ specialty: 'obstetrics and gynecology', state: 'PA' }).params.specialty_codes).toContain('207V00000X');
  });

  it('credential and city compare without punctuation on both sides', () => {
    const c = sqlFor({ credential: 'm.d.', city: 'St. Louis', state: 'MO' });
    expect(c.params).toMatchObject({ credential: 'MD', city: 'STLOUIS' });
    expect(c.sql).toContain("REGEXP_REPLACE(UPPER(c), r'[^A-Z0-9]', '') = @credential");
    expect(c.sql).toContain("REGEXP_REPLACE(UPPER(city), r'[^A-Z]', '') = @city");
  });

  it('carries no interpolated user text', () => {
    const hostile = "x' OR 1=1; DROP TABLE t --";
    const pairs: [Partial<SearchQuery>, Partial<SearchQuery>][] = [
      [{ text: 'alpha beta', state: 'PA' }, { text: "o'x beta`", state: 'CA' }],
      [{ family: 'Doe', given: 'Jane', state: 'PA' }, { family: hostile, given: hostile, state: 'NY' }],
      [{ city: 'Pittsburgh', state: 'PA' }, { city: hostile, state: 'TX' }],
      [{ credential: 'MD', state: 'PA' }, { credential: hostile, state: 'PA' }],
      [{ specialty: 'cardiology', state: 'PA' }, { specialty: '207Q00000X', state: 'PA' }],
      [{ zip: '15213' }, { zip: '10001' }],
      [{ near: { zip: '15213', miles: 3 } }, { near: { zip: '10001', miles: 25 } }],
      [{ gender: 'male', state: 'PA' }, { gender: 'f', state: 'PA' }],
    ];
    for (const [a, b] of pairs) {
      expect(sqlFor(a).sql).toContain('SELECT');
      expect(sqlFor(b).sql, JSON.stringify(b)).toBe(sqlFor(a).sql);
      expect(sqlFor(b).sql).not.toMatch(/DROP|1=1|pittsburgh|15213/i);
    }
  });
});

// ---- searchProviders -------------------------------------------------------------

const IND = '1234567893';
const ORG = '2000000002';
const [P1, P2, P3] = ['1000000004', '1000000012', '1000000020'];

const row = (over: Record<string, unknown> = {}) => ({
  npi: IND, kind: 'individual', active: true, family_norm: 'DOE', given_norm: 'JANE', display_name: 'JANE DOE',
  credentials: ['MD'], taxonomy_codes: ['207Q00000X'], state: 'PA', city: 'PITTSBURGH', zip5: '15213',
  new_patients: true, in_current_release: true, ...over,
});
const orgRow = (over: Record<string, unknown> = {}) =>
  row({ npi: ORG, kind: 'organization', family_norm: 'EXAMPLECLINIC', given_norm: null, display_name: 'EXAMPLE CLINIC', credentials: [], taxonomy_codes: [], new_patients: null, ...over });
const live = (over: Record<string, unknown> = {}) => ({
  npi: IND, display_name: 'Jane Q Doe', family: 'Doe', given: 'Jane', city: 'PITTSBURGH', state: 'PA', zip5: '15213',
  taxonomy_codes: ['207R00000X'], credentials: [] as string[], active: true as boolean | null, ...over,
});
const liveOk = (hits: ReturnType<typeof live>[] = [], more = false) => ({
  checked: true, npis: hits.map((h) => h.npi), practitioners: hits, more,
});
const liveDown = { checked: false, npis: [], practitioners: [], more: false };
const excl = (source: 'leie' | 'sam', first: string | null = null, last: string | null = null): ExclusionHit => ({
  source, date: '2020-01-01', excl_type: null, sam_first: first, sam_last: last, sam_agency: null,
});

function deps(over: Partial<SearchDeps> = {}) {
  return {
    getSuppressed: vi.fn(async () => new Set<string>()),
    getOrgSuppressed: vi.fn(async () => new Set<string>()),
    searchCms: vi.fn(async () => liveOk()),
    queryIndex: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
    lookupExclusions: vi.fn(async () => ({ checked: true as const, hits: [] as ExclusionHit[], generated_at: '2026-12-01' })),
    ...over,
  };
}
const exclusionsFor = (byNpi: Record<string, ExclusionHit[]>) =>
  vi.fn(async (npi: string) => ({ checked: true as const, hits: byNpi[npi] ?? [], generated_at: '2026-12-01' }));
const npis = (r: { hits: { npi: string }[] }) => r.hits.map((h) => h.npi);
const PLACE_NOTE = 'About 1 in 6 people in the CMS file has no address there';

describe('searchProviders: sources', () => {
  it('CMS live and the index run together for a family name and a state, live hits first', async () => {
    const d = deps({
      searchCms: vi.fn(async () => liveOk([live({ npi: P1 })])),
      queryIndex: vi.fn(async () => [row({ npi: P2 }), orgRow()]),
    });
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), d);
    expect(d.searchCms).toHaveBeenCalledWith({ family: 'Doe', given: 'Jane', state: 'PA' });
    expect(d.queryIndex).toHaveBeenCalledTimes(1);
    expect(npis(r)).toEqual([P1, P2, ORG]);
    expect(r.hits.map((h) => h.source)).toEqual(['cms_live', 'index', 'index']);
    expect(r.sources).toEqual({ cms_live: 'checked', index: 'checked', exclusions: 'checked' });
  });

  it('index when CMS is unchecked', async () => {
    const r = await searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ searchCms: vi.fn(async () => liveDown), queryIndex: vi.fn(async () => [row()]) }),
    );
    expect(npis(r)).toEqual([IND]);
    expect(r.sources).toMatchObject({ cms_live: 'not_checked', index: 'checked' });
    expect(r.notes.join(' ')).toMatch(/live CMS directory could not be read/);
  });

  it.each([
    [{ q: 'Example Clinic PA', type: 'organization' }], [{ family: 'Doe', state: 'PA', gender: 'male' }],
    [{ family: 'Doe', state: 'PA', specialty: 'cardiology' }], [{ family: 'Doe', state: 'PA', credential: 'MD' }],
    [{ family: 'Doe', state: 'PA', city: 'Pittsburgh' }], [{ family: 'Doe', state: 'PA', zip: '15213' }],
    [{ family: 'Doe', state: 'PA', newPatients: true }], [{ family: 'Doe', near: { zip: '15213', miles: 5 } }],
    [{ family: 'Doe', zip: '15213' }], [{ given: 'Jane', state: 'PA' }],
  ] as [Partial<SearchQuery>][])('does not call CMS for %j', async (over) => {
    const d = deps();
    const r = await searchProviders(q(over), d);
    expect(d.searchCms).not.toHaveBeenCalled();
    expect(r.sources.cms_live).toBe('not_used');
  });

  it('merges the two by NPI with no duplicate, filling the live hit from the index row', async () => {
    const r = await searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({
        searchCms: vi.fn(async () => liveOk([live({ city: null, state: null })])),
        queryIndex: vi.fn(async () => [row({ in_current_release: false })]),
      }),
    );
    expect(r.hits).toEqual([
      {
        npi: IND, kind: 'individual', display_name: 'Jane Q Doe', specialty: 'Internal Medicine', city: 'PITTSBURGH', state: 'PA',
        new_patients: true, active: true, credentials: ['MD'], approx_miles: null,
        badges: [], source: 'cms_live', profile_url: `/provider/${IND}`,
      },
    ]);
  });

  it('a slow CMS call ends as not_checked at three seconds', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ searchCms: vi.fn(() => new Promise<never>(() => undefined)), queryIndex: vi.fn(async () => [row()]) }),
    ).then((r) => {
      settled = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(2900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const r = await p;
    expect(r.sources.cms_live).toBe('not_checked');
    expect(npis(r)).toEqual([IND]);
  });

  it('an index failure is not_checked with a note, and the live hits still come back', async () => {
    const r = await searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ searchCms: vi.fn(async () => liveOk([live()])), queryIndex: vi.fn(async () => { throw new Error('quota'); }) }),
    );
    expect(r.sources).toMatchObject({ cms_live: 'checked', index: 'not_checked' });
    expect(npis(r)).toEqual([IND]);
    expect(r.notes.join(' ')).toMatch(/search index could not be read/);
    expect(JSON.stringify(r)).not.toContain('quota');
  });

  it('exact filters live hits too', async () => {
    const hits = [live({ npi: P1, family: 'Doering' }), live({ npi: P2, given: 'Janet' }), live({ npi: P3, family: 'DOE', given: 'JANE' })];
    const run = (exact: boolean) =>
      searchProviders(q({ q: 'Jane Doe PA', exact }), deps({ searchCms: vi.fn(async () => liveOk(hits)) }));
    expect(npis(await run(true))).toEqual([P3]);
    // Without exact, the same-name hit still leads.
    expect(npis(await run(false))[0]).toBe(P3);
    expect(npis(await run(false))).toHaveLength(3);
  });

  it('a refusal reaches no source', async () => {
    const d = deps();
    await expect(searchProviders(q({ q: 'Jane Doe' }), d)).rejects.toBeInstanceOf(SearchRefused);
    for (const f of Object.values(d)) expect(f).not.toHaveBeenCalled();
  });
});

describe('searchProviders: limits and distance', () => {
  it('cuts each kind at the limit and says which was cut', async () => {
    const r = await searchProviders(
      q({ q: 'Example PA', limit: 2 }),
      deps({ queryIndex: vi.fn(async () => [row({ npi: P1 }), row({ npi: P2 }), row({ npi: P3 }), orgRow()]) }),
    );
    expect(npis(r)).toEqual([P1, P2, ORG]);
    expect(r.truncated).toEqual({ individual: true, organization: false });
  });

  it('is truncated when CMS holds more matches than the page read', async () => {
    const r = await searchProviders(q({ family: 'Doe', state: 'PA' }), deps({ searchCms: vi.fn(async () => liveOk([live()], true)) }));
    expect(r.truncated.individual).toBe(true);
  });

  it('near me keeps distance order and gives miles between ZIP centers', async () => {
    const r = await searchProviders(
      q({ near: { zip: '15213', miles: 5 }, type: 'individual' }),
      deps({ queryIndex: vi.fn(async () => [row({ npi: P1 }), row({ npi: P2, zip5: '15203' }), row({ npi: P3, zip5: '15219' })]) }),
    );
    expect(npis(r)).toEqual([P1, P2, P3]);
    expect(r.hits[0].approx_miles).toBe(0);
    expect(r.hits[1].approx_miles!).toBeGreaterThan(0);
    expect(r.hits[2].approx_miles!).toBeGreaterThan(r.hits[1].approx_miles!);
    expect(r.hits[2].approx_miles!).toBeLessThan(5);
    expect(Number.isInteger(r.hits[2].approx_miles! * 10)).toBe(true);
  });

  it('shows the specialty that was searched for when a provider lists several', async () => {
    const r = await searchProviders(
      q({ specialty: 'family medicine', state: 'PA' }),
      deps({ queryIndex: vi.fn(async () => [row({ taxonomy_codes: ['207R00000X', '207Q00000X'] })]) }),
    );
    expect(r.hits[0].specialty).toBe('Family Medicine');
  });
});

describe('searchProviders: suppression', () => {
  it('suppressed NPIs removed from hits, silently', async () => {
    const r = await searchProviders(
      q({ q: 'Jane Doe PA' }),
      deps({
        getSuppressed: vi.fn(async () => new Set([P1, P2])),
        searchCms: vi.fn(async () => liveOk([live({ npi: P1 }), live({ npi: P3 })])),
        queryIndex: vi.fn(async () => [row({ npi: P2 }), row({ npi: P1 }), orgRow()]),
      }),
    );
    expect(npis(r)).toEqual([P3, ORG]);
    const body = JSON.stringify(r);
    for (const gone of [P1, P2, 'suppress', 'removed']) expect(body).not.toContain(gone);
    expect(r.truncated).toEqual({ individual: false, organization: false });
  });

  it('organizations are filtered by the organization list only', async () => {
    const index = vi.fn(async () => [orgRow()]);
    const kept = await searchProviders(q({ q: 'Example Clinic PA' }), deps({ queryIndex: index, getSuppressed: vi.fn(async () => new Set([ORG])) }));
    expect(npis(kept)).toEqual([ORG]);
    const gone = await searchProviders(q({ q: 'Example Clinic PA' }), deps({ queryIndex: index, getOrgSuppressed: vi.fn(async () => new Set([ORG])) }));
    expect(npis(gone)).toEqual([]);
  });

  it('a throwing suppression lookup fails the search', async () => {
    for (const key of ['getSuppressed', 'getOrgSuppressed'] as const) {
      const d = deps({ [key]: vi.fn(async () => { throw new Error('list unreadable'); }), queryIndex: vi.fn(async () => [row()]) });
      await expect(searchProviders(q({ q: 'Jane Doe PA' }), d)).rejects.toThrow('list unreadable');
    }
  });
});

describe('searchProviders: badges', () => {
  const badgesOf = async (rows: Record<string, unknown>[], hits: Record<string, ExclusionHit[]>) =>
    (await searchProviders(q({ q: 'Jane Doe PA' }), deps({ queryIndex: vi.fn(async () => rows), lookupExclusions: exclusionsFor(hits) }))).hits.map((h) => h.badges);

  it('badges set from exclusions and in_current_release', async () => {
    expect(await badgesOf([row()], {})).toEqual([[]]);
    expect(await badgesOf([row({ in_current_release: false })], {})).toEqual([['not_in_current_cms_file']]);
    expect(await badgesOf([row({ in_current_release: false })], { [IND]: [excl('leie')] })).toEqual([['excluded', 'not_in_current_cms_file']]);
  });

  it('a SAM row badges only when its name matches', async () => {
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JANE', 'DOE')] })).toEqual([['excluded']]);
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JOHN', 'ROE')] })).toEqual([[]]);
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JOHN', 'ROE'), excl('leie')] })).toEqual([['excluded']]);
    expect(await badgesOf([orgRow()], { [ORG]: [excl('sam', null, 'Example Clinic, LLC')] })).toEqual([['excluded']]);
    expect(await badgesOf([orgRow()], { [ORG]: [excl('sam', null, 'Other Clinic')] })).toEqual([[]]);
  });

  it('a surname with a space or punctuation still matches its SAM row', async () => {
    const obrien = row({ family_norm: 'OBRIEN', display_name: "JANE O'BRIEN" });
    expect(await badgesOf([obrien], { [IND]: [excl('sam', 'JANE', "O'BRIEN")] })).toEqual([['excluded']]);
    const van = row({ family_norm: 'VANDERBERG', given_norm: 'ANNA', display_name: 'ANNA LEE VAN DER BERG' });
    expect(await badgesOf([van], { [IND]: [excl('sam', 'ANNA', 'VAN DER BERG')] })).toEqual([['excluded']]);
  });

  it('unreadable exclusions are not_checked with a note, never a clean answer', async () => {
    const r = await searchProviders(
      q({ q: 'Jane Doe PA' }),
      deps({ queryIndex: vi.fn(async () => [row()]), lookupExclusions: vi.fn(async () => ({ checked: false as const })) }),
    );
    expect(r.sources.exclusions).toBe('not_checked');
    expect(r.notes.join(' ')).toMatch(/exclusion lists could not be read/i);
    expect(r.hits[0].badges).toEqual([]);
  });
});

describe('searchProviders: notes', () => {
  it('says that a search by place misses people with no address', async () => {
    const note = async (over: Partial<SearchQuery>, rows: Record<string, unknown>[] = []) =>
      (await searchProviders(q(over), deps({ queryIndex: vi.fn(async () => rows) }))).notes.join(' ');
    expect(await note({ city: 'Pittsburgh', state: 'PA' })).toContain(PLACE_NOTE);
    expect(await note({ family: 'Doe', state: 'PA' })).toContain(PLACE_NOTE);
    expect(await note({ zip: '15213' })).toContain(PLACE_NOTE);
    expect(await note({ q: 'Example Clinic PA', type: 'organization' })).not.toContain(PLACE_NOTE);
  });

  it('with both names, people with no address are included and the note says so', async () => {
    const r = await searchProviders(
      q({ family: 'Doe', given: 'Jane', state: 'PA' }),
      deps({ queryIndex: vi.fn(async () => [row({ npi: P1 }), row({ npi: P2, state: null, city: null, zip5: null })]) }),
    );
    expect(r.hits[1]).toMatchObject({ npi: P2, city: null, state: null });
    expect(r.notes.join(' ')).not.toContain(PLACE_NOTE);
    expect(r.notes.join(' ')).toMatch(/no state in the CMS file.*may not be in Pennsylvania/);
  });

  it('notes carry no em dash', async () => {
    const r = await searchProviders(q({ q: 'Jane Doe MD' }), deps({ searchCms: vi.fn(async () => liveDown), queryIndex: vi.fn(async () => { throw new Error('x'); }) }));
    expect(r.notes.length).toBeGreaterThan(1);
    expect(r.notes.join(' ')).not.toContain('\u2014');
  });
});

// The library logs an index failure; two tests cause one on purpose.
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
