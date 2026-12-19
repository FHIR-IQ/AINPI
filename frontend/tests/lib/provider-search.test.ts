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
import { lists, OLD_LEIE, OLD_SAM } from '../profile-fixtures';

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
    expect(taxonomyText('261QE0700X')).toBe('Clinic/Center, End-Stage Renal Disease (ESRD) Treatment');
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

describe('parseOneBox: states that are also names or cities', () => {
  it.each([
    // [box, state chosen outside it, want]
    ['New York', 'NY', { text: 'New York' }],
    ['Oklahoma', 'OK', { text: 'Oklahoma' }],
    ['Virginia', 'VA', { text: 'Virginia' }],
    ['Virginia', 'PA', { text: 'Virginia' }],
    ['New York', undefined, { text: 'New York', state: 'NY' }],
    ['New York 10001', undefined, { text: 'New York', state: 'NY', zip: '10001' }],
    ['Pennsylvania', undefined, { state: 'PA' }],
    ['Washington', undefined, { state: 'WA' }],
    ['Doe, Al', undefined, { family: 'Doe', given: 'Al' }],
    ['Doe, Al', 'PA', { family: 'Doe', given: 'Al' }],
    ['Doe, Virginia', undefined, { family: 'Doe', given: 'Virginia' }],
    ['Doe, Virginia', 'VA', { family: 'Doe', given: 'Virginia' }],
    ['Doe, Florida', 'PA', { family: 'Doe', given: 'Florida' }],
    ['Doe, Virginia, PA', undefined, { family: 'Doe', given: 'Virginia', state: 'PA' }],
    ['Doe, Jane, Virginia', undefined, { family: 'Doe', given: 'Jane', state: 'VA' }],
    ['Pittsburgh, pa', undefined, { text: 'Pittsburgh', state: 'PA' }],
    ['Jane Washington', 'WA', { text: 'Jane Washington' }],
    ['Jane Washington', 'PA', { text: 'Jane Washington' }],
    ['Jane Washington', undefined, { text: 'Jane', state: 'WA' }],
  ])('%s with %s', (box, state, want) => {
    expect(parseOneBox(box, { state })).toEqual(want);
  });
});

describe('parseOneBox: credentials and suffixes', () => {
  it.each([
    ['Jane Doe, MD, FACP', { text: 'Jane Doe' }],
    ['Jane Doe, MSW', { text: 'Jane Doe' }],
    ['Jane Doe, LICSW', { text: 'Jane Doe' }],
    ['Jane Doe, CCC-SLP', { text: 'Jane Doe' }],
    ['Jane Doe, MD/PhD', { text: 'Jane Doe' }],
    ['Jane Doe, MD, Example Group', { text: 'Jane Doe' }],
    ['Doe, Jr., John', { family: 'Doe', given: 'John' }],
    ['Doe Jr, John', { family: 'Doe', given: 'John' }],
    ['Doe, John, Jr.', { family: 'Doe', given: 'John' }],
    ['Doe, Jane MSN APRN', { family: 'Doe', given: 'Jane' }],
    ['Van Do, Anna', { family: 'Van Do', given: 'Anna' }],
  ])('%s', (box, want) => {
    expect(parseOneBox(box, { state: 'PA' })).toEqual(want);
  });

  it('never splits an organization name on its comma, or drops a degree from it', () => {
    const org = { state: 'FL', type: 'organization' as const };
    expect(parseOneBox('Example Clinic, Downtown', org)).toEqual({ text: 'Example Clinic, Downtown' });
    expect(parseOneBox('Jane Doe MD PA', org)).toEqual({ text: 'Jane Doe MD PA' });
    expect(parseOneBox('Example Clinic, PA', { type: 'organization' })).toEqual({ text: 'Example Clinic', state: 'PA' });
  });
});

describe('resolveSearch', () => {
  const readings = (over: Partial<SearchQuery>) => resolveSearch(q(over)).people.map((p) => [p.family, p.given]);

  it('credentials after the name never become the name', () => {
    for (const box of ['Jane Doe MD FACP', 'Jane Doe, MD, FACP', 'Jane Doe MSW', 'Dr. Jane Doe', 'Dr Jane Doe, LICSW', 'Jane Doe Jr.', 'Prof. Jane Doe']) {
      expect(readings({ q: box, state: 'PA' })[0], box).toEqual(['DOE', 'JANE']);
      expect(readings({ q: box, state: 'PA' }).flat(), box).not.toContain('DR');
    }
    expect(readings({ q: 'Dr. Doe, Jane', state: 'PA' })[0]).toEqual(['DOE', 'JANE']);
  });

  it('a short unknown word after "First Last," is also tried as a credential', () => {
    const r = readings({ q: 'Jane Doe, XYZQ', state: 'PA' });
    expect(r[0]).toEqual(['JANEDOE', 'XYZQ']);
    expect(r).toContainEqual(['DOE', 'JANE']);
    // Those extra readings are matched as written only.
    expect(resolveSearch(q({ q: 'Jane Doe, XYZQ', state: 'PA' })).people.slice(1).every((p) => !p.fuzzy)).toBe(true);
    expect(readings({ q: 'Doe, Jane', state: 'PA' })).toEqual([['DOE', 'JANE']]);
  });

  it('a first name without letters in its first word uses the next word', () => {
    expect(readings({ given: '. Jane', state: 'PA' })).toEqual([[null, 'JANE']]);
    expect(readings({ family: 'Doe', given: 'Dr. Jane', state: 'PA' })).toEqual([['DOE', 'JANE']]);
  });

  it('a name ending in a state word is searched both ways when that state is chosen', () => {
    const r = resolveSearch(q({ q: 'Jane Washington', state: 'WA' }));
    expect(r.people[0]).toMatchObject({ family: 'WASHINGTON', given: 'JANE' });
    expect(r.people.map((p) => p.family)).toContain('JANE');
    expect(r.texts.map((t) => t.letters)).toEqual(['JANEWASHINGTON', 'JANE']);
    // "City, State" with that state chosen still finds the city.
    expect(resolveSearch(q({ q: 'Richmond, Virginia', state: 'VA' })).texts).toContainEqual({ letters: 'RICHMOND', org: true, city: true, one_word: true });
  });

  it('says how a state word was read when it could be a name', () => {
    const notes = (over: Partial<SearchQuery>) => resolveSearch(q(over)).notes.join(' ');
    expect(notes({ q: 'Jane Washington' })).toBe('Read Washington as the state. If you meant a name, choose a state.');
    expect(notes({ q: 'Jane West Virginia' })).toBe('Read West Virginia as the state. If you meant a name, choose a state.');
    expect(notes({ q: 'Example Clinic Of West Virginia' })).toBe('');
    expect(notes({ q: 'Jane West Virginia', type: 'organization' })).toBe('');
    expect(notes({ q: 'Jane West Virginia', state: 'WV' })).toBe('');
    expect(notes({ q: 'DOE, AL' })).toBe('Read AL as Alabama. If you meant a first name, choose a state.');
    expect(notes({ q: 'Doe, Florida' })).toBe('Read Florida as the state. If you meant a first name, choose a state.');
    expect(notes({ q: 'Pittsburgh, PA' })).toBe('');
    expect(notes({ q: 'Jane Washington', state: 'WA' })).toBe('');
    expect(refusal({ q: 'Doe, Virginia' }).message).toMatch(/Read Virginia as a first name/);
  });

  it('gives the degree note only when the words before it could be a person', () => {
    const notes = (over: Partial<SearchQuery>) => resolveSearch(q(over)).notes.join(' ');
    for (const box of ['Jane Doe PA', 'Jane Q Doe MD', 'Doe, Jane PA']) expect(notes({ q: box }), box).toMatch(/If you meant the degree/);
    for (const box of ['Examplecare PA', 'Pittsburgh PA', "Children's Hospital PA", 'Example 24 PA', 'Example Clinic Of Pittsburgh PA', 'Jane Doe MD PA']) {
      expect(notes({ q: box }), box).toBe('');
    }
    expect(notes({ q: 'Example Clinic PA', type: 'organization' })).toBe('');
  });

  it('a comma search of type all also reads the whole text as an organization name', () => {
    const r = resolveSearch(q({ q: 'Example Clinic, Downtown', state: 'PA' }));
    expect(r.query).toMatchObject({ type: 'all', family: 'Example Clinic', given: 'Downtown' });
    expect(r.texts).toEqual([{ letters: 'EXAMPLECLINICDOWNTOWN', org: true, city: false, one_word: false }]);
    expect(resolveSearch(q({ q: 'Example Clinic, Downtown', state: 'PA', type: 'organization' })).people).toEqual([]);
  });

  it('refuses a place outside the chosen state, naming both', () => {
    const r = refusal({ zip: '15213', state: 'NY' });
    expect(r.code).toBe('zip_state');
    expect(r.message).toBe('ZIP code 15213 is in Pennsylvania in the CMS file, not New York. Change one of them.');
    expect(refusal({ zip: '20500', state: 'NY' }).message).toContain('District of Columbia or Virginia');
    expect(refusal({ specialty: 'cardio', near: { zip: '15213', miles: 3 }, state: 'NY' }).message).toMatch(/within 3 miles of 15213/);
    expect(resolveSearch(q({ zip: '20500', state: 'VA' })).states).toEqual(['VA']);
  });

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

  it('the military and Pacific codes are read in the state field, and not in the box, where they are more often letters of a name', () => {
    const at = (over: Partial<SearchQuery>) => resolveSearch({ type: 'all', limit: 25, ...over });
    for (const code of ['AA', 'AE', 'AP', 'FM', 'MH', 'PW']) {
      expect(at({ state: code, family: 'Doe' }).query.state).toBe(code);
      expect(at({ state: code.toLowerCase(), city: 'Example' }).query.state).toBe(code);
      expect(refusal({ q: `Example Clinic ${code}` }).code).toBe('needs_place');
    }
    expect(at({ state: 'Marshall Islands', family: 'Doe' }).query.state).toBe('MH');
    expect(at({ q: 'Example Clinic FM', state: 'PA' }).query.state).toBe('PA');
  });

  it('a ZIP code is not refused as another place when the state is one the ZIP table does not cover', () => {
    // 969 is Guam, Palau, Micronesia and the Marshalls; the table knows only the first.
    const r = resolveSearch({ type: 'all', limit: 25, state: 'MH', zip: '96960', family: 'Doe' });
    expect(r.query).toMatchObject({ state: 'MH' });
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

  /** [condition, rank] for every branch of the ranking. */
  const ranks = (over: Partial<SearchQuery>) =>
    [...flat(over).matchAll(/WHEN (.+?) THEN (\d+)(?= WHEN| END)/g)].map((m): [string, number] => [m[1], Number(m[2])]);
  const rankOf = (over: Partial<SearchQuery>, part: string) => {
    const noState = part.startsWith('state IS NULL');
    const hit = ranks(over).find(([c]) => c.includes(part) && c.startsWith('state IS NULL') === noState);
    expect(hit, part).toBeDefined();
    return hit![1];
  };

  it('exact turns near misses off and organization contains into equality', () => {
    expect(flat({ q: 'Jane Doe PA' })).toContain('EDIT_DISTANCE(family_norm, @family0, max_distance => 3) <= @near0');
    for (const over of [{ q: 'Jane Doe PA', exact: true }, { family: 'Doe', state: 'PA', exact: true }]) {
      expect(flat(over)).not.toContain('EDIT_DISTANCE');
      expect(flat(over)).not.toContain('STRPOS');
      expect(flat(over)).not.toContain('STARTS_WITH');
    }
    expect(flat({ q: 'Jane Doe PA', exact: true })).toContain("kind = 'organization' AND family_norm = @letters0");
  });

  it('a near miss is one letter for a short family name and two for a longer one, never by sound', () => {
    expect(sqlFor({ family: 'Doe', state: 'PA' }).params.near0).toBe(1);
    expect(sqlFor({ family: 'Maple', state: 'PA' }).params.near0).toBe(1);
    expect(sqlFor({ family: 'Maples', state: 'PA' }).params.near0).toBe(2);
    expect(flat({ q: 'Jane Doe PA' }).toUpperCase()).not.toContain('SOUNDEX');
    // BigQuery returns max_distance itself when the limit is passed, so the limit
    // has to be above the largest value compared with it or every row matches.
    expect(flat({ q: 'Jane Doe PA' })).not.toMatch(/max_distance => [12]\b/);
  });

  it('ranks: the name, organization prefix, contains, city, near miss, then no state', () => {
    const box = { q: 'Jane Doe PA' };
    expect(sqlFor(box).params).toMatchObject({ family0: 'DOE', given0: 'JANE', family1: 'JANE', given1: 'DOE', letters0: 'JANEDOE' });
    const name = rankOf(box, 'family_norm = @family0 AND given_norm = @given0');
    const orgExact = rankOf(box, "kind = 'organization' AND family_norm = @letters0");
    expect([name, orgExact]).toEqual([0, 0]);
    const order = [
      name,
      rankOf(box, 'family_norm = @family0 AND STARTS_WITH(given_norm, @given0)'),
      rankOf(box, 'family_norm = @family1 AND given_norm = @given1'),
      rankOf(box, 'STARTS_WITH(family_norm, @letters0)'),
      rankOf(box, 'STRPOS(family_norm, @letters0) > 0'),
      rankOf(box, "'[^A-Z]', '') = @letters0"),
      ranks(box).filter(([c]) => c.includes('EDIT_DISTANCE') && !c.includes('state IS NULL')).map(([, n]) => n)[0],
      rankOf(box, 'state IS NULL'),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(new Set(order).size).toBe(order.length);
    // Ranking happens before the limit, so the limit keeps the best rows.
    expect(flat(box)).toMatch(/ROW_NUMBER\(\) OVER \(PARTITION BY kind ORDER BY match_rank/);
  });

  it('the likelier reading of a name with an initial ranks first', () => {
    const box = { q: 'Jane A Doe PA' };
    expect(sqlFor(box).params).toMatchObject({ family0: 'DOE', given0: 'JANE', family1: 'JANE', given1: 'A' });
    expect(rankOf(box, 'family_norm = @family0 AND STARTS_WITH')).toBeLessThan(rankOf(box, 'family_norm = @family1 AND'));
  });

  it('a misspelled organization name matches the start of the name, in the near-miss rank', () => {
    const near = 'EDIT_DISTANCE(SUBSTR(family_norm, 1, LENGTH(@letters0)), @letters0, max_distance => 3) <= @letters0_near';
    const box = { q: 'Exmaplecare PA', type: 'organization' as const };
    expect(rankOf(box, near)).toBe(rankOf({ q: 'Jane Doe PA' }, 'EDIT_DISTANCE(family_norm, @family0'));
    expect(rankOf(box, near)).toBeGreaterThan(rankOf(box, "'[^A-Z]', '') = @letters0"));
    expect(ranks(box).find(([c]) => c.includes(near))![0]).toContain("kind = 'organization'");
    expect(sqlFor(box).params.letters0_near).toBe(2);
    // One letter below eight, two from eight up. A family name has its own limit.
    for (const [word, k] of [['Maple', 1], ['Mapleto', 1], ['Mapleton', 2]] as const) {
      expect(sqlFor({ ...box, q: `${word} PA` }).params.letters0_near, word).toBe(k);
    }
    expect(sqlFor({ q: 'Mapleto PA' }).params).toMatchObject({ near0: 2, letters0_near: 1 });
    // Four letters are too few, an exact search wants the name as typed, and people have their own rule.
    for (const over of [{ ...box, q: 'Mapl PA' }, { ...box, exact: true }, { ...box, type: 'individual' as const }]) {
      expect(flat(over), JSON.stringify(over)).not.toContain('SUBSTR');
      expect(sqlFor(over).params).not.toHaveProperty('letters0_near');
    }
  });

  it('a comma search of type all looks for people and organizations in one query', () => {
    const sql = flat({ q: 'Example Clinic, Downtown', state: 'PA' });
    expect(sql).toContain("kind = 'individual' AND (family_norm = @family0 AND given_norm = @given0)");
    expect(sql).toContain("kind = 'organization' AND STARTS_WITH(family_norm, @letters0)");
    expect(sqlFor({ q: 'Example Clinic, Downtown', state: 'PA' }).params.letters0).toBe('EXAMPLECLINICDOWNTOWN');
  });

  it('one word is a family name, an organization or a city', () => {
    const { params } = sqlFor({ q: 'Pittsburgh PA' });
    expect(params).toMatchObject({ family0: 'PITTSBURGH', letters0: 'PITTSBURGH' });
    expect(params).not.toHaveProperty('given0');
    expect(params).not.toHaveProperty('family1');
  });

  it('tries a two-word surname, and a trailing DO both as a degree and as a name', () => {
    expect(Object.values(sqlFor({ q: 'Anna Van Der Berg PA' }).params)).toContain('VANDERBERG');
    const p = sqlFor({ q: 'Jane Doe DO', state: 'PA' }).params;
    expect(p).toMatchObject({ family0: 'DOE', given0: 'JANE' });
    expect(Object.values(p)).toContain('DO');
    // A surname typed alone, in two words: matched as written, no near misses.
    const sur = sqlFor({ q: 'Van Dyke PA' });
    const key = Object.entries(sur.params).find(([k, v]) => k.startsWith('family') && v === 'VANDYKE')![0];
    expect(sur.sql).toContain(`family_norm = @${key}`);
    expect(sur.sql).not.toContain(`EDIT_DISTANCE(family_norm, @${key}`);
  });

  it('nurse practitioner finds every nurse practitioner code', () => {
    const codes = sqlFor({ specialty: 'nurse practitioner', state: 'PA' }).params.specialty_codes as string[];
    expect(codes).toEqual(expect.arrayContaining(['363L00000X', '363LA2100X', '363LF0000X']));
    expect(sqlFor({ specialty: 'psychiatry', state: 'PA' }).params.specialty_codes).toContain('2084P0800X');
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
    const all = ranks({ family: 'Doe', given: 'Jane', state: 'PA' });
    const noState = all.filter(([c]) => c.startsWith('state IS NULL')).map(([, n]) => n);
    expect(noState).toHaveLength(1);
    expect(Math.min(...noState)).toBeGreaterThan(Math.max(...all.filter(([c]) => !c.startsWith('state IS NULL')).map(([, n]) => n)));
  });

  it('two words are tried as a misspelled organization only when organizations were asked for', () => {
    expect(flat({ q: 'Exmaplecare PA' })).toContain('SUBSTR(family_norm');
    expect(flat({ q: 'Exmaple Clinic PA', type: 'organization' })).toContain('SUBSTR(family_norm');
    for (const box of ['Jane Doe PA', 'Janet Mapleton PA', 'Mapleton, Janet PA']) {
      expect(flat({ q: box }), box).not.toContain('SUBSTR');
      expect(flat({ q: box }), box).toContain("kind = 'organization' AND STARTS_WITH(family_norm, @letters0)");
    }
  });

  it('people with no state need the family name as typed, never a near miss', () => {
    for (const over of [{ family: 'Doe', given: 'Jane', state: 'PA' }, { q: 'Jane Doe PA' }]) {
      const group = /state IS NULL AND kind = 'individual' AND (.+?)\)\) AND /.exec(flat(over))![1];
      expect(group).toContain('family_norm = @family0 AND STARTS_WITH(given_norm, @given0)');
      expect(group).not.toContain('EDIT_DISTANCE');
      for (const [c] of ranks(over)) if (c.startsWith('state IS NULL')) expect(c).not.toContain('EDIT_DISTANCE');
    }
  });

  it('near me puts near-miss spellings after every matching name, each group by distance', () => {
    const nearMiss = rankOf({ q: 'Jane Doe PA' }, 'EDIT_DISTANCE(family_norm, @family0');
    const sql = flat({ q: 'Jane Doe', near: { zip: '15213', miles: 5 } });
    const order = `match_rank >= ${nearMiss}, near_rank, match_rank, family_norm, given_norm, npi`;
    expect(sql).toContain(`PARTITION BY kind ORDER BY ${order}`);
    expect(sql).toContain(`ORDER BY kind, ${order}`);
  });

  it('near me lists the ZIPs inside the radius, nearest first, with their states', () => {
    const { sql, params } = sqlFor({ near: { zip: '15213', miles: 3 } });
    const zips = params.near_zips as string[];
    expect(zips[0]).toBe('15213');
    expect(zips).toContain('15219');
    expect(zips).not.toContain('19103');
    expect(params.states).toEqual(['PA']);
    expect(sql).toContain('zip5 IN UNNEST(@near_zips)');
    expect(sql.replace(/\s+/g, ' ')).toMatch(/PARTITION BY kind ORDER BY match_rank >= \d+, near_rank, match_rank/);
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
  taxonomy_codes: ['207R00000X'], credentials: [] as string[], active: true as boolean | null,
  npis_on_record: [String(over.npi ?? IND)], ...over,
});
const liveOk = (hits: ReturnType<typeof live>[] = [], more = false) => ({
  checked: true, npis: hits.map((h) => h.npi), practitioners: hits, more,
});
const liveDown = { checked: false, npis: [], practitioners: [], more: false };
const excl = (source: 'leie' | 'sam', first: string | null = null, last: string | null = null): ExclusionHit => ({
  source, date: '2020-01-01', excl_type: null, sam_first: first, sam_last: last, sam_agency: null, sam_name: null,
});

function deps(over: Partial<SearchDeps> = {}) {
  return {
    getSuppressed: vi.fn(async () => new Set<string>()),
    getOrgSuppressed: vi.fn(async () => new Set<string>()),
    searchCms: vi.fn(async () => liveOk()),
    queryIndex: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
    lookupExclusions: vi.fn(async () => lists()),
    ...over,
  };
}
const exclusionsFor = (byNpi: Record<string, ExclusionHit[]>) =>
  vi.fn(async (npi: string) => lists(byNpi[npi]));
const npis = (r: { hits: { npi: string }[] }) => r.hits.map((h) => h.npi);
const BOTH_CHECKED = { leie: { status: 'checked', as_of: '2026-12-14' }, sam: { status: 'checked', as_of: '2026-12-01' } };
const PLACE_NOTE = 'About 15% of people in the CMS file have no address there';

describe('searchProviders: sources', () => {
  it('CMS live and the index run together for a family name and a state, live hits first', async () => {
    const d = deps({
      searchCms: vi.fn(async () => liveOk([live({ npi: P1 })])),
      queryIndex: vi.fn(async () => [row({ npi: P2 }), orgRow()]),
    });
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), d);
    expect(d.searchCms).toHaveBeenCalledWith({ family: 'Doe', given: 'Jane', state: 'PA' }, expect.any(AbortSignal));
    expect(d.queryIndex).toHaveBeenCalledTimes(1);
    expect(npis(r)).toEqual([P1, P2, ORG]);
    expect(r.hits.map((h) => h.source)).toEqual(['cms_live', 'index', 'index']);
    expect(r.sources).toEqual({ cms_live: 'checked', index: 'checked', exclusions: BOTH_CHECKED });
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
        new_patients: true, active: true, credentials: ['MD'], approx_miles: null, matched_other_name: false,
        badges: [], source: 'cms_live', profile_url: `/provider/${IND}`, excluded_by: [],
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

  it('gives up the CMS request itself at three seconds, not before', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const p = searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ searchCms: vi.fn((_q, s) => { signal = s; return new Promise<never>(() => undefined); }) }),
    );
    await vi.advanceTimersByTimeAsync(2900);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await p;
    expect(signal?.aborted).toBe(true);
  });

  it('an index query that never answers ends at 8 seconds as not_checked, and the live hits still come back', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ searchCms: vi.fn(async () => liveOk([live()])), queryIndex: vi.fn(() => new Promise<never>(() => undefined)) }),
    ).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(7900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const r = await p;
    expect(r.sources).toMatchObject({ cms_live: 'checked', index: 'not_checked' });
    expect(npis(r)).toEqual([IND]);
    expect(r.notes.join(' ')).toMatch(/search index could not be read/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('exclusion lists that never load end at 8 seconds as not_checked, never as no label', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = searchProviders(
      q({ family: 'Doe', state: 'PA' }),
      deps({ queryIndex: vi.fn(async () => [row(), row({ npi: P2 })]), lookupExclusions: vi.fn(() => new Promise<never>(() => undefined)) }),
    ).finally(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(7900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const r = await p;
    expect(r.hits).toHaveLength(2);
    expect(r.sources.exclusions).toEqual({ leie: { status: 'not_checked', as_of: null }, sam: { status: 'not_checked', as_of: null } });
    expect(r.notes.join(' ')).toMatch(/no exclusion was checked/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['getSuppressed', 'getOrgSuppressed'] as const)('a removal list that never answers fails the search: %s', async (list) => {
    vi.useFakeTimers();
    const d = deps({ [list]: vi.fn(() => new Promise<never>(() => undefined)) });
    const end = vi.fn();
    const p = searchProviders(q({ family: 'Doe', state: 'PA' }), d).catch(end);
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(end).toHaveBeenCalledTimes(1);
    expect(d.queryIndex).not.toHaveBeenCalled();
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

describe('searchProviders: order', () => {
  it('live hits that only start with the name do not push an exact index match off the list', async () => {
    const r = await searchProviders(
      q({ family: 'Doe', state: 'PA', limit: 2 }),
      deps({
        searchCms: vi.fn(async () => liveOk([live({ npi: P1, family: 'Doering' }), live({ npi: P2, family: 'Doebler' })])),
        queryIndex: vi.fn(async () => [row({ npi: P3, match_rank: 0 })]),
      }),
    );
    expect(npis(r)).toEqual([P3, P1]);
    expect(r.truncated.individual).toBe(true);
  });

  it('live comes before the index within a rank', async () => {
    const r = await searchProviders(
      q({ q: 'Jane Doe PA' }),
      deps({
        searchCms: vi.fn(async () => liveOk([live({ npi: P1, given: 'Janet' }), live({ npi: P2 })])),
        queryIndex: vi.fn(async () => [row({ npi: P3, match_rank: 0 }), row({ match_rank: 1 })]),
      }),
    );
    expect(npis(r)).toEqual([P2, P3, P1, IND]);
  });

  it('marks a live hit that matched on another name, ranks it after the named ones, and never shows that name', async () => {
    const hits = [
      live({ npi: P1, family: 'Roe', display_name: 'Jane Roe' }), live({ npi: P2, family: 'Doe-Smith', display_name: 'Jane Doe-Smith' }), live({ npi: P3 }),
    ];
    const run = (exact: boolean) =>
      searchProviders(q({ family: 'Maple', state: 'PA', exact }), deps({ searchCms: vi.fn(async () => liveOk(hits.map((h) => ({
        ...h, family: h.family.replace('Doe', 'Maple').replace('Roe', 'Oakes'), display_name: h.display_name.replace('Doe', 'Maple').replace('Roe', 'Oakes'),
      })))) }));
    const r = await run(false);
    expect(r.hits.map((h) => [h.npi, h.matched_other_name])).toEqual([[P3, false], [P2, false], [P1, true]]);
    expect(r.hits[2].display_name).toBe('Jane Oakes');
    expect(npis(await run(true))).toEqual([P3]);
  });

  it('a live near miss is not another name, and ranks after one; index rows never carry the mark', async () => {
    const r = await searchProviders(
      q({ family: 'Maple', state: 'PA' }),
      deps({
        searchCms: vi.fn(async () => liveOk([live({ npi: P1, family: 'Mapel' }), live({ npi: P2, family: 'Oakes' }), live({ npi: P3, family: 'Staple' })])),
        queryIndex: vi.fn(async () => [row({ match_rank: 0 })]),
      }),
    );
    // Mapel is two edits from Maple, which is over the limit for five letters.
    expect(r.hits.map((h) => [h.npi, h.matched_other_name])).toEqual([[IND, false], [P1, true], [P2, true], [P3, true]]);
    const near = await searchProviders(
      q({ family: 'Maple', state: 'PA' }),
      deps({ searchCms: vi.fn(async () => liveOk([live({ npi: P1, family: 'Marple' }), live({ npi: P2, family: 'Oakes' })])) }),
    );
    expect(near.hits.map((h) => [h.npi, h.matched_other_name])).toEqual([[P2, true], [P1, false]]);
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
    const exact = await searchProviders(q({ family: 'Doe', state: 'PA', exact: true }), deps({ searchCms: vi.fn(async () => liveOk([live()], true)) }));
    expect(exact.truncated.individual).toBe(false);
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

  /** An index that honours per_kind, the way the real query does. */
  const indexOf = (rows: Record<string, unknown>[]) =>
    vi.fn(async (_sql: string, params: Record<string, unknown>) => {
      const n = params.per_kind as number;
      return ['individual', 'organization'].flatMap((k) => rows.filter((x) => x.kind === k).slice(0, n));
    });

  it('the cut-off flag does not show that a record was removed', async () => {
    const run = (limit: number, rows: Record<string, unknown>[], removed: string[]) =>
      searchProviders(q({ family: 'Doe', zip: '15213', limit }), deps({ queryIndex: indexOf(rows), getSuppressed: vi.fn(async () => new Set(removed)) }));
    // One of two people removed: the same answer as if only one had ever matched.
    for (const limit of [1, 2]) {
      const r = await run(limit, [row({ npi: P1 }), row({ npi: P2 })], [P1]);
      expect([npis(r), r.truncated.individual], String(limit)).toEqual([[P2], false]);
    }
    // Two removed at the front: a full page still comes back, so one answer shows nothing either.
    const rows = [P1, P2, P3, IND].map((npi) => row({ npi }));
    const one = await run(1, rows, [P1, P2]);
    expect([npis(one), one.truncated.individual]).toEqual([[P3], true]);
    const two = await run(2, rows, [P1, P2]);
    expect([npis(two), two.truncated.individual]).toEqual([[P3, IND], false]);
  });

  it('reads a bounded number of extra rows and never sends the removed NPIs', async () => {
    const many = new Set(Array.from({ length: 500 }, (_, i) => `x${i}`));
    const index = indexOf([row()]);
    await searchProviders(q({ family: 'Doe', state: 'PA', limit: 10 }), deps({ queryIndex: index, getSuppressed: vi.fn(async () => many) }));
    expect(index.mock.calls[0][1].per_kind).toBe(211);
    await searchProviders(q({ family: 'Doe', state: 'PA', limit: 10 }), deps({ queryIndex: index, getSuppressed: vi.fn(async () => new Set([P1])) }));
    expect(index.mock.calls[1][1].per_kind).toBe(12);
    expect(JSON.stringify(index.mock.calls[1])).not.toContain(P1);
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

describe('searchProviders: a social security number typed into a name', () => {
  it('is in no result, live or from the index', async () => {
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), deps({
      searchCms: vi.fn(async () => liveOk([live({ npi: P1, display_name: 'JANE 900-12-3456 DOE' })])),
      queryIndex: vi.fn(async () => [row({ npi: P2, display_name: 'JANE DOE 000123456' }), orgRow({ display_name: '900-12-3456' })]),
    }));
    expect(r.hits.map((h) => h.display_name)).toEqual(['JANE DOE', 'JANE DOE', 'Name not listed']);
    expect(JSON.stringify(r)).not.toMatch(/900-12-3456|000123456/);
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

  it('excluded_by names each list that holds the NPI, and a SAM entry under another name as sam_review', async () => {
    const by = async (rows: Record<string, unknown>[], hits: Record<string, ExclusionHit[]>) =>
      (await searchProviders(q({ q: 'Jane Doe PA' }), deps({ queryIndex: vi.fn(async () => rows), lookupExclusions: exclusionsFor(hits) }))).hits.map((h) => h.excluded_by);
    expect(await by([row()], {})).toEqual([[]]);
    expect(await by([row()], { [IND]: [excl('leie')] })).toEqual([['leie']]);
    expect(await by([row()], { [IND]: [excl('sam', 'JANE', 'DOE')] })).toEqual([['sam']]);
    expect(await by([row()], { [IND]: [excl('sam', 'JOHN', 'ROE')] })).toEqual([['sam_review']]);
    expect(await by([row()], { [IND]: [excl('sam', 'JOHN', 'ROE'), excl('sam', 'JANE', 'DOE'), excl('leie')] })).toEqual([['sam', 'leie']]);
  });

  it('a SAM row badges only when its name matches', async () => {
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JANE', 'DOE')] })).toEqual([['excluded']]);
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JOHN', 'ROE')] })).toEqual([[]]);
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JOHN', 'ROE'), excl('leie')] })).toEqual([['excluded']]);
    expect(await badgesOf([orgRow()], { [ORG]: [excl('sam', null, 'Example Clinic, LLC')] })).toEqual([['excluded']]);
    expect(await badgesOf([orgRow()], { [ORG]: [excl('sam', null, 'Other Clinic')] })).toEqual([[]]);
  });

  it('a firm is matched by its SAM name, and a later SAM name under the same NPI counts', async () => {
    const firm = (sam_name: string) => ({ ...excl('sam'), sam_name });
    expect(await badgesOf([orgRow()], { [ORG]: [firm('EXAMPLE CLINIC, LLC')] })).toEqual([['excluded']]);
    expect(await badgesOf([orgRow()], { [ORG]: [firm('OTHER CLINIC')] })).toEqual([[]]);
    const later = { ...excl('sam', 'JANE', 'DOE'), date: '2024-01-01' };
    expect(await badgesOf([row()], { [IND]: [excl('sam', 'JOHN', 'ROE'), later] })).toEqual([['excluded']]);
  });

  const withLists = async (over: Parameters<typeof lists>[1], hits: ExclusionHit[] = []) =>
    searchProviders(q({ q: 'Jane Doe PA' }), deps({ queryIndex: vi.fn(async () => [row(), row({ npi: P2 })]), lookupExclusions: vi.fn(async () => lists(hits, over)) }));
  const exclusionNotes = (r: { notes: string[] }) => r.notes.filter((n) => /exclusion/i.test(n));
  const BY_NPI = 'Most entries in both lists carry no NPI, so also search both by name.';

  it('two current lists: one note, with both dates and how the match was made', async () => {
    const r = await withLists({});
    expect(r.sources.exclusions).toEqual(BOTH_CHECKED);
    expect(exclusionNotes(r)).toEqual([
      `A result gets an exclusion label when its NPI is in OIG LEIE as of 2026-12-14, or in SAM as of 2026-12-01 under a name that matches. ${BY_NPI}`,
    ]);
  });

  it('an old SAM copy: the source says so, and a result with no label is not cleared against SAM', async () => {
    const r = await withLists({ sam: OLD_SAM });
    expect(r.sources.exclusions).toEqual({ leie: { status: 'checked', as_of: '2026-12-14' }, sam: { status: 'old_copy', as_of: '2026-04-30' } });
    expect(exclusionNotes(r)).toHaveLength(1);
    expect(exclusionNotes(r)[0]).toContain('Our copy of SAM is too old to count as a check, so a result with no label has not been cleared against SAM.');
    expect(exclusionNotes(r)[0]).toContain('SAM as of 2026-04-30');
  });

  it('an old LEIE copy, two old copies and a copy with no date', async () => {
    expect(exclusionNotes(await withLists({ leie: OLD_LEIE }))[0]).toContain('has not been cleared against OIG LEIE.');
    expect(exclusionNotes(await withLists({ leie: OLD_LEIE, sam: OLD_SAM }))[0]).toContain(
      'Our copies of OIG LEIE and SAM are too old to count as a check, so a result with no label has not been cleared against OIG LEIE or SAM.');
    const undated = await withLists({ sam: { as_of: null, current: false } });
    expect(undated.sources.exclusions.sam).toEqual({ status: 'old_copy', as_of: null });
    expect(exclusionNotes(undated)[0]).toContain('SAM (no date)');
  });

  it('a hit in an old copy still gets its badge', async () => {
    const r = await withLists({ sam: OLD_SAM }, [excl('sam', 'JANE', 'DOE')]);
    expect(r.hits[0].badges).toEqual(['excluded']);
  });

  it('with nothing to look up, the lists were not used and no note is given', async () => {
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), deps());
    expect(r.sources.exclusions).toEqual({ leie: { status: 'not_used', as_of: null }, sam: { status: 'not_used', as_of: null } });
    expect(exclusionNotes(r)).toEqual([]);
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
    expect(r.sources.exclusions).toEqual({ leie: { status: 'not_checked', as_of: null }, sam: { status: 'not_checked', as_of: null } });
    expect(r.notes.join(' ')).toMatch(/exclusion lists could not be read/i);
    expect(r.hits[0].badges).toEqual([]);
  });
});

describe('searchProviders: a removed NPI that is not the first on a live record', () => {
  const removed = { getSuppressed: vi.fn(async () => new Set([P2])) };
  const two = live({ npi: P1, npis_on_record: [P1, P2] });

  it('takes the hit out', async () => {
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), deps({ ...removed, searchCms: vi.fn(async () => liveOk([two, live({ npi: P3 })])) }));
    expect(npis(r)).toEqual([P3]);
    expect(JSON.stringify(r)).not.toContain(P2);
  });

  it('takes out the index row of the same person too, also when the live hit does not match', async () => {
    for (const hit of [two, { ...two, given: 'Janet' }]) {
      const r = await searchProviders(
        q({ q: 'Jane Doe PA', exact: true }),
        deps({ ...removed, searchCms: vi.fn(async () => liveOk([hit])), queryIndex: vi.fn(async () => [row({ npi: P1 }), row({ npi: P3 })]) }),
      );
      expect(npis(r)).toEqual([P3]);
    }
  });

  it('the other numbers are never in an answer', async () => {
    const r = await searchProviders(q({ q: 'Jane Doe PA' }), deps({ searchCms: vi.fn(async () => liveOk([two])) }));
    expect(npis(r)).toEqual([P1]);
    expect(JSON.stringify(r)).not.toContain(P2);
  });
});

describe('searchProviders: the log', () => {
  it('an index failure is logged without the error, which can repeat what was typed', async () => {
    await searchProviders(q({ q: 'Jane Doe PA' }), deps({ queryIndex: vi.fn(async () => { throw new Error('Invalid value DOE for @family'); }) }));
    expect(vi.mocked(console.error).mock.calls).toEqual([['provider search index query failed']]);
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
