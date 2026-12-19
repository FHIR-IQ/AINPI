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
import { SEARCH_STATE_NAMES, STATE_FIELD_ONLY } from '@/data/states';
import { queryBigQuery } from '@/lib/bigquery';
import { searchCmsPractitioners, type CmsPractitionerHit, type CmsPractitionerSearch } from '@/lib/cms-fhir';
import { withDeadline } from '@/lib/deadline';
import { env } from '@/lib/env';
import { lookupExclusions, type ExclusionHit, type ExclusionLookup } from '@/lib/exclusions-index';
import { taxonomyText } from '@/lib/provider-view';
import { samNameMatches } from '@/lib/roster';
import { normLetters, stateCode, typedLetters } from '@/lib/search-text';
import { withoutSsn } from '@/lib/ssn';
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
const DEFAULT_NEAR_MILES = 10;

const PROVIDER_TYPES: Record<string, SearchType> = {
  all: 'all',
  individual: 'individual',
  practitioner: 'individual',
  organization: 'organization',
};

function flag(sp: URLSearchParams, name: string): boolean {
  const v = (sp.get(name) ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(v)) return true;
  if (['', '0', 'false', 'no'].includes(v)) return false;
  throw new SearchRefused('bad_flag', `${name} is true or false.`);
}

/** The provider search parameters. Throws `SearchRefused` on a value that has no meaning. */
export function searchQueryFromParams(sp: URLSearchParams): SearchQuery {
  const get = (name: string) => sp.get(name)?.trim() || undefined;
  const type = PROVIDER_TYPES[get('type') ?? 'all'];
  if (!type) {
    throw new SearchRefused('bad_type', 'The type is individual, organization, all, location or endpoint.');
  }
  if (get('q') && get('name')) {
    throw new SearchRefused('two_names', 'q and name are the same search box. Send one of them.');
  }
  const nearZip = get('near_zip');
  if (get('miles') && !nearZip) {
    throw new SearchRefused('bad_miles', 'A distance needs near_zip, the ZIP code to measure from.');
  }
  return {
    type,
    q: get('q') ?? get('name'),
    family: get('family'),
    given: get('given'),
    gender: get('gender'),
    specialty: get('specialty'),
    credential: get('credential'),
    city: get('city'),
    state: get('state'),
    zip: get('zip'),
    exact: flag(sp, 'exact'),
    newPatients: flag(sp, 'new_patients'),
    near: nearZip ? { zip: nearZip, miles: Number(get('miles') ?? DEFAULT_NEAR_MILES) } : undefined,
    limit: Number(get('limit') ?? DEFAULT_LIMIT),
  };
}

const MAX_TEXT = 200;
const MAX_MILES = 50;
const MIN_ORG_LETTERS = 3;
const MIN_ORG_NEAR_LETTERS = 5;

const CENTROIDS = zipCentroids as unknown as Record<string, [number, number]>;
const ZIP3 = zip3States as Record<string, string[]>;
const SPECIALTIES = Object.entries(taxonomyNames as Record<string, string>);

const STATES = SEARCH_STATE_NAMES;

/** "Example Clinic FM" is a family medicine clinic, not one in Micronesia. */
function boxStateCode(value: string): string | null {
  const code = stateCode(value);
  return code && STATE_FIELD_ONLY[code] ? null : code;
}

// ---- the text box --------------------------------------------------------------

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));
const GENERATION = set('JR SR II III IV');
/** Credentials as letters only ("CCC-SLP" is CCCSLP). MA and BA are left out: both are surnames. */
const DEGREES = set(
  'MD PA PAC DO DDS DMD PHD PSYD PHARMD RPH DPT MSPT PT OT OTR OTRL OTD COTA DC OD DPM ND DSC SCD EDD EDS JD ESQ ' +
    'MBBS MBBCH BDS DVM MS MSC MSN BSN BS MPH MHA MBA MSW BSW ' +
    'NP NPC CRNP CNP CFNP FNP FNPC FNPBC ACNP AGNP PNP WHNP PMHNP PMHNPBC APRN APN APNP ARNP DNP DNAP CNM CRNA CRNFA CNS CNA ' +
    'RN LPN LVN RRT RD RDN LDN ATC LMT LAC BCBA BCBAD RBT AUD CCC CCCA CCCSLP SLP ' +
    'LCSW LICSW LISW LMSW LSW LMHC LMFT LPC LPCC LCPC LCMHC LADC CADC ' +
    'FACP FACS FAAP FACC FACOG FACEP FAAFP FACOS FACR FAAD FAAN FAANS FAAOS FASN FCCP FRCS',
);
const ORG_SUFFIXES = set('INC LLC PLLC PC LTD LLP LP CORP CO PSC PLC');
const TITLES = set('DR MR MRS MS PROF');
/** State codes that are also credentials. */
const STATE_DEGREES = set('MD PA MS DC ND');
/** State words more often a first name than a place after a surname and a comma. */
const STATE_FIRST_NAMES = set('VIRGINIA GEORGIA MONTANA');
const STATE_FIRST_NAME_CODES = set('AL MO VI');
/** A state whose name is also its best known city. Washington is not here: the city is in DC. */
const STATE_CITIES = set('NEWYORK');

const dropTrailingComma = (s: string): string => s.replace(/[\s,]+$/, '');
const lastWord = (s: string): string => s.split(' ').pop() ?? '';
const letters = (s: string): string => typedLetters(s) ?? '';
const isSuffix = (word: string): boolean => GENERATION.has(letters(word)) || DEGREES.has(letters(word));
const withoutLastWord = (s: string): string => dropTrailingComma(s.split(' ').slice(0, -1).join(' '));
/** "MD", "MSN APRN" or "MD/PhD", and nothing else. */
const onlySuffixes = (part: string): boolean =>
  isSuffix(part) || part.split(/[\s/&]+/).filter((w) => letters(w)).every(isSuffix);

/** Trailing credentials off a name that has other words. DO stays: it is also a surname. */
function withoutSuffixes(name: string): string {
  let s = name;
  while (s.includes(' ') && isSuffix(lastWord(s)) && letters(lastWord(s)) !== 'DO') s = withoutLastWord(s);
  return s;
}

/** "Dr. Jane" is Jane; a title standing alone is a name. */
function withoutTitle(words: string[]): string[] {
  return words.length > 1 && TITLES.has(letters(words[0])) ? words.slice(1) : words;
}

/** Two or three words with no digit and no possessive: the shape of a person's full name. */
function personShaped(s: string): boolean {
  const n = s.split(' ').length;
  return n >= 2 && n <= 3 && !/\d|['\u2019]s?(?=[\s,]|$)/i.test(s);
}

/** Another way to read the box, searched along with the first. */
interface OtherReading {
  text: string;
  /** Try it as a person: with near misses, only as written, or not at all. */
  person: 'near' | 'written' | null;
  org: boolean;
  city: boolean;
}

interface BoxReading {
  query: Partial<SearchQuery>;
  note: string | null;
  /** Added to a refusal for want of a place. */
  hint: string | null;
  others: OtherReading[];
}

interface BoxOptions {
  /** A state chosen outside the box. */
  state?: string;
  type?: SearchType;
}

function readBox(raw: string, opts: BoxOptions = {}): BoxReading {
  const chosen = opts.state;
  const orgOnly = opts.type === 'organization';
  const out: BoxReading = { query: {}, note: null, hint: null, others: [] };
  const { query } = out;
  let s = raw.replace(/,/g, ', ').replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
  if (/^\d{10}$/.test(s)) {
    query.npi = s;
    return out;
  }

  const zip = /(?:^|\s)(\d{5})(?:-?\d{4})?$/.exec(s);
  if (zip) {
    query.zip = zip[1];
    s = dropTrailingComma(s.slice(0, zip.index));
  }

  // The longest match wins, so "West Virginia" is not read as "Virginia".
  const words = s.split(' ');
  for (const k of [3, 2, 1]) {
    if (words.length < k) continue;
    const tail = words.slice(-k).join(' ');
    const code = boxStateCode(tail);
    if (!code) continue;
    const rest = dropTrailingComma(words.slice(0, -k).join(' '));
    const fullName = k === 1 && letters(tail).length > 2;

    if (!rest) {
      // The whole box is a state. With a state chosen elsewhere it can only be a name or a city.
      if (chosen) break;
      query.state = code;
      if (!STATE_CITIES.has(letters(tail))) s = '';
      break;
    }

    // "Doe, Virginia": one word after the only comma may be a first name.
    const afterComma = !orgOnly && k === 1 && words[words.length - 2].endsWith(',') && !rest.includes(',');
    if (afterComma) {
      const firstName = fullName
        ? !!chosen || STATE_FIRST_NAMES.has(letters(tail))
        : STATE_FIRST_NAME_CODES.has(letters(tail)) && !/^[A-Z.]+$/.test(tail);
      if (firstName) {
        if (chosen === code) out.others.push({ text: rest, person: null, org: true, city: true });
        if (!chosen) out.hint = `Read ${tail} as a first name. If you meant the state, choose it in the state field.`;
        break;
      }
    }

    const degree = !orgOnly && STATE_DEGREES.has(letters(tail));
    if (!chosen) {
      query.state = code;
      if (afterComma && (fullName || STATE_FIRST_NAME_CODES.has(letters(tail)))) {
        out.note = `Read ${tail} as ${fullName ? 'the state' : STATES[code]}. If you meant a first name, choose a state.`;
      } else if (!orgOnly && letters(tail).length > 2 && personShaped(s)) {
        out.note = `Read ${tail} as the state. If you meant a name, choose a state.`;
      } else if (degree && personShaped(rest) && !isSuffix(lastWord(rest))) {
        out.note = `Read ${code} as ${STATES[code]}. If you meant the degree, choose a state.`;
      }
      s = rest;
    } else if (code === chosen && fullName && !orgOnly && personShaped(s) && !s.includes(',')) {
      // "Jane Washington" with Washington chosen: a surname first, the state said twice second.
      out.others.push({ text: rest, person: 'near', org: true, city: true });
    } else if (code === chosen || degree) {
      s = rest;
    } else {
      out.note = `Read ${tail} as part of the name, because the state is set to ${STATES[chosen]}.`;
    }
    break;
  }
  if (orgOnly) {
    if (s) query.text = s;
    return out;
  }
  // With the state known, a trailing MD or PA can only be the degree.
  if ((chosen || query.state) && s.includes(' ') && ['MD', 'PA'].includes(letters(lastWord(s)))) {
    s = withoutLastWord(s);
  }

  const [first, ...parts] = s.split(',').map((p) => p.trim()).filter(Boolean);
  let given: string | null = null;
  for (const part of parts) {
    if (!onlySuffixes(part)) {
      given = part;
      break;
    }
    // "Jane Doe, MD, ...": the name is complete. "Doe, Jr., John" is still waiting for the first name.
    if (first.includes(' ') && !GENERATION.has(letters(part))) break;
  }
  if (!given) {
    if (first) query.text = first;
  } else if (ORG_SUFFIXES.has(letters(given))) {
    query.text = s;
  } else {
    query.family = withoutSuffixes(first);
    query.given = withoutSuffixes(given);
    out.others.push({ text: s, person: null, org: true, city: false });
    // "Jane Doe, XYZQ": the last part may be a credential this list does not know.
    if (query.family.includes(' ') && !given.includes(' ') && letters(given).length <= 6) {
      out.others.push({ text: query.family, person: 'written', org: false, city: false });
    }
  }
  return out;
}

/**
 * The text box as fields: an NPI, a ZIP, "Last, First", or words (`text`) with
 * the state they end in. `opts.state` is a state chosen outside the box.
 */
export function parseOneBox(q: string, opts: BoxOptions = {}): Partial<SearchQuery> {
  return readBox(q, opts).query;
}

// ---- resolving a query -----------------------------------------------------------

/** One way to read the words as a person. Letters are in the index's form. */
interface NameReading {
  family: string | null;
  /** First word of the given name, matched as a prefix (the index holds the first given name). */
  given: string | null;
  /** The whole given name, also accepted by an exact search ("Mary Ann" is MARYANN). */
  givenFull: string | null;
  /** Also match family names a letter or two away. */
  fuzzy: boolean;
  familyTyped: string | null;
  givenTyped: string | null;
}

function reading(family: string | null, given: string | null, fuzzy = true): NameReading {
  const wordsOf = (v: string | null) => withoutTitle((v ?? '').split(/\s+/).filter((w) => typedLetters(w)));
  const familyWords = wordsOf(family);
  const givenWords = wordsOf(given);
  return {
    family: typedLetters(familyWords.join(' ')),
    given: typedLetters(givenWords[0]),
    givenFull: typedLetters(givenWords.join(' ')),
    fuzzy,
    familyTyped: familyWords.join(' ') || null,
    givenTyped: givenWords[0] ?? null,
  };
}

/**
 * "First Last", "Last First", "First Two Word Last" and "Two Word Last",
 * without trailing credentials. DO is also tried as a surname. The first
 * reading is the likeliest, and the order is kept in the ranking.
 */
function personReadings(text: string, fuzzy = true): NameReading[] {
  const all = withoutTitle(text.split(/[\s,]+/).filter((w) => typedLetters(w)));
  let n = all.length;
  while (n > 2 && isSuffix(all[n - 1])) n--;
  const variants = [all.slice(0, n)];
  if (n < all.length && letters(all[n]) === 'DO') variants.push(all.slice(0, n + 1));
  return variants.flatMap((w) =>
    w.length === 1
      ? [reading(w[0], null, fuzzy)]
      : [
          reading(w[w.length - 1], w[0], fuzzy),
          reading(w[0], w[1], fuzzy),
          reading(w.slice(1).join(' '), w[0], fuzzy),
          reading(w.join(' '), null, false),
        ],
  );
}

function distinct<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of items) if (!seen.has(key(item))) seen.set(key(item), item);
  return [...seen.values()];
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
  /** The words as letters, matched against organization names and cities. */
  texts: { letters: string; org: boolean; city: boolean; one_word: boolean }[];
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
  const box = boxText ? readBox(boxText, { state: givenState, type: input.type }) : null;
  if (box?.note) notes.push(box.note);

  const pick = (k: 'text' | 'npi' | 'family' | 'given' | 'specialty' | 'credential' | 'city' | 'zip') =>
    clean(input[k]) ?? box?.query[k];
  if (pick('npi')) throw new SearchRefused('npi', 'An NPI opens the provider profile. It is not a search.');
  const text = pick('text');
  const family = pick('family');
  const given = pick('given');
  const nameFields = !!(clean(input.family) || clean(input.given));
  if ((text || box?.query.family) && nameFields) {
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

  // "Example Clinic, Downtown" in the box may still be an organization; the name fields are not.
  const aboutPeople = !!(nameFields || gender || credential || newPatients);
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
      `Add a state or a ZIP code. A search without one would cover the whole country, and it is not offered.${box?.hint ? ` ${box.hint}` : ''}`,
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
  const zipStates = [...new Set([...prefixes].flatMap((p) => ZIP3[p] ?? []))].sort();
  // The ZIP table has no row for these places, so it cannot say that a ZIP code is elsewhere.
  if (state && !STATE_FIELD_ONLY[state] && zipStates.length && !zipStates.includes(state)) {
    const where = zip ? `ZIP code ${zip} is` : `The ZIP codes within ${near!.miles} miles of ${near!.zip} are`;
    throw new SearchRefused(
      'zip_state',
      `${where} in ${zipStates.map((c) => STATES[c]).join(' or ')} in the CMS file, not ${STATES[state]}. Change one of them.`,
    );
  }
  const states = state ? [state] : zipStates;
  if (!states.length) {
    throw new SearchRefused(
      'unknown_zip',
      'The CMS file lists too few providers near that ZIP code to tell its state. Choose a state as well.',
    );
  }

  const others = box?.others ?? [];
  const people =
    type === 'organization'
      ? []
      : distinct(
          [
            ...(text ? personReadings(text) : family || given ? [reading(family ?? null, given ?? null)] : []),
            ...others.flatMap((o) => (o.person ? personReadings(o.text, o.person === 'near') : [])),
          ],
          (p) => `${p.family}|${p.given}`,
        );
  const texts = distinct(
    [...(text ? [{ text, org: true, city: true }] : []), ...others.filter((o) => o.org || o.city)].map((t) => ({
      letters: letters(t.text),
      org: t.org,
      city: t.city,
      one_word: !t.text.includes(' '),
    })),
    (t) => t.letters,
  );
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
    texts,
    specialty_codes: codes,
    near: nearZips,
    want: { individual: type !== 'organization', organization: type !== 'individual' },
    include_no_state: !!state && !city && !zip && !near && people.some((p) => p.family && p.given),
  };
}

// ---- index query -------------------------------------------------------------------

/** 5 GB. The whole table is about 1.1 GB, so this only stops a query that went wrong. */
export const SEARCH_MAX_BYTES = 5_000_000_000;

/**
 * Order within people and within organizations, lowest first. `name` adds two
 * steps per reading, so a likelier reading of the words comes first, and the
 * first name in full comes before one that only starts with it.
 */
const RANK = {
  name: 0,
  orgPrefix: 100,
  orgContains: 110,
  city: 200,
  /** Live only: the displayed family name matches but the rest does not, or it holds the one searched for. */
  partOfName: 300,
  /** Live only: CMS matched a name the record does not display. */
  otherName: 400,
  nearMiss: 500,
  noState: 600,
} as const;

/** Letters that may differ in a near miss: one in a short family name, two in a longer one. */
const nearMissLimit = (family: string): number => (family.length <= 5 ? 1 : 2);
/** Stricter, because only the start of an organization's name is compared. */
const orgNearMissLimit = (name: string): number => (name.length < 8 ? 1 : 2);

const anyOf = (conds: string[]): string => `(${conds.join(' OR ')})`;

/**
 * Every fragment below is a constant; what the caller typed goes into `params`.
 * `extraRows` is how many more rows per kind to read, for records dropped later.
 */
function buildIndexSql(
  r: ResolvedSearch,
  project: string,
  dataset: string,
  extraRows = 0,
): { sql: string; params: Record<string, unknown> } {
  const params: Record<string, unknown> = { states: r.states, per_kind: r.query.limit + 1 + extraRows };
  const exact = !!r.query.exact;

  // [condition, rank]. The first true one is the row's rank; no true one drops the row.
  const matches: [string, number][] = [];
  const nearMisses: string[] = [];
  const bothNames: string[] = [];
  r.people.forEach((p, i) => {
    if (p.family) params[`family${i}`] = p.family;
    if (p.given) params[`given${i}`] = p.given;
    const family = p.family ? [`family_norm = @family${i}`] : [];
    const startsWith = p.given && !exact ? [`STARTS_WITH(given_norm, @given${i})`] : [];
    const given = p.given ? [`given_norm = @given${i}`] : [];
    if (p.given && exact && p.givenFull !== p.given) {
      params[`given${i}_full`] = p.givenFull;
      given[0] = `given_norm IN (@given${i}, @given${i}_full)`;
    }
    const inFull = `(${[...family, ...given].join(' AND ')})`;
    const asTyped = startsWith.length ? `(${[...family, ...startsWith].join(' AND ')})` : inFull;
    matches.push([`kind = 'individual' AND ${inFull}`, RANK.name + 2 * i]);
    if (asTyped !== inFull) matches.push([`kind = 'individual' AND ${asTyped}`, RANK.name + 2 * i + 1]);
    if (p.family && p.given) bothNames.push(asTyped);
    if (p.family && p.fuzzy && !exact) {
      params[`near${i}`] = nearMissLimit(p.family);
      // EDIT_DISTANCE returns max_distance when it gives up, so that must be above any limit compared with it.
      nearMisses.push(`(${[`EDIT_DISTANCE(family_norm, @family${i}, max_distance => 3) <= @near${i}`, ...startsWith].join(' AND ')})`);
    }
  });
  r.texts.forEach((t, i) => {
    const org = t.org && r.want.organization && t.letters.length >= MIN_ORG_LETTERS;
    if (!org && !t.city) return;
    params[`letters${i}`] = t.letters;
    if (org) {
      matches.push([`kind = 'organization' AND family_norm = @letters${i}`, RANK.name]);
      if (!exact) {
        matches.push([`kind = 'organization' AND STARTS_WITH(family_norm, @letters${i})`, RANK.orgPrefix]);
        matches.push([`kind = 'organization' AND STRPOS(family_norm, @letters${i}) > 0`, RANK.orgContains]);
        // Two words may be a person, whose letters run together resemble unrelated organizations.
        if ((r.query.type === 'organization' || t.one_word) && t.letters.length >= MIN_ORG_NEAR_LETTERS) {
          // Compared with the start of the name, because people type the first words of a long one.
          params[`letters${i}_near`] = orgNearMissLimit(t.letters);
          matches.push([
            `kind = 'organization' AND EDIT_DISTANCE(SUBSTR(family_norm, 1, LENGTH(@letters${i})), @letters${i}, max_distance => 3) <= @letters${i}_near`,
            RANK.nearMiss,
          ]);
        }
      }
    }
    if (t.city) matches.push([`REGEXP_REPLACE(UPPER(city), r'[^A-Z]', '') = @letters${i}`, RANK.city]);
  });
  if (nearMisses.length) matches.push([`kind = 'individual' AND ${anyOf(nearMisses)}`, RANK.nearMiss]);
  matches.sort((a, b) => a[1] - b[1]);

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
  if (r.include_no_state) ranks.unshift(`WHEN state IS NULL THEN ${RANK.noState}`);
  const rank = ranks.length ? `CASE ${ranks.join('\n           ')} END` : '0';

  // near_zips is sorted by distance, so its offset is the distance order. Near-miss
  // spellings follow every row that matches, however close they are.
  const order = `${r.near ? `match_rank >= ${RANK.nearMiss}, near_rank, ` : ''}match_rank, family_norm, given_norm, npi`;
  const sql = `
    SELECT npi, kind, active, family_norm, given_norm, display_name, credentials, taxonomy_codes,
           state, city, zip5, new_patients, in_current_release, match_rank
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
  /**
   * CMS returned this person for a name the record does not display, which may
   * be one they no longer use. The other name is never returned.
   */
  matched_other_name: boolean;
  /**
   * The exclusion lists holding this NPI: `leie`, `sam` (the SAM name also
   * matches), `sam_review` (a SAM entry under another name, or one that could
   * not be compared). Empty when none holds it or the lists were not read.
   */
  excluded_by: ExcludedBy[];
}

export type ExcludedBy = 'leie' | 'sam' | 'sam_review';

export interface ExclusionListState {
  /**
   * 'checked': every returned hit was looked up in a recent copy. 'old_copy':
   * looked up in a copy too old to count, so a hit is labelled but no label
   * says nothing. 'not_used': there was no hit to look up.
   */
  status: 'checked' | 'old_copy' | 'not_checked' | 'not_used';
  /** The date of our copy; null when it was not read or has no date. */
  as_of: string | null;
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
    /** Each list apart: they have different dates, and one can be too old to count. */
    exclusions: Record<ExclusionHit['source'], ExclusionListState>;
  };
  notes: string[];
}

export interface SearchDeps {
  getSuppressed: () => Promise<Set<string>>;
  getOrgSuppressed: () => Promise<Set<string>>;
  searchCms: (
    q: { family: string; given?: string; state?: string },
    signal: AbortSignal,
  ) => Promise<CmsPractitionerSearch>;
  queryIndex: (sql: string, params: Record<string, unknown>) => Promise<Record<string, unknown>[]>;
  lookupExclusions: (npi: string) => Promise<ExclusionLookup>;
}

const PROJECT_ID = env('GCP_PROJECT_ID', 'thematic-fort-453901-t7');
const DATASET_ID = env('BQ_DATASET_ID', 'cms_npd');

const defaultDeps: SearchDeps = {
  getSuppressed: getSuppressedNpis,
  getOrgSuppressed: getOrgSuppressedNpis,
  searchCms: (q, signal) => searchCmsPractitioners(q, fetch, signal),
  queryIndex: (sql, params) => queryBigQuery(sql, params, { maximumBytesBilled: SEARCH_MAX_BYTES }),
  lookupExclusions,
};

/** The whole live call, its retry included. Past this the answer is "not checked". */
const CMS_LIVE_MS = 3000;
/** The index query and the exclusion lists, each. Past it they are reported as not read. */
const SOURCE_MS = 8000;
const REMOVALS_MS = 5000;

/**
 * Extra index rows read per kind so that dropping removed records still leaves
 * a full page. The removed NPIs themselves are never sent.
 */
const MAX_EXTRA_ROWS = 200;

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
  match_rank: number | null;
}

/** null when CMS did not answer within the limit, or could not be read. The request is ended, not left running. */
async function liveSearch(
  call: (signal: AbortSignal) => Promise<CmsPractitionerSearch>,
): Promise<CmsPractitionerSearch | null> {
  const ctl = new AbortController();
  try {
    const found = await withDeadline(() => call(ctl.signal), CMS_LIVE_MS);
    return found.checked ? found : null;
  } catch {
    ctl.abort();
    return null;
  }
}

/** Single-letter insertions, deletions and changes between two names. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length];
}

/** Where a live hit stands, from the name it displays. null drops it from an exact search. */
function liveRank(hit: CmsPractitionerHit, people: NameReading[], exact: boolean): number | null {
  const family = normLetters(hit.family) ?? '';
  const given = normLetters(hit.given) ?? '';
  for (const [i, p] of people.entries()) {
    if (p.family !== family) continue;
    if (!p.given || given === p.given || (exact && given === p.givenFull)) return RANK.name + 2 * i;
    if (!exact && given.startsWith(p.given)) return RANK.name + 2 * i + 1;
  }
  if (exact) return null;
  const searched = people[0].family ?? '';
  if (family.includes(searched)) return RANK.partOfName;
  return editDistance(family, searched) <= nearMissLimit(searched) ? RANK.nearMiss : RANK.otherName;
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
  rank: number;
  first: string | null;
  last: string | null;
}

function toFound(r: ResolvedSearch, rank: number, row: IndexRow | null, live: CmsPractitionerHit | null): Found {
  const npi = (live ?? row)!.npi;
  const kind = live ? 'individual' : row!.kind;
  // City, state and ZIP come from one source, never one of each.
  const place = live?.state ? live : (row ?? live)!;
  const codes = live?.taxonomy_codes.length ? live.taxonomy_codes : (row?.taxonomy_codes ?? []);
  const code = codes.find((c) => r.specialty_codes?.includes(c)) ?? codes[0];
  const miles = place.zip5 ? r.near?.get(place.zip5) : undefined;
  return {
    rank,
    first: live ? live.given : (row!.given_norm ?? null),
    last: live ? live.family : familyAsWritten(row!),
    hit: {
      npi,
      kind,
      display_name: withoutSsn(live?.display_name || row?.display_name || '') || 'Name not listed',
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
      matched_other_name: !!live && rank === RANK.otherName,
      excluded_by: [],
    },
  };
}

/** A LEIE row counts; a SAM row counts only when it names the same party, as on the profile. */
/** Which lists hold this NPI. Only `leie` and `sam` earn the `excluded` badge. */
function excludedBy(f: Found, hits: ExclusionHit[]): ExcludedBy[] {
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
  const out = new Set<ExcludedBy>();
  for (const h of hits) {
    if (h.source === 'leie') out.add('leie');
    else {
      const match = samNameMatches({ active_date: h.date, name: h.sam_name, first_name: h.sam_first, last_name: h.sam_last, agency: h.sam_agency }, named);
      out.add(match === true ? 'sam' : 'sam_review');
    }
  }
  // A matching SAM entry makes a second, unmatched one beside it moot.
  if (out.has('sam')) out.delete('sam_review');
  return [...out];
}

/** One lookup that failed leaves both lists not checked: some hit was not looked up. */
function listStates(checks: ExclusionLookup[]): SearchOutcome['sources']['exclusions'] {
  const of = (list: ExclusionHit['source']): ExclusionListState => {
    if (checks.length === 0) return { status: 'not_used', as_of: null };
    const copies = checks.map((c) => (c.checked ? c.sources[list] : null));
    if (copies.includes(null)) return { status: 'not_checked', as_of: null };
    const copy = copies.find((c) => !c!.current) ?? copies[0]!;
    return { status: copy.current ? 'checked' : 'old_copy', as_of: copy.as_of };
  };
  return { leie: of('leie'), sam: of('sam') };
}

const NOTE = {
  place:
    'About 15% of people in the CMS file have no address there, so a search by place cannot find them. If you know the NPI, search by that.',
  near: 'Distances are in a straight line between ZIP code centers, so they are approximate.',
  index: 'The search index could not be read, so this list may be missing providers.',
  live: 'The live CMS directory could not be read in time. These results come from the search index.',
  exclusions: 'The federal exclusion lists could not be read, so no exclusion was checked for these results.',
  // One note for the whole list. It names each copy's date, because a label can come from an old one too.
  lists: (ex: SearchOutcome['sources']['exclusions']) => {
    const named = (list: 'leie' | 'sam') => (list === 'leie' ? 'OIG LEIE' : 'SAM');
    const dated = (list: 'leie' | 'sam') => `${named(list)}${ex[list].as_of ? ` as of ${ex[list].as_of}` : ' (no date)'}`;
    const old = (['leie', 'sam'] as const).filter((list) => ex[list].status === 'old_copy').map(named);
    return [
      `A result gets an exclusion label when its NPI is in ${dated('leie')}, or in ${dated('sam')} under a name that matches.`,
      ...(old.length
        ? [`Our ${old.length > 1 ? 'copies' : 'copy'} of ${old.join(' and ')} ${old.length > 1 ? 'are' : 'is'} too old to count as a check, so a result with no label has not been cleared against ${old.join(' or ')}.`]
        : []),
      'Most entries in both lists carry no NPI, so also search both by name.',
    ].join(' ');
  },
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
  const [suppressed, orgSuppressed] = await withDeadline(() => Promise.all([d.getSuppressed(), d.getOrgSuppressed()]), REMOVALS_MS);

  const who = r.people[0];
  const narrowed = !!(r.query.gender || r.specialty_codes || r.query.credential || r.query.city || r.query.zip || r.near || r.query.newPatients);
  const useLive = !!(who?.familyTyped && state && !narrowed);
  // Organization removals are a subset of these, so one number covers both kinds.
  const extraRows = Math.min(suppressed.size, MAX_EXTRA_ROWS);
  const [live, index] = await Promise.all([
    useLive
      ? liveSearch((signal) =>
          d.searchCms({ family: who.familyTyped!, ...(who.givenTyped && { given: who.givenTyped }), state }, signal),
        )
      : null,
    (async () => {
      try {
        const { sql, params } = buildIndexSql(r, PROJECT_ID, DATASET_ID, extraRows);
        return (await withDeadline(() => d.queryIndex(sql, params), SOURCE_MS)) as unknown as IndexRow[];
      } catch {
        // No error detail: BigQuery messages can echo query parameters, here the name that was typed.
        console.error('provider search index query failed');
        return null;
      }
    })(),
  ]);

  const rows = index ?? [];
  const byNpi = new Map(rows.map((row) => [row.npi, row]));
  const fromIndex = (row: IndexRow) => toFound(r, row.match_rank ?? RANK.name, row, null);
  const liveHits = (live?.practitioners ?? []).flatMap((h) => {
    const rank = liveRank(h, r.people, exact);
    return rank === null ? [] : [toFound(r, rank, byNpi.get(h.npi) ?? null, h)];
  });
  const liveNpis = new Set(liveHits.map((f) => f.hit.npi));
  const indexOnly = rows.filter((row) => !liveNpis.has(row.npi));
  const people = [...liveHits, ...indexOnly.filter((row) => row.kind === 'individual').map(fromIndex)];
  // A stable sort, so live comes before the index within a rank. Near-me rows
  // are already in the order of the query and never come with live ones.
  if (!r.near) people.sort((a, b) => a.rank - b.rank);
  const orgs = indexOnly.filter((row) => row.kind === 'organization').map(fromIndex);

  // Removed records go first, so neither the hits nor the cut-off flag can show that one existed.
  // A live record can carry a second NPI, so it, and its index row, go when any of its NPIs was removed.
  const alsoRemoved = new Set((live?.practitioners ?? []).filter((h) => h.npis_on_record.some((n) => suppressed.has(n))).map((h) => h.npi));
  const visiblePeople = people.filter((f) => !suppressed.has(f.hit.npi) && !alsoRemoved.has(f.hit.npi));
  const visibleOrgs = orgs.filter((f) => !orgSuppressed.has(f.hit.npi));
  const truncated = {
    // CMS counts names that only start with the one typed, which an exact search does not want.
    individual: visiblePeople.length > limit || (!exact && !!live?.more),
    organization: visibleOrgs.length > limit,
  };
  const shown = [...visiblePeople.slice(0, limit), ...visibleOrgs.slice(0, limit)];

  const checks = await Promise.all(
    shown.map((f) => withDeadline(() => d.lookupExclusions(f.hit.npi), SOURCE_MS).catch((): ExclusionLookup => ({ checked: false }))),
  );
  checks.forEach((c, i) => {
    if (!c.checked) return;
    const by = excludedBy(shown[i], c.hits);
    shown[i].hit.excluded_by = by;
    if (by.includes('leie') || by.includes('sam')) shown[i].hit.badges.unshift('excluded');
  });
  const exclusions = listStates(checks);

  const notes = [...r.notes];
  if (index === null) notes.push(NOTE.index);
  if (useLive && !live && index !== null) notes.push(NOTE.live);
  if (exclusions.leie.status === 'not_checked') notes.push(NOTE.exclusions);
  else if (exclusions.leie.status !== 'not_used') notes.push(NOTE.lists(exclusions));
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
      exclusions,
    },
    notes,
  };
}
