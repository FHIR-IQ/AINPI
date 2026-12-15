/**
 * Provider search: one text box or the CMS fields, over two sources.
 *
 *   index     `cms_npd.practitioner_search`, one row per NPI (individuals and
 *             organizations), clustered by state then family_norm. Built per
 *             release by analysis/publish_provider_digest.py.
 *   cms_live  the public CMS FHIR API, for a family name in a state. Runs in
 *             parallel with the index and is merged into it by NPI.
 *
 * Every index query filters on `state`, the first cluster key: given, or from
 * the ZIP prefixes (zip3-states.json). A search that cannot be given a state
 * is refused with a message saying what to add (`SearchRefused`).
 *
 * User text only ever reaches BigQuery as a query parameter.
 */
import taxonomyNames from '@/data/taxonomy-names.json';
import zipCentroids from '@/data/zip-centroids.json';
import zip3States from '@/data/zip3-states.json';
import { ALL_STATE_NAMES } from '@/data/states';
import { queryBigQuery } from '@/lib/bigquery';
import { searchCmsPractitioners, type CmsPractitionerHit, type CmsPractitionerSearch } from '@/lib/cms-fhir';
import { env } from '@/lib/env';
import { lookupExclusions, type ExclusionHit, type ExclusionLookup } from '@/lib/exclusions-index';
import { taxonomyText } from '@/lib/provider-view';
import { samNameMatches } from '@/lib/roster';
import { getOrgSuppressedNpis, getSuppressedNpis } from '@/lib/suppression';

export type SearchType = 'individual' | 'organization' | 'all';

export interface SearchQuery {
  /** The text box as typed. Parsed into the other fields; never echoed back. */
  q?: string;
  /** Words that may be a person, an organization or a city; all three are tried. */
  text?: string;
  npi?: string;
  type: SearchType;
  family?: string;
  given?: string;
  gender?: string;
  /** A NUCC code, or words matched against the specialty names. */
  specialty?: string;
  credential?: string;
  city?: string;
  state?: string;
  zip?: string;
  exact?: boolean;
  newPatients?: boolean;
  /** Within this many miles (1 to 50) of a ZIP code's center. */
  near?: { zip: string; miles: number };
  /** Per kind: up to this many people and this many organizations. */
  limit: number;
}

/** A search that cannot run as asked. `message` says what to change. */
export class SearchRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SearchRefused';
  }
}

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 50;
const MAX_TEXT = 200;
const MAX_MILES = 50;
const MIN_ORG_LETTERS = 3;

const CENTROIDS = zipCentroids as unknown as Record<string, [number, number]>;
const ZIP3 = zip3States as Record<string, string[]>;
const SPECIALTIES = Object.entries(taxonomyNames as Record<string, string>);

const STATES: Record<string, string> = {
  ...ALL_STATE_NAMES,
  PR: 'Puerto Rico',
  VI: 'Virgin Islands',
  GU: 'Guam',
  MP: 'Northern Mariana Islands',
  AS: 'American Samoa',
};

// ---- text helpers ------------------------------------------------------------

/** Upper case, letters only; null when nothing is left. Twin of norm_letters in analysis/provider_digest.py. */
export function normLetters(value: string | null | undefined): string | null {
  return (value ?? '').toUpperCase().replace(/[^A-Z]/g, '') || null;
}

/**
 * What a person typed, in the index's form. Accents are folded first (Peña to
 * PENA) because the CMS file writes names without them; `normLetters` alone
 * would drop the letter.
 */
function typedLetters(value: string | null | undefined): string | null {
  return normLetters((value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, ''));
}

const STATE_BY_WORDS = new Map<string, string>(
  Object.entries(STATES).map(([code, name]) => [name.toUpperCase(), code]),
);

function wordsKey(words: string[]): string {
  return words.map((w) => typedLetters(w) ?? '').join(' ');
}

/** A two-letter code or a full name, to the code. */
function stateCode(value: string): string | null {
  const words = value.trim().split(/\s+/);
  const code = typedLetters(value);
  if (words.length === 1 && code && code.length === 2 && STATES[code]) return code;
  return STATE_BY_WORDS.get(wordsKey(words)) ?? null;
}

// ---- the text box --------------------------------------------------------------

const DEGREES = new Set(
  ('MD PA PAC DO DDS DMD PHD PSYD PHARMD DPT PT DC OD DPM NP CRNP APRN ARNP DNP CNM CRNA CNS RN LPN LVN ' +
    'LCSW LMSW LMHC LMFT LPC FNP FNPC FNPBC MBBS JR SR II III IV ESQ').split(' '),
);
const ORG_SUFFIXES = new Set('INC LLC PLLC PC LTD LLP LP CORP CO PSC PLC'.split(' '));

const dropTrailingComma = (s: string): string => s.replace(/[\s,]+$/, '');
const lastWord = (s: string): string => s.split(' ').pop() ?? '';
const isDegree = (word: string): boolean => DEGREES.has(typedLetters(word) ?? '');
const withoutLastWord = (s: string): string => dropTrailingComma(s.split(' ').slice(0, -1).join(' '));

/** `givenState` is a state code the caller supplied outside the box. */
function readBox(raw: string, givenState?: string): { query: Partial<SearchQuery>; note: string | null } {
  let s = raw.replace(/,/g, ', ').replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
  if (/^\d{10}$/.test(s)) return { query: { npi: s }, note: null };
  const query: Partial<SearchQuery> = {};
  let note: string | null = null;

  const zip = /(?:^|\s)(\d{5})(?:-?\d{4})?$/.exec(s);
  if (zip) {
    query.zip = zip[1];
    s = dropTrailingComma(s.slice(0, zip.index));
  }

  // The longest match wins, so "West Virginia" is not read as "Virginia".
  const words = s.split(' ');
  for (const k of [3, 2, 1]) {
    if (words.length < k) continue;
    const tail = words.slice(-k);
    const code = stateCode(tail.join(' '));
    if (!code) continue;
    const rest = dropTrailingComma(words.slice(0, -k).join(' '));
    const maybeDegree = k === 1 && ['MD', 'PA'].includes(typedLetters(tail[0]) ?? '');
    if (!givenState) {
      query.state = code;
      s = rest;
      if (maybeDegree && !isDegree(lastWord(rest))) {
        note = `Read ${code} as ${STATES[code]}. If you meant the degree, choose a state.`;
      }
    } else if (code === givenState || maybeDegree) {
      s = rest;
    } else {
      note = `Read ${tail.join(' ')} as part of the name, because the state is set to ${STATES[givenState]}.`;
    }
    break;
  }
  // With the state known, a trailing MD or PA can only be the degree.
  if ((givenState || query.state) && s.includes(' ') && ['MD', 'PA'].includes(typedLetters(lastWord(s)) ?? '')) {
    s = withoutLastWord(s);
  }

  // "Last, First". A degree after the comma is not a first name, and "Example Clinic, Inc." is not a person.
  while (s.includes(',') && isDegree(lastWord(s))) s = withoutLastWord(s);
  const [family, given] = s.split(',').map((p) => p.trim());
  if (family && given && !ORG_SUFFIXES.has(typedLetters(given) ?? '')) {
    query.family = family;
    query.given = given;
  } else if (s) {
    query.text = s;
  }
  return { query, note };
}

/**
 * The text box as fields: an NPI, a ZIP, "Last, First", or words (`text`) with
 * the state they end in. `opts.state` is a state chosen outside the box.
 */
export function parseOneBox(q: string, opts: { state?: string } = {}): Partial<SearchQuery> {
  return readBox(q, opts.state).query;
}

// ---- resolving a query -----------------------------------------------------------

/** One way to read the words as a person. Letters are in the index's form. */
interface NameReading {
  family: string | null;
  /** First word of the given name, matched as a prefix (the index holds the first given name). */
  given: string | null;
  /** The whole given name, also accepted by an exact search ("Mary Ann" is MARYANN). */
  givenFull: string | null;
  /** false when a sound-alike match on this reading would only add noise. */
  fuzzy: boolean;
  familyTyped: string | null;
  givenTyped: string | null;
}

function reading(family: string | null, given: string | null, fuzzy = true): NameReading {
  const firstGiven = given?.split(/\s+/)[0] ?? null;
  return {
    family: typedLetters(family),
    given: typedLetters(firstGiven),
    givenFull: typedLetters(given),
    fuzzy,
    familyTyped: family,
    givenTyped: firstGiven,
  };
}

/**
 * "First Last", "Last First", "First Two Word Last" and "Two Word Last", with
 * and without a trailing degree. The first reading is the likeliest.
 */
function personReadings(text: string): NameReading[] {
  const all = text.split(/[\s,]+/).filter((w) => typedLetters(w));
  const variants = all.length > 2 && isDegree(all[all.length - 1]) ? [all.slice(0, -1), all] : [all];
  const out = new Map<string, NameReading>();
  for (const w of variants) {
    const found =
      w.length === 1
        ? [reading(w[0], null)]
        : [
            reading(w[w.length - 1], w[0]),
            reading(w[0], w[1]),
            reading(w.slice(1).join(' '), w[0]),
            reading(w.join(' '), null, false),
          ];
    for (const r of found) {
      const key = `${r.family}|${r.given}`;
      if (!out.has(key)) out.set(key, r);
    }
  }
  return [...out.values()];
}

/** Codes whose name holds every word typed, each matched from the start of a word. */
function specialtyCodes(value: string): string[] {
  const code = value.toUpperCase();
  if (/^[0-9]{3}[A-Z0-9]{6}X$/.test(code)) return [code];
  const wordsOf = (s: string) => s.toUpperCase().replace(/'/g, '').split(/[^A-Z0-9]+/).filter((w) => w && w !== 'AND');
  const typed = wordsOf(value);
  if (!typed.length) return [];
  return SPECIALTIES.filter(([, name]) => {
    const have = wordsOf(name);
    return typed.every((t) => have.some((h) => h.startsWith(t)));
  }).map(([c]) => c);
}

const EARTH_MILES = 3958.8;
function milesBetween(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.sqrt(h));
}

/** ZIP to miles, nearest first, measured between Census ZIP centers. */
function zipsWithin(zip: string, miles: number): Map<string, number> {
  const center = CENTROIDS[zip];
  if (!center) {
    throw new SearchRefused(
      'unknown_zip',
      `ZIP code ${zip} has no mapped area (some are only PO boxes or a single building). Use a nearby ZIP code.`,
    );
  }
  return new Map(
    Object.entries(CENTROIDS)
      .map(([z, at]): [string, number] => [z, milesBetween(center, at)])
      .filter(([, d]) => d <= miles)
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])),
  );
}

function zip5(value: string): string {
  const m = /^(\d{5})(?:-?\d{4})?$/.exec(value.trim());
  if (!m) throw new SearchRefused('bad_zip', 'A ZIP code is five digits, for example 15213.');
  return m[1];
}

export interface ResolvedSearch {
  /** The parsed, normalized query, safe to echo. */
  query: SearchQuery;
  notes: string[];
  states: string[];
  people: NameReading[];
  /** `text` as letters, for organization names and cities. */
  letters: string | null;
  specialty_codes: string[] | null;
  near: Map<string, number> | null;
  want: { individual: boolean; organization: boolean };
  /** Also return people the CMS file gives no state, matched on both names. */
  include_no_state: boolean;
}

const clean = (v: string | undefined): string | undefined => {
  const s = v?.replace(/\s+/g, ' ').trim();
  if (s && s.length > MAX_TEXT) throw new SearchRefused('too_long', `Keep each field under ${MAX_TEXT} characters.`);
  return s || undefined;
};

/** Parse, normalize and check a query. Throws `SearchRefused`; touches no source. */
export function resolveSearch(input: SearchQuery): ResolvedSearch {
  const notes: string[] = [];

  const stateTyped = clean(input.state);
  const givenState = stateTyped ? stateCode(stateTyped) : undefined;
  if (givenState === null) {
    throw new SearchRefused('bad_state', 'The state must be a US state or territory, as a name or a two-letter code.');
  }
  const boxText = clean(input.q);
  const box = boxText ? readBox(boxText, givenState) : null;
  if (box?.note) notes.push(box.note);

  const pick = (k: 'text' | 'npi' | 'family' | 'given' | 'specialty' | 'credential' | 'city' | 'zip') =>
    clean(input[k]) ?? box?.query[k];
  if (pick('npi')) throw new SearchRefused('npi', 'An NPI opens the provider profile. It is not a search.');
  const text = pick('text');
  const family = pick('family');
  const given = pick('given');
  if ((text || box?.query.family) && (input.family?.trim() || input.given?.trim())) {
    throw new SearchRefused(
      'two_names',
      'The search box and the name fields both hold a name. Use one of them. A city goes in the city field.',
    );
  }
  const specialty = pick('specialty');
  const credential = pick('credential');
  const city = pick('city');
  const zipTyped = pick('zip');
  const zip = zipTyped ? zip5(zipTyped) : undefined;
  const state = givenState ?? box?.query.state;
  const newPatients = input.newPatients || undefined;

  const genderTyped = clean(input.gender)?.toLowerCase();
  const gender = genderTyped ? { f: 'female', m: 'male', female: 'female', male: 'male' }[genderTyped] : undefined;
  if (genderTyped && !gender) throw new SearchRefused('bad_gender', 'Gender is female or male, as the CMS file lists it.');

  let near: SearchQuery['near'];
  if (input.near) {
    const miles = input.near.miles;
    if (!(miles >= 1 && miles <= MAX_MILES)) {
      throw new SearchRefused('bad_miles', `The distance is 1 to ${MAX_MILES} miles.`);
    }
    near = { zip: zip5(input.near.zip), miles };
  }

  const aboutPeople = !!(family || given || gender || credential || newPatients);
  if (aboutPeople && input.type === 'organization') {
    throw new SearchRefused(
      'people_only',
      'First name, last name, gender, credentials and new patients apply to people. Search organizations by name, specialty and place.',
    );
  }
  const type: SearchType = aboutPeople ? 'individual' : input.type;

  for (const name of [text, family, given, city, credential]) {
    if (name && !typedLetters(name)) {
      throw new SearchRefused('bad_name', 'Names, cities and credentials need letters from A to Z. An NPI has 10 digits and a ZIP code has 5.');
    }
  }

  const named = !!(text || family || given);
  const filtered = !!(city || specialty || credential || gender || newPatients);
  if (!state && !zip && !near) {
    if (!named && !filtered) {
      throw new SearchRefused('empty', 'Enter a name, an NPI or a place.');
    }
    throw new SearchRefused(
      'needs_place',
      'Add a state or a ZIP code. A search without one would cover the whole country, and it is not offered.',
    );
  }
  if (!named && !filtered && !zip && !near) {
    throw new SearchRefused('needs_more', 'That is a whole state. Add a name, a city, a ZIP code or a specialty.');
  }

  const codes = specialty ? specialtyCodes(specialty) : null;
  if (codes && !codes.length) {
    throw new SearchRefused('unknown_specialty', 'No specialty in the CMS file has that name. Try fewer words, or a taxonomy code.');
  }

  const nearZips = near ? zipsWithin(near.zip, near.miles) : null;
  const prefixes = new Set((zip ? [zip] : [...(nearZips?.keys() ?? [])]).map((z) => z.slice(0, 3)));
  const states = state ? [state] : [...new Set([...prefixes].flatMap((p) => ZIP3[p] ?? []))].sort();
  if (!states.length) {
    throw new SearchRefused(
      'unknown_zip',
      'The CMS file lists too few providers near that ZIP code to tell its state. Choose a state as well.',
    );
  }

  const people = type === 'organization' ? [] : text ? personReadings(text) : family || given ? [reading(family ?? null, given ?? null)] : [];
  const query: SearchQuery = {
    type,
    ...(text && { text }),
    ...(family && { family }),
    ...(given && { given }),
    ...(gender && { gender }),
    ...(specialty && { specialty }),
    ...(credential && { credential }),
    ...(city && { city }),
    ...(state && { state }),
    ...(zip && { zip }),
    ...(near && { near }),
    ...(input.exact && { exact: true }),
    ...(newPatients && { newPatients }),
    limit: Math.min(MAX_LIMIT, Math.max(1, Math.trunc(input.limit) || DEFAULT_LIMIT)),
  };
  return {
    query,
    notes,
    states,
    people,
    letters: text ? typedLetters(text) : null,
    specialty_codes: codes,
    near: nearZips,
    want: { individual: type !== 'organization', organization: type !== 'individual' },
    include_no_state: !!state && !city && !zip && !near && people.some((p) => p.family && p.given),
  };
}

// ---- index query -------------------------------------------------------------------

/** 5 GB. The whole table is about 1.1 GB, so this only stops a query that went wrong. */
export const SEARCH_MAX_BYTES = 5_000_000_000;

const anyOf = (conds: string[]): string => `(${conds.join(' OR ')})`;

/** Every fragment below is a constant; what the caller typed goes into `params`. */
function buildIndexSql(r: ResolvedSearch, project: string, dataset: string): { sql: string; params: Record<string, unknown> } {
  const params: Record<string, unknown> = { states: r.states, per_kind: r.query.limit + 1 };
  const exact = !!r.query.exact;

  const sameName: string[] = [];
  const soundsAlike: string[] = [];
  const bothNames: string[] = [];
  r.people.forEach((p, i) => {
    const given: string[] = [];
    if (p.given) {
      params[`given${i}`] = p.given;
      if (exact) params[`given${i}_full`] = p.givenFull;
      given.push(exact ? `given_norm IN (@given${i}, @given${i}_full)` : `STARTS_WITH(given_norm, @given${i})`);
    }
    if (p.family) params[`family${i}`] = p.family;
    const same = `(${[...(p.family ? [`family_norm = @family${i}`] : []), ...given].join(' AND ')})`;
    sameName.push(same);
    if (p.family && p.given) bothNames.push(same);
    if (p.family && p.fuzzy && !exact) {
      const alike = `(${[`family_soundex = SOUNDEX(@family${i})`, ...given].join(' AND ')})`;
      soundsAlike.push(alike);
      if (p.given) bothNames.push(alike);
    }
  });

  // [condition, rank]. The first true one is the row's rank; no true one drops the row.
  const matches: [string, number][] = [];
  if (sameName.length) matches.push([`kind = 'individual' AND ${anyOf(sameName)}`, 0]);
  if (r.letters) {
    params.letters = r.letters;
    if (r.want.organization && r.letters.length >= MIN_ORG_LETTERS) {
      matches.push([`kind = 'organization' AND family_norm = @letters`, 0]);
      if (!exact) {
        matches.push([`kind = 'organization' AND STARTS_WITH(family_norm, @letters)`, 1]);
        matches.push([`kind = 'organization' AND STRPOS(family_norm, @letters) > 0`, 2]);
      }
    }
    if (soundsAlike.length) matches.push([`kind = 'individual' AND ${anyOf(soundsAlike)}`, 3]);
    matches.push([`REGEXP_REPLACE(UPPER(city), r'[^A-Z]', '') = @letters`, 4]);
  } else if (soundsAlike.length) {
    matches.push([`kind = 'individual' AND ${anyOf(soundsAlike)}`, 3]);
  }

  const where: string[] = [
    r.include_no_state
      ? `(state IN UNNEST(@states) OR (state IS NULL AND kind = 'individual' AND ${anyOf(bothNames)}))`
      : 'state IN UNNEST(@states)',
  ];
  if (!r.want.organization) where.push(`kind = 'individual'`);
  if (!r.want.individual) where.push(`kind = 'organization'`);
  if (matches.length) where.push(anyOf(matches.map(([c]) => `(${c})`)));
  if (r.query.zip) {
    params.zip = r.query.zip;
    where.push('zip5 = @zip');
  }
  if (r.near) {
    params.near_zips = [...r.near.keys()];
    where.push('zip5 IN UNNEST(@near_zips)');
  }
  if (r.query.city) {
    params.city = typedLetters(r.query.city);
    where.push(`REGEXP_REPLACE(UPPER(city), r'[^A-Z]', '') = @city`);
  }
  if (r.query.gender) {
    params.gender = r.query.gender;
    where.push('gender = @gender');
  }
  if (r.query.credential) {
    params.credential = r.query.credential.toUpperCase().replace(/[^A-Z0-9]/g, '');
    where.push(`EXISTS (SELECT 1 FROM UNNEST(credentials) c WHERE REGEXP_REPLACE(UPPER(c), r'[^A-Z0-9]', '') = @credential)`);
  }
  if (r.specialty_codes) {
    params.specialty_codes = r.specialty_codes;
    where.push('EXISTS (SELECT 1 FROM UNNEST(taxonomy_codes) t WHERE t IN UNNEST(@specialty_codes))');
  }
  if (r.query.newPatients) where.push('new_patients');

  const ranks = matches.map(([c, n]) => `WHEN ${c} THEN ${n}`);
  if (r.include_no_state) ranks.unshift(`WHEN state IS NULL THEN IF(${anyOf(sameName)}, 5, 6)`);
  const rank = ranks.length ? `CASE ${ranks.join('\n           ')} END` : '0';

  // near_zips is sorted by distance, so its offset is the distance order.
  const order = `${r.near ? 'near_rank, ' : ''}match_rank, family_norm, given_norm, npi`;
  const sql = `
    SELECT npi, kind, active, family_norm, given_norm, display_name, credentials, taxonomy_codes,
           state, city, zip5, new_patients, in_current_release
    FROM (
      SELECT npi, kind, active, family_norm, given_norm, display_name, credentials, taxonomy_codes,
             state, city, zip5, new_patients, in_current_release,${r.near ? ' near_rank,' : ''}
             ${rank} AS match_rank
      FROM \`${project}.${dataset}.practitioner_search\`
      ${r.near ? 'JOIN UNNEST(@near_zips) AS near_zip WITH OFFSET AS near_rank ON near_zip = zip5' : ''}
      WHERE ${where.join('\n        AND ')}
    )
    WHERE match_rank IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (PARTITION BY kind ORDER BY ${order}) <= @per_kind
    ORDER BY kind, ${order}`;
  return { sql, params };
}

export function searchIndexSql(
  q: SearchQuery,
  project: string,
  dataset: string,
): { sql: string; params: Record<string, unknown> } {
  return buildIndexSql(resolveSearch(q), project, dataset);
}

// ---- searching -----------------------------------------------------------------------

export type SearchBadge = 'excluded' | 'not_in_current_cms_file';

export interface SearchHit {
  npi: string;
  kind: 'individual' | 'organization';
  display_name: string;
  /** The specialty searched for when there was one, else the first listed. */
  specialty: string | null;
  city: string | null;
  state: string | null;
  /** null when the source does not say. */
  new_patients: boolean | null;
  badges: SearchBadge[];
  source: 'cms_live' | 'index';
  profile_url: string;
  active: boolean | null;
  credentials: string[];
  /** Near-me searches only: miles between ZIP code centers. */
  approx_miles: number | null;
}

export interface SearchOutcome {
  /** The parsed query the hits answer. */
  query: SearchQuery;
  /** People first, then organizations; each kind is cut at the limit. */
  hits: SearchHit[];
  truncated: { individual: boolean; organization: boolean };
  sources: {
    cms_live: 'checked' | 'not_checked' | 'not_used';
    index: 'checked' | 'not_checked' | 'not_used';
    /** 'checked' means every returned hit was looked up. */
    exclusions: 'checked' | 'not_checked';
  };
  notes: string[];
}

export interface SearchDeps {
  getSuppressed: () => Promise<Set<string>>;
  getOrgSuppressed: () => Promise<Set<string>>;
  searchCms: (q: { family: string; given?: string; state?: string }) => Promise<CmsPractitionerSearch>;
  queryIndex: (sql: string, params: Record<string, unknown>) => Promise<Record<string, unknown>[]>;
  lookupExclusions: (npi: string) => Promise<ExclusionLookup>;
}

const PROJECT_ID = env('GCP_PROJECT_ID', 'thematic-fort-453901-t7');
const DATASET_ID = env('BQ_DATASET_ID', 'cms_npd');

const defaultDeps: SearchDeps = {
  getSuppressed: getSuppressedNpis,
  getOrgSuppressed: getOrgSuppressedNpis,
  searchCms: (q) => searchCmsPractitioners(q),
  queryIndex: (sql, params) => queryBigQuery(sql, params, { maximumBytesBilled: SEARCH_MAX_BYTES }),
  lookupExclusions,
};

/** The whole live call, its retry included. Past this the answer is "not checked". */
const CMS_LIVE_MS = 3000;

interface IndexRow {
  npi: string;
  kind: 'individual' | 'organization';
  active: boolean | null;
  family_norm: string | null;
  given_norm: string | null;
  display_name: string | null;
  credentials: string[] | null;
  taxonomy_codes: string[] | null;
  state: string | null;
  city: string | null;
  zip5: string | null;
  new_patients: boolean | null;
  in_current_release: boolean | null;
}

/** null when CMS did not answer within the limit, or could not be read. */
async function liveSearch(call: () => Promise<CmsPractitionerSearch>): Promise<CmsPractitionerSearch | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), CMS_LIVE_MS);
  });
  try {
    const found = await Promise.race([Promise.resolve().then(call).catch(() => null), late]);
    return found?.checked ? found : null;
  } finally {
    clearTimeout(timer);
  }
}

/** The live search matches name prefixes in any field of the record, so its hits are ranked here. */
function sameLiveName(hit: CmsPractitionerHit, people: NameReading[], exact: boolean): boolean {
  const family = normLetters(hit.family);
  const given = normLetters(hit.given) ?? '';
  return people.some((p) => {
    if (p.family !== family) return false;
    if (!p.given) return true;
    return exact ? given === p.given || given === p.givenFull : given.startsWith(p.given);
  });
}

/**
 * The family name as written, taken off the end of the display name. The index
 * keeps only its letters (OBRIEN), and the SAM rule compares words (O BRIEN).
 */
function familyAsWritten(row: IndexRow): string | null {
  const words = (row.display_name ?? '').split(/\s+/);
  for (let i = words.length - 1; i >= 0; i--) {
    const tail = words.slice(i).join(' ');
    if (normLetters(tail) === row.family_norm) return tail;
  }
  return row.family_norm;
}

/** A hit with what is needed to check it but is not returned. */
interface Found {
  hit: SearchHit;
  first: string | null;
  last: string | null;
}

function toFound(r: ResolvedSearch, row: IndexRow | null, live: CmsPractitionerHit | null): Found {
  const npi = (live ?? row)!.npi;
  const kind = live ? 'individual' : row!.kind;
  // City, state and ZIP come from one source, never one of each.
  const place = live?.state ? live : (row ?? live)!;
  const codes = live?.taxonomy_codes.length ? live.taxonomy_codes : (row?.taxonomy_codes ?? []);
  const code = codes.find((c) => r.specialty_codes?.includes(c)) ?? codes[0];
  const miles = place.zip5 ? r.near?.get(place.zip5) : undefined;
  return {
    first: live ? live.given : (row!.given_norm ?? null),
    last: live ? live.family : familyAsWritten(row!),
    hit: {
      npi,
      kind,
      display_name: live?.display_name || row?.display_name || 'Name not listed',
      specialty: code ? taxonomyText(code) : null,
      city: place.city?.toUpperCase() ?? null,
      state: place.state ?? null,
      new_patients: row?.new_patients ?? null,
      badges: !live && row?.in_current_release === false ? ['not_in_current_cms_file'] : [],
      source: live ? 'cms_live' : 'index',
      profile_url: `/provider/${npi}`,
      active: live?.active ?? row?.active ?? null,
      credentials: live?.credentials.length ? live.credentials : (row?.credentials ?? []),
      approx_miles: miles === undefined ? null : Math.round(miles * 10) / 10,
    },
  };
}

/** A LEIE row counts; a SAM row counts only when it names the same party, as on the profile. */
function isExcluded(f: Found, hits: ExclusionHit[]): boolean {
  const named = {
    checked: true as const,
    found: true as const,
    enumeration_type: f.hit.kind === 'individual' ? 'NPI-1' : 'NPI-2',
    status: null,
    name: f.hit.display_name,
    last_name: f.last,
    first_name: f.first,
    primary_taxonomy: null,
    last_updated: null,
  };
  return hits.some(
    (h) =>
      h.source === 'leie' ||
      samNameMatches({ active_date: h.date, name: null, first_name: h.sam_first, last_name: h.sam_last, agency: h.sam_agency }, named) === true,
  );
}

const NOTE = {
  place:
    'About 1 in 6 people in the CMS file has no address there, so a search by place cannot find them. If you know the NPI, search by that.',
  near: 'Distances are in a straight line between ZIP code centers, so they are approximate.',
  index: 'The search index could not be read, so this list may be missing providers.',
  live: 'The live CMS directory could not be read in time. These results come from the search index.',
  exclusions: 'The federal exclusion lists could not be read, so no exclusion was checked for these results.',
  noState: (state: string) =>
    `Results with no city or state have no state in the CMS file. They match the name and may not be in ${STATES[state]}.`,
};

/**
 * Runs a search. Throws `SearchRefused` when it cannot run as asked, and
 * throws when the removal list cannot be read. A source that fails is
 * reported in `sources` and `notes`, never as "nothing found".
 */
export async function searchProviders(q: SearchQuery, deps: Partial<SearchDeps> = {}): Promise<SearchOutcome> {
  const d: SearchDeps = { ...defaultDeps, ...deps };
  const r = resolveSearch(q);
  const { limit, exact = false, state } = r.query;
  const [suppressed, orgSuppressed] = await Promise.all([d.getSuppressed(), d.getOrgSuppressed()]);

  const who = r.people[0];
  const narrowed = !!(r.query.gender || r.specialty_codes || r.query.credential || r.query.city || r.query.zip || r.near || r.query.newPatients);
  const useLive = !!(who?.familyTyped && state && !narrowed);
  const [live, index] = await Promise.all([
    useLive
      ? liveSearch(() =>
          d.searchCms({ family: who.familyTyped!, ...(who.givenTyped && { given: who.givenTyped }), state }),
        )
      : null,
    (async () => {
      try {
        const { sql, params } = buildIndexSql(r, PROJECT_ID, DATASET_ID);
        return (await d.queryIndex(sql, params)) as unknown as IndexRow[];
      } catch (e) {
        console.error('provider search index error:', e instanceof Error ? e.message : String(e));
        return null;
      }
    })(),
  ]);

  const rows = index ?? [];
  const byNpi = new Map(rows.map((row) => [row.npi, row]));
  const rank = (h: CmsPractitionerHit) => (sameLiveName(h, r.people, true) ? 0 : sameLiveName(h, r.people, false) ? 1 : 2);
  const liveHits = (live?.practitioners ?? []).filter((h) => !exact || rank(h) === 0).sort((a, b) => rank(a) - rank(b));
  const liveNpis = new Set(liveHits.map((h) => h.npi));
  const indexOnly = rows.filter((row) => !liveNpis.has(row.npi));
  const people = [
    ...liveHits.map((h) => toFound(r, byNpi.get(h.npi) ?? null, h)),
    ...indexOnly.filter((row) => row.kind === 'individual').map((row) => toFound(r, row, null)),
  ];
  const orgs = indexOnly.filter((row) => row.kind === 'organization').map((row) => toFound(r, row, null));

  // Counted before removed records are dropped, so a removal cannot be read from it.
  const truncated = {
    individual: people.length > limit || !!live?.more,
    organization: orgs.length > limit,
  };
  const shown = [
    ...people.filter((f) => !suppressed.has(f.hit.npi)).slice(0, limit),
    ...orgs.filter((f) => !orgSuppressed.has(f.hit.npi)).slice(0, limit),
  ];

  const checks = await Promise.all(
    shown.map((f) => d.lookupExclusions(f.hit.npi).catch((): ExclusionLookup => ({ checked: false }))),
  );
  checks.forEach((c, i) => {
    if (c.checked && isExcluded(shown[i], c.hits)) shown[i].hit.badges.unshift('excluded');
  });
  const exclusionsChecked = checks.every((c) => c.checked);

  const notes = [...r.notes];
  if (index === null) notes.push(NOTE.index);
  if (useLive && !live && index !== null) notes.push(NOTE.live);
  if (!exclusionsChecked) notes.push(NOTE.exclusions);
  if (r.near) notes.push(NOTE.near);
  if (r.want.individual && !r.include_no_state) notes.push(NOTE.place);
  if (state && shown.some((f) => f.hit.kind === 'individual' && !f.hit.state)) notes.push(NOTE.noState(state));

  return {
    query: r.query,
    hits: shown.map((f) => f.hit),
    truncated,
    sources: {
      cms_live: !useLive ? 'not_used' : live ? 'checked' : 'not_checked',
      index: index ? 'checked' : 'not_checked',
      exclusions: exclusionsChecked ? 'checked' : 'not_checked',
    },
    notes,
  };
}
