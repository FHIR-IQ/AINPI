/**
 * The "Details on the record" rows of a profile: each fact with the source that
 * states it. Pure. A row with no value says why: a source that was not read is
 * "could not be read", never "none". CMS and NPPES text is returned as text.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import { CROSSWALK_MAX_AGE_DAYS, ENROLLMENT_MAX_AGE_DAYS, type FileFact, type MedicareType } from '@/lib/provider-enrichment';
import type { CmsRecord } from '@/lib/cms-fhir';
import { norm, type NppesAddress, type NppesDetail } from '@/lib/nppes-crosscheck';
import { extBool } from '@/lib/record-check';
import { readableName } from '@/lib/readable-name';
import type { Credential } from '@/lib/credentials';
import { fmtPhone, fmtZip } from '@/lib/provider-format';

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export const NOT_READ = 'Could not be read just now';
/** The archived rows hold names, addresses, specialties, gender and credentials, and nothing else of the record. */
export const NOT_HELD = 'Not held in the archived release';
const CMS = 'CMS directory';
const NPPES = 'NPPES';
const LIST_MAX = 10;
const NUMBERS_MAX = 5;

export interface DetailRow {
  label: string;
  items: string[];
  /** How many the page shows before "and N more". */
  max: number;
  /** Shown when there is no item. */
  empty: string;
  /** Beside the items: a source that was not read, so there may be more. */
  note: string | null;
}

export interface SpecialtyFact {
  code: string;
  text: string;
  /** What to say beside it, e.g. "primary in NPPES". */
  notes: string[];
}

/** An address with the sources that list it. */
export interface SourcedPlace {
  address: string;
  phone: string | null;
  sources: string[];
}

type NppesFound = Extract<NppesDetail, { found: true }>;

/** What both the page's lists and these rows are built from. */
export interface RecordFacts {
  profile: ProviderProfile;
  /** The CMS record, read live; else null. */
  resource: Res | null;
  /** The names on the CMS record, live or archived, as FHIR writes them. */
  names: Res[];
  /** Taken from the archived release when the live record was not read. */
  gender: string | null;
  nppes: NppesFound | null;
  shownName: string;
  specialties: SpecialtyFact[];
  credentials: Credential[];
  languages: string[];
  telehealth: boolean | null;
  medicareSpecialties: string[];
  mail: SourcedPlace[];
  otherPlaces: SourcedPlace[];
  headerPhone: string | null;
  /** `roles` and `places` are parts of a CMS record that was read; `groups` is the group list of the clinician file. */
  unread: { cms: boolean; nppes: boolean; roles: boolean; places: boolean; clinician_file: boolean; groups: boolean };
  /** CMS answered that it has no current record, and an archived release is shown instead. */
  archived: boolean;
}

const both = (sources: string[]): string => sources.join(' and ');
const from = (text: string, sources: string[]): string => `${text} (${both(sources)})`;
export const placeText = (p: SourcedPlace): string => from(p.phone ? `${p.address} · ${p.phone}` : p.address, p.sources);

/** For the page: filed capitals become upper and lower case. The state keeps its letters. */
export function fmtAddress(a: Res | null | undefined): string | null {
  if (!a) return null;
  const line = arr(a.line).map(str).filter((l): l is string => !!l).map((l) => readableName(l, 'address')).join(', ');
  const city = str(a.city);
  const tail = [str(a.state), fmtZip(str(a.postalCode) ?? str(a.postal_code))].filter(Boolean).join(' ');
  return [line, city && readableName(city, 'place'), tail].filter(Boolean).join(', ') || null;
}

/** The same street, suite and five-digit ZIP, however each source writes them. */
export const addressKey = (a: Res): string =>
  `${norm(arr(a.line).map(str).filter(Boolean).join(' '))}|${norm(str(a.postalCode) ?? str(a.postal_code)).slice(0, 5)}`;

/** Addresses once each, with every source that lists them, leaving out those already shown. */
export function mergePlaces(lists: { source: string; addresses: (Res | NppesAddress | null | undefined)[] }[], shown: Iterable<string> = []): SourcedPlace[] {
  const skip = new Set(shown);
  const out = new Map<string, SourcedPlace>();
  for (const { source, addresses } of lists) {
    for (const a of addresses as (Res | null | undefined)[]) {
      const address = fmtAddress(a);
      if (!a || !address) continue;
      const key = addressKey(a);
      if (skip.has(key)) continue;
      const seen = out.get(key) ?? { address, phone: null, sources: [] };
      seen.phone ??= fmtPhone(str(a.phone));
      if (!seen.sources.includes(source)) seen.sources.push(source);
      out.set(key, seen);
    }
  }
  return [...out.values()];
}

/**
 * A value with more digits than a phone number (a country code aside) often has
 * an extension run on. It is printed whole, as written, and labelled; never cut.
 * The label holds no digit, so a digit match against the text still works.
 */
export const LONG_NUMBER_NOTE = 'as written, more digits than a phone number, perhaps with an extension run on';
export function numberText(v: string | null | undefined): string | null {
  const text = fmtPhone(v?.trim());
  if (!text) return null;
  const d = text.replace(/\D/g, '');
  const long = d.length > 11 || (d.length === 11 && !d.startsWith('1'));
  return long ? `${text} (${LONG_NUMBER_NOTE})` : text;
}

/** Phone or fax numbers once each, with their sources. */
function numbers(lists: { source: string; values: (string | null | undefined)[] }[], skip: string | null = null): string[] {
  const digits = (v: string) => v.replace(/\D/g, '');
  const out = new Map<string, { text: string; sources: string[] }>();
  for (const { source, values } of lists) {
    for (const v of values) {
      const text = numberText(v);
      if (!text || !digits(text) || (skip && digits(text) === digits(skip))) continue;
      const seen = out.get(digits(text)) ?? { text, sources: [] };
      if (!seen.sources.includes(source)) seen.sources.push(source);
      out.set(digits(text), seen);
    }
  }
  return [...out.values()].map((n) => from(n.text, n.sources));
}

/** Every part of a CMS record that can carry a number: the record itself, its roles and its locations. */
const cmsParts = (cms: CmsRecord): Res[] =>
  !(cms.checked && cms.found) ? [] : cms.kind === 'organization' ? [cms.resource, ...cms.locations.items] : [cms.resource, ...cms.roles, ...cms.locations];
const telecom = (r: Res | null, system: string): (string | null)[] =>
  arr(r?.telecom).filter(isRes).filter((t) => t.system === system).map((t) => str(t.value));
const nppesAddresses = (n: NppesFound | null): NppesAddress[] =>
  [n?.practice_location, ...(n?.other_practice_locations ?? []), n?.mailing_address].filter((a): a is NppesAddress => !!a);

/**
 * Names written otherwise than the one at the top of the page, each with what
 * its sources call it. The heading leaves out a middle name, so it is here.
 */
function otherNames(f: RecordFacts): string[] {
  const out = new Map<string, { text: string; as: string[] }>();
  const add = (first: string | null, rest: string | null, last: string | null, as: string) => {
    const text = [first, rest, last].filter(Boolean).join(' ');
    const key = norm(text);
    if (!text || key === norm(f.shownName)) return;
    const seen = out.get(key) ?? { text: readableName(text, 'individual'), as: [] };
    if (!seen.as.includes(as)) seen.as.push(as);
    out.set(key, seen);
  };
  for (const n of f.nppes?.other_names ?? []) add(n.first, n.middle, n.last, n.type ? `${n.type} in NPPES` : NPPES);
  if (f.nppes) add(f.nppes.name.first, f.nppes.name.middle, f.nppes.name.last, 'current name in NPPES');
  for (const n of f.names) {
    const given = arr(n.given).map(str).filter(Boolean);
    const use = str(n.use);
    add(given[0] ?? null, given.slice(1).join(' ') || null, str(n.family), use ? `${use} in the CMS directory` : CMS);
  }
  return [...out.values()].map((n) => `${n.text} (${n.as.join('; ')})`);
}

/** Filed names can end in the comma that came before a suffix. */
const orgName = (name: string): string => readableName(name, 'organization').replace(/[\s,]+$/, '');

function organizationNames(f: RecordFacts): string[] {
  const out = new Map<string, string>();
  const add = (name: string | null, as: string) => {
    if (name && norm(name) !== norm(f.shownName) && !out.has(norm(name))) out.set(norm(name), `${orgName(name)} (${as})`);
  };
  for (const a of arr(f.resource?.alias)) add(str(a), CMS);
  for (const n of f.nppes?.organization_other_names ?? []) add(n.name, n.type ? `${n.type} in NPPES` : NPPES);
  if (f.resource) add(f.nppes?.organization_name ?? null, 'legal name in NPPES');
  return [...out.values()];
}

/** License numbers by state, merged across sources; a source that gives a state and no number says so. */
function licenses(f: RecordFacts): string[] {
  const found: { state: string | null; number: string | null; source: string }[] = [];
  for (const q of arr(f.resource?.qualification).filter(isRes)) {
    const ids = arr(q.identifier).filter(isRes);
    const m = /State-([A-Za-z]{2})$/.exec((isRes(q.issuer) ? str(q.issuer.reference) : null) ?? '');
    for (const id of ids) {
      const number = str(id.value);
      if (number || m) found.push({ state: m ? m[1].toUpperCase() : null, number, source: CMS });
    }
  }
  const taxonomies = f.nppes?.taxonomies ?? [];
  for (const t of taxonomies) if (t.license || t.state) found.push({ state: t.state?.toUpperCase() ?? null, number: t.license, source: NPPES });
  for (const state of f.nppes?.license_states ?? []) if (!taxonomies.some((t) => t.state?.toUpperCase() === state)) found.push({ state, number: null, source: NPPES });

  const out = new Map<string, { text: string; sources: string[] }>();
  for (const l of found) {
    // A state with no number adds nothing beside a number the same source gives for that state.
    if (!l.number && found.some((o) => o.number && o.state === l.state && o.source === l.source)) continue;
    const key = `${l.state ?? ''}|${norm(l.number)}`;
    const seen = out.get(key) ?? { text: `${l.state ?? 'State not given'}: ${l.number ?? 'number not given'}`, sources: [] };
    if (!seen.sources.includes(l.source)) seen.sources.push(l.source);
    out.set(key, seen);
  }
  return [...out.values()].map((l) => from(l.text, l.sources));
}

/** A CLIA number, when the CMS record carries one as an identifier. */
const cliaNumbers = (resource: Res | null): string[] =>
  arr(resource?.identifier)
    .filter(isRes)
    .filter((i) => /clia|2\.16\.840\.1\.113883\.4\.7$/i.test(`${str(i.system) ?? ''}`) || (isRes(i.type) && /clia/i.test(`${str(i.type.text) ?? ''} ${arr(i.type.coding).filter(isRes).map((c) => c.code).join(' ')}`)))
    .map((i) => str(i.value))
    .filter((v): v is string => !!v);

export const specialtyText = (s: SpecialtyFact): string =>
  [s.text.includes(s.code) ? s.text : `${s.text} (${s.code})`, ...s.notes].join(', ');

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const PPEF_NAME = "CMS's enrollment file";
/** A build that predates PPEF carries no such file: not checked, never "not listed". */
const MISSING: FileFact<MedicareType[]> = { state: 'not_checked', reason: 'missing', as_of: null };
const typeText = (t: MedicareType): string => (t.desc ? `${t.code} ${t.desc}` : t.code);
/** A build uploaded before a source was added carries no copy of it: not checked, and not a passing failure. */
export const NOT_IN_BUILD = "Not checked: AINPI's current build does not carry this file yet";

/** What CMS's enrollment file (PPEF) lists as this NPI's Medicare types, or why it was not checked. */
function enrolledTypeRow(label: string, f: FileFact<MedicareType[]> | undefined, verb: (asOf: string) => string): DetailRow {
  const base = { label, max: LIST_MAX, note: null };
  if (!f) return { ...base, items: [], empty: NOT_READ };
  if (f.state === 'found') return { ...base, items: f.value.map((t) => `${typeText(t)}, ${verb(f.as_of)}`), empty: '' };
  if (f.state === 'none') return { ...base, items: [], empty: `Not in ${PPEF_NAME} of ${f.as_of}` };
  if (f.reason === 'old' && f.as_of) {
    return { ...base, items: [], empty: `Not checked: AINPI's copy of ${PPEF_NAME} is dated ${f.as_of}, and a copy more than ${ENROLLMENT_MAX_AGE_DAYS.ppef} days old is not relied on` };
  }
  return { ...base, items: [], empty: f.reason === 'missing' ? NOT_IN_BUILD : NOT_READ };
}

/**
 * The Medicare specialty codes CMS's taxonomy crosswalk maps the listed taxonomy codes to, each printed
 * as the crosswalk's MEDICARE SPECIALTY CODE column gives it, with its description. The crosswalk has no
 * provider-type column, so no prefix is added. Derived by AINPI, not read from this provider's record.
 */
function derivedSpecialtyRow(f: RecordFacts): DetailRow {
  const e = f.profile.enrichment;
  const base = { label: 'Medicare specialty code', max: LIST_MAX, note: null };
  const x = e.configured && e.checked ? e.crosswalk : undefined;
  if (!x) return { ...base, items: [], empty: NOT_READ };
  if (x.state === 'not_checked') {
    if (x.reason === 'old' && x.as_of) {
      return { ...base, items: [], empty: `Not checked: AINPI's copy of CMS's taxonomy crosswalk is dated ${x.as_of}, and a copy more than ${CROSSWALK_MAX_AGE_DAYS} days old is not relied on` };
    }
    return { ...base, items: [], empty: x.reason === 'missing' ? NOT_IN_BUILD : NOT_READ };
  }
  const codes = [...new Set(f.specialties.map((s) => s.code.toUpperCase()))];
  // A listed code the lookup did not ask about was not checked, which is not "maps none".
  const asked = codes.filter((tax) => Object.prototype.hasOwnProperty.call(x.by_taxonomy, tax));
  const items = asked.flatMap((tax) => x.by_taxonomy[tax].map((t) => `${typeText(t)}, from CMS's taxonomy crosswalk for taxonomy ${tax}`));
  return {
    ...base,
    items,
    empty: !codes.length ? 'No taxonomy code to look up' : asked.length < codes.length ? NOT_READ : "CMS's crosswalk maps none of the taxonomy codes listed",
    note: items.length
      ? `Derived by AINPI from the taxonomy codes listed, through CMS's taxonomy crosswalk of ${x.as_of}; not read from this provider's record. Each code and description is printed as the crosswalk gives it, without its footnote markers.`
      : null,
  };
}

/** How a note names a source that was not read. */
const NAMED: Partial<Record<keyof RecordFacts['unread'], string>> = { cms: 'The CMS directory', nppes: 'NPPES', clinician_file: 'The Medicare clinician file' };

export function buildDetails(f: RecordFacts): DetailRow[] {
  const { nppes, resource, unread } = f;
  const enrichment = f.profile.enrichment;
  const ppef = enrichment.configured ? (enrichment.checked ? enrichment.enrollment?.ppef ?? MISSING : undefined) : undefined;
  /**
   * `sources` are the ones this fact can come from. One that was not read is
   * named. 'record' marks a fact of the CMS record the archive does not keep.
   */
  const row = (label: string, items: string[], empty: string, sources: (keyof RecordFacts['unread'] | 'record')[], max = LIST_MAX): DetailRow => {
    const missing = (['cms', 'nppes', 'clinician_file', 'groups', 'roles', 'places'] as const).filter((s) => sources.includes(s) && unread[s]);
    const notHeld = f.archived && sources.includes('record');
    const named = missing.flatMap((s) => NAMED[s] ?? []);
    const parts = missing.filter((s) => s === 'roles' || s === 'places').map((s) => (s === 'roles' ? 'role' : 'location'));
    const notes = [
      named.length && `${named.join(' and ')} could not be read just now.`,
      parts.length && `Not every ${parts.join(' or ')} in the CMS record was read.`,
      notHeld && 'The archived release does not hold this.',
    ].filter(Boolean);
    return {
      label,
      items,
      max,
      empty: missing.length ? NOT_READ : notHeld ? NOT_HELD : empty,
      note: items.length && notes.length ? notes.join(' ') : null,
    };
  };
  const one = (v: string | null | undefined): string[] => (v ? [v] : []);
  const yesNo = (v: boolean | null | undefined): string[] => (typeof v === 'boolean' ? [`${v ? 'Yes' : 'No'}, per NPPES`] : []);
  const registry = nppesAddresses(nppes);
  const ofNumbers = ['cms', 'nppes', 'roles', 'places', 'record'] as const;
  const numbersOf = (kind: 'phone' | 'fax', skip: string | null = null) =>
    numbers([{ source: CMS, values: cmsParts(f.profile.cms).flatMap((r) => telecom(r, kind)) }, { source: NPPES, values: registry.map((a) => a[kind]) }], skip);
  const fax = row('Fax numbers', numbersOf('fax'), 'None listed', [...ofNumbers], NUMBERS_MAX);
  const mail = row('Address for mail', f.mail.map(placeText), 'None listed', ['cms', 'nppes']);
  const dates = [
    row('NPI assigned', one(nppes?.enumeration_date && `${nppes.enumeration_date}, per NPPES`), 'Not stated', ['nppes']),
    row('NPPES record last updated', one(nppes?.last_updated), 'Not stated', ['nppes']),
  ];

  if (f.profile.kind === 'organization') {
    const clia = cliaNumbers(resource);
    const groups = [...new Set((nppes?.taxonomies ?? []).flatMap((t) => (t.group ? [`${t.group.name} (${t.group.code}), per NPPES`] : [])))];
    return [
      row('Other names', organizationNames(f), 'None listed', ['cms', 'nppes', 'record']),
      row('Specialties', f.specialties.map(specialtyText), 'None listed', ['nppes']),
      // Only where the enrichment store is set up, like every other enrichment fact.
      ...(enrichment.configured ? [enrolledTypeRow('Medicare provider type', ppef, (d) => `per ${PPEF_NAME} of ${d}`)] : []),
      ...(groups.length ? [row('Kind of group', groups, '', [])] : []),
      row('Part of a larger organization', yesNo(nppes?.subpart), 'Not stated', ['nppes']),
      ...(nppes?.parent_organization_name ? [row('Parent organization', [from(orgName(nppes.parent_organization_name), [NPPES])], '', [])] : []),
      row('Other practice addresses', f.otherPlaces.map(placeText), 'None listed', ['cms', 'nppes']),
      mail,
      row('Other phone numbers', numbersOf('phone', f.headerPhone), 'None listed', [...ofNumbers], NUMBERS_MAX),
      fax,
      ...(clia.length ? [row('CLIA number', clia.map((c) => from(c, [CMS])), '', [])] : []),
      ...dates,
    ];
  }

  const network = resource ? extBool(resource, 'base-ext-cms_aligned_with_data_network') : null;
  return [
    row('Other names', otherNames(f), 'None listed', ['cms', 'nppes']),
    // One value, so there is never more of it in a source that was not read.
    { ...row('Gender', one(f.gender && `${capital(f.gender)}, as stated by CMS`), 'Not stated', ['cms']), note: null },
    row('Specialties', f.specialties.map(specialtyText), 'Not listed', ['cms', 'nppes', 'roles']),
    row('Medicare specialty', f.medicareSpecialties.map((s) => from(readableName(s, 'place'), ['Medicare clinician file'])), 'Not listed', ['clinician_file', 'groups']),
    ...(enrichment.configured
      ? [derivedSpecialtyRow(f), enrolledTypeRow('Medicare enrolled type', ppef, (d) => `as ${PPEF_NAME} of ${d} lists it`)]
      : []),
    row('Licenses', licenses(f), 'None listed', ['cms', 'nppes', 'record']),
    row('Credentials', f.credentials.map((c) => (c.full ? `${c.label} (${c.full})` : c.label)), 'Not listed', ['cms', 'nppes', 'clinician_file']),
    row('Languages', f.languages, 'No spoken language is listed in the record', ['cms', 'record']),
    row('Telehealth', f.telehealth === null ? [] : [`${f.telehealth ? 'Offered' : 'Not offered'}, per the Medicare clinician file`], 'Not stated', ['clinician_file']),
    mail,
    row('Phone numbers', numbersOf('phone'), 'None listed', [...ofNumbers], NUMBERS_MAX),
    fax,
    row('Sole proprietor', yesNo(nppes?.sole_proprietor), 'Not stated', ['nppes']),
    row(
      'CMS-aligned data network',
      network === null ? [] : [network ? 'Takes part, as stated by CMS. The record does not name the network' : 'Does not take part, as stated by CMS'],
      'Not stated',
      ['cms', 'record'],
    ),
    ...dates,
  ];
}
