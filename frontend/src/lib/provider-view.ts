/**
 * What the profile page and the verify sheet show, derived once from a
 * `ProviderProfile`. Pure; no I/O. CMS text is untrusted: everything here is
 * returned as strings to be rendered as text, and `safeHttpsUrl` is the only
 * way a value becomes an href.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { DigestRow } from '@/lib/provider-digest';
import { pickedName } from '@/lib/picked-name';
import { NUCC_TAXONOMY } from '@/lib/nucc-taxonomy';
import taxonomyNames from '@/data/taxonomy-names.json';
import { crossCheck, headlineName, type NdhName } from '@/lib/nppes-crosscheck';
import { readableName } from '@/lib/readable-name';

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const NUCC = /^[0-9]{3}[A-Z0-9]{6}X$/;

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

/** (305) 555-0100 when the value has exactly ten digits; anything else is left as written. */
export function fmtPhone(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : v;
}

/** 71040-4916 when the value has exactly nine digits; anything else is left as written. */
export function fmtZip(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, '');
  return d.length === 9 ? `${d.slice(0, 5)}-${d.slice(5)}` : v;
}

/** A bare nine-digit run inside free text is a ZIP+4 (used for archived address text). */
export function tidyZips(text: string): string {
  return text.replace(/\b(\d{5})(\d{4})\b/g, '$1-$2');
}

/** Display text for a taxonomy code: the known name when the site has one, else the bare code. */
export function taxonomyText(code: string, display?: string | null): string {
  const known =
    display ??
    NUCC_TAXONOMY.find((t) => t.code === code)?.display ??
    (taxonomyNames as Record<string, string>)[code] ??
    null;
  return known ? known : `Taxonomy code ${code}`;
}
export function taxonomyTextWithCode(code: string): string {
  const known = NUCC_TAXONOMY.find((t) => t.code === code)?.display;
  return known ? `${known} (${code})` : `Taxonomy code ${code}`;
}

/** Shown for a fact whose source was not read. "Not listed" is only for one that was. */
export const NOT_READ = 'Could not be read just now';

export interface PlaceFact {
  name: string | null;
  address: string;
  phone: string | null;
  /** false when the record marks the location inactive. */
  active: boolean;
  /** true when the record carries a status for this location at all. */
  has_status: boolean;
}
export interface AffiliationFact {
  name: string;
  source: 'CMS directory role' | 'Medicare clinician file';
  detail: string | null;
  inactive: boolean;
}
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
    /** What the location shown is: an organization often lists no address of its own. */
    location_label: string;
    /** Organizations only, e.g. "Healthcare Provider"; null when not stated. */
    organization_type: string | null;
  };
  affiliations: {
    items: AffiliationFact[];
    unnamed_roles: number;
    /** Distinct organizations a role references whose record was not returned. */
    unread_orgs: number;
    /** The archived release the roles come from; null when they were read live. */
    archived_release: string | null;
    /** false when neither the live CMS record nor the archive supplied the role list. */
    roles_read: boolean;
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
  specialties: string[];
  locations: PlaceFact[];
  locations_source: string;
  license_states_cms: string[];
  license_states_nppes: string[];
  credentials: string[];
  languages: string[];
  /** `null`: not stated. */
  telehealth: boolean | null;
}

function fmtAddress(a: Res | null | undefined): string | null {
  if (!a) return null;
  const line = arr(a.line).map(str).filter(Boolean).join(', ');
  const city = str(a.city);
  const state = str(a.state);
  const zip = fmtZip(str(a.postalCode) ?? str(a.postal_code));
  const tail = [state, zip].filter(Boolean).join(' ');
  const out = [line, city, tail].filter(Boolean).join(', ');
  return out || null;
}

function streetOf(a: Res | null | undefined): string {
  return a ? arr(a.line).map(str).filter(Boolean).join(', ') : '';
}
const sameText = (a: string | null, b: string): boolean =>
  !!a && !!b && a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');

function phoneOf(r: Res | null | undefined): string | null {
  if (!r) return null;
  for (const t of arr(r.telecom)) {
    if (isRes(t) && t.system === 'phone') {
      const v = str(t.value);
      if (v) return fmtPhone(v);
    }
  }
  return null;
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

/** NUCC-shaped codes with their text, by code; the record's own display text wins. */
function cmsTaxonomy(resource: Res, roles: Res[]): Map<string, string> {
  const out = new Map<string, string>();
  const take = (cc: unknown) => {
    if (!isRes(cc)) return;
    for (const co of arr(cc.coding)) {
      if (!isRes(co)) continue;
      const code = str(co.code);
      if (code && NUCC.test(code) && !out.has(code)) out.set(code, taxonomyText(code, str(co.display)));
    }
  };
  for (const q of arr(resource.qualification)) if (isRes(q)) take(q.code);
  for (const r of roles) for (const s of arr(r.specialty)) take(s);
  return out;
}

function cmsLicenseStates(resource: Res): string[] {
  const out = new Set<string>();
  for (const q of arr(resource.qualification)) {
    if (!isRes(q) || arr(q.identifier).length === 0) continue;
    const ref = isRes(q.issuer) ? str(q.issuer.reference) : null;
    const m = ref ? /State-([A-Za-z]{2})$/.exec(ref) : null;
    if (m) out.add(m[1].toUpperCase());
  }
  return [...out].sort();
}

/** The address an organization is at, not where its bills go: physical, else work, else the first. */
function physicalAddress<A extends { type?: unknown; use?: unknown }>(addresses: A[]): A | null {
  return (
    addresses.find((a) => a.type === 'physical' || a.type === 'both') ??
    addresses.find((a) => a.use === 'work') ??
    addresses[0] ??
    null
  );
}

/** A CMS location as shown. The address is '' when the record has none. */
export function placeFact(l: Res): PlaceFact {
  const addr = isRes(l.address) ? l.address : null;
  const nm = str(l.name);
  // A name that only repeats the street, with or without its suite line, adds nothing.
  const isStreet = [streetOf(addr), str(arr(addr?.line)[0]) ?? ''].some((street) => sameText(nm, street));
  return {
    name: nm && !isStreet ? readableName(nm, 'organization') : null,
    address: fmtAddress(addr) ?? '',
    phone: phoneOf(l),
    active: l.status !== 'inactive' && l.status !== 'suspended',
    has_status: typeof l.status === 'string',
  };
}

const activeFirst = (places: PlaceFact[]): PlaceFact[] => [...places].sort((a, b) => Number(b.active) - Number(a.active));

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

function digestAddress(a: DigestRow['addresses']): PlaceFact[] {
  return (a ?? [])
    .map((x) => ({
      name: null,
      address: fmtAddress({ line: x.line, city: x.city, state: x.state, postalCode: x.postal_code }) ?? '',
      phone: null,
      active: true,
      has_status: false,
    }))
    .filter((p) => p.address);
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
  const own = live ? phoneOf(live.resource) : null;
  // An organization's own number says more than one of its locations' numbers.
  if (shown?.phone && !(own && live?.kind === 'organization')) {
    return { phone: shown.phone, phone_label: PHONE_LABEL[placeLabel] ?? 'Phone' };
  }
  return { phone: own, phone_label: 'Phone on the record' };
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
  if (individual) {
    let names: Res[] = [];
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

  const credential = individual
    ? nppesOk?.credential ?? (latest?.credentials?.length ? latest.credentials.join(', ') : null)
    : null;

  // ---- specialty ----
  const byCode = new Map<string, string>();
  if (individual) {
    if (person) for (const [c, t] of cmsTaxonomy(person.resource, person.roles)) byCode.set(c, t);
    // An archived row holds codes without text: show each code, with its name when the site knows it.
    if (archive) for (const c of archive.taxonomy_codes ?? []) if (!byCode.has(c)) byCode.set(c, taxonomyText(c));
    const prim = nppesOk?.primary_taxonomy;
    if (prim && !byCode.has(prim.code)) byCode.set(prim.code, taxonomyText(prim.code, prim.desc));
  }
  const specialties = [...byCode.values()];

  // ---- locations ----
  let locations: PlaceFact[] = [];
  let locations_source = '';
  let place_label = individual ? 'Practice location' : 'Address';
  if (live) {
    locations = (person ? person.locations.map(placeFact) : []).filter((p) => p.address);
    if (!locations.length) {
      const own = arr(live.resource.address).filter(isRes);
      const shown = individual ? own : [physicalAddress(own)].filter(isRes);
      locations = shown
        .map((a) => ({ name: null, address: fmtAddress(a) ?? '', phone: null, active: true, has_status: false }))
        .filter((p) => p.address);
    }
    locations_source = 'the CMS directory, read live';
  } else if (archive) {
    const own = archive.addresses ?? [];
    const main = physicalAddress(own);
    locations = digestAddress(individual ? own : main && [main]);
    locations_source = `the ${archive.release_date} release of the CMS file`;
  }
  if (!locations.length && nppesOk?.practice_location) {
    const p = nppesOk.practice_location;
    const address = fmtAddress({ line: p.line, city: p.city, state: p.state, postal_code: p.postal_code });
    if (address) {
      locations = [{ name: null, address, phone: fmtPhone(p.phone), active: true, has_status: false }];
      locations_source = 'NPPES (the practice location)';
      if (!individual) place_label = 'Practice location in NPPES';
    }
  }
  if (!locations.length && org) {
    locations = managedPlaces(org.locations.items).filter((p) => p.address && p.active).slice(0, 1);
    if (locations.length) place_label = 'A location it manages';
  }
  locations = activeFirst(locations);
  const firstActive = locations.find((l) => l.active) ?? null;

  // ---- affiliations ----
  const items: AffiliationFact[] = [];
  let unnamed = 0;
  const unread = new Set<string>();
  let rolesRead = false;
  if (person) {
    rolesRead = person.roles_read !== 'unread';
    for (const role of person.roles) {
      const ref = isRes(role.organization) ? str((role.organization as Res).reference) : null;
      let orgName = isRes(role.organization) ? str((role.organization as Res).display) : null;
      if (!orgName && ref) {
        const id = ref.replace(/^.*\//, '');
        const found = person.organizations.find((o) => o.id === id);
        orgName = found ? str(found.name) : null;
      }
      if (!orgName) {
        if (ref) unread.add(ref);
        else unnamed += 1;
        continue;
      }
      items.push({ name: readableName(orgName, 'organization'), source: 'CMS directory role', detail: null, inactive: role.active === false });
    }
  } else if (individual && archive?.role_orgs) {
    rolesRead = true;
    for (const r of archive.role_orgs) {
      if (!r.org_name) {
        if (r.org_npi) unread.add(r.org_npi);
        else unnamed += 1;
      } else items.push({ name: readableName(r.org_name, 'organization'), source: 'CMS directory role', detail: null, inactive: r.active === false });
    }
  }
  const groups = latest?.medicare_groups ?? [];
  for (const g of groups) {
    if (!g.org_name) continue;
    const where = [g.city, g.state].filter(Boolean).join(', ');
    items.push({
      name: readableName(g.org_name, 'organization'),
      source: 'Medicare clinician file',
      detail: [where, g.specialty].filter(Boolean).join('; ') || null,
      inactive: false,
    });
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
  const creds = individual
    ? [...new Set([...(nppesOk?.credential ? [nppesOk.credential] : []), ...(latest?.credentials ?? [])])]
    : [];

  return {
    header: {
      name,
      cms_listed_name: cmsListed,
      credential,
      specialty: specialties[0] ?? null,
      location: firstActive?.address ?? null,
      // The phone of the location shown, never another place's. The record's own
      // number is labelled as the record's.
      ...headerPhone(live, firstActive, place_label),
      location_label: place_label,
      organization_type: org ? organizationType(org.resource) : null,
    },
    affiliations: { items, unnamed_roles: unnamed, unread_orgs: unread.size, archived_release: archive?.release_date ?? null, roles_read: rolesRead && !profile.affiliations_withheld, complete: person ? person.roles_read === 'whole' && unread.size === 0 : rolesRead, partly_read: person?.roles_read === 'part', medicare_read: profile.digest.checked, withheld: profile.affiliations_withheld },
    unread: {
      specialty: !cms.checked || !nppes.checked || (!!person && person.roles_read !== 'whole'),
      cms_locations: !cms.checked || (!!person && person.locations_read !== 'whole'),
      cms: !cms.checked,
      nppes: !nppes.checked,
      clinician_file: !profile.digest.checked,
    },
    specialties,
    locations,
    locations_source,
    license_states_cms: live && individual ? cmsLicenseStates(live.resource) : [],
    license_states_nppes: nppesOk && individual ? [...nppesOk.license_states].sort() : [],
    credentials: creds,
    languages,
    telehealth: individual ? latest?.telehealth ?? null : null,
  };
}
