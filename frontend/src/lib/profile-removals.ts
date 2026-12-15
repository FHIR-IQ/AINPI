/**
 * What leaves a profile before anyone sees it: people and organizations removed
 * on request, and every tax identifier. Runs once over the CMS record, the
 * NPPES answer and the archived rows, because a name can come back through any
 * of them. The result must look the same as if the sources had never listed
 * what was removed: a list or an object emptied here goes with its key.
 */
import { resourceNpis, UNREAD_LIST, type CmsIndividual, type CmsOrganization, type CmsPerson, type CmsRecord } from '@/lib/cms-fhir';
import type { NppesDetail } from '@/lib/nppes-crosscheck';
import type { DigestLookup, DigestRow } from '@/lib/provider-digest';
import { npisIn } from '@/lib/suppression';

/** The id in a reference or on a resource, as written and without an `Organization-` prefix. */
export function orgKeys(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  const last = value.replace(/^.*\//, '');
  const bare = last.replace(/^Organization-/, '');
  return bare === last ? [last] : [last, bare];
}

const PEOPLE_MAX = 50;
type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const refOf = (v: unknown): unknown => (isRes(v) ? v.reference : undefined);
/** The ids a field points to; a field holds one reference or a list of them. */
export const refIds = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).map(refOf).filter((r): r is string => typeof r === 'string').map((r) => r.replace(/^.*\//, ''));

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '');

/** Titles, suffixes, credentials and company forms, which one record of a name carries and another does not. */
const NOT_A_NAME = new Set(
  'dr mr mrs ms prof jr sr ii iii iv md do dds dmd dpm dc od phd psyd np fnp dnp pa rn aprn crna cnm lcsw lpc pt dpt ot slp pc pllc llc inc'.split(' '),
);

/**
 * Words of a business name. A removed person's NPI can be filed under one, and
 * "Family Care Clinic" must not hide every family clinic.
 */
const BUSINESS = new Set(
  ('office clinic clinics center centre medical medicine health healthcare care dental dentistry family practice practices group associates ' +
    'services hospital pharmacy therapy physicians wellness counseling psychiatry psychology pediatrics surgery surgical orthopedics chiropractic').split(' '),
);

const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'prof']);

/**
 * The words of a person's name, first name first when a comma says which is
 * which, without titles, initials and credentials. "Do" and "Pa" are also
 * surnames, so when that leaves one word the name is taken as written, less
 * the credentials after it. Fewer than two words is not a name to look for.
 */
function nameWords(person: string): string[] {
  const isName = (w: string) => w.length > 1 && !NOT_A_NAME.has(w);
  const written = (s: string) => words(plain(s)).filter((w) => !BUSINESS.has(w));
  const [last, ...rest] = person.split(',').map(written);
  const given = rest.flat();
  const all = given.some(isName) ? [...given, ...last] : [...last, ...given];
  const names = all.filter(isName);
  if (names.length > 1) return names;
  const left = all.filter((w) => w.length > 1 && !TITLES.has(w));
  while (left.length > 2 && NOT_A_NAME.has(left[left.length - 1])) left.pop();
  return left.length > 1 ? left : [];
}

/**
 * The part of an e-mail address before the @ holds both names, in either order,
 * with anything or nothing between them: sam.roe, roe_sam, samroe, samaroe. A
 * short pair must be the whole run of letters, or "An Li" is found in "franklin".
 */
function spellsName(local: string, name: string[]): boolean {
  const runs = plain(local).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const [a, b] = [name[0], name[name.length - 1]];
  if (runs.includes(a) && runs.includes(b)) return true;
  const joined = [a + b, b + a, name.join(''), b + name.slice(0, -1).join('')];
  const whole = new RegExp(`^(?:${a}\\p{L}?${b}|${b}\\p{L}?${a})$`, 'u');
  return runs.some((run) => {
    // A title or credential can be run together with the name.
    const bare = [run, ...[...NOT_A_NAME].flatMap((t) => [run.startsWith(t) ? run.slice(t.length) : '', run.endsWith(t) ? run.slice(0, -t.length) : ''])];
    return bare.some((r) => joined.includes(r) || whole.test(r)) || (a.length + b.length >= 6 && joined.some((j) => run.includes(j)));
  });
}

/** The text carries both the first and the last word of the person's name. The domain of an e-mail address does not count. */
function namesPerson(value: unknown, person: string): boolean {
  if (typeof value !== 'string') return false;
  const name = nameWords(person);
  if (!name.length) return false;
  const has = new Set(words(plain(value.replace(/@\S+/g, ' '))));
  if (has.has(name[0]) && has.has(name[name.length - 1])) return true;
  return [...value.matchAll(/([^\s@<>():,;]+)@/g)].some((m) => spellsName(m[1], name));
}

/** A resource without the fields, or the entries of a list field, that hold a hidden NPI. */
function withoutNpis(resource: Res, hidden: Set<string>): Res {
  const holds = (v: unknown) => npisIn(v).some((n) => hidden.has(n));
  const out: Res = {};
  for (const [k, v] of Object.entries(resource)) {
    if (!Array.isArray(v)) {
      if (!holds(v)) out[k] = v;
      continue;
    }
    const left = v.filter((x) => !holds(x));
    if (left.length || !v.length) out[k] = left;
  }
  return out;
}

type Named = (v: unknown) => boolean;

/** Some text in it, at whatever depth, carries a removed person's name. */
const carriesName = (v: unknown, named: Named): boolean =>
  named(v) || (Array.isArray(v) ? v : isRes(v) ? Object.values(v) : []).some((x) => carriesName(x, named));

/**
 * A copy without the text that carries a removed person's name, at whatever
 * depth. A phone, e-mail or identifier goes as a whole entry, and a list or an
 * object emptied here goes with its key.
 */
function withoutNames(r: Res, named: Named, keep: string[] = []): Res {
  const empty = (v: unknown) => (Array.isArray(v) ? !v.length : isRes(v) && !Object.keys(v).length);
  const gone = (v: unknown) => named(v) || (isRes(v) && named(v.value));
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.filter((x) => !gone(x)).map((x) => [x, walk(x)]).filter(([x, y]) => empty(x) || !empty(y)).map(([, y]) => y);
    return isRes(v) ? withoutNames(v, named) : v;
  };
  const out: Res = {};
  for (const [k, v] of Object.entries(r)) {
    if (keep.includes(k)) {
      out[k] = v;
      continue;
    }
    if (gone(v)) continue;
    const left = walk(v);
    if (empty(v) || !empty(left)) out[k] = left;
  }
  return out;
}

/** A location without the NPIs, names and manager that belong to someone removed. */
function scrubPlace(l: Res, hidden: Set<string>, named: Named, hiddenIds: Set<string> = new Set()): Res {
  const out = withoutNpis(l, hidden);
  if (orgKeys(refOf(out.managingOrganization)).some((k) => hiddenIds.has(k))) delete out.managingOrganization;
  return withoutNames(out, named);
}

const TAX_SYSTEM = /(^|[^a-z])(ein|tin|itin|ssn)([^a-z]|$)|2\.16\.840\.1\.113883\.4\.[14]$/i;
const TAX_TYPES = new Set(['TAX', 'EIN', 'EN', 'TIN', 'ITIN', 'SS', 'SSN']);

/** An identifier that is a tax or social security number, by its system, its type, or how it is written. */
function isTaxId(v: unknown): boolean {
  if (!isRes(v) || typeof v.value !== 'string') return false;
  if (typeof v.system === 'string' && TAX_SYSTEM.test(v.system)) return true;
  if (/^\d{3}-\d{2}-\d{4}$/.test(v.value.trim())) return true;
  const coding = isRes(v.type) && Array.isArray(v.type.coding) ? v.type.coding : [];
  return coding.some((c) => isRes(c) && typeof c.code === 'string' && TAX_TYPES.has(c.code.toUpperCase()));
}

/** A copy without any tax identifier, at whatever depth. CMS puts a hash of one on organizations. */
function withoutTaxIds<T>(v: T): T {
  if (Array.isArray(v)) return v.filter((x) => !isTaxId(x)).map(withoutTaxIds) as T;
  if (!isRes(v)) return v;
  const out: Res = {};
  for (const [k, x] of Object.entries(v)) {
    if (isTaxId(x)) continue;
    const left = withoutTaxIds(x);
    if (!(Array.isArray(left) && !left.length && (x as unknown[]).length)) out[k] = left;
  }
  return out as T;
}

/** Contacts are named people with no NPI, so no removal could reach them. They are left out for everyone. */
const withoutContact = ({ contact: _contact, ...rest }: Res): Res => rest;

/**
 * A person's record without the organizations hidden by a removal request, or
 * without any organization when the list could not be read. An organization is
 * hidden by its id, by any of its NPI identifiers (ids are a mix of NPIs and
 * other ids), or by a name that carries a removed person's. Its roles go too,
 * and with them the places and addresses only those roles point to. `npis`
 * holds the NPIs of everything hidden, for the archived rows.
 */
function scrubIndividual(cms: CmsIndividual, hidden: Set<string> | null, named: Named): { cms: CmsIndividual; npis: Set<string> | null } {
  if (!hidden) {
    const locations = cms.locations.map(({ name: _n, alias: _a, description: _d, managingOrganization: _m, ...rest }) => rest);
    return { cms: { ...cms, roles: [], organizations: [], locations, endpoints: [], roles_read: 'unread' }, npis: null };
  }
  const hiddenIds = new Set<string>(hidden);
  const display = (r: Res): unknown => (isRes(r.organization) ? r.organization.display : undefined);
  for (const r of cms.roles) if (named(display(r))) for (const k of orgKeys(refOf(r.organization))) hiddenIds.add(k);
  const organizations = cms.organizations.filter((o) => {
    const ids = [...orgKeys(o.id), ...resourceNpis(o)];
    const isHidden = named(o.name) || ids.some((k) => hiddenIds.has(k));
    if (isHidden) for (const k of ids) hiddenIds.add(k);
    return !isHidden;
  });
  const npis = new Set([...hiddenIds].filter((k) => /^\d{10}$/.test(k)));
  const isHiddenRef = (v: unknown) => orgKeys(refOf(v)).some((k) => hiddenIds.has(k));
  const isGone = (r: Res) => isHiddenRef(r.organization) || named(display(r));
  const roles = cms.roles.filter((r) => !isGone(r));
  const goneRoles = cms.roles.filter(isGone);
  const only = (field: string) => {
    const kept = new Set(roles.flatMap((r) => refIds(r[field])));
    return new Set(goneRoles.flatMap((r) => refIds(r[field])).filter((id) => !kept.has(id)));
  };
  const [goneLocations, goneEndpoints] = [only('location'), only('endpoint')];
  const withheld = new Set<string>();
  const endpoints = cms.endpoints.filter((e) => {
    if (!isHiddenRef(e.managingOrganization) && !carriesName(e, named)) return !goneEndpoints.has(String(e.id));
    withheld.add(String(e.id));
    return false;
  });
  // A role must not keep pointing to an address that was withheld, or it reads as one that could not be read.
  const withoutWithheld = (r: Res): Res => {
    if (!refIds(r.endpoint).some((id) => withheld.has(id))) return r;
    const { endpoint, ...rest } = r;
    const left = (Array.isArray(endpoint) ? endpoint : []).filter((e) => !refIds(e).some((id) => withheld.has(id)));
    return left.length ? { ...r, endpoint: left } : rest;
  };
  return {
    cms: {
      ...cms,
      roles: roles.map((r) => withoutNames(withoutWithheld(r), named, ['practitioner'])),
      organizations: organizations.map((o) => withoutNames(withoutContact(o), named)),
      locations: cms.locations.filter((l) => !goneLocations.has(String(l.id))).map((l) => scrubPlace(l, npis, named, hiddenIds)),
      endpoints,
    },
    npis,
  };
}

/**
 * An organization's record without anyone removed on request. Whole lists are
 * counted again, a longer list is cut to 50 after the removal so it is not
 * short, and a longer list that leaves nobody to show reads like one that was
 * not read. Nothing here may say that something was dropped.
 *
 * `removed` is the individual list and applies to people. `hidden` holds
 * confirmed removals only and applies to organization and location data: the
 * fields that hold such an NPI, and free text that carries the person's name.
 * The organization's own legal name stays.
 */
function scrubOrganization(cms: CmsOrganization, removed: Set<string>, hidden: Set<string>): { cms: CmsOrganization; named: Named } {
  const gone: string[] = [];
  const confirmed: string[] = [];
  const left: CmsPerson[] = [];
  for (const { npis_on_record, ...person } of cms.staff.items) {
    const on = (list: Set<string>) => [person.npi, ...(npis_on_record ?? [])].some((n) => n !== null && list.has(n));
    if (person.name && on(hidden)) confirmed.push(person.name);
    if (!on(removed)) left.push(person);
    else if (person.name) gone.push(person.name);
  }
  // The same person can be listed again without an NPI.
  const people = left.filter((p) => p.npi !== null || !gone.some((g) => namesPerson(p.name, g)));

  const { checked, complete, total } = cms.staff;
  const nobodyYet = checked && !complete && people.length === 0;
  const staff = nobodyYet
    ? UNREAD_LIST
    : { checked, complete, total: complete ? people.length : total, items: complete ? people : people.slice(0, PEOPLE_MAX) };

  const named: Named = (v) => confirmed.some((c) => namesPerson(v, c));
  const resource = withoutNames(withoutContact(withoutNpis(cms.resource, hidden)), named, ['name']);
  return {
    cms: {
      ...cms,
      resource,
      staff,
      locations: { ...cms.locations, items: cms.locations.items.map((l) => scrubPlace(l, hidden, named)) },
      partial: cms.partial || nobodyYet,
    },
    named,
  };
}

export interface ProfileSources {
  cms: CmsRecord;
  nppes: NppesDetail;
  digest: DigestLookup;
}

/**
 * `removed`: everyone on the removal list. `hidden`: confirmed removals, which
 * also hide organization data, or null when that list could not be read: then no
 * affiliation is kept at all.
 */
export function applyRemovals(s: ProfileSources, removed: Set<string>, hidden: Set<string> | null): ProfileSources {
  const live = s.cms.checked && s.cms.found ? withoutTaxIds(s.cms) : null;
  const rows = s.digest.checked ? s.digest.rows : [];

  if (live?.kind === 'organization') {
    const out = scrubOrganization(live, removed, hidden ?? removed);
    return { cms: out.cms, nppes: scrubNppes(s.nppes, out.named), digest: withRows(s.digest, scrubRows(rows, hidden, out.named)) };
  }

  // The one removed can be listed again without an NPI, so the name is screened too, from wherever it is known.
  const names = new Set<string>();
  if (hidden) {
    const add = (v: unknown) => typeof v === 'string' && v.trim() && names.add(v);
    for (const o of live?.organizations ?? []) {
      if (orgKeys(o.id).some((k) => hidden.has(k)) || resourceNpis(o).some((n) => hidden.has(n))) add(o.name);
    }
    for (const r of live?.roles ?? []) if (npisIn(r.organization).some((n) => hidden.has(n)) && isRes(r.organization)) add(r.organization.display);
    for (const e of live?.endpoints ?? []) if (npisIn(e.managingOrganization).some((n) => hidden.has(n)) && isRes(e.managingOrganization)) add(e.managingOrganization.display);
    for (const o of rows.flatMap((r) => r.role_orgs ?? [])) if (o.org_npi && hidden.has(o.org_npi)) add(o.org_name);
  }
  const named: Named = (v) => [...names].some((n) => namesPerson(v, n));
  // An organization one release files under the person's name is the same one under any other name.
  const orgs = hidden && new Set([...hidden, ...rows.flatMap((r) => r.role_orgs ?? []).flatMap((o) => (o.org_npi && named(o.org_name) ? [o.org_npi] : []))]);
  const person = live ? scrubIndividual(live, orgs, named) : null;
  return {
    cms: person ? person.cms : s.cms,
    nppes: s.nppes,
    digest: withRows(s.digest, scrubRows(rows, person ? person.npis : orgs, named)),
  };
}

const withRows = (d: DigestLookup, rows: DigestRow[]): DigestLookup => (d.checked ? { checked: true, rows } : d);

/** An organization's other names and its parent's name are free text, as an alias is. Its legal name stays. */
function scrubNppes(n: NppesDetail, named: Named): NppesDetail {
  if (!(n.checked && n.found)) return n;
  const out = { ...n };
  if (out.organization_other_names) out.organization_other_names = out.organization_other_names.filter((o) => !named(o.name));
  if (named(out.parent_organization_name)) out.parent_organization_name = null;
  return out;
}

/** Both lists name organizations. null is "withheld or not read", never "none". */
function scrubRows(rows: DigestRow[], hidden: Set<string> | null, named: Named): DigestRow[] {
  return rows.map((r) => ({
    ...r,
    role_orgs: (hidden && r.role_orgs?.filter((o) => !(o.org_npi && hidden.has(o.org_npi)) && !named(o.org_name))) ?? null,
    medicare_groups: (hidden && r.medicare_groups?.filter((g) => !named(g.org_name))) ?? null,
  }));
}
