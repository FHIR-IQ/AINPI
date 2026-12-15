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

/** Titles, suffixes and credentials, which one record of a name carries and another does not. */
const NOT_A_NAME = new Set(
  'dr mr mrs ms prof jr sr ii iii iv md do dds dmd dpm dc od phd psyd np fnp dnp pa rn aprn crna cnm lcsw lpc pt dpt ot slp'.split(' '),
);

/**
 * The text carries both the first and the last word of the person's name. The
 * name is tried as written and without titles and initials, because "Do" and
 * "Pa" are also surnames.
 */
function namesPerson(value: unknown, person: string): boolean {
  if (typeof value !== 'string') return false;
  const has = new Set(words(value));
  const written = words(person);
  return [written, written.filter((w) => w.length > 1 && !NOT_A_NAME.has(w))].some(
    (name) => name.length > 1 && has.has(name[0]) && has.has(name[name.length - 1]),
  );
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

function withoutAliases(r: Res, named: Named): Res {
  if (!Array.isArray(r.alias)) return r;
  const { alias, ...rest } = r;
  const left = (alias as unknown[]).filter((v) => !named(v));
  return left.length || !(alias as unknown[]).length ? { ...r, alias: left } : rest;
}

/** A location without the NPIs, names and manager that belong to someone removed. */
function scrubPlace(l: Res, hidden: Set<string>, named: Named, hiddenIds: Set<string> = new Set()): Res {
  const out = withoutNpis(l, hidden);
  for (const field of ['name', 'description']) if (named(out[field])) delete out[field];
  const manager = out.managingOrganization;
  if (orgKeys(refOf(manager)).some((k) => hiddenIds.has(k))) delete out.managingOrganization;
  else if (isRes(manager) && named(manager.display)) {
    const { display: _display, ...rest } = manager;
    if (Object.keys(rest).length) out.managingOrganization = rest;
    else delete out.managingOrganization;
  }
  return withoutAliases(out, named);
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

/**
 * A person's record without the organizations hidden by a removal request, or
 * without any organization when the list could not be read. Organization ids are
 * a mix of NPIs and other ids, so an organization is hidden when its id or any of
 * its NPI identifiers is in the set. Its roles go too, and with them the places
 * and addresses only those roles point to.
 */
function scrubIndividual(cms: CmsIndividual, hidden: Set<string> | null, named: Named): CmsIndividual {
  if (!hidden) {
    const locations = cms.locations.map(({ name: _n, alias: _a, description: _d, managingOrganization: _m, ...rest }) => rest);
    return { ...cms, roles: [], organizations: [], locations, endpoints: [], roles_read: 'unread' };
  }
  const hiddenIds = new Set<string>(hidden);
  const organizations = cms.organizations.filter((o) => {
    const ids = orgKeys(o.id);
    const isHidden = ids.some((k) => hidden.has(k)) || resourceNpis(o).some((n) => hidden.has(n));
    if (isHidden) for (const k of ids) hiddenIds.add(k);
    return !isHidden;
  });
  const isHiddenRef = (v: unknown) => orgKeys(refOf(v)).some((k) => hiddenIds.has(k));
  const roles = cms.roles.filter((r) => !isHiddenRef(r.organization));
  const goneRoles = cms.roles.filter((r) => isHiddenRef(r.organization));
  const only = (field: string) => {
    const kept = new Set(roles.flatMap((r) => refIds(r[field])));
    return new Set(goneRoles.flatMap((r) => refIds(r[field])).filter((id) => !kept.has(id)));
  };
  const [goneLocations, goneEndpoints] = [only('location'), only('endpoint')];
  const ownedByHidden = new Set<string>();
  const endpoints = cms.endpoints.filter((e) => {
    if (!isHiddenRef(e.managingOrganization)) return !goneEndpoints.has(String(e.id));
    ownedByHidden.add(String(e.id));
    return false;
  });
  // A role must not keep pointing to an address that was withheld, or it reads as one that could not be read.
  const withoutOwned = (r: Res): Res => {
    if (!refIds(r.endpoint).some((id) => ownedByHidden.has(id))) return r;
    const { endpoint, ...rest } = r;
    const left = (Array.isArray(endpoint) ? endpoint : []).filter((e) => !refIds(e).some((id) => ownedByHidden.has(id)));
    return left.length ? { ...r, endpoint: left } : rest;
  };
  return {
    ...cms,
    roles: roles.map(withoutOwned),
    organizations: organizations.map((o) => withoutAliases(o, named)),
    locations: cms.locations.filter((l) => !goneLocations.has(String(l.id))).map((l) => scrubPlace(l, hidden, named, hiddenIds)),
    endpoints,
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
  // Contacts are named people with no NPI, so no removal could reach them. They are left out for everyone.
  const { contact: _contact, ...resource } = withoutAliases(withoutNpis(cms.resource, hidden), named);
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
    for (const o of rows.flatMap((r) => r.role_orgs ?? [])) if (o.org_npi && hidden.has(o.org_npi)) add(o.org_name);
  }
  const named: Named = (v) => [...names].some((n) => namesPerson(v, n));
  return {
    cms: live ? scrubIndividual(live, hidden, named) : s.cms,
    nppes: s.nppes,
    digest: withRows(s.digest, scrubRows(rows, hidden, named)),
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

function scrubRows(rows: DigestRow[], hidden: Set<string> | null, named: Named): DigestRow[] {
  return rows.map((r) => ({
    ...r,
    role_orgs: !hidden ? null : r.role_orgs ? r.role_orgs.filter((o) => !(o.org_npi && hidden.has(o.org_npi)) && !named(o.org_name)) : r.role_orgs,
  }));
}
