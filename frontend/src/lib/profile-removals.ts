/**
 * What leaves a profile before anyone sees it: people and organizations removed
 * on request, every tax identifier, and a social security number typed into a
 * name. Runs once over the CMS record, the
 * NPPES answer and the archived rows, because a name can come back through any
 * of them. The result must look the same as if the sources had never listed
 * what was removed: a list or an object emptied here goes with its key.
 */
import { resourceNpis, UNREAD_LIST, type CmsIndividual, type CmsOrganization, type CmsPerson, type CmsRecord } from '@/lib/cms-fhir';
import type { NppesAddress, NppesDetail, NppesName } from '@/lib/nppes-crosscheck';
import type { DigestLookup, DigestRoleOrg, DigestRow } from '@/lib/provider-digest';
import { npisIn } from '@/lib/suppression';
import { hasDashedSsn, withoutSsn } from '@/lib/ssn';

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

/** Lower-case words without accents. Dotted letters are one word: "M.D." is md. "&" is "and". */
const words = (s: string): string[] =>
  s.normalize('NFD').replace(/\p{M}/gu, '').replace(/&/g, ' and ').replace(/(^|[^\p{L}\p{N}])((?:\p{L}\.){2,})/gu, (_m, before: string, letters: string) => `${before}${letters.replace(/\./g, '')} `)
    .toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const setOf = (s: string) => new Set(s.split(' '));

const TITLES = setOf('dr mr mrs ms prof');
const SUFFIXES = setOf('jr sr ii iii iv');
const CREDENTIALS = setOf('md do dds dmd dpm dc od phd psyd np fnp dnp pa rn aprn crna cnm lcsw lpc pt dpt ot slp');
const LEGAL = setOf('llc inc incorporated pc pllc pa ltd limited corp corporation co company lp llp');
/** What one record of a person's name carries and another does not. */
const NOT_A_NAME = new Set([...TITLES, ...SUFFIXES, ...CREDENTIALS, ...LEGAL]);

/** Words of a business name. With one of these and no credential, a name is not read as a person's. */
const BUSINESS = setOf(
  'office offices clinic clinics center centers centre medical medicine health healthcare care dental dentistry family practice practices group associates ' +
    'services hospital pharmacy therapy physicians wellness counseling psychiatry psychology pediatrics surgery surgical orthopedics chiropractic ' +
    'laboratory laboratories imaging radiology rehabilitation hospice ambulance and of the',
);

const STREET = setOf('street st avenue ave boulevard blvd road rd drive parkway pkwy highway hwy lane ln plaza way square');
/** Words of a place named in someone's honor: "Martin Luther King Community Hospital" is not Martin King's. */
const HONORS = new Set([...STREET, ...setOf('hospital hospitals community memorial center centers centre health healthcare system school university college county foundation institute campus library')]);

/**
 * A removed name to look for. A person's is looked for inside other text, by
 * its first and last word. Any other name counts only as the whole text.
 */
type Removed = { person: true; first: string; last: string; middle: string[] } | { person: false; whole: string };

/**
 * A person's name as its parts, first name first when a comma says which is
 * which. "Do" and "Pa" are also surnames, so when the rest leaves one word the
 * name is taken as written, less the credentials after it. null when it has
 * fewer than two words.
 */
function personParts(name: string, skip: Set<string> = new Set()): Removed | null {
  const isName = (w: string) => w.length > 1 && !NOT_A_NAME.has(w);
  const [last, ...rest] = name.split(',').map((part) => words(part).filter((w) => !skip.has(w)));
  const given = rest.flat();
  const all = given.some(isName) ? [...given, ...last] : [...last, ...given];
  let names = all.filter(isName);
  if (names.length < 2) {
    names = all.filter((w) => w.length > 1 && !TITLES.has(w));
    while (names.length > 2 && NOT_A_NAME.has(names[names.length - 1])) names.pop();
  }
  if (names.length < 2) return null;
  return { person: true, first: names[0], last: names[names.length - 1], middle: [...names.slice(1, -1), ...all.filter((w) => w.length === 1)] };
}

const wholeName = (s: string): string => {
  const w = words(s);
  while (w.length > 1 && LEGAL.has(w[w.length - 1])) w.pop();
  return w.join(' ');
};

/** The name a removed NPI is filed under as an organization: a person's, or a business's. */
function filedName(name: string): Removed {
  const w = words(name);
  const credential = w.some((x) => (CREDENTIALS.has(x) && !LEGAL.has(x)) || x === 'dr') && !w.includes('of');
  // Generic words never count, not even as a whole name: "Medical Center" is many places.
  if (w.every((x) => BUSINESS.has(x) || LEGAL.has(x))) return { person: false, whole: '' };
  const person = credential || !w.some((x) => BUSINESS.has(x)) ? personParts(name, credential ? BUSINESS : undefined) : null;
  return person ?? { person: false, whole: wholeName(name) };
}

const isInitial = (w: string) => /^\p{L}$/u.test(w);

/** Words that may stand between a first and a last name: initials, "Jr", the middle names known, and one that is not when `unknown`. */
function isMiddle(between: string[], middle: string[], unknown: boolean): boolean {
  let left = unknown ? 1 : 0;
  return between.every((w) => {
    if (isInitial(w) || SUFFIXES.has(w) || middle.some((m) => m === w || (m.length === 1 && w.startsWith(m)))) return true;
    return left-- > 0 && !NOT_A_NAME.has(w) && !BUSINESS.has(w) && !/\d/.test(w);
  });
}

/** Where the person's name stands in these words, in either order: its first and its last position. */
function findPerson(text: string[], p: Extract<Removed, { person: true }>, unknown: boolean): [number, number] | null {
  for (let i = 0; i < text.length; i++) {
    const other = text[i] === p.first ? p.last : text[i] === p.last ? p.first : null;
    if (!other) continue;
    for (let j = i + 1; j < text.length && j <= i + 4; j++) if (text[j] === other && isMiddle(text.slice(i + 1, j), p.middle, unknown)) return [i, j];
  }
  return null;
}

/** The text is the name and nothing else but titles, initials, credentials and legal forms. */
function isWholeName(s: string, r: Removed, unknown: boolean): boolean {
  if (!r.person) return !!r.whole && wholeName(s) === r.whole;
  const text = words(s);
  const at = findPerson(text, r, unknown);
  return !!at && text.every((w, i) => (i >= at[0] && i <= at[1]) || isInitial(w) || NOT_A_NAME.has(w));
}

/**
 * The part of an e-mail address before the @ is the person's two names in
 * either order, with a separator, a middle initial, digits or a credential and
 * nothing else attached: sam.roe, roe_sam, samaroe, drsamroe, samroemd2.
 * "joannlee" is not Ann Lee.
 */
function spellsName(local: string, p: Extract<Removed, { person: true }>): boolean {
  const runs = words(local.replace(/[\d_]+/g, ' '));
  if (findPerson(runs, p, false)) return true;
  const [a, b, m] = [p.first, p.last, p.middle.join('')];
  const after = [...CREDENTIALS, ...SUFFIXES, ...LEGAL].join('|');
  const run = new RegExp(`^(?:${[...TITLES].join('|')}|md|dds|dmd)?(?:${a}\\p{L}?${b}|${b}\\p{L}?${a}|${a}${m}${b}|${b}${a}${m})(?:${after}){0,3}$`, 'u');
  return runs.some((r) => run.test(r));
}

const EMAIL = /([^\s@<>():,;]+)@\S*/g;
const isStreet = (s: string): boolean => /^\s*\d/.test(s) && words(s).some((w) => STREET.has(w));

/** The text carries the removed name. The domain of an e-mail address does not count, and a street is not a name. */
function carries(value: unknown, r: Removed): boolean {
  if (typeof value !== 'string') return false;
  if (!r.person) return isWholeName(value, r, false);
  if ([...value.matchAll(EMAIL)].some((m) => spellsName(m[1], r))) return true;
  if (isStreet(value)) return false;
  const text = words(value.replace(EMAIL, ' ; '));
  const at = findPerson(text, r, !text.some((w) => HONORS.has(w)));
  // "Martin King Blvd" is a street with or without a number.
  return !!at && !STREET.has(text.slice(at[1] + 1).find((w) => !SUFFIXES.has(w)) ?? '');
}

/** Both are names of people. */
const samePerson = (value: string | null, name: string): boolean => {
  const p = personParts(name);
  return !!p && carries(value, p);
};

/** What the removed names take out of a text, and out of one line of an address. */
interface Screen {
  named: (v: unknown) => boolean;
  /** The line as it may be shown, or null when it was a removed name. */
  line: (s: string) => string | null;
}

function screenFor(names: (Removed | null)[]): Screen {
  const removed = names.filter((r): r is Removed => !!r);
  const line = (s: string): string | null => {
    const [, lead, rest] = /^(\s*(?:c\s*\/\s*o|attn|attention|dr)\b[\s:.,-]*)?([\s\S]*)$/i.exec(s)!;
    const care = !!lead && !/^\s*dr/i.test(lead);
    const is = (part: string) => removed.some((r) => isWholeName(part, r, care));
    if (is(rest)) return null;
    if (!lead) return s;
    // The name comes first, and a suite or a street can follow it on the same line.
    const ends = [...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}.'’-]+/gu)].map((m) => m.index + m[0].length);
    const end = ends.filter((e) => is(rest.slice(0, e))).pop();
    if (end === undefined) return s;
    const after = rest.slice(end);
    // "Dr Martin King Blvd" is a street.
    if (!care && words(after.split(/[,;\d]/)[0]).some((w) => STREET.has(w))) return s;
    return after.replace(/^[\s,;:.-]+/, '') || null;
  };
  return { named: (v) => removed.some((r) => carries(v, r)), line };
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

/** Some text in it, at whatever depth, carries a removed name. */
const carriesName = (v: unknown, named: Screen['named']): boolean =>
  named(v) || (Array.isArray(v) ? v : isRes(v) ? Object.values(v) : []).some((x) => carriesName(x, named));

const empty = (v: unknown) => (Array.isArray(v) ? !v.length : isRes(v) && !Object.keys(v).length);

/** An address without the lines that are a removed name. A street, a city or a state is never read as a name. */
function withoutNamedLines(address: unknown, line: Screen['line']): unknown {
  if (Array.isArray(address)) return address.map((a) => withoutNamedLines(a, line)).filter((a, i) => empty(address[i]) || !empty(a));
  if (!isRes(address)) return address;
  const out: Res = {};
  for (const [k, v] of Object.entries(address)) {
    const lines = k === 'line' && Array.isArray(v) ? v.map((l) => (typeof l === 'string' ? line(l) : l)).filter((l) => l !== null) : null;
    if (lines) {
      if (lines.length || empty(v)) out[k] = lines;
    } else if ((k === 'line' || k === 'text') && typeof v === 'string') {
      const left = v.split('\n').map(line).filter((l) => l !== null);
      if (left.length) out[k] = left.join('\n');
    } else out[k] = v;
  }
  return out;
}

/**
 * A copy without the text that carries a removed name, at whatever depth. A
 * phone, e-mail or identifier goes as a whole entry, and a list or an object
 * emptied here goes with its key.
 */
function withoutNames(r: Res, screen: Screen, keep: string[] = []): Res {
  const gone = (v: unknown) => screen.named(v) || (isRes(v) && screen.named(v.value));
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.filter((x) => !gone(x)).map((x) => [x, walk(x)]).filter(([x, y]) => empty(x) || !empty(y)).map(([, y]) => y);
    return isRes(v) ? withoutNames(v, screen) : v;
  };
  const out: Res = {};
  for (const [k, v] of Object.entries(r)) {
    if (keep.includes(k)) {
      out[k] = v;
      continue;
    }
    if (k !== 'address' && gone(v)) continue;
    const left = k === 'address' ? withoutNamedLines(v, screen.line) : walk(v);
    if (empty(v) || !empty(left)) out[k] = left;
  }
  return out;
}

/** A resource without the NPIs, names and the one link (a manager, a parent) that belong to someone removed. */
function scrubLinked(r: Res, link: 'managingOrganization' | 'partOf', hidden: Set<string>, screen: Screen, hiddenIds: Set<string> = hidden): Res {
  const out = withoutNpis(r, hidden);
  if (orgKeys(refOf(out[link])).some((k) => hiddenIds.has(k))) delete out[link];
  return withoutNames(out, screen);
}

/** What these references call an organization that is hidden by its id or an NPI. */
const hiddenDisplays = (links: unknown[], hidden: Set<string>, hiddenIds: Set<string> = hidden): string[] =>
  links.flatMap((v) => {
    if (!isRes(v) || typeof v.display !== 'string' || !v.display.trim()) return [];
    return orgKeys(v.reference).some((k) => hiddenIds.has(k)) || npisIn(v).some((n) => hidden.has(n)) ? [v.display] : [];
  });

const TAX_SYSTEM = /(^|[^a-z])(ein|tin|itin|ssn)([^a-z]|$)|2\.16\.840\.1\.113883\.4\.[14]$/i;
const TAX_TYPES = new Set(['TAX', 'EIN', 'EN', 'TIN', 'ITIN', 'SS', 'SSN']);

/** An identifier that is a tax or social security number, by its system or its type, or that holds one written with dashes (no NPI can). */
function isTaxId(v: unknown): boolean {
  if (!isRes(v) || typeof v.value !== 'string') return false;
  if (typeof v.system === 'string' && TAX_SYSTEM.test(v.system)) return true;
  if (hasDashedSsn(v.value)) return true;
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

const nameOrNull = (s: string | null): string | null => (s && withoutSsn(s)) || null;
const HUMAN = ['family', 'given', 'text', 'prefix', 'suffix'];

/** A copy of a CMS resource in which no name holds a social security number: of a person, an organization, a place or a reference. */
function withoutSsnInNames(r: Res): Res {
  const cleaned = (v: unknown): unknown => {
    if (typeof v === 'string') return withoutSsn(v) || undefined;
    if (!Array.isArray(v)) return isRes(v) ? human(v) : v;
    const left = v.map(cleaned).filter((x) => x !== undefined);
    return left.length || !v.length ? left : undefined;
  };
  /** A person's name. With no part left but its use, it is no name. */
  const human = (n: Res): Res | undefined => {
    const out = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, HUMAN.includes(k) ? cleaned(v) : v]).filter(([, v]) => v !== undefined));
    return HUMAN.some((k) => k in out) || !HUMAN.some((k) => k in n) ? out : undefined;
  };
  const walk = (v: unknown): unknown => (Array.isArray(v) ? v.map(walk) : isRes(v) ? withoutSsnInNames(v) : v);
  const out: Res = {};
  for (const [k, v] of Object.entries(r)) {
    // What a reference is called. The words of a code are not a name.
    const isName = k === 'name' || k === 'alias' || (k === 'display' && !('code' in r));
    const left = isName ? cleaned(v) : walk(v);
    if (left !== undefined && (empty(v) || !empty(left))) out[k] = left;
  }
  return out;
}

function withoutSsnInRecord(c: CmsIndividual | CmsOrganization): CmsIndividual | CmsOrganization {
  const all = (list: Res[]) => list.map(withoutSsnInNames);
  if (c.kind === 'individual') {
    return { ...c, resource: withoutSsnInNames(c.resource), roles: all(c.roles), organizations: all(c.organizations), locations: all(c.locations), endpoints: all(c.endpoints) };
  }
  return {
    ...c,
    resource: withoutSsnInNames(c.resource),
    staff: { ...c.staff, items: c.staff.items.map((p) => ({ ...p, name: nameOrNull(p.name) })) },
    locations: { ...c.locations, items: all(c.locations.items) },
  };
}

function withoutSsnInNppes(n: NppesDetail): NppesDetail {
  if (!(n.checked && n.found)) return n;
  const person = (x: NppesName): NppesName => ({ ...x, first: nameOrNull(x.first), middle: nameOrNull(x.middle), last: nameOrNull(x.last) });
  const out = { ...n, name: person(n.name), other_names: n.other_names.map(person).filter((o) => o.first || o.last), organization_name: nameOrNull(n.organization_name) };
  if (out.organization_other_names) out.organization_other_names = out.organization_other_names.flatMap((o) => (withoutSsn(o.name) ? [{ ...o, name: withoutSsn(o.name) }] : []));
  if (out.parent_organization_name) out.parent_organization_name = nameOrNull(out.parent_organization_name);
  return out;
}

/** The history of changes is built from these rows, so it is clean too. */
function withoutSsnInRow(r: DigestRow): DigestRow {
  const org = <T extends { org_name: string | null }>(o: T): T => ({ ...o, org_name: nameOrNull(o.org_name) });
  // A missing parent_name stays missing (unknown). A name that was nothing but a
  // number becomes null, which reads as no parent, as a withheld one does.
  const role = (o: DigestRoleOrg): DigestRoleOrg => {
    const out = o.parent_name ? { ...org(o), parent_name: nameOrNull(o.parent_name) } : org(o);
    // A display name cleaned away leaves the entry as if the reference had named nothing.
    if (out.org_name_from && !out.org_name) delete out.org_name_from;
    return out;
  };
  return {
    ...r,
    names: r.names?.map((n) => ({ ...n, family: nameOrNull(n.family), given: n.given.map(withoutSsn).filter(Boolean) })).filter((n) => n.family || n.given.length) ?? null,
    role_orgs: r.role_orgs?.map(role) ?? null,
    medicare_groups: r.medicare_groups?.map(org) ?? null,
  };
}

/** Contacts are named people with no NPI, so no removal could reach them. They are left out for everyone. */
const withoutContact = ({ contact: _contact, ...rest }: Res): Res => rest;

/**
 * A person's record without the organizations hidden by a removal request, or
 * without any organization when the list could not be read. An organization is
 * hidden by its id, by any of its NPI identifiers (ids are a mix of NPIs and
 * other ids), or by a removed name. Its roles go too,
 * and with them the places and addresses only those roles point to. `npis`
 * holds the NPIs of everything hidden, for the archived rows.
 */
function scrubIndividual(cms: CmsIndividual, hidden: Set<string> | null, screen: Screen): { cms: CmsIndividual; npis: Set<string> | null } {
  if (!hidden) {
    const locations = cms.locations.map(({ name: _n, alias: _a, description: _d, managingOrganization: _m, ...rest }) => rest);
    return { cms: { ...cms, roles: [], organizations: [], locations, endpoints: [], roles_read: 'unread' }, npis: null };
  }
  const { named } = screen;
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
      resource: 'address' in cms.resource ? { ...cms.resource, address: withoutNamedLines(cms.resource.address, screen.line) } : cms.resource,
      roles: roles.map((r) => withoutNames(withoutWithheld(r), screen, ['practitioner'])),
      organizations: organizations.map((o) => scrubLinked(withoutContact(o), 'partOf', npis, screen, hiddenIds)),
      locations: cms.locations.filter((l) => !goneLocations.has(String(l.id))).map((l) => scrubLinked(l, 'managingOrganization', npis, screen, hiddenIds)),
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
function scrubOrganization(cms: CmsOrganization, removed: Set<string>, hidden: Set<string>): { cms: CmsOrganization; screen: Screen } {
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
  const people = left.filter((p) => p.npi !== null || !gone.some((g) => samePerson(p.name, g)));

  const { checked, complete, total } = cms.staff;
  const nobodyYet = checked && !complete && people.length === 0;
  const staff = nobodyYet
    ? UNREAD_LIST
    : { checked, complete, total: complete ? people.length : total, items: complete ? people : people.slice(0, PEOPLE_MAX) };

  const filed = hiddenDisplays([cms.resource.partOf, ...cms.locations.items.map((l) => l.managingOrganization)], hidden);
  const screen = screenFor([...confirmed.map((c) => personParts(c)), ...filed.map(filedName)]);
  const resource = withoutNames(withoutContact(withoutNpis(cms.resource, hidden)), screen, ['name']);
  return {
    cms: {
      ...cms,
      resource,
      staff,
      locations: { ...cms.locations, items: cms.locations.items.map((l) => scrubLinked(l, 'managingOrganization', hidden, screen)) },
      partial: cms.partial || nobodyYet,
    },
    screen,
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
export function applyRemovals(sources: ProfileSources, removed: Set<string>, hidden: Set<string> | null): ProfileSources {
  return screenSources(sources, removed, hidden).sources;
}

/**
 * The same, with the name screen it built, for names a profile takes from
 * elsewhere (the endpoint index): `named(v)` is true for a removed name.
 */
export function screenSources(
  sources: ProfileSources,
  removed: Set<string>,
  hidden: Set<string> | null,
): { sources: ProfileSources; named: (v: unknown) => boolean } {
  const s: ProfileSources = {
    cms: sources.cms.checked && sources.cms.found ? withoutSsnInRecord(withoutTaxIds(sources.cms)) : sources.cms,
    nppes: withoutSsnInNppes(sources.nppes),
    digest: sources.digest.checked ? { checked: true, rows: sources.digest.rows.map(withoutSsnInRow) } : sources.digest,
  };
  const live = s.cms.checked && s.cms.found ? s.cms : null;
  const rows = s.digest.checked ? s.digest.rows : [];

  if (live?.kind === 'organization') {
    const out = scrubOrganization(live, removed, hidden ?? removed);
    return {
      sources: { cms: out.cms, nppes: scrubNppes(s.nppes, out.screen), digest: withRows(s.digest, scrubRows(rows, hidden, out.screen)) },
      named: out.screen.named,
    };
  }

  // The one removed can be listed again without an NPI, so the name is screened too, from wherever it is known.
  const names = new Set<string>();
  if (hidden) {
    const add = (v: unknown) => typeof v === 'string' && v.trim() && names.add(v);
    const ids = new Set(hidden);
    for (const o of live?.organizations ?? []) {
      if (![...orgKeys(o.id), ...resourceNpis(o)].some((k) => hidden.has(k))) continue;
      orgKeys(o.id).forEach((k) => ids.add(k));
      add(o.name);
    }
    const links = [
      ...(live?.roles ?? []).map((r) => r.organization),
      ...(live?.organizations ?? []).map((o) => o.partOf),
      ...[...(live?.locations ?? []), ...(live?.endpoints ?? [])].map((r) => r.managingOrganization),
    ];
    hiddenDisplays(links, hidden, ids).forEach(add);
    for (const o of rows.flatMap((r) => r.role_orgs ?? [])) {
      if (o.org_npi && hidden.has(o.org_npi)) add(o.org_name);
      if (o.parent_npi && hidden.has(o.parent_npi)) add(o.parent_name);
    }
  }
  const screen = screenFor([...names].map(filedName));
  const { named } = screen;
  // An organization one release files under the person's name is the same one under any other name.
  const orgs = hidden && new Set([...hidden, ...rows.flatMap((r) => r.role_orgs ?? []).flatMap((o) => [
    ...(o.org_npi && named(o.org_name) ? [o.org_npi] : []),
    ...(o.parent_npi && named(o.parent_name) ? [o.parent_npi] : []),
  ])]);
  const person = live ? scrubIndividual(live, orgs, screen) : null;
  return {
    sources: {
      cms: person ? person.cms : s.cms,
      nppes: scrubNppes(s.nppes, screen),
      digest: withRows(s.digest, scrubRows(rows, person ? person.npis : orgs, screen)),
    },
    named,
  };
}

const withRows = (d: DigestLookup, rows: DigestRow[]): DigestLookup => (d.checked ? { checked: true, rows } : d);

/**
 * NPPES joins the two lines of an address with ", ", and a name can hold the
 * same comma ("ROE, SAM"). So the longest run of parts that is read as a name
 * goes, and every other part stays as written.
 */
function withoutNamedParts(address: NppesAddress, line: Screen['line']): NppesAddress {
  const parts = address.line.split(', ');
  const left: string[] = [];
  for (let i = 0; i < parts.length; ) {
    let taken = 1;
    let text: string | null = parts[i];
    for (let n = Math.min(3, parts.length - i); n > 0; n--) {
      const run = parts.slice(i, i + n).join(', ');
      const shown = line(run);
      if (shown === run) continue;
      [taken, text] = [n, shown];
      break;
    }
    if (text) left.push(text);
    i += taken;
  }
  return { ...address, line: left.join(', ') };
}

/**
 * An organization's other names and its parent's name are free text, as an
 * alias is. Its legal name stays. Addresses lose the lines that are a name.
 */
function scrubNppes(n: NppesDetail, { named, line }: Screen): NppesDetail {
  if (!(n.checked && n.found)) return n;
  const out = { ...n };
  if (out.practice_location) out.practice_location = withoutNamedParts(out.practice_location, line);
  if (out.mailing_address) out.mailing_address = withoutNamedParts(out.mailing_address, line);
  if (out.other_practice_locations) out.other_practice_locations = out.other_practice_locations.map((a) => withoutNamedParts(a, line));
  if (out.organization_other_names) out.organization_other_names = out.organization_other_names.filter((o) => !named(o.name));
  if (named(out.parent_organization_name)) out.parent_organization_name = null;
  return out;
}

/**
 * An affiliation whose parent organization is hidden or carries a removed name
 * keeps the affiliation, with both parent keys set to null: the entry then
 * reads as if the record had named no parent, the same as an unlisted one, so
 * nothing shows that something was removed. An entry without the keys (a
 * release built before they existed) is left as it is.
 */
function withoutHiddenParent(o: DigestRoleOrg, hidden: Set<string>, named: Screen['named']): DigestRoleOrg {
  if (!((o.parent_npi && hidden.has(o.parent_npi)) || named(o.parent_name))) return o;
  const out: DigestRoleOrg = { ...o };
  if ('parent_npi' in out) out.parent_npi = null;
  if ('parent_name' in out) out.parent_name = null;
  return out;
}

/** Both lists name organizations. null is "withheld or not read", never "none". Addresses lose the lines that are a name. */
function scrubRows(rows: DigestRow[], hidden: Set<string> | null, { named, line }: Screen): DigestRow[] {
  return rows.map((r) => ({
    ...r,
    addresses: r.addresses?.map((a) => ({ ...a, line: a.line.map(line).filter((l): l is string => l !== null) })) ?? null,
    role_orgs: (hidden && r.role_orgs?.filter((o) => !(o.org_npi && hidden.has(o.org_npi)) && !named(o.org_name)).map((o) => withoutHiddenParent(o, hidden, named))) ?? null,
    medicare_groups: (hidden && r.medicare_groups?.filter((g) => !named(g.org_name))) ?? null,
  }));
}
