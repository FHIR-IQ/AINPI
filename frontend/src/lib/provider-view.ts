/**
 * What the profile page and the verify sheet show, derived once from a
 * `ProviderProfile`. Pure; no I/O. CMS text is untrusted: everything here is
 * returned as strings to be rendered as text, and `safeHttpsUrl` is the only
 * way a value becomes an href.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { DigestRow } from '@/lib/provider-digest';
import { crossCheck, headlineName, type NdhName } from '@/lib/nppes-crosscheck';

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

export interface PlaceFact {
  name: string | null;
  address: string;
  phone: string | null;
  /** false when the record marks the location inactive. */
  active: boolean;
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
  };
  affiliations: {
    items: AffiliationFact[];
    unnamed_roles: number;
    /** false when neither the live CMS record nor the archive supplied the role list. */
    roles_read: boolean;
    medicare_read: boolean;
  };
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
  const zip = str(a.postalCode) ?? str(a.postal_code);
  const tail = [state, zip].filter(Boolean).join(' ');
  const out = [line, city, tail].filter(Boolean).join(', ');
  return out || null;
}

function phoneOf(r: Res | null | undefined): string | null {
  if (!r) return null;
  for (const t of arr(r.telecom)) {
    if (isRes(t) && t.system === 'phone') {
      const v = str(t.value);
      if (v) return v;
    }
  }
  return null;
}

function pickedName(names: Res[]): Res | null {
  return (
    names.find((n) => n.use === 'official') ??
    names.find((n) => n.use !== 'old' && n.use !== 'maiden') ??
    names[0] ??
    null
  );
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

function cmsTaxonomyDisplays(resource: Res, roles: Res[]): string[] {
  const out: string[] = [];
  const take = (cc: unknown) => {
    if (!isRes(cc)) return;
    for (const co of arr(cc.coding)) {
      if (!isRes(co)) continue;
      const code = str(co.code);
      const disp = str(co.display);
      if (code && NUCC.test(code) && disp && !out.includes(disp)) out.push(disp);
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

function digestAddress(a: DigestRow['addresses']): PlaceFact[] {
  return (a ?? [])
    .map((x) => ({
      name: null,
      address: fmtAddress({ line: x.line, city: x.city, state: x.state, postalCode: x.postal_code }) ?? '',
      phone: null,
      active: true,
    }))
    .filter((p) => p.address);
}

export function buildProfileView(profile: ProviderProfile): ProfileView {
  const { cms, nppes } = profile;
  const live = cms.checked && cms.found ? cms : null;
  const latest = latestDigest(profile);
  const archive = !live && profile.record_source.kind === 'archive' ? latest : null;
  const nppesOk = nppes.checked && nppes.found ? nppes : null;
  const individual = profile.kind === 'individual';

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
      if (head.source === 'nppes_match' && head.name !== shown) cmsListed = shown;
    } else if (nppesOk) {
      name = [nppesOk.name.first, nppesOk.name.last].filter(Boolean).join(' ');
    }
  } else if (live) {
    name = str(live.resource.name) ?? '';
  } else if (archive?.names?.[0]?.family) {
    name = archive.names[0].family ?? '';
  }
  if (!name && nppesOk) name = (individual ? [nppesOk.name.first, nppesOk.name.last].filter(Boolean).join(' ') : nppesOk.organization_name) ?? '';
  if (!name) name = `NPI ${profile.npi}`;

  const credential = individual
    ? nppesOk?.credential ?? (latest?.credentials?.length ? latest.credentials.join(', ') : null)
    : null;

  // ---- specialty ----
  const specialties = live && individual ? cmsTaxonomyDisplays(live.resource, live.roles) : [];
  if (individual && nppesOk?.primary_taxonomy?.desc && !specialties.includes(nppesOk.primary_taxonomy.desc)) {
    specialties.push(nppesOk.primary_taxonomy.desc);
  }

  // ---- locations ----
  let locations: PlaceFact[] = [];
  let locations_source = '';
  if (live) {
    locations = live.locations
      .map((l) => ({
        name: str(l.name),
        address: fmtAddress(isRes(l.address) ? l.address : null) ?? '',
        phone: phoneOf(l),
        active: l.status !== 'inactive' && l.status !== 'suspended',
      }))
      .filter((p) => p.address);
    if (!locations.length && individual) {
      locations = arr(live.resource.address)
        .filter(isRes)
        .map((a) => ({ name: null, address: fmtAddress(a) ?? '', phone: null, active: true }))
        .filter((p) => p.address);
    }
    locations_source = 'the CMS directory, read live';
  } else if (archive) {
    locations = digestAddress(archive.addresses);
    locations_source = `the ${archive.release_date} release of the CMS file`;
  }
  if (!locations.length && nppesOk?.practice_location) {
    const p = nppesOk.practice_location;
    const address = fmtAddress({ line: p.line, city: p.city, state: p.state, postal_code: p.postal_code });
    if (address) {
      locations = [{ name: null, address, phone: p.phone, active: true }];
      locations_source = 'NPPES (the practice location)';
    }
  }
  locations = [...locations].sort((a, b) => Number(b.active) - Number(a.active));
  const firstActive = locations.find((l) => l.active) ?? null;

  // ---- affiliations ----
  const items: AffiliationFact[] = [];
  let unnamed = 0;
  let rolesRead = false;
  if (individual && live) {
    rolesRead = true;
    for (const role of live.roles) {
      const ref = isRes(role.organization) ? str((role.organization as Res).reference) : null;
      let org = isRes(role.organization) ? str((role.organization as Res).display) : null;
      if (!org && ref) {
        const id = ref.replace(/^.*\//, '');
        const found = live.organizations.find((o) => o.id === id);
        org = found ? str(found.name) : null;
      }
      if (!org) {
        unnamed += 1;
        continue;
      }
      items.push({ name: org, source: 'CMS directory role', detail: null, inactive: role.active === false });
    }
  } else if (individual && archive?.role_orgs) {
    rolesRead = true;
    for (const r of archive.role_orgs) {
      if (!r.org_name) unnamed += 1;
      else items.push({ name: r.org_name, source: 'CMS directory role', detail: null, inactive: r.active === false });
    }
  }
  const groups = latest?.medicare_groups ?? [];
  for (const g of groups) {
    if (!g.org_name) continue;
    const where = [g.city, g.state].filter(Boolean).join(', ');
    items.push({
      name: g.org_name,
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
      phone: (live ? phoneOf(live.resource) : null) ?? firstActive?.phone ?? nppesOk?.practice_location?.phone ?? null,
    },
    affiliations: { items, unnamed_roles: unnamed, roles_read: rolesRead, medicare_read: profile.digest.checked },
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
