/**
 * The /npd search form as a query string, and back. Pure, and safe in the
 * browser: nothing here may import `provider-search` or `suppression` at run
 * time, because both reach server code.
 *
 * The page's URL and the API request are the same string, built only from the
 * fields below. `org`, `name` and `limit` are read by the API but are not
 * fields here, so a link that carries them cannot change what is asked.
 */
import { ALL_STATE_NAMES } from '@/data/states';
import type { SearchType } from '@/lib/provider-search';

export interface SearchForm {
  q: string;
  type: SearchType;
  npi: string;
  family: string;
  given: string;
  gender: '' | 'female' | 'male';
  specialty: string;
  credential: string;
  city: string;
  state: string;
  zip: string;
  /** Miles from `zip`; empty for that ZIP code only. */
  miles: string;
  exact: boolean;
  newPatients: boolean;
}

export const EMPTY_FORM: SearchForm = {
  q: '',
  type: 'all',
  npi: '',
  family: '',
  given: '',
  gender: '',
  specialty: '',
  credential: '',
  city: '',
  state: '',
  zip: '',
  miles: '',
  exact: false,
  newPatients: false,
};

export const DISTANCES = ['5', '10', '25', '50'];
/** The API's own distance when a link names a ZIP code to measure from and no distance. */
const DEFAULT_DISTANCE = '10';

/** Code and name, by name: the states, DC and the territories the API accepts. */
export const SEARCH_STATES: [string, string][] = Object.entries({
  ...ALL_STATE_NAMES,
  PR: 'Puerto Rico',
  VI: 'Virgin Islands',
  GU: 'Guam',
  MP: 'Northern Mariana Islands',
  AS: 'American Samoa',
}).sort((a, b) => a[1].localeCompare(b[1]));
const STATE_CODES = new Set(SEARCH_STATES.map(([code]) => code));

const TEXT_FIELDS = ['family', 'given', 'gender', 'specialty', 'credential', 'city', 'state'] as const;

export function formToQuery(form: SearchForm): string {
  const out = new URLSearchParams();
  const put = (name: string, value: string) => {
    if (value.trim()) out.set(name, value.trim());
  };
  put('q', form.q);
  if (form.type !== 'all') out.set('type', form.type);
  for (const f of TEXT_FIELDS) put(f, form[f]);
  put(form.miles ? 'near_zip' : 'zip', form.zip);
  put('miles', form.miles);
  if (form.exact) out.set('exact', '1');
  if (form.newPatients) out.set('new_patients', '1');
  return out.toString();
}

// Maps, not objects: these are looked up by text from a link, and an object also answers to `constructor`.
const TYPES = new Map<string, SearchType>([
  ['individual', 'individual'],
  ['practitioner', 'individual'],
  ['organization', 'organization'],
]);
const GENDERS = new Map<string, SearchForm['gender']>([
  ['f', 'female'],
  ['female', 'female'],
  ['m', 'male'],
  ['male', 'male'],
]);

/** The form a link describes. Anything the form cannot show is dropped, so the form never hides a filter. */
export function queryToForm(params: { get(name: string): string | null }): SearchForm {
  const get = (name: string) => (params.get(name) ?? '').trim();
  const flag = (name: string) => ['1', 'true', 'yes'].includes(get(name).toLowerCase());
  const state = get('state').toUpperCase();
  const nearZip = get('near_zip');
  const zip = nearZip || get('zip');
  const miles = get('miles');
  return {
    q: get('q'),
    type: TYPES.get(get('type')) ?? 'all',
    npi: get('npi'),
    family: get('family'),
    given: get('given'),
    gender: GENDERS.get(get('gender').toLowerCase()) ?? '',
    specialty: get('specialty'),
    credential: get('credential'),
    city: get('city'),
    state: STATE_CODES.has(state) ? state : '',
    zip,
    miles: DISTANCES.includes(miles) ? miles : nearZip ? DEFAULT_DISTANCE : '',
    exact: flag('exact'),
    newPatients: flag('new_patients'),
  };
}

/** How many fields behind "All fields" are set, so a closed panel never hides a filter. */
export function advancedInUse(form: SearchForm): number {
  return (Object.keys(EMPTY_FORM) as (keyof SearchForm)[]).filter(
    (k) => k !== 'q' && k !== 'state' && form[k] !== EMPTY_FORM[k],
  ).length;
}

/** NPI check digit. A browser copy of `isValidNpi` in suppression.ts, tested against it. */
export function validNpi(s: string): boolean {
  if (!/^\d{10}$/.test(s)) return false;
  const sum = [...`80840${s}`].reverse().reduce((total, ch, i) => {
    const d = Number(ch) * (i % 2 ? 2 : 1);
    return total + (d > 9 ? d - 9 : d);
  }, 0);
  return sum % 10 === 0;
}

/** A constant path plus ten digits, or null. Same rule as `npiPath`, without its specialty tables. */
export function providerPath(npi: string): string | null {
  return /^\d{10}$/.test(npi) ? `/provider/${npi}` : null;
}

export type SearchPlan =
  | { kind: 'empty' }
  /** An NPI: open the profile, no search. */
  | { kind: 'profile'; path: string }
  /** Cannot run as filled in; no request is made. `inBox`: what is wrong is in the text box, not another field. */
  | { kind: 'invalid'; inBox: boolean; message: string }
  | { kind: 'search'; query: string };

/** What a form asks for. Used on submit and on a restored link alike. */
export function planSearch(form: SearchForm): SearchPlan {
  const box = form.q.trim();
  const field = form.npi.replace(/\s+/g, '');
  const npi = field || (/^\d{10}$/.test(box) ? box : '');
  if (npi) {
    const path = validNpi(npi) ? providerPath(npi) : null;
    return path
      ? { kind: 'profile', path }
      : { kind: 'invalid', inBox: !field, message: 'That is not a valid NPI. Check the digits.' };
  }
  if (form.miles && !form.zip.trim()) {
    return {
      kind: 'invalid',
      inBox: false,
      message: 'A distance is measured from a ZIP code. Fill in the ZIP code field.',
    };
  }
  // The kind of provider and "exact" narrow a search; alone they are not one.
  const query = formToQuery(form);
  return formToQuery({ ...form, type: 'all', exact: false }) ? { kind: 'search', query } : { kind: 'empty' };
}
