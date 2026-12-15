/**
 * Live NPPES cross-check for one practitioner profile on /npd.
 *
 * The directory (NDH) and NPPES are both CMS data, but they disagree, and
 * the disagreement is what a provider needs to see. The case that prompted
 * this: an NDH record that marks the provider's former name official and
 * lists the current name last, while NPPES carries the current name with
 * the former one under "other names", typed "Former Name".
 *
 * Pure functions (parse, compare) are exported for tests. The fetch is the
 * same free public registry API roster verification uses, cached for six
 * hours, with a short timeout: a slow or failed registry call reads "not
 * checked", never "not in NPPES". Callers must never pass a suppressed NPI.
 */

const NPPES_API = 'https://npiregistry.cms.hhs.gov/api/?version=2.1&number=';
const NPPES_PAGE = 'https://npiregistry.cms.hhs.gov/provider-view/';
const TIMEOUT_MS = 4000;
const TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 5_000;

export interface NppesName {
  first: string | null;
  middle: string | null;
  last: string | null;
  /** NPPES label, e.g. "Former Name"; null for the current name. */
  type: string | null;
}

export interface NppesAddress {
  line: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  phone: string | null;
  fax?: string | null;
}

export interface NppesTaxonomy {
  code: string;
  desc: string | null;
  license: string | null;
  state: string | null;
  primary: boolean;
  /** The kind of group an organization files this specialty under. */
  group?: { code: string; name: string } | null;
}

export type NppesDetail =
  | { checked: false; fetched_at: string; page_url: string }
  | { checked: true; found: false; fetched_at: string; page_url: string }
  | {
      checked: true;
      found: true;
      fetched_at: string;
      page_url: string;
      enumeration_type: string;
      status: string | null;
      name: NppesName;
      credential: string | null;
      other_names: NppesName[];
      enumeration_date: string | null;
      last_updated: string | null;
      practice_location: NppesAddress | null;
      primary_taxonomy: { code: string; desc: string | null; state: string | null } | null;
      /** Organization name for an NPI-2 record; null for individuals. */
      organization_name: string | null;
      /** Distinct license states across every taxonomy, not only the primary. */
      license_states: string[];
      /** Individuals. null or absent when NPPES does not say. */
      sole_proprietor?: boolean | null;
      mailing_address?: NppesAddress | null;
      /** Practice locations beyond the main one. */
      other_practice_locations?: NppesAddress[];
      taxonomies?: NppesTaxonomy[];
      /** Organizations: trade names and former names. */
      organization_other_names?: { name: string; type: string | null }[];
      /** Organizations: part of a larger one. */
      subpart?: boolean | null;
      parent_organization_name?: string | null;
    };

/** One HumanName from the NDH record, as stored. */
export interface NdhName {
  family?: unknown;
  given?: unknown;
  use?: unknown;
  period?: { start?: unknown; end?: unknown } | null;
}

export type NameVerdict = 'match' | 'former_name' | 'other_name' | 'differs' | 'not_in_nppes' | 'not_checked';

export interface NameCheck {
  verdict: NameVerdict;
  /** Name the profile shows (the picked NDH name). */
  directory_shown: string;
  nppes_current: string | null;
  nppes_other: { name: string; type: string | null }[];
  /** NPPES type of the other name the shown name matched, when it matched one. */
  matched_other_type: string | null;
  /** Every name in the NDH record, in source order, with its use code. */
  directory_names: { name: string; use: string | null; since: string | null; is_nppes_current: boolean }[];
  /** True when the NPPES current name appears anywhere in the NDH record. */
  directory_also_lists_current: boolean;
}

export interface CrossCheck {
  name: NameCheck;
  practice_location: {
    verdict: 'listed' | 'not_listed' | 'not_checked';
    nppes: NppesAddress | null;
    directory_address_count: number;
  };
  taxonomy: {
    verdict: 'listed' | 'not_listed' | 'not_checked';
    nppes_primary: { code: string; desc: string | null } | null;
    directory_codes: string[];
  };
  nppes_last_updated: string | null;
  directory_last_updated: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Upper-case letters and digits only, so "Doe," and "DOE" compare equal. */
export function norm(s: string | null | undefined): string {
  return (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function joinName(first: string | null, middle: string | null, last: string | null): string {
  return [first, middle, last].filter(Boolean).join(' ');
}

const yesNo = (v: unknown): boolean | null => (v === 'YES' ? true : v === 'NO' ? false : null);
const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

function nppesAddress(a: Record<string, unknown> | undefined): NppesAddress | null {
  return a
    ? {
        line: [str(a.address_1), str(a.address_2)].filter(Boolean).join(', '),
        city: str(a.city),
        state: str(a.state),
        postal_code: str(a.postal_code),
        phone: str(a.telephone_number),
        fax: str(a.fax_number),
      }
    : null;
}

/** A license field can hold a social security number by mistake. It is never read. */
const licenseNumber = (v: unknown): string | null => {
  const s = str(v);
  return s && !/^\d{3}-\d{2}-\d{4}$/.test(s) ? s : null;
};

/**
 * Parse one registry API response. Never throws. Fields are taken one by one on
 * purpose: the answer also carries an organization's authorized official, a
 * person no removal request could be matched to, and can carry a parent's tax
 * number. Neither is read.
 */
export function parseNppesDetail(body: unknown, npi: string, fetchedAt: string): NppesDetail {
  const page_url = NPPES_PAGE + npi;
  const b = body as { result_count?: unknown; results?: unknown; Errors?: unknown } | null;
  if (!b || typeof b !== 'object' || b.Errors || typeof b.result_count !== 'number') {
    return { checked: false, fetched_at: fetchedAt, page_url };
  }
  const results = Array.isArray(b.results) ? b.results : [];
  if (b.result_count === 0 || results.length === 0 || typeof results[0] !== 'object' || !results[0]) {
    return { checked: true, found: false, fetched_at: fetchedAt, page_url };
  }
  const r = results[0] as Record<string, unknown>;
  const basic = (r.basic && typeof r.basic === 'object' ? r.basic : {}) as Record<string, unknown>;
  const others = Array.isArray(r.other_names) ? r.other_names : [];
  const addrs = Array.isArray(r.addresses) ? r.addresses : [];
  const taxes = Array.isArray(r.taxonomies) ? r.taxonomies : [];
  const loc = addrs.find(
    (a) => a && typeof a === 'object' && (a as Record<string, unknown>).address_purpose === 'LOCATION',
  ) as Record<string, unknown> | undefined;
  const tax = (taxes.find((t) => t && typeof t === 'object' && (t as Record<string, unknown>).primary === true) ??
    taxes.find((t) => t && typeof t === 'object')) as Record<string, unknown> | undefined;
  return {
    checked: true,
    found: true,
    fetched_at: fetchedAt,
    page_url,
    enumeration_type: str(r.enumeration_type) ?? 'unknown',
    status: str(basic.status),
    name: { first: str(basic.first_name), middle: str(basic.middle_name), last: str(basic.last_name), type: null },
    credential: str(basic.credential),
    other_names: others
      .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
      .map((o) => ({ first: str(o.first_name), middle: str(o.middle_name), last: str(o.last_name), type: str(o.type) }))
      .filter((o) => o.first || o.last),
    enumeration_date: str(basic.enumeration_date),
    last_updated: str(basic.last_updated),
    practice_location: nppesAddress(loc),
    primary_taxonomy: tax && str(tax.code)
      ? { code: str(tax.code)!, desc: str(tax.desc), state: str(tax.state) }
      : null,
    organization_name: str(basic.organization_name),
    license_states: Array.from(
      new Set(
        taxes
          .map((t) => (t && typeof t === 'object' ? str((t as Record<string, unknown>).state) : null))
          .filter((x): x is string => !!x)
          .map((x) => x.toUpperCase()),
      ),
    ),
    sole_proprietor: yesNo(basic.sole_proprietor),
    mailing_address: nppesAddress(records(r.addresses).find((a) => a.address_purpose === 'MAILING')),
    other_practice_locations: records(r.practiceLocations).map(nppesAddress).filter((a): a is NppesAddress => !!a),
    taxonomies: records(r.taxonomies).flatMap((t) => {
      const code = str(t.code);
      const group = /^(\w{10}) - (.+)$/.exec(str(t.taxonomy_group) ?? '');
      return code
        ? [{ code, desc: str(t.desc), license: licenseNumber(t.license), state: str(t.state), primary: t.primary === true, group: group && { code: group[1], name: group[2] } }]
        : [];
    }),
    organization_other_names: records(r.other_names).flatMap((o) => {
      const name = str(o.organization_name);
      return name ? [{ name, type: str(o.type) }] : [];
    }),
    subpart: yesNo(basic.organizational_subpart),
    parent_organization_name: str(basic.parent_organization_legal_business_name),
  };
}

function ndhGiven(n: NdhName): string[] {
  return Array.isArray(n.given) ? n.given.filter((g): g is string => typeof g === 'string' && !!g.trim()) : [];
}

function ndhLabel(n: NdhName): string {
  return [...ndhGiven(n), str(n.family)].filter(Boolean).join(' ');
}

/** NPPES other-name type 1. The registry API returns the label, not the code. */
export function isFormerType(type: string | null): boolean {
  const t = norm(type);
  return t === 'FORMERNAME' || t === '1';
}

/** Same person-name test both ways: family equal and first given equal. */
function sameName(family: unknown, given: string[], other: NppesName): boolean {
  return (
    !!norm(str(family)) &&
    norm(str(family)) === norm(other.last) &&
    norm(given[0]) === norm(other.first)
  );
}

export interface ProfileFacts {
  /** The family/given the profile shows (the flattened, picked name). */
  shownFamily: string | null;
  shownGiven: string | null;
  names: NdhName[];
  addresses: { line?: unknown; postalCode?: unknown }[];
  taxonomyCodes: string[];
  recordLastUpdated: string | null;
}

/** Compare the directory profile with the NPPES record. Pure; never throws. */
export function crossCheck(facts: ProfileFacts, nppes: NppesDetail): CrossCheck {
  const names = (Array.isArray(facts.names) ? facts.names : []).filter(
    (n): n is NdhName => !!n && typeof n === 'object',
  );
  const shown = [facts.shownGiven, facts.shownFamily].filter(Boolean).join(' ');
  const found = nppes.checked && nppes.found ? nppes : null;
  const current = found ? found.name : null;

  const directory_names = names.map((n) => ({
    name: ndhLabel(n),
    use: str(n.use),
    since: str(n.period?.start)?.slice(0, 10) ?? null,
    is_nppes_current: !!current && sameName(n.family, ndhGiven(n), current),
  }));

  let verdict: NameVerdict;
  let matchedOtherType: string | null = null;
  if (!nppes.checked) verdict = 'not_checked';
  else if (!found) verdict = 'not_in_nppes';
  else if (sameName(facts.shownFamily, facts.shownGiven ? [facts.shownGiven] : [], found.name)) verdict = 'match';
  else {
    // Only an other name NPPES types "Former Name" is called former. A match
    // on any other type (professional name, other name) is reported as such.
    const hit = found.other_names.find((o) =>
      sameName(facts.shownFamily, facts.shownGiven ? [facts.shownGiven] : [], o),
    );
    if (!hit) verdict = 'differs';
    else {
      matchedOtherType = hit.type;
      verdict = isFormerType(hit.type) ? 'former_name' : 'other_name';
    }
  }

  const addresses = Array.isArray(facts.addresses) ? facts.addresses : [];
  const loc = found?.practice_location ?? null;
  const addrKey = (line: string | null, zip: string | null) => norm(line).slice(0, 12) + '|' + norm(zip).slice(0, 5);
  const locKey = loc ? addrKey(loc.line.split(',')[0] ?? null, loc.postal_code) : null;
  const listed =
    !!locKey &&
    addresses.some((a) => {
      const first = Array.isArray(a?.line) && typeof a.line[0] === 'string' ? a.line[0] : null;
      return addrKey(first, str(a?.postalCode)) === locKey;
    });

  const primary = found?.primary_taxonomy ?? null;
  const codes = Array.from(new Set((facts.taxonomyCodes ?? []).filter((c) => typeof c === 'string' && c)));

  return {
    name: {
      verdict,
      directory_shown: shown,
      nppes_current: current ? joinName(current.first, current.middle, current.last) : null,
      nppes_other: (found?.other_names ?? []).map((o) => ({ name: joinName(o.first, o.middle, o.last), type: o.type })),
      matched_other_type: matchedOtherType,
      directory_names,
      directory_also_lists_current: directory_names.some((n) => n.is_nppes_current),
    },
    practice_location: {
      verdict: !found ? 'not_checked' : listed ? 'listed' : 'not_listed',
      nppes: loc,
      directory_address_count: addresses.length,
    },
    taxonomy: {
      verdict: !found || !primary ? 'not_checked' : codes.includes(primary.code) ? 'listed' : 'not_listed',
      nppes_primary: primary ? { code: primary.code, desc: primary.desc } : null,
      directory_codes: codes,
    },
    nppes_last_updated: found?.last_updated ?? null,
    directory_last_updated: facts.recordLastUpdated,
  };
}

const cache = new Map<string, { at: number; value: NppesDetail }>();

/** Live registry lookup. Never throws; a failure reads "not checked" and is not cached. */
export async function fetchNppesDetail(npi: string): Promise<NppesDetail> {
  const hit = cache.get(npi);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const fetchedAt = new Date().toISOString();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(NPPES_API + npi, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return { checked: false, fetched_at: fetchedAt, page_url: NPPES_PAGE + npi };
    const value = parseNppesDetail(await res.json(), npi, fetchedAt);
    if (value.checked) {
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(npi, { at: Date.now(), value });
    }
    return value;
  } catch {
    return { checked: false, fetched_at: fetchedAt, page_url: NPPES_PAGE + npi };
  } finally {
    clearTimeout(timer);
  }
}

export interface HeadlineName {
  name: string;
  /** `nppes_match`: a name from the directory record that NPPES lists as current,
   * picked over the record's first official name. `directory`: the record's own pick. */
  source: 'nppes_match' | 'directory';
}

/**
 * The name to headline a profile with. The NDH record can lead with a name
 * NPPES files as former (it marks no name `old`), so when the record also
 * carries the NPPES current name, show that entry instead, as the CMS
 * directory site does. Only names the record itself contains are shown.
 */
export function headlineName(directoryShown: string, check: CrossCheck | null | undefined): HeadlineName {
  const n = check?.name;
  if (n && n.verdict !== 'match') {
    const current = n.directory_names.find((d) => d.is_nppes_current);
    if (current) return { name: current.name, source: 'nppes_match' };
  }
  return { name: directoryShown, source: 'directory' };
}
