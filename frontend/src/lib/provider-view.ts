/**
 * What the profile page and the verify sheet show, derived once from a
 * `ProviderProfile`. Pure; no I/O. CMS text is untrusted: everything here is
 * returned as strings to be rendered as text, and `safeHttpsUrl` is the only
 * way a value becomes an href.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { DigestRoleOrg, DigestRow } from '@/lib/provider-digest';
import { orgKeys, refIds } from '@/lib/profile-removals';
import { resourceNpis } from '@/lib/cms-fhir';
import { isValidNpi } from '@/lib/suppression';
import { pickedName } from '@/lib/picked-name';
import { crossCheck, headlineName, type NdhName } from '@/lib/nppes-crosscheck';
import { fmtPhone, NUCC, taxonomyText } from '@/lib/provider-format';
import {
  addressKey, buildDetails, fmtAddress, mergePlaces, NOT_HELD, NOT_READ, numberText, specialtyText,
  type DetailRow, type SourcedPlace, type SpecialtyFact,
} from '@/lib/provider-details';

export { fmtPhone, fmtZip, taxonomyText } from '@/lib/provider-format';
import { readableName } from '@/lib/readable-name';
import { headingCredentials, mergeCredentials, recordCredentials, type Credential } from '@/lib/credentials';

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** An href only when the value is an https URL; anything else is shown as text. */
export function safeHttpsUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A constant path plus a validated 10-digit NPI (the repo's CodeQL pattern). */
export function npiPath(prefix: string, npi: string): string | null {
  return /^\d{10}$/.test(npi) ? `${prefix}${npi}` : null;
}

/** A bare nine-digit run inside free text is a ZIP+4 (used for archived address text). */
export function tidyZips(text: string): string {
  return text.replace(/\b(\d{5})(\d{4})\b/g, '$1-$2');
}

/** Shown for a fact whose source was not read. "Not listed" is only for one that was. */
export { NOT_HELD, NOT_READ };

export interface PlaceFact {
  name: string | null;
  address: string;
  phone: string | null;
  /** Further numbers the place lists. */
  other_phones: string[];
  fax: string | null;
  /** false when the record marks the location inactive. */
  active: boolean;
  /** As the record states it; null when it does not. */
  status: string | null;
  /**
   * Start dates of the roles that list this location (active roles when any
   * is active), oldest first. CMS's public records give a location no dates
   * of its own; CMS's page dates a location with its role's dates.
   */
  role_since: string[];
}
export interface AffiliationFact {
  name: string;
  source: 'CMS directory role' | 'Medicare clinician file';
  /** 10 digits; null when the source gives none. */
  npi: string | null;
  detail: string | null;
  inactive: boolean;
  /** Set for an organization the newest CMS file names and the live record does not. */
  file_note: string | null;
  /** "part of X (NPI n), per CMS's file of <release>", when the newest release that names it gives a parent. */
  parent: string | null;
}

/** An organization a person's earlier releases list and the current record does not. */
export interface PreviousAffiliation {
  name: string | null;
  npi: string | null;
  first_release: string;
  last_release: string;
  /** The role's start date, when the last release that listed it carries one. */
  since: string | null;
  parent: string | null;
}
export const PREVIOUS_MAX = 20;
/**
 * Organizations named in an earlier release of CMS's file and not in what the
 * page shows as current. This is not CMS's own list of former affiliations.
 * Not checked when the archive or the current roles were not read in full.
 */
export type PreviousAffiliations =
  | { checked: false }
  | { checked: true; items: PreviousAffiliation[]; total: number; releases: string[] };
export interface ProfileView {
  header: {
    name: string;
    /** Set when the CMS record lists a different (former) name first. */
    cms_listed_name: string | null;
    credential: string | null;
    specialty: string | null;
    location: string | null;
    phone: string | null;
    /** "Phone" belongs to the location shown; "Phone on the record" does not. */
    phone_label: string;
    /** A source that could hold a phone or an address was not read, so a missing one is unknown. */
    unread: boolean;
    /** CMS has no current record and the archived release shown holds no phone and no organization type. */
    archived: boolean;
    /** What the location shown is: an organization often lists no address of its own. */
    location_label: string;
    /** The location shown is an address for mail only, not a place to go to. */
    mail_only: boolean;
    /** Organizations only, e.g. "Healthcare Provider"; null when not stated. */
    organization_type: string | null;
    /** Where the organization type was read: the CMS directory (or its archived release). Null when `organization_type` is. */
    organization_type_source: string | null;
    /**
     * City and two-letter state of the location shown. Each is set when known;
     * `place_source` is set only when both are, so a source is never named for half a place.
     */
    city: string | null;
    state: string | null;
    place_source: string | null;
    /** Five-digit ZIP of the same address as `city` and `state`; null whenever `place_source` is null. */
    zip: string | null;
    /** The NUCC code behind `specialty`; set together with `specialty_source`. */
    specialty_code: string | null;
    specialty_source: string | null;
  };
  /** A person's; null for an organization. */
  previous_affiliations: PreviousAffiliations | null;
  affiliations: {
    items: AffiliationFact[];
    unnamed_roles: number;
    /** Distinct organizations a role references whose record was not returned. */
    unread_orgs: number;
    /**
     * Entries of an archived row built before 2026-12-19 with neither an organization name nor an NPI. Such a row
     * cannot tell a network membership from an organization the release does not resolve, so they are never called
     * practices. Always 0 for a live record and for a rebuilt row.
     */
    no_org_roles: number;
    /** The archived release the roles come from; null when they were read live. */
    archived_release: string | null;
    /** false when neither the live CMS record nor the archive supplied the role list. */
    roles_read: boolean;
    /** CMS answered that it has no record, and no archived release has one either. */
    no_record: boolean;
    /** false when some roles, or a practice one names, could not be read: no list here proves there is none. */
    complete: boolean;
    /** CMS holds more roles than were read. */
    partly_read: boolean;
    medicare_read: boolean;
    /** The removal-request list could not be read, so no affiliation is shown. */
    withheld: boolean;
  };
  /** A source of this fact was not read whole, so an empty one is unknown, not "none". */
  unread: { specialty: boolean; cms_locations: boolean; cms: boolean; nppes: boolean; clinician_file: boolean };
  locations: PlaceFact[];
  /** Places on the CMS record or in NPPES that `locations` does not hold. */
  other_places: SourcedPlace[];
  locations_source: string;
  /** The "Details on the record" rows. */
  details: DetailRow[];
}

function streetOf(a: Res | null | undefined): string {
  return a ? arr(a.line).map(str).filter(Boolean).join(', ') : '';
}
const sameText = (a: string | null, b: string): boolean =>
  !!a && !!b && a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The numbers of a kind on a role, a location or a record, once each. */
function numbersOf(r: Res, system: 'phone' | 'fax'): string[] {
  const values = arr(r.telecom).filter(isRes).filter((t) => t.system === system).map((t) => numberText(str(t.value)));
  return [...new Set(values.filter((v): v is string => !!v))];
}

function givenOf(n: Res): string | null {
  const g = arr(n.given).find((x) => typeof x === 'string' && x.trim());
  return typeof g === 'string' ? g.trim() : null;
}

function latestDigest(profile: ProviderProfile): DigestRow | null {
  return profile.digest.checked && profile.digest.rows.length
    ? profile.digest.rows[profile.digest.rows.length - 1]
    : null;
}

/** NUCC-shaped codes on the CMS record, in its order; the record's own display text wins. */
function cmsTaxonomy(resource: Res, roles: Res[]): Map<string, { text: string; license_only: boolean }> {
  const out = new Map<string, { text: string; license_only: boolean }>();
  const take = (cc: unknown, onLicense: boolean) => {
    for (const co of isRes(cc) ? arr(cc.coding).filter(isRes) : []) {
      const code = str(co.code);
      if (!code || !NUCC.test(code)) continue;
      const seen = out.get(code);
      if (!seen) out.set(code, { text: taxonomyText(code, str(co.display)), license_only: onLicense });
      else if (!onLicense) seen.license_only = false;
    }
  };
  for (const q of arr(resource.qualification)) if (isRes(q)) take(q.code, arr(q.identifier).length > 0);
  for (const r of roles) for (const s of arr(r.specialty)) take(s, false);
  return out;
}

/** The NPI a Reference carries in its own identifier, when it is one. */
function refNpi(v: unknown): string | null {
  const id = isRes(v) && isRes(v.identifier) ? str(v.identifier.value) : null;
  return id && isValidNpi(id) ? id : null;
}

/** An address for mail or bills only, so not a place to go to. */
export const isMail = (a: { type?: unknown; use?: unknown }): boolean => a.type === 'postal' || a.use === 'billing';

/** The addresses someone can go to: physical ones first, then work ones, then the rest in order. */
export function siteAddresses<A extends { type?: unknown; use?: unknown }>(addresses: A[]): A[] {
  const rank = (a: A) => (a.type === 'physical' || a.type === 'both' ? 0 : a.use === 'work' ? 1 : 2);
  return addresses.filter((a) => !isMail(a)).sort((a, b) => rank(a) - rank(b));
}

/** A CMS location as shown. The address is '' when the record has none. */
export function placeFact(l: Res): PlaceFact {
  const addr = isRes(l.address) ? l.address : null;
  const nm = str(l.name);
  // A name that only repeats the street, with or without its suite line, adds nothing.
  const isStreet = [streetOf(addr), str(arr(addr?.line)[0]) ?? ''].some((street) => sameText(nm, street));
  const [phone = null, ...other_phones] = numbersOf(l, 'phone');
  return {
    name: nm && !isStreet ? readableName(nm, 'organization') : null,
    address: fmtAddress(addr) ?? '',
    phone,
    other_phones,
    fax: numbersOf(l, 'fax').join(', ') || null,
    active: l.status !== 'inactive' && l.status !== 'suspended',
    status: str(l.status),
    role_since: [],
  };
}

const activeFirst = <P extends PlaceFact>(places: P[]): P[] => [...places].sort((a, b) => Number(b.active) - Number(a.active));

/** The places an organization manages, active first. */
export const managedPlaces = (locations: Res[]): PlaceFact[] => activeFirst(locations.map(placeFact));

function organizationType(resource: Res): string | null {
  for (const t of arr(resource.type).filter(isRes)) {
    const coding = arr(t.coding).find(isRes);
    const shown = (isRes(coding) ? str(coding.display) : null) ?? str(t.text);
    if (shown) return shown;
  }
  return null;
}

const addressOnly = (a: Res): PlaceFact => ({ name: null, address: fmtAddress(a) ?? '', phone: null, other_phones: [], fax: null, active: true, status: null, role_since: [] });

/** Start dates of the roles that list a location: of its active roles when it has any, else of all of them. */
function roleStarts(l: Res, roles: Res[]): string[] {
  const there = roles.filter((r) => refIds(r.location).includes(String(l.id)));
  const active = there.filter((r) => r.active !== false);
  const days = (active.length ? active : there)
    .map((r) => (isRes(r.period) ? str(r.period.start)?.slice(0, 10) : null))
    .filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d));
  return [...new Set(days)].sort();
}

/** Which phone goes beside the location shown, and what to call it. */
const PHONE_LABEL: Record<string, string> = {
  'Practice location in NPPES': 'Phone in NPPES',
  'A location it manages': 'Phone there',
};
function headerPhone(
  live: { kind: string; resource: Res } | null,
  shown: PlaceFact | null,
  placeLabel: string,
): { phone: string | null; phone_label: string } {
  const own = live ? (numbersOf(live.resource, 'phone')[0] ?? null) : null;
  // An organization's own number says more than one of its locations' numbers.
  if (shown?.phone && !(own && live?.kind === 'organization')) {
    return { phone: shown.phone, phone_label: PHONE_LABEL[placeLabel] ?? 'Phone' };
  }
  return { phone: own, phone_label: 'Phone on the record' };
}

/** What a role says about itself: "Active; since 2019-03-01; Family Medicine (207Q00000X); phone ...". */
function roleDetail(role: Res): string | null {
  const period = isRes(role.period) ? role.period : {};
  const day = (v: unknown) => str(v)?.slice(0, 10);
  const [start, end, phone, fax] = [day(period.start), day(period.end), numbersOf(role, 'phone').join(', '), numbersOf(role, 'fax').join(', ')];
  const specialties = [...cmsTaxonomy({}, [role])].map(([code, t]) => specialtyText({ code, text: t.text, notes: [] }));
  const parts = [role.active === true && 'Active', start && `since ${start}`, end && `until ${end}`, ...specialties, phone && `phone ${phone}`, fax && `fax ${fax}`];
  return parts.filter(Boolean).join('; ') || null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const orgKey = (npi: string | null | undefined, name: string | null | undefined): string | null =>
  npi && /^\d{10}$/.test(npi) ? `npi:${npi}` : name ? `name:${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}` : null;

/** The parent a digest entry names, as the page prints it; null when it names none or does not say. */
function parentText(o: DigestRoleOrg, release: string): string | null {
  const name = typeof o.parent_name === 'string' ? str(o.parent_name) : null;
  if (!name) return null;
  const npi = typeof o.parent_npi === 'string' && /^\d{10}$/.test(o.parent_npi) ? o.parent_npi : null;
  return `part of ${readableName(name, 'organization')}${npi ? ` (NPI ${npi})` : ''}, per CMS's file of ${release}`;
}
const startOf = (o: DigestRoleOrg): string | null =>
  typeof o.period_start === 'string' && ISO_DAY.test(o.period_start.slice(0, 10)) ? o.period_start.slice(0, 10) : null;

/** Each organization's newest digest entry with a parent: organization key to its text. */
function parentsByOrg(rows: DigestRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of [...rows].reverse()) {
    for (const o of r.role_orgs ?? []) {
      const key = orgKey(o.org_npi, o.org_name);
      const text = key && !out.has(key) ? parentText(o, r.release_date) : null;
      if (key && text) out.set(key, text);
    }
  }
  return out;
}

/**
 * Organizations listed in the archived releases and not among `current`.
 * `rows` are oldest first and have been through the removal list.
 */
function previousAffiliations(rows: DigestRow[], current: Set<string>): Extract<PreviousAffiliations, { checked: true }> | null {
  const seen = new Map<string, PreviousAffiliation>();
  const releases: string[] = [];
  for (const r of rows) {
    if (!r.role_orgs) return null; // a row whose role list could not be read: the list cannot be told
    releases.push(r.release_date);
    for (const o of r.role_orgs) {
      const key = orgKey(o.org_npi, o.org_name);
      const nameKey = orgKey(null, o.org_name);
      if (!key || current.has(key) || (nameKey && current.has(nameKey))) continue;
      const name = o.org_name ? readableName(o.org_name, 'organization') : null;
      const npi = o.org_npi && /^\d{10}$/.test(o.org_npi) ? o.org_npi : null;
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, { name, npi, first_release: r.release_date, last_release: r.release_date, since: startOf(o), parent: parentText(o, r.release_date) });
        continue;
      }
      if (r.release_date > prev.last_release) {
        prev.last_release = r.release_date;
        prev.since = startOf(o);
        prev.parent = parentText(o, r.release_date);
      } else if (r.release_date === prev.last_release) {
        prev.since ??= startOf(o);
        prev.parent ??= parentText(o, r.release_date);
      }
      prev.name = name ?? prev.name;
      prev.npi ??= npi;
    }
  }
  const all = [...seen.values()].sort((a, b) => b.last_release.localeCompare(a.last_release) || (a.name ?? '').localeCompare(b.name ?? ''));
  // Every item: the page shows the first PREVIOUS_MAX, the verify sheet all of them.
  return { checked: true, items: all, total: all.length, releases: [...new Set(releases)].sort() };
}

export function buildProfileView(profile: ProviderProfile): ProfileView {
  const { cms, nppes } = profile;
  const live = cms.checked && cms.found ? cms : null;
  const latest = latestDigest(profile);
  const archive = !live && profile.record_source.kind === 'archive' ? latest : null;
  const nppesOk = nppes.checked && nppes.found ? nppes : null;
  const individual = profile.kind === 'individual';
  const person = live?.kind === 'individual' ? live : null;
  const org = live?.kind === 'organization' ? live : null;

  // ---- name ----
  let name = '';
  let cmsListed: string | null = null;
  let names: Res[] = [];
  if (individual) {
    if (live) names = arr(live.resource.name).filter(isRes);
    else if (archive?.names) {
      names = archive.names.map((n) => ({ use: n.use, family: n.family, given: n.given }));
    }
    const picked = pickedName(names);
    const shown = picked ? [givenOf(picked), str(picked.family)].filter(Boolean).join(' ') : '';
    if (shown) {
      const check = nppesOk
        ? crossCheck(
            { shownFamily: picked ? str(picked.family) : null, shownGiven: picked ? givenOf(picked) : null, names: names as NdhName[], addresses: [], taxonomyCodes: [], recordLastUpdated: null },
            nppes,
          )
        : null;
      const head = headlineName(shown, check);
      name = head.name;
      if (head.source === 'nppes_match' && head.name !== shown) cmsListed = readableName(shown, 'individual');
    } else if (nppesOk) {
      name = [nppesOk.name.first, nppesOk.name.last].filter(Boolean).join(' ');
    }
  } else if (live) {
    name = str(live.resource.name) ?? '';
  } else if (archive?.names?.[0]?.family) {
    name = archive.names[0].family ?? '';
  }
  if (!name && nppesOk) name = (individual ? [nppesOk.name.first, nppesOk.name.last].filter(Boolean).join(' ') : nppesOk.organization_name) ?? '';
  name = name ? readableName(name, profile.kind) : `NPI ${profile.npi}`;

  const credentials = individual
    ? mergeCredentials(nppesOk?.credential, ...(person ? recordCredentials(person.resource) : []), ...(latest?.credentials ?? []))
    : [];
  // NPPES holds the credential the provider chose to go by; the rest are in the list further down.
  const credential = individual
    ? headingCredentials(nppesOk?.credential, person ? person.resource : null, latest?.credentials ?? []).map((c) => c.label).join(', ') || null
    : null;

  // ---- specialty ----
  const primary = individual ? nppesOk?.primary_taxonomy ?? null : null;
  const onRecord = person ? cmsTaxonomy(person.resource, person.roles) : new Map<string, { text: string; license_only: boolean }>();
  // An archived row holds codes without text: show each code, with its name when the site knows it.
  if (individual && archive) for (const c of archive.taxonomy_codes ?? []) if (!onRecord.has(c)) onRecord.set(c, { text: taxonomyText(c), license_only: false });
  const codes = [...onRecord].map(([code, t]) => ({ code, ...t }));
  const registryFirst = primary ?? (individual ? nppesOk?.taxonomies?.[0] : null) ?? null;
  const cmsHead = codes.find((s) => s.code === primary?.code) ?? codes.find((s) => !s.license_only) ?? codes[0] ?? null;
  const headSpecialty = cmsHead?.text ?? (registryFirst ? taxonomyText(registryFirst.code, registryFirst.desc) : null);
  const specialty_code = cmsHead ? cmsHead.code : registryFirst?.code ?? null;
  // An archived row is a past release of the CMS file, and is named as one.
  const cmsSource = archive ? `the CMS directory release ${archive.release_date}` : 'the CMS directory';
  const specialty_source: string | null = cmsHead ? cmsSource : registryFirst ? 'NPPES' : null;
  // Only a record whose roles were all read can be said to lack a specialty.
  const wholeRecord = person?.roles_read === 'whole';
  const registryCodes = [...(nppesOk?.taxonomies ?? []), ...(primary ? [primary] : [])].filter((t, i, all) => all.findIndex((o) => o.code === t.code) === i);
  const primaryCode = nppesOk?.primary_taxonomy?.code ?? registryCodes.find((t) => 'primary' in t && t.primary)?.code;
  const specialties: SpecialtyFact[] = [
    ...codes.map((s) => ({ code: s.code, text: s.text, notes: s.license_only ? ['named only on a license'] : [] })),
    ...registryCodes
      .filter((t) => !onRecord.has(t.code))
      .map((t) => ({ code: t.code, text: taxonomyText(t.code, t.desc), notes: individual && wholeRecord ? ['in NPPES but not in the CMS record'] : [] })),
  ].map((s) => (s.code === primaryCode ? { ...s, notes: ['primary in NPPES', ...s.notes] } : s));

  // ---- locations ----
  let locations: PlaceFact[] = [];
  let locations_source = '';
  let place_label = individual ? 'Practice location' : 'Address';
  let mailOnly = false;
  const own: Res[] = live
    ? arr(live.resource.address).filter(isRes)
    : (archive?.addresses ?? []).map((a) => ({ use: a.use, type: a.type, line: a.line, city: a.city, state: a.state, postalCode: a.postal_code }));
  const recordSource = live ? 'the CMS directory, read live' : `the ${archive?.release_date} release of the CMS file`;
  // Places named by a role, when at least one role there is active.
  const onActiveRole = (l: Res) => {
    const there = (person?.roles ?? []).filter((r) => refIds(r.location).includes(String(l.id)));
    return !there.length || there.some((r) => r.active !== false);
  };
  const roleLocations = activeFirst(
    (person?.locations ?? []).map((l) => ({ ...placeFact(l), role_since: roleStarts(l, person?.roles ?? []), on_active_role: onActiveRole(l) })).filter((p) => p.address),
  );
  /** Addresses `locations` or the header already show, so "other addresses" does not repeat them. */
  const listed = new Set<string>(person?.locations.map((l) => (isRes(l.address) ? addressKey(l.address) : '')));
  let shown: PlaceFact | null = roleLocations.find((p) => p.active && p.on_active_role) ?? null;
  // City and state of the place shown, set with the place so both describe the same address.
  type Geo = { city: string | null; state: string | null; zip: string | null; source: string };
  const geoOf = (a: Res | null | undefined, source: string): Geo => {
    const st = a ? str(a.state) : null;
    // FHIR says postalCode, the NPPES reader postal_code. Five digits or nothing; ZIPs stay strings.
    const zip = a ? (str(a.postalCode) ?? str(a.postal_code))?.match(/^\s*(\d{5})/)?.[1] ?? null : null;
    return { city: a ? str(a.city) : null, state: st && /^[A-Za-z]{2}$/.test(st) ? st.toUpperCase() : null, zip, source };
  };
  const locAddress = (l: Res): Res | null => (isRes(l.address) ? l.address : null);
  let shownGeo: Geo | null = null;
  if (shown) {
    const at = shown.address;
    const l = (person?.locations ?? []).find((x) => placeFact(x).address === at);
    shownGeo = geoOf(l ? locAddress(l) : null, cmsSource);
  }
  if (roleLocations.length) {
    locations = roleLocations.map(({ on_active_role: _r, ...p }) => p);
    locations_source = recordSource;
  }
  const sites = siteAddresses(own).map(addressOnly).filter((p) => p.address);
  if (!locations.length && sites.length) {
    locations = individual ? sites : sites.slice(0, 1);
    locations_source = recordSource;
    for (const a of individual ? siteAddresses(own) : siteAddresses(own).slice(0, 1)) listed.add(addressKey(a));
  }
  if (!shown && sites[0]) {
    shown = sites[0];
    shownGeo = geoOf(siteAddresses(own).find((a) => addressOnly(a).address === sites[0].address), cmsSource);
  }
  const registry = nppesOk?.practice_location ?? null;
  const registryPlace = registry && {
    ...addressOnly({ line: registry.line, city: registry.city, state: registry.state, postal_code: registry.postal_code }),
    phone: fmtPhone(registry.phone),
    fax: fmtPhone(registry.fax),
  };
  if (registryPlace?.address) {
    if (!shown) {
      shown = registryPlace;
      shownGeo = geoOf(registry as unknown as Res, 'NPPES');
      place_label = 'Practice location in NPPES';
    }
    if (!locations.length) {
      locations = [registryPlace];
      locations_source = 'NPPES (the practice location)';
      listed.add(addressKey({ ...registry }));
    }
  }
  if (!shown && org) {
    shown = managedPlaces(org.locations.items).find((p) => p.address && p.active) ?? null;
    if (shown) {
      const at = shown.address;
      shownGeo = geoOf(org.locations.items.map(locAddress).find((a) => fmtAddress(a) === at), cmsSource);
      place_label = 'A location it manages';
    }
  }
  if (!shown) {
    // Only an address for mail is left. It is shown for what it is.
    shown = own.map(addressOnly).find((p) => p.address) ?? null;
    if (shown) {
      // An address for mail is not a place: no city, state or source is claimed for it.
      shownGeo = null;
      place_label = 'Address on the record';
      mailOnly = true;
    }
  }
  const recordName = live ? 'CMS directory' : `CMS file, ${archive?.release_date}`;
  const other_places = mergePlaces(
    [
      { source: recordName, addresses: siteAddresses(own) },
      { source: 'NPPES', addresses: [registry, ...(nppesOk?.other_practice_locations ?? [])] },
    ],
    listed,
  );
  const mail = mergePlaces([
    { source: recordName, addresses: own.filter(isMail) },
    // A phone filed with a mail address is in the list of numbers.
    { source: 'NPPES', addresses: nppesOk?.mailing_address ? [{ ...nppesOk.mailing_address, phone: null }] : [] },
  ]);

  // ---- affiliations ----
  const items: AffiliationFact[] = [];
  let unnamed = 0;
  const unreadOrgs = new Set<string>();
  let rolesRead = false;
  // Roles of an archived row built before 2026-12-19 that name no organization (see the archive loop below).
  let noOrgRoles = 0;
  const noRecord = cms.checked && !cms.found && profile.digest.checked && profile.digest.rows.length === 0;
  if (person) {
    rolesRead = person.roles_read !== 'unread';
    for (const role of person.roles) {
      const ref = isRes(role.organization) ? str((role.organization as Res).reference) : null;
      const record = person.organizations.find((o) => orgKeys(ref).some((k) => orgKeys(o.id).includes(k)));
      let orgName = isRes(role.organization) ? str((role.organization as Res).display) : null;
      if (!orgName) orgName = str(record?.name);
      if (!orgName) {
        if (ref) unreadOrgs.add(ref);
        // An organization given only by its NPI is counted. A role that names neither an organization nor its NPI
        // is not an affiliation and is not counted: since 2026-12-10 most such roles are network memberships.
        else if (refNpi(role.organization)) unnamed += 1;
        continue;
      }
      items.push({
        name: readableName(orgName, 'organization'),
        source: 'CMS directory role',
        npi: [...orgKeys(ref), ...(record ? resourceNpis(record) : [])].find(isValidNpi) ?? null,
        detail: roleDetail(role),
        inactive: role.active === false,
        file_note: null,
        parent: null,
      });
    }
  } else if (individual && archive?.role_orgs) {
    rolesRead = true;
    for (const [i, r] of archive.role_orgs.entries()) {
      if (!r.org_name) {
        if (r.org_npi) unreadOrgs.add(r.org_npi);
        // An entry with neither a name nor an NPI never vanishes. A rebuilt row writes the parent_npi key on every
        // entry (period_start can be absent from a role) and holds no network-only roles, so the entry is a practice
        // the release does not name; unnamed_org numbers the distinct references, so two roles at one organization
        // count once, and an entry without it counts alone. A row built before then cannot tell an organization the
        // release does not resolve from a network membership, so its entry counts only as a role that names none.
        else if ('parent_npi' in r) unreadOrgs.add(typeof r.unnamed_org === 'number' ? `unnamed:${r.unnamed_org}` : `noref:${i}`);
        else noOrgRoles += 1;
      } else {
        const since = startOf(r);
        items.push({ name: readableName(r.org_name, 'organization'), source: 'CMS directory role', npi: r.org_npi, detail: since ? `since ${since}` : null, inactive: r.active === false, file_note: null, parent: null });
      }
    }
  }
  if (person && latest?.role_orgs) {
    // The newest file can name organizations the live answer leaves out. They are listed as that file's, and nothing else here reads them.
    const whole = person.roles_read === 'whole' && unreadOrgs.size === 0;
    const note = `In the ${latest.release_date} CMS file${whole ? ", not in today's live record" : "; today's live record was not read in full"}`;
    const known = new Set<string>();
    const key = (name: string) => `name:${name.toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
    for (const r of person.roles) for (const k of orgKeys(isRes(r.organization) ? r.organization.reference : null)) known.add(k);
    for (const o of person.organizations) for (const n of resourceNpis(o)) known.add(n);
    for (const i of items) known.add(key(i.name));
    for (const r of latest.role_orgs) {
      if (!r.org_name || (r.org_npi && known.has(r.org_npi)) || known.has(key(r.org_name))) continue;
      if (r.org_npi) known.add(r.org_npi);
      known.add(key(r.org_name));
      const since = startOf(r);
      items.push({ name: readableName(r.org_name, 'organization'), source: 'CMS directory role', npi: r.org_npi, detail: since ? `since ${since}` : null, inactive: r.active === false, file_note: note, parent: null });
    }
  }
  const groups = latest?.medicare_groups ?? [];
  for (const g of groups) {
    if (!g.org_name) continue;
    const where = [g.city && readableName(g.city, 'place'), g.state].filter(Boolean).join(', ');
    items.push({
      name: readableName(g.org_name, 'organization'),
      source: 'Medicare clinician file',
      npi: null,
      detail: [where, g.specialty && readableName(g.specialty, 'place')].filter(Boolean).join('; ') || null,
      inactive: false,
      file_note: null,
      parent: null,
    });
  }
  // A role's organization with a parent in the archive says so, from the newest release that names one.
  const digestRows = profile.digest.checked ? profile.digest.rows : [];
  const parents = parentsByOrg(digestRows);
  for (const i of items) {
    if (i.source !== 'CMS directory role') continue;
    i.parent = (i.npi && parents.get(`npi:${i.npi}`)) || parents.get(orgKey(null, i.name) ?? '') || null;
  }
  let previous: PreviousAffiliations | null = null;
  if (individual) {
    // Only against a current list read in full, or an organization still listed would read as a former one.
    // An archived entry with only an NPI is still current, by that NPI; one with neither cannot be matched to anything.
    const unreadNpis = [...unreadOrgs].filter((k) => /^\d{10}$/.test(k));
    const currentWhole = person
      ? person.roles_read === 'whole' && unreadOrgs.size === 0
      : !!archive?.role_orgs && unreadNpis.length === unreadOrgs.size && noOrgRoles === 0;
    if (!profile.digest.checked || profile.affiliations_withheld || !currentWhole) previous = { checked: false };
    else {
      const current = new Set<string>();
      for (const i of items) {
        if (i.source !== 'CMS directory role') continue;
        for (const k of [orgKey(i.npi, null), orgKey(null, i.name)]) if (k) current.add(k);
      }
      // Organizations the current record gives by NPI alone are current too.
      for (const n of [...unreadNpis, ...(person?.roles ?? []).map((r) => refNpi(r.organization))]) {
        const k = n && orgKey(n, null);
        if (k) current.add(k);
      }
      // An archived profile's current list is its newest release; it is not "previous".
      previous = previousAffiliations(archive ? digestRows.filter((r) => r.release_date !== archive.release_date) : digestRows, current) ?? { checked: false };
    }
  }

  // ---- other record facts ----
  const languages: string[] = [];
  if (live && individual) {
    for (const c of arr(live.resource.communication)) {
      if (!isRes(c) || !isRes(c.language)) continue;
      const l = c.language;
      const t = str(l.text) ?? (isRes(arr(l.coding)[0]) ? str((arr(l.coding)[0] as Res).display) : null);
      if (t && !languages.includes(t)) languages.push(t);
    }
  }
  const unread = {
    specialty: !cms.checked || !nppes.checked || (!!person && person.roles_read !== 'whole'),
    cms_locations: !cms.checked || (!!person && person.locations_read !== 'whole'),
    cms: !cms.checked,
    nppes: !nppes.checked,
    clinician_file: !profile.digest.checked,
  };
  // A row without its group list is one that could not be read or was withheld.
  const groupsRead = profile.digest.checked && latest?.medicare_groups !== null;
  const archived = !!archive && cms.checked;
  const phone = headerPhone(live, shown, place_label);
  const details = buildDetails({
    profile,
    resource: live?.resource ?? null,
    names,
    gender: live ? str(live.resource.gender) : (archive?.gender ?? null),
    nppes: nppesOk,
    shownName: name,
    specialties,
    credentials,
    languages,
    telehealth: individual ? latest?.telehealth ?? null : null,
    medicareSpecialties: [...new Set(groups.map((g) => str(g.specialty)).filter((x): x is string => !!x))],
    mail,
    otherPlaces: other_places,
    headerPhone: phone.phone,
    unread: {
      cms: unread.cms,
      nppes: unread.nppes,
      roles: !!person && person.roles_read !== 'whole',
      places: person ? person.locations_read !== 'whole' : !!org && !(org.locations.checked && org.locations.complete),
      clinician_file: unread.clinician_file,
      groups: !groupsRead,
    },
    archived,
  });

  return {
    previous_affiliations: previous,
    header: {
      name,
      cms_listed_name: cmsListed,
      credential,
      specialty: headSpecialty,
      location: shown?.address ?? null,
      // The phone of the location shown, never another place's. The record's own
      // number is labelled as the record's.
      ...phone,
      unread: !cms.checked || !nppes.checked || (!!person && person.locations_read !== 'whole') || (!!org && !org.locations.checked),
      archived,
      location_label: place_label,
      mail_only: mailOnly,
      organization_type: org ? organizationType(org.resource) : null,
      organization_type_source: org && organizationType(org.resource) ? cmsSource : null,
      city: shownGeo?.city ?? null,
      state: shownGeo?.state ?? null,
      place_source: shownGeo?.city && shownGeo.state ? shownGeo.source : null,
      zip: shownGeo?.city && shownGeo.state ? shownGeo.zip : null,
      specialty_code,
      specialty_source,
    },
    affiliations: { items, unnamed_roles: unnamed, unread_orgs: unreadOrgs.size, no_org_roles: noOrgRoles, archived_release: archive?.release_date ?? null, roles_read: rolesRead && !profile.affiliations_withheld, no_record: noRecord, complete: person ? person.roles_read === 'whole' && unreadOrgs.size === 0 : rolesRead && unreadOrgs.size === 0 && noOrgRoles === 0, partly_read: person?.roles_read === 'part', medicare_read: groupsRead, withheld: profile.affiliations_withheld },
    unread,
    locations,
    locations_source,
    other_places,
    details,
  };
}
