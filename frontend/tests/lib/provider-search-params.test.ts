import { describe, expect, it } from 'vitest';
import taxonomyNames from '@/data/taxonomy-names.json';
import zip3States from '@/data/zip3-states.json';
import { SearchRefused, resolveSearch } from '@/lib/provider-search';
import { isValidNpi } from '@/lib/suppression';
import {
  DISTANCES,
  EMPTY_FORM,
  SEARCH_STATES,
  advancedInUse,
  formToQuery,
  planSearch,
  providerPath,
  queryToForm,
  validNpi,
  type SearchForm,
} from '@/lib/provider-search-params';

// Synthetic, check-digit-valid NPIs and invented names only.
const NPI = '1234567893';

const form = (f: Partial<SearchForm>): SearchForm => ({ ...EMPTY_FORM, ...f });
const back = (query: string) => queryToForm(new URLSearchParams(query));

const FULL = form({
  q: 'Example Clinic',
  type: 'individual',
  family: 'Doe',
  given: 'Jane',
  gender: 'female',
  specialty: 'Counselor, Mental Health',
  credential: 'MD',
  city: 'Pittsburgh',
  state: 'PA',
  zip: '15213',
  miles: '25',
  exact: true,
  newPatients: true,
});

describe('form to query and back', () => {
  it('writes only what is filled in, under the names the API reads', () => {
    expect(formToQuery(EMPTY_FORM)).toBe('');
    expect(formToQuery(form({ q: '  Jane Doe ', state: 'PA' }))).toBe('q=Jane+Doe&state=PA');
    expect(Object.fromEntries(new URLSearchParams(formToQuery(FULL)))).toEqual({
      q: 'Example Clinic',
      type: 'individual',
      family: 'Doe',
      given: 'Jane',
      gender: 'female',
      specialty: 'Counselor, Mental Health',
      credential: 'MD',
      city: 'Pittsburgh',
      state: 'PA',
      near_zip: '15213',
      miles: '25',
      exact: '1',
      new_patients: '1',
    });
  });

  it('a ZIP with no distance is that ZIP only', () => {
    expect(formToQuery(form({ zip: '15213' }))).toBe('zip=15213');
  });

  it('restores every field', () => {
    expect(back(formToQuery(FULL))).toEqual(FULL);
    expect(back('zip=15213')).toEqual(form({ zip: '15213' }));
  });

  it('never writes the NPI, which is not a search', () => {
    expect(formToQuery(form({ npi: NPI, state: 'PA' }))).toBe('state=PA');
  });

  it('ignores unknown parameters and values the form cannot show', () => {
    expect(
      back('q=Jane+Doe&org=Example&name=Roe&limit=50&type=location&gender=x&state=ZZ&exact=maybe&utm_source=a'),
    ).toEqual(form({ q: 'Jane Doe' }));
  });

  it.each(['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'])(
    'a link with gender or type "%s" gives the defaults',
    (word) => {
      const read = back(`q=Jane+Doe&gender=${word}&type=${word}&state=${word}&miles=${word}`);
      expect(read).toEqual(form({ q: 'Jane Doe' }));
      expect(formToQuery(read)).toBe('q=Jane+Doe');
    },
  );

  it('reads the spellings the API reads', () => {
    expect(back('state=pa&gender=F&type=practitioner&exact=true&new_patients=yes')).toEqual(
      form({ state: 'PA', gender: 'female', type: 'individual', exact: true, newPatients: true }),
    );
  });

  it('reads a state by its full name, as the API does', () => {
    for (const [code, name] of SEARCH_STATES) {
      for (const typed of [name, name.toLowerCase(), `  ${name.toUpperCase()} `]) {
        expect(back(new URLSearchParams({ state: typed }).toString()).state, typed).toBe(code);
        expect(resolveSearch({ type: 'all', state: typed, city: 'Example', limit: 25 }).query.state, typed).toBe(code);
      }
    }
    expect(back('state=D.C.').state).toBe('DC');
    expect(back('state=North').state).toBe('');
    expect(formToQuery(back('q=Jane+Doe&state=New+York'))).toBe('q=Jane+Doe&state=NY');
  });

  it('a distance outside the list, or none, is the 10 miles the form then shows', () => {
    expect(back('near_zip=15213')).toMatchObject({ zip: '15213', miles: '10' });
    expect(back('near_zip=15213&miles=17')).toMatchObject({ zip: '15213', miles: '10' });
    for (const miles of DISTANCES) expect(back(`near_zip=15213&miles=${miles}`).miles).toBe(miles);
  });
});

describe('planSearch', () => {
  it('a valid NPI in the box or the NPI field opens the profile', () => {
    const plan = { kind: 'profile', path: `/provider/${NPI}` };
    expect(planSearch(form({ q: ` ${NPI} ` }))).toEqual(plan);
    expect(planSearch(form({ npi: NPI }))).toEqual(plan);
    expect(planSearch(form({ npi: '123 456 7893', family: 'Doe', state: 'PA' }))).toEqual(plan);
  });

  it.each([[{ q: '1234567890' }], [{ npi: '1234567890' }], [{ npi: '12345' }], [{ npi: 'abc' }]])(
    '%j is not a valid NPI',
    (f) => {
      expect(planSearch(form(f))).toEqual({
        kind: 'invalid',
        inBox: 'q' in f,
        message: 'That is not a valid NPI. Check the digits.',
      });
    },
  );

  it('a ZIP code or a name in the box is a search', () => {
    expect(planSearch(form({ q: '15213' }))).toEqual({ kind: 'search', query: 'q=15213' });
    expect(planSearch(form({ q: 'Jane Doe', state: 'PA' }))).toEqual({ kind: 'search', query: 'q=Jane+Doe&state=PA' });
  });

  it('nothing filled in is empty, whatever the kind of provider', () => {
    expect(planSearch(EMPTY_FORM)).toEqual({ kind: 'empty' });
    expect(planSearch(form({ q: '   ' }))).toEqual({ kind: 'empty' });
    expect(planSearch(form({ type: 'organization' }))).toEqual({ kind: 'empty' });
  });

  it('a distance needs a ZIP code, said in the words of the form', () => {
    expect(planSearch(form({ specialty: 'Counselor', state: 'PA', miles: '10' }))).toEqual({
      kind: 'invalid',
      inBox: false,
      message: 'A distance is measured from a ZIP code. Fill in the ZIP code field.',
    });
  });
});

describe('advancedInUse', () => {
  it('counts what is set inside All fields, and not the box or the state', () => {
    expect(advancedInUse(form({ q: 'Jane Doe', state: 'PA' }))).toBe(0);
    expect(advancedInUse(form({ city: 'Erie', exact: true, type: 'individual' }))).toBe(3);
    expect(advancedInUse(form({ zip: '15213', miles: '10' }))).toBe(2);
  });
});

describe('agreement with the server', () => {
  it('validNpi answers as isValidNpi does', () => {
    const values = ['', 'abc', '123456789', '12345678930', NPI, '2000000002', ' 1234567893'];
    for (let i = 0; i < 5000; i++) values.push(String(1000000000 + i * 399989));
    const valid = values.filter((v) => validNpi(v));
    expect(valid).toEqual(values.filter((v) => isValidNpi(v)));
    expect(valid.length).toBeGreaterThan(100);
  });

  it('lists every state the API accepts and the index covers', () => {
    const codes = SEARCH_STATES.map(([code]) => code);
    expect(codes).toHaveLength(62);
    // The postal codes CMS's own form lists for bases abroad and the Pacific states.
    for (const c of ['AA', 'AE', 'AP', 'FM', 'MH', 'PW']) expect(codes).toContain(c);
    for (const state of codes) {
      expect(resolveSearch({ type: 'all', state, city: 'Example', limit: 25 }).query.state).toBe(state);
    }
    for (const code of new Set(Object.values(zip3States).flat())) expect(codes).toContain(code);
    const names = SEARCH_STATES.map(([, name]) => name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it('every specialty offered is one the API knows', () => {
    for (const specialty of new Set(Object.values(taxonomyNames))) {
      expect(() => resolveSearch({ type: 'all', state: 'PA', specialty, limit: 25 }), specialty).not.toThrow(SearchRefused);
    }
  });
});

describe('providerPath', () => {
  it('is null unless the value is ten digits', () => {
    expect(providerPath(NPI)).toBe(`/provider/${NPI}`);
    expect(providerPath('../admin')).toBeNull();
  });
});
