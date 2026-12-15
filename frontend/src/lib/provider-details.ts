/**
 * The "Details on the record" rows of a profile: each fact with the source that
 * states it. Pure. A row with no value says why: a source that was not read is
 * "could not be read", never "none". CMS and NPPES text is returned as text.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import { norm, type NppesAddress, type NppesDetail } from '@/lib/nppes-crosscheck';
import { extBool } from '@/lib/record-check';
import { readableName } from '@/lib/readable-name';
import type { Credential } from '@/lib/credentials';
import { fmtPhone, fmtZip, taxonomyText } from '@/lib/provider-format';

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export const NOT_READ = 'Could not be read just now';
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
  unread: { cms: boolean; nppes: boolean; specialty: boolean; clinician_file: boolean };
}

const both = (sources: string[]): string => sources.join(' and ');
const from = (text: string, sources: string[]): string => `${text} (${both(sources)})`;
export const placeText = (p: SourcedPlace): string => from(p.phone ? `${p.address} · ${p.phone}` : p.address, p.sources);

export function fmtAddress(a: Res | null | undefined): string | null {
  if (!a) return null;
  const line = arr(a.line).map(str).filter(Boolean).join(', ');
  const tail = [str(a.state), fmtZip(str(a.postalCode) ?? str(a.postal_code))].filter(Boolean).join(' ');
  return [line, str(a.city), tail].filter(Boolean).join(', ') || null;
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

/** Phone or fax numbers once each, with their sources. */
function numbers(lists: { source: string; values: (string | null | undefined)[] }[], skip: string | null = null): string[] {
  const digits = (v: string) => v.replace(/\D/g, '');
  const out = new Map<string, { text: string; sources: string[] }>();
  for (const { source, values } of lists) {
    for (const v of values) {
      const text = fmtPhone(v?.trim());
      if (!text || !digits(text) || (skip && digits(text) === digits(skip))) continue;
      const seen = out.get(digits(text)) ?? { text, sources: [] };
      if (!seen.sources.includes(source)) seen.sources.push(source);
      out.set(digits(text), seen);
    }
  }
  return [...out.values()].map((n) => from(n.text, n.sources));
}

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

export function buildDetails(f: RecordFacts): DetailRow[] {
  const { nppes, resource, unread } = f;
  /** `sources` are the ones this fact can come from. One that was not read is named. */
  const row = (label: string, items: string[], empty: string, sources: (keyof RecordFacts['unread'])[], max = LIST_MAX): DetailRow => {
    const missing = sources.filter((s) => unread[s]);
    const named: string[] = [];
    if (missing.includes('cms')) named.push('The CMS directory');
    if (missing.includes('nppes')) named.push('NPPES');
    return {
      label,
      items,
      max,
      empty: missing.length ? NOT_READ : empty,
      note: items.length && named.length ? `${named.join(' and ')} could not be read just now.` : null,
    };
  };
  const one = (v: string | null | undefined): string[] => (v ? [v] : []);
  const yesNo = (v: boolean | null | undefined): string[] => (typeof v === 'boolean' ? [`${v ? 'Yes' : 'No'}, per NPPES`] : []);
  const registry = nppesAddresses(nppes);
  const fax = row('Fax numbers', numbers([{ source: CMS, values: telecom(resource, 'fax') }, { source: NPPES, values: registry.map((a) => a.fax) }]), 'None listed', ['cms', 'nppes'], NUMBERS_MAX);
  const mail = row('Address for mail', f.mail.map(placeText), 'None listed', ['cms', 'nppes']);
  const phones = (skip: string | null) =>
    numbers([{ source: CMS, values: telecom(resource, 'phone') }, { source: NPPES, values: registry.map((a) => a.phone) }], skip);
  const dates = [
    row('NPI assigned', one(nppes?.enumeration_date && `${nppes.enumeration_date}, per NPPES`), 'Not stated', ['nppes']),
    row('NPPES record last updated', one(nppes?.last_updated), 'Not stated', ['nppes']),
  ];

  if (f.profile.kind === 'organization') {
    const clia = cliaNumbers(resource);
    const groups = [...new Set((nppes?.taxonomies ?? []).flatMap((t) => (t.group ? [`${t.group.name} (${t.group.code}), per NPPES`] : [])))];
    return [
      row('Other names', organizationNames(f), 'None listed', ['cms', 'nppes']),
      row('Specialties', f.specialties.map(specialtyText), 'None listed', ['nppes']),
      ...(groups.length ? [row('Kind of group', groups, '', [])] : []),
      row('Part of a larger organization', yesNo(nppes?.subpart), 'Not stated', ['nppes']),
      ...(nppes?.parent_organization_name ? [row('Parent organization', [from(orgName(nppes.parent_organization_name), [NPPES])], '', [])] : []),
      row('Other practice addresses', f.otherPlaces.map(placeText), 'None listed', ['cms', 'nppes']),
      mail,
      row('Other phone numbers', phones(f.headerPhone), 'None listed', ['cms', 'nppes'], NUMBERS_MAX),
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
    row('Specialties', f.specialties.map(specialtyText), 'Not listed', ['specialty']),
    row('Medicare specialty', f.medicareSpecialties.map((s) => from(readableName(s, 'place'), ['Medicare clinician file'])), 'Not listed', ['clinician_file']),
    row('Licenses', licenses(f), 'None listed', ['cms', 'nppes']),
    row('Credentials', f.credentials.map((c) => (c.full ? `${c.label} (${c.full})` : c.label)), 'Not listed', ['cms', 'nppes', 'clinician_file']),
    row('Languages', f.languages, 'No spoken language is listed in the record', ['cms']),
    row('Telehealth', f.telehealth === null ? [] : [`${f.telehealth ? 'Offered' : 'Not offered'}, per the Medicare clinician file`], 'Not stated', ['clinician_file']),
    mail,
    row('Phone numbers', phones(null), 'None listed', ['cms', 'nppes'], NUMBERS_MAX),
    fax,
    row('Sole proprietor', yesNo(nppes?.sole_proprietor), 'Not stated', ['nppes']),
    row(
      'CMS-aligned data network',
      network === null ? [] : [network ? 'Takes part, as stated by CMS. The record does not name the network' : 'Does not take part, as stated by CMS'],
      'Not stated',
      ['cms'],
    ),
    ...dates,
  ];
}
