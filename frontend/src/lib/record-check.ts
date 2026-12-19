/**
 * Record check: one row per fact about a provider, each with a verdict, the
 * sources compared (with dates) and where to fix it. Pure; no I/O.
 *
 * Rules that hold for every row:
 * - A source that was not checked (timeout, outage) is `not_checked`, never a
 *   verdict. When other sources still answer, the row says which one could not
 *   be read. If the CMS directory is unchecked, no row uses digest data in its
 *   place: the digest only supplies the Medicare clinician-file groups.
 * - "Checked and found nothing" is its own state and is worded as such. A
 *   difference, or nothing stated, only counts over a whole list: while part of
 *   it was not read the row is `not_checked`. One match is enough either way.
 * - Wording is plain: no FHIR terms, no hypothesis numbers, and a verdict is
 *   never described as a score or as something CMS vouches for.
 */
import type { CmsIndividual, CmsOrganization, CmsRecord } from '@/lib/cms-fhir';
import { crossCheck, type NppesDetail } from '@/lib/nppes-crosscheck';
import { EXCLUSIONS_MAX_AGE_DAYS, type ExclusionHit, type ExclusionLookup, type ExclusionSource } from '@/lib/exclusions-index';
import type { DigestRow } from '@/lib/provider-digest';
import { pickedName } from '@/lib/picked-name';
import { nppesDetailToResult, normName, samNameMatches } from '@/lib/roster';
import { EXCLUSION_SEARCH, FIX_LINKS, type FixTarget } from '@/lib/fix-links';

export type Fact =
  | 'identity'
  | 'name'
  | 'practice_location'
  | 'specialty'
  | 'license'
  | 'exclusions'
  | 'medicare'
  | 'reachable'
  | 'new_patients';
export type Verdict = 'ok' | 'problem' | 'review' | 'not_checked' | 'not_stated' | 'none_found';
export interface SourceRef {
  name: string;
  /** The date of this source; null when it has none we know. */
  as_of: string | null;
  url: string | null;
  /** The CMS release this source was joined to when the archive was built. Not its own date, which is not kept. */
  joined_to?: string;
}
export interface CheckRow {
  fact: Fact;
  verdict: Verdict;
  summary: string;
  detail: string | null;
  sources: SourceRef[];
  fix_at: FixTarget[];
  /** Where a reader can search by name for what this row could only match by NPI. Exclusions only. */
  links?: { label: string; url: string }[];
}
export interface RecordCheck {
  kind: 'individual' | 'organization';
  rows: CheckRow[];
  checked_at: string;
}
export interface RecordCheckInput {
  npi: string;
  kind: 'individual' | 'organization';
  cms: CmsRecord;
  nppes: NppesDetail;
  exclusions: ExclusionLookup;
  /** A failed lookup is `{ checked: false }`; it must never read as "no Medicare record". */
  digest: { checked: false } | { checked: true; latest: DigestRow | null };
  /**
   * `as_of` is the release date of the endpoint files that were read. An
   * unchecked reach has one of three causes: the endpoint files, some of a
   * person's practices, or all of them (for an organization, its own screening).
   */
  reach: { tier: 'deterministic' | 'inferred' | 'none'; source: string; as_of?: string | null } | { checked: false; cause?: 'index' | 'affiliations' | 'no_affiliations' };
  /** Direct (secure messaging) addresses on the CMS record: at least one, or only ones CMS marks inactive. */
  direct?: 'listed' | 'inactive';
  /** The CMS record names electronic addresses that were not read. They can be of either kind. */
  addresses_unread?: boolean;
  /**
   * The NPPES Deactivated NPI Report lists this NPI. Set only when the report
   * was read and is inside its age limit; `date` is the deactivation date the
   * report gives and `as_of` the report's own date.
   */
  deactivated?: { date: string; as_of: string } | null;
  now: string;
}

// ---- wording: every sentence a row can show lives here ---------------------

const SRC = { cms: 'the CMS directory', nppes: 'NPPES', medicare: 'the Medicare clinician file', exclusions: 'the exclusion lists', reach: 'the endpoint lookup' };

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** `2026-12-01` to `December 1, 2026`; anything else unchanged. */
const longDay = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m && MONTH_NAMES[Number(m[2]) - 1] ? `${MONTH_NAMES[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : iso;
};
/** `2026-12-14` to `December 2026`. */
const monthOf = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
  return m && MONTH_NAMES[Number(m[2]) - 1] ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : iso;
};

const WORDS = {
  unreadable: (list: string[]) => `${cap(list.join(' and '))} could not be read, so this was not checked.`,
  unreadableDetail: (answered: string[]) =>
    answered.length ? `${cap(answered.join(' and '))} did answer. Try again later.` : null,
  noCmsAddress: 'The CMS directory lists no address for this NPI, so there is nothing to compare.',
  cmsMissing: 'The CMS directory has no record of this NPI, so there is nothing to compare.',
  nppesMissing: 'NPPES has no active record of this NPI, so there is nothing to compare.',
  identity: {
    ok: 'NPPES lists this NPI as active and the CMS directory lists it.',
    gone: 'This NPI is not in NPPES, or it has been deactivated.',
    goneDetail: 'The NPPES registry returns nothing for a deactivated NPI, so the two cannot be told apart here.',
    inactive: 'NPPES lists this NPI as deactivated.',
    deactivatedReport: (date: string, asOf: string) => `NPPES deactivated this NPI on ${longDay(date)} (NPPES Deactivated NPI Report, ${monthOf(asOf)}).`,
    deactivatedDetail: 'The NPPES registry returns nothing for a deactivated NPI; the date comes from the NPPES monthly report of deactivated NPIs.',
    cmsUnread: 'The CMS directory could not be read, so its listing was not compared.',
    noStatus: 'NPPES returned a record with no status.',
    notInCms: 'This NPI is in NPPES but not in the CMS directory.',
    notInEither: 'This NPI was not found in NPPES or in the CMS directory.',
    flag: (v: boolean) => `The CMS directory record carries an identity-verified flag of ${v ? 'true' : 'false'}.`,
  },
  name: {
    ok: 'The name in the CMS directory matches the current name in NPPES.',
    former: 'The CMS directory shows a former name that NPPES lists as former.',
    other: 'The CMS directory shows a name that NPPES lists as another name, not the current one.',
    differs: 'The name in the CMS directory does not match any name in NPPES.',
    orgOk: 'The organization name in the CMS directory matches NPPES.',
    orgDiffers: 'The organization name in the CMS directory differs from the name in NPPES.',
  },
  location: {
    // The rule compares state and ZIP code, not the street, so the words claim no more.
    ok: 'The CMS directory lists an address in the same ZIP code as the NPPES practice location.',
    okMedicare: 'The CMS directory lists an address in the same ZIP code as the NPPES practice location. An address in the Medicare clinician file shares a ZIP code with NPPES or the CMS directory.',
    notInCms: 'The NPPES practice location is not among the addresses in the CMS directory.',
    medicareDiffers: 'The Medicare clinician file lists practice addresses that match neither NPPES nor the CMS directory.',
    both: 'The NPPES practice location is not in the CMS directory, and the Medicare clinician file matches neither.',
    noNppesLocation: 'NPPES lists no practice location for this NPI.',
    medicareUnread: 'The Medicare clinician file could not be read, so its address was not compared.',
    part: 'Not every location of this provider was read, and none that was matches NPPES, so this was not checked.',
    unread: 'The locations of this provider could not be read, so this was not checked.',
    medicarePart: 'Not every location of this provider was read, so the Medicare clinician file was not compared.',
    orgNotInCms: 'The NPPES practice location is not among the addresses the CMS directory lists for this organization.',
    orgPart: 'Not every location of this organization was read, and none that was matches NPPES, so this was not checked.',
    orgUnread: 'The locations this organization manages could not be read, so this was not checked.',
  },
  specialty: {
    ok: 'The NPPES primary specialty is also listed by the CMS directory.',
    differs: 'The NPPES primary specialty is not among the specialties in the CMS directory.',
    noPrimary: 'NPPES lists no primary specialty for this NPI.',
    part: 'Not every role of this provider was read, and no specialty that was matches NPPES, so this was not checked.',
    unread: 'The roles of this provider could not be read, so this was not checked.',
  },
  license: {
    ok: 'The CMS directory and NPPES list the same license states.',
    differs: (cms: string[], nppes: string[]) =>
      `The license states differ. CMS directory: ${cms.join(', ')}. NPPES: ${nppes.join(', ')}.`,
    cmsNone: 'The CMS directory lists no license state, so there is nothing to compare.',
    nppesNone: 'NPPES lists no license state, so there is nothing to compare.',
    scope: 'This compares states, not license numbers or standing. Check the state board for either.',
  },
  exclusions: {
    noMatch: (lists: string[]) => `No match for this NPI in ${lists.join(' or in ')}.`,
    oldCopy: (name: string, as_of: string | null) =>
      `${name} was not checked, because our copy ${as_of ? `is from ${as_of}` : 'has no date'}.`,
    oldRule: `A copy more than ${EXCLUSIONS_MAX_AGE_DAYS} days old does not count as a check.`,
    byNpi: 'Only the NPI was matched. Most entries in both lists carry no NPI, so also search both by name.',
    leie: 'This NPI appears in the OIG exclusion list (LEIE).',
    samMatch: 'This NPI appears in SAM exclusions under a name that matches NPPES.',
    cmsFlagged: 'The CMS record is flagged as on an HHS exclusion list.',
    cmsClear: (org: boolean) => `The CMS record states that this ${org ? 'organization' : 'provider'} is not on an HHS exclusion list.`,
    listsUnread: 'The OIG and SAM exclusion lists could not be read, so the flag was not compared with them.',
    samReview: 'This NPI appears in SAM exclusions, but the name does not match NPPES or could not be compared. It needs a manual check.',
  },
  medicare: {
    ok: 'The CMS directory shows Medicare enrollment and the Medicare clinician file lists a group.',
    onlyCms: 'The CMS directory shows Medicare enrollment, but the Medicare clinician file lists no group.',
    onlyFile: 'The Medicare clinician file lists a group, but the CMS directory does not show Medicare enrollment.',
    none: 'Neither the CMS directory nor the Medicare clinician file shows Medicare enrollment.',
    caveat: 'The clinician file does not list every enrolled clinician, so a difference here is not proof of a problem.',
  },
  reach: {
    deterministic: 'An electronic endpoint is published for this provider through a direct link.',
    inferred: 'An electronic endpoint is likely available through the provider’s organization, but the link is inferred.',
    none: 'No electronic endpoint was found for this provider in the sources checked.',
    affiliations: 'Not every practice for this provider could be read, so this was not checked.',
    noAffiliations: 'The practices for this provider could not be read, so this was not checked.',
    orgDeterministic: 'An electronic endpoint is published for this organization through a direct link.',
    orgInferred: 'An electronic endpoint is likely available for this organization, but the link is inferred.',
    orgNone: 'No electronic endpoint was found for this organization in the sources checked.',
    orgUnscreened: 'The endpoints of this organization could not be checked just now.',
    direct: 'CMS lists a Direct secure messaging address. No FHIR endpoint was found in the sources checked.',
    directOnly: 'CMS lists a Direct secure messaging address. FHIR endpoints could not be checked.',
    directInactive: 'The only electronic address CMS lists for this provider is marked inactive.',
    addressesUnread: 'The CMS record names an electronic address that was not read, and none was found elsewhere, so this was not checked.',
  },
  patients: {
    yes: 'A record states this provider is accepting new patients.',
    no: 'A record states this provider is not accepting new patients.',
    notStated: 'No record states whether this provider is accepting new patients.',
    part: 'Not every role and location of this provider was read, and those that were do not say, so this was not checked.',
    unread: 'The roles of this provider could not be read, so this was not checked.',
    conflict: 'Records disagree on whether this provider is accepting new patients.',
  },
};

/** The reachable row's wording, exported so readers of the row compare against it rather than a copy. */
export const REACH_WORDS = WORDS.reach;
/** The source the reachable row names for AINPI's own endpoint resolution. */
export const REACH_SOURCE_NAME = 'AINPI endpoint resolution';

// ---- small helpers ---------------------------------------------------------

type Res = Record<string, unknown>;
const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const day = (s: string | null | undefined): string | null => (s ? s.slice(0, 10) : null);
const NUCC = /^[0-9]{3}[A-Z0-9]{6}X$/;

type CmsFound = Extract<CmsRecord, { found: true }>;
/** The individual record, or null: these facts are only asked of people. */
const cmsPerson = (c: CmsRecord): CmsIndividual | null => (c.checked && c.found && c.kind === 'individual' ? c : null);
const cmsFound = (c: CmsRecord): CmsFound | null => (c.checked && c.found ? c : null);

const NPPES_FILES_URL = 'https://download.cms.gov/nppes/NPI_Files.html';

function cmsSource(c: CmsRecord): SourceRef {
  // A read that failed has no date of its own: the time of the attempt is not the source's date.
  return { name: 'CMS National Provider Directory', as_of: c.checked ? day(c.fetched_at) : null, url: null };
}
function nppesSource(n: NppesDetail): SourceRef {
  if (!n.checked) return { name: 'NPPES registry', as_of: null, url: n.page_url };
  // The registry was read at fetched_at; the record's own last-updated date is shown separately.
  return { name: 'NPPES registry', as_of: day(n.fetched_at), url: n.page_url };
}
function medicareSource(d: RecordCheckInput['digest']): SourceRef {
  const release = d.checked && d.latest ? day(d.latest.release_date) : null;
  return { name: 'CMS Doctors and Clinicians file', as_of: null, url: null, ...(release && { joined_to: release }) };
}

function row(fact: Fact, verdict: Verdict, summary: string, sources: SourceRef[], fix_at: FixTarget[], detail: string | null = null): CheckRow {
  return { fact, verdict, summary, detail, sources, fix_at };
}

/** Row for a fact whose required sources include one that was not read. */
function notChecked(fact: Fact, missing: string[], answered: string[], sources: SourceRef[], fix_at: FixTarget[]): CheckRow {
  return row(fact, 'not_checked', WORDS.unreadable(missing), sources, fix_at, WORDS.unreadableDetail(answered));
}

/** A yes or no extension; yes wins when the record carries it more than once. */
export function extBool(resource: Res, suffix: string): boolean | null {
  const values = arr(resource.extension)
    .filter((e): e is Res => isRes(e) && typeof e.url === 'string' && e.url.endsWith(suffix))
    .map((e) => e.valueBoolean)
    .filter((v): v is boolean => typeof v === 'boolean');
  return values.length ? values.includes(true) : null;
}

type Place = { state: string; zip: string };
function place(state: unknown, zip: unknown): Place | null {
  const s = str(state)?.toUpperCase();
  const z = (str(zip) ?? '').replace(/\D/g, '').slice(0, 5);
  return s && z.length === 5 ? { state: s, zip: z } : null;
}
const placeKey = (p: Place) => `${p.state}|${p.zip}`;

const locationsOf = (c: CmsFound): Res[] => (c.kind === 'organization' ? c.locations.items : c.locations);

function cmsPlaces(c: CmsFound): Place[] {
  const out: Place[] = [];
  const push = (a: unknown) => {
    if (!isRes(a)) return;
    const p = place(a.state, a.postalCode);
    if (p) out.push(p);
  };
  arr(c.resource.address).forEach(push);
  for (const l of locationsOf(c)) arr(l.address).forEach(push);
  return out;
}

function nppesPlace(n: Extract<NppesDetail, { found: true }>): Place | null {
  return n.practice_location ? place(n.practice_location.state, n.practice_location.postal_code) : null;
}

function cmsTaxonomyCodes(c: CmsIndividual): string[] {
  const codes = new Set<string>();
  const take = (cc: unknown) => {
    if (!isRes(cc)) return;
    for (const co of arr(cc.coding)) {
      const v = isRes(co) ? str(co.code) : null;
      if (v && NUCC.test(v)) codes.add(v);
    }
  };
  for (const q of arr(c.resource.qualification)) if (isRes(q)) take(q.code);
  for (const r of c.roles) for (const s of arr(r.specialty)) take(s);
  return [...codes];
}

function cmsLicenseStates(c: CmsFound): string[] {
  const out = new Set<string>();
  for (const q of arr(c.resource.qualification)) {
    if (!isRes(q) || arr(q.identifier).length === 0) continue;
    const ref = isRes(q.issuer) ? str(q.issuer.reference) : null;
    const m = ref ? /State-([A-Za-z]{2})$/.exec(ref) : null;
    if (m) out.add(m[1].toUpperCase());
  }
  return [...out];
}

/** accepting-patients codes from role (active) and location extensions; `newpt` is accepting. */
function newPatientValues(c: CmsIndividual): boolean[] {
  const vals: boolean[] = [];
  const scan = (r: Res) => {
    for (const e of arr(r.extension)) {
      if (!isRes(e) || typeof e.url !== 'string' || !e.url.endsWith('base-ext-newpatients')) continue;
      for (const sub of arr(e.extension)) {
        if (!isRes(sub) || sub.url !== 'acceptingPatients' || !isRes(sub.valueCodeableConcept)) continue;
        const co = arr(sub.valueCodeableConcept.coding)[0];
        const code = isRes(co) ? str(co.code) : null;
        if (code) vals.push(code === 'newpt');
      }
    }
  };
  for (const r of c.roles) if (r.active !== false) scan(r);
  for (const l of c.locations) scan(l);
  return vals;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

// ---- rows ------------------------------------------------------------------

function needs(cms: CmsRecord, nppes: NppesDetail): { missing: string[]; answered: string[] } {
  const missing: string[] = [];
  const answered: string[] = [];
  (cms.checked ? answered : missing).push(SRC.cms);
  (nppes.checked ? answered : missing).push(SRC.nppes);
  return { missing, answered };
}

function identityRow(i: RecordCheckInput): CheckRow {
  const { cms, nppes } = i;
  const sources = [nppesSource(nppes), cmsSource(cms)];
  // A deactivation NPPES reports is known whatever the CMS directory says.
  if (nppes.checked && nppes.found && nppes.status !== null && nppes.status.toUpperCase() !== 'A') {
    return row('identity', 'problem', WORDS.identity.inactive, sources, ['nppes'],
      cms.checked ? null : WORDS.identity.cmsUnread);
  }
  // NPPES answers nothing for a deactivated NPI; a current deactivation report that lists it says why.
  if (nppes.checked && !nppes.found && i.deactivated) {
    const report: SourceRef = { name: 'NPPES Deactivated NPI Report', as_of: i.deactivated.as_of, url: NPPES_FILES_URL };
    return row('identity', 'problem', WORDS.identity.deactivatedReport(i.deactivated.date, i.deactivated.as_of),
      [...sources, report], ['nppes'],
      [WORDS.identity.deactivatedDetail, cms.checked ? null : WORDS.identity.cmsUnread].filter(Boolean).join(' '));
  }
  const n = needs(cms, nppes);
  if (n.missing.length) {
    const r = notChecked('identity', n.missing, n.answered, sources, ['nppes']);
    return r;
  }
  const c = cmsFound(cms);
  const flag = c && i.kind === 'individual' ? extBool(c.resource, 'base-ext-cms-identity-verified') : null;
  const flagText = flag === null ? null : WORDS.identity.flag(flag);
  if (!nppes.checked || !nppes.found) {
    return c
      ? row('identity', 'problem', WORDS.identity.gone, sources, ['nppes'], [WORDS.identity.goneDetail, flagText].filter(Boolean).join(' '))
      : row('identity', 'review', WORDS.identity.notInEither, sources, ['nppes']);
  }
  if (nppes.status === null) return row('identity', 'review', WORDS.identity.noStatus, sources, ['nppes'], flagText);
  if (nppes.status.toUpperCase() !== 'A') return row('identity', 'problem', WORDS.identity.inactive, sources, ['nppes'], flagText);
  if (!c) return row('identity', 'review', WORDS.identity.notInCms, sources, ['nppes']);
  return row('identity', 'ok', WORDS.identity.ok, sources, ['nppes'], flagText);
}

function nameRow(i: RecordCheckInput): CheckRow {
  const { cms, nppes } = i;
  const sources = [cmsSource(cms), nppesSource(nppes)];
  const fix: FixTarget[] = ['nppes', 'cms_npd'];
  const n = needs(cms, nppes);
  if (n.missing.length) return notChecked('name', n.missing, n.answered, sources, fix);
  const c = cmsFound(cms);
  if (!c) return row('name', 'review', WORDS.cmsMissing, sources, fix);
  if (!nppes.checked || !nppes.found) return row('name', 'review', WORDS.nppesMissing, sources, fix);

  if (i.kind === 'organization') {
    const a = normName(str(c.resource.name));
    const b = normName(nppes.organization_name);
    const same = a !== '' && a === b;
    return row('name', same ? 'ok' : 'review', same ? WORDS.name.orgOk : WORDS.name.orgDiffers, sources, fix,
      same ? null : `CMS directory: ${str(c.resource.name) ?? 'no name'}. NPPES: ${nppes.organization_name ?? 'no name'}.`);
  }

  const names = arr(c.resource.name).filter(isRes);
  const picked = pickedName(names);
  const given = picked && Array.isArray(picked.given) ? (picked.given as unknown[]).find((g) => typeof g === 'string') : null;
  const check = crossCheck(
    {
      shownFamily: picked ? str(picked.family) : null,
      shownGiven: typeof given === 'string' ? given : null,
      names,
      addresses: [],
      taxonomyCodes: [],
      recordLastUpdated: null,
    },
    nppes,
  ).name;
  const detail = `Shown: ${check.directory_shown || 'no name'}. NPPES current name: ${check.nppes_current ?? 'none'}.`;
  switch (check.verdict) {
    case 'match':
      return row('name', 'ok', WORDS.name.ok, sources, fix);
    case 'former_name':
      return row('name', 'problem', WORDS.name.former, sources, fix, detail);
    case 'other_name':
      return row('name', 'review', WORDS.name.other, sources, fix, detail);
    default:
      return row('name', 'review', WORDS.name.differs, sources, fix, detail);
  }
}

function locationRow(i: RecordCheckInput): CheckRow {
  const { cms, nppes } = i;
  const medicare = i.kind === 'individual';
  const sources = [nppesSource(nppes), cmsSource(cms), ...(medicare ? [medicareSource(i.digest)] : [])];
  const n = needs(cms, nppes);
  if (n.missing.length) return notChecked('practice_location', n.missing, n.answered, sources, ['nppes']);
  const c = cmsFound(cms);
  if (!c) return row('practice_location', 'review', WORDS.cmsMissing, sources, ['nppes']);
  if (c.kind === 'organization') return orgLocationRow(c, nppes, sources);
  const whole = c.locations_read === 'whole';
  const unread = () =>
    row('practice_location', 'not_checked', c.locations_read === 'unread' ? WORDS.location.unread : WORDS.location.part, sources, ['nppes']);
  const anyAddress = arr(c.resource.address).some(isRes) || c.locations.some((l) => isRes(l.address));
  if (!anyAddress) return whole ? row('practice_location', 'not_stated', WORDS.noCmsAddress, sources, []) : unread();
  if (!nppes.checked || !nppes.found) return row('practice_location', 'review', WORDS.nppesMissing, sources, ['nppes']);
  const np = nppesPlace(nppes);
  if (!np) return row('practice_location', 'review', WORDS.location.noNppesLocation, sources, ['nppes']);

  const cmsKeys = new Set(cmsPlaces(c).map(placeKey));
  const inCms = cmsKeys.has(placeKey(np));
  if (!inCms && !whole) return unread();
  const groups =
    medicare && i.digest.checked && i.digest.latest ? (i.digest.latest.medicare_groups ?? []) : [];
  const groupPlaces = groups.map((g) => place(g.state, g.zip)).filter((p): p is Place => !!p);
  const medicareMatches = groupPlaces.length === 0 || groupPlaces.some((p) => cmsKeys.has(placeKey(p)) || placeKey(p) === placeKey(np));
  const medicareUnread = medicare && !groupsRead(i.digest);
  const detail = medicareUnread ? WORDS.location.medicareUnread : null;

  if (inCms && medicareMatches) {
    return row('practice_location', 'ok', groupPlaces.length ? WORDS.location.okMedicare : WORDS.location.ok, sources, ['nppes'], detail);
  }
  if (!whole) return row('practice_location', 'ok', WORDS.location.ok, sources, ['nppes'], WORDS.location.medicarePart);
  if (!inCms && !medicareMatches) return row('practice_location', 'review', WORDS.location.both, sources, ['nppes', 'pecos'], detail);
  if (!inCms) return row('practice_location', 'review', WORDS.location.notInCms, sources, ['nppes'], detail);
  return row('practice_location', 'review', WORDS.location.medicareDiffers, sources, ['pecos'], detail);
}

/**
 * NPPES against the organization's own address and the locations it manages.
 * One match is enough. Finding none only means something over the whole list.
 */
function orgLocationRow(c: CmsOrganization, nppes: NppesDetail, sources: SourceRef[]): CheckRow {
  const result = (verdict: Verdict, summary: string) => row('practice_location', verdict, summary, sources, ['nppes']);
  if (!nppes.checked || !nppes.found) return result('review', WORDS.nppesMissing);
  const np = nppesPlace(nppes);
  if (np && cmsPlaces(c).some((p) => placeKey(p) === placeKey(np))) return result('ok', WORDS.location.ok);
  if (!c.locations.checked) return result('not_checked', WORDS.location.orgUnread);
  const anyAddress = arr(c.resource.address).some(isRes) || c.locations.items.some((l) => isRes(l.address));
  if (c.locations.complete && !anyAddress) return row('practice_location', 'not_stated', WORDS.noCmsAddress, sources, []);
  if (!np) return result('review', WORDS.location.noNppesLocation);
  return c.locations.complete ? result('review', WORDS.location.orgNotInCms) : result('not_checked', WORDS.location.orgPart);
}

function specialtyRow(i: RecordCheckInput): CheckRow {
  const { cms, nppes } = i;
  const sources = [nppesSource(nppes), cmsSource(cms)];
  const n = needs(cms, nppes);
  if (n.missing.length) return notChecked('specialty', n.missing, n.answered, sources, ['nppes']);
  const c = cmsPerson(cms);
  if (!c) return row('specialty', 'review', WORDS.cmsMissing, sources, ['nppes']);
  if (!nppes.checked || !nppes.found) return row('specialty', 'review', WORDS.nppesMissing, sources, ['nppes']);
  const primary = nppes.primary_taxonomy;
  if (!primary) return row('specialty', 'review', WORDS.specialty.noPrimary, sources, ['nppes']);
  const codes = cmsTaxonomyCodes(c);
  if (codes.includes(primary.code)) return row('specialty', 'ok', WORDS.specialty.ok, sources, ['nppes']);
  if (c.roles_read !== 'whole') {
    return row('specialty', 'not_checked', c.roles_read === 'unread' ? WORDS.specialty.unread : WORDS.specialty.part, sources, ['nppes']);
  }
  return row('specialty', 'review', WORDS.specialty.differs, sources, ['nppes'],
    `NPPES primary: ${primary.desc ?? primary.code} (${primary.code}). CMS directory: ${codes.length ? codes.join(', ') : 'none listed'}.`);
}

function licenseRow(i: RecordCheckInput): CheckRow {
  const { cms, nppes } = i;
  const sources = [cmsSource(cms), nppesSource(nppes)];
  const fix: FixTarget[] = ['state_board', 'nppes'];
  const n = needs(cms, nppes);
  if (n.missing.length) return notChecked('license', n.missing, n.answered, sources, fix);
  const c = cmsFound(cms);
  if (!c) return row('license', 'review', WORDS.cmsMissing, sources, fix);
  if (!nppes.checked || !nppes.found) return row('license', 'review', WORDS.nppesMissing, sources, fix);
  const a = cmsLicenseStates(c).sort();
  const b = [...nppes.license_states].sort();
  if (a.length === 0) return row('license', 'not_stated', WORDS.license.cmsNone, sources, fix, WORDS.license.scope);
  if (b.length === 0) return row('license', 'not_stated', WORDS.license.nppesNone, sources, fix, WORDS.license.scope);
  if (sameSet(a, b)) return row('license', 'ok', WORDS.license.ok, sources, fix, WORDS.license.scope);
  return row('license', 'review', WORDS.license.differs(a, b), sources, fix, WORDS.license.scope);
}

const LIST = { leie: 'OIG LEIE', sam: 'SAM' } as const;

const listAsOf = (source: ExclusionHit['source'], s: ExclusionSource): string =>
  `${LIST[source]}${s.as_of ? ` as of ${s.as_of}` : ' (our copy has no date)'}`;

function describeHit(h: ExclusionHit, copy: ExclusionSource, matches: boolean | null): string {
  const list = listAsOf(h.source, copy);
  if (h.source === 'leie') return `${list}: listed ${h.date || 'on an unknown date'}${h.excl_type ? `, type ${h.excl_type}` : ''}.`;
  const who = [h.sam_first, h.sam_last].filter(Boolean).join(' ') || h.sam_name;
  const m = matches === true ? 'matches' : matches === false ? 'does not match' : 'could not be compared with';
  return `${list}: listed ${h.date || 'on an unknown date'}${who ? ` as ${who}` : ''}${h.sam_agency ? ` (${h.sam_agency})` : ''}; the name ${m} NPPES.`;
}

function exclusionsRow(i: RecordCheckInput): CheckRow {
  const ex = i.exclusions;
  const c = cmsFound(i.cms);
  const flag = c ? extBool(c.resource, 'base-ext-hhs-in-exclusion-list') : null;
  const sources: SourceRef[] = [
    { name: 'OIG LEIE', as_of: ex.checked ? ex.sources.leie.as_of : null, url: FIX_LINKS.oig.url },
    { name: 'SAM exclusions', as_of: ex.checked ? ex.sources.sam.as_of : null, url: FIX_LINKS.sam.url },
    // CMS is a source of this row only when its record carries the flag.
    ...(flag === null ? [] : [cmsSource(i.cms)]),
  ];
  const links = [EXCLUSION_SEARCH.leie, EXCLUSION_SEARCH.sam].map(({ label, url }) => ({ label, url }));
  const listed: CheckRow = { ...listedRow(i, sources), links };
  if (flag === null) return listed;
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(' ') || null;
  if (!flag) return { ...listed, detail: join(listed.detail, WORDS.exclusions.cmsClear(i.kind === 'organization')) };
  if (listed.verdict === 'problem') return { ...listed, detail: join(listed.detail, WORDS.exclusions.cmsFlagged) };
  // What CMS states is at least a review, whatever our own copy of the lists says or could not say.
  const own = ex.checked ? join(listed.summary, listed.detail) : WORDS.exclusions.listsUnread;
  return { ...row('exclusions', 'review', WORDS.exclusions.cmsFlagged, sources, ['oig', 'sam'], own), links };
}

/** The row as our own copy of the two lists has it. */
function listedRow(i: RecordCheckInput, sources: SourceRef[]): CheckRow {
  const ex = i.exclusions;
  if (!ex.checked) return notChecked('exclusions', [SRC.exclusions], [], sources, ['oig', 'sam']);
  const both = ['leie', 'sam'] as const;
  const old = both.filter((s) => !ex.sources[s].current);
  const oldText = (s: ExclusionHit['source']) => WORDS.exclusions.oldCopy(LIST[s], ex.sources[s].as_of);
  if (ex.hits.length === 0) {
    const read = both.filter((s) => ex.sources[s].current).map((s) => listAsOf(s, ex.sources[s]));
    const summary = [...(read.length ? [WORDS.exclusions.noMatch(read)] : []), ...old.map(oldText)].join(' ');
    return old.length
      ? row('exclusions', 'not_checked', summary, sources, old.map((s) => (s === 'leie' ? 'oig' : 'sam')), `${WORDS.exclusions.oldRule} ${WORDS.exclusions.byNpi}`)
      : row('exclusions', 'none_found', summary, sources, [], WORDS.exclusions.byNpi);
  }

  const nres = nppesDetailToResult(i.nppes);
  const leie = ex.hits.filter((h) => h.source === 'leie');
  const sam = ex.hits.filter((h) => h.source === 'sam');
  const samMatch = sam.map((h) =>
    samNameMatches({ active_date: h.date, name: h.sam_name, first_name: h.sam_first, last_name: h.sam_last, agency: h.sam_agency }, nres),
  );
  // A hit in an old copy is still a hit. An old copy with no hit in it is said to be unchecked.
  const silent = old.filter((s) => !ex.hits.some((h) => h.source === s));
  const detail = [
    ...leie.map((h) => describeHit(h, ex.sources.leie, null)),
    ...sam.map((h, k) => describeHit(h, ex.sources.sam, samMatch[k])),
    ...silent.map(oldText),
  ].join(' ');
  if (leie.length) return row('exclusions', 'problem', WORDS.exclusions.leie, sources, ['oig'], detail);
  if (samMatch.some((m) => m === true)) return row('exclusions', 'problem', WORDS.exclusions.samMatch, sources, ['sam'], detail);
  return row('exclusions', 'review', WORDS.exclusions.samReview, sources, ['sam'], detail);
}

/** A row without its group list is one that could not be read or was withheld, not one with no group. */
const groupsRead = (d: RecordCheckInput['digest']): boolean => d.checked && d.latest?.medicare_groups !== null;

function medicareRow(i: RecordCheckInput): CheckRow {
  const { cms, digest } = i;
  const sources = [cmsSource(cms), medicareSource(digest)];
  const missing: string[] = [];
  const answered: string[] = [];
  (cms.checked ? answered : missing).push(SRC.cms);
  (groupsRead(digest) ? answered : missing).push(SRC.medicare);
  if (missing.length) return notChecked('medicare', missing, answered, sources, ['pecos']);
  const c = cmsFound(cms);
  const enrolled = c ? extBool(c.resource, 'base-ext-cms_medicare_enrollment') === true : false;
  const hasGroup = digest.checked && !!digest.latest && (digest.latest.medicare_groups ?? []).length > 0;
  if (enrolled && hasGroup) return row('medicare', 'ok', WORDS.medicare.ok, sources, ['pecos']);
  if (enrolled) return row('medicare', 'review', WORDS.medicare.onlyCms, sources, ['pecos'], WORDS.medicare.caveat);
  if (hasGroup) return row('medicare', 'review', WORDS.medicare.onlyFile, sources, ['pecos'], WORDS.medicare.caveat);
  return row('medicare', 'none_found', WORDS.medicare.none, sources, ['pecos']);
}

/** Where an endpoint link came from, in words. */
export const ENDPOINT_SOURCE_WORDS: Record<string, string> = {
  ndh: 'CMS directory',
  vendor_file: 'EHR vendor file (the vendor’s own claim)',
};

function reachRow(i: RecordCheckInput): CheckRow {
  const r = i.reach;
  const org = i.kind === 'organization';
  const own: SourceRef = { name: REACH_SOURCE_NAME, as_of: 'checked' in r ? null : r.as_of ?? null, url: null };
  const result = (verdict: Verdict, summary: string, detail: string | null = null, sources = [own]) =>
    row('reachable', verdict, summary, sources, ['organization'], detail);
  if (!('checked' in r) && r.tier !== 'none') {
    const detail = r.source ? `Source: ${ENDPOINT_SOURCE_WORDS[r.source] ?? r.source}.` : null;
    if (r.tier === 'deterministic') return result('ok', org ? WORDS.reach.orgDeterministic : WORDS.reach.deterministic, detail);
    return result('review', org ? WORDS.reach.orgInferred : WORDS.reach.inferred, detail);
  }
  // No FHIR endpoint. What the CMS record itself lists comes before "none" and before "not checked".
  const withCms = [cmsSource(i.cms), own];
  if (i.direct === 'listed') return result('ok', 'checked' in r || i.addresses_unread ? WORDS.reach.directOnly : WORDS.reach.direct, null, withCms);
  if ('checked' in r) {
    if (r.cause === 'affiliations' || r.cause === 'no_affiliations') {
      return result('not_checked', org ? WORDS.reach.orgUnscreened : r.cause === 'affiliations' ? WORDS.reach.affiliations : WORDS.reach.noAffiliations);
    }
    return notChecked('reachable', [SRC.reach], [], [own], ['organization']);
  }
  if (i.addresses_unread) return result('not_checked', WORDS.reach.addressesUnread, null, withCms);
  if (i.direct === 'inactive') return result('none_found', WORDS.reach.directInactive, null, withCms);
  return result('none_found', org ? WORDS.reach.orgNone : WORDS.reach.none);
}

function newPatientsRow(i: RecordCheckInput): CheckRow {
  const sources = [cmsSource(i.cms)];
  if (!i.cms.checked) return notChecked('new_patients', [SRC.cms], [], sources, ['practice']);
  const c = cmsPerson(i.cms);
  const vals = c ? newPatientValues(c) : [];
  if (c && vals.length === 0 && !(c.roles_read === 'whole' && c.locations_read === 'whole')) {
    return row('new_patients', 'not_checked', c.roles_read === 'unread' ? WORDS.patients.unread : WORDS.patients.part, sources, ['practice']);
  }
  if (vals.length === 0) return row('new_patients', 'not_stated', WORDS.patients.notStated, sources, ['practice']);
  const yes = vals.some((v) => v);
  const no = vals.some((v) => !v);
  if (yes && no) return row('new_patients', 'review', WORDS.patients.conflict, sources, ['practice']);
  return row('new_patients', 'ok', yes ? WORDS.patients.yes : WORDS.patients.no, sources, ['practice']);
}

export function buildRecordCheck(input: RecordCheckInput): RecordCheck {
  const individual = input.kind === 'individual';
  const rows: CheckRow[] = [
    identityRow(input),
    nameRow(input),
    locationRow(input),
    ...(individual ? [specialtyRow(input), licenseRow(input)] : []),
    exclusionsRow(input),
    ...(individual ? [medicareRow(input)] : []),
    reachRow(input),
    ...(individual ? [newPatientsRow(input)] : []),
  ];
  return { kind: input.kind, rows, checked_at: input.now };
}
