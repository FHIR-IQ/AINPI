/**
 * The Context sections of a provider profile, as plain data: hospitals,
 * Medicare enrollment, Medicare patients, area, and (organizations) hospital
 * facts. Pure: it reads `profile.enrichment` and `view.header.zip` and makes
 * no request.
 *
 * Every section is found, none or not_checked. A source missing from the
 * lookup makes its sections not_checked, never "none".
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import {
  enrollmentFacts,
  type Area, type EnrichmentSourceKey, type Enrollment, type EnrollmentSourceKey, type FileFact, type Hospital, type HospitalFacts,
  type OrderReferring, type RevalidationEntry,
} from '@/lib/provider-enrichment';

export type SectionState = 'found' | 'none' | 'not_checked';
export interface ContextSection {
  state: SectionState;
  lines: string[];
  /**
   * Label/value rows (Medicare patients and Medicare enrollment); `lines`
   * repeats them as "label: value". `items`, when set, is the value as a list
   * (revalidation, one line per enrollment).
   */
  rows?: { label: string; value: string; items?: string[] }[];
  /** One group of lines per hospital (hospital facts only); plain text, one line per owner group. */
  groups?: string[][];
  /** Hospital facts only: the same content as `groups`, structured for the page. */
  facts?: HospitalFactView[];
  /** Number of hospitals shown (hospitals only). */
  count?: number;
  source: string;
}
export interface OwnerGroup { label: string; items: string[] }
export interface HospitalFactView {
  head: string;
  /** Organizations by CMS role, in a fixed order; empty when none are listed. */
  owners: OwnerGroup[];
  /** "Owners: not listed ..." when the build has no ownership entry, "No organizations ..." when it lists none. */
  missing: string | null;
  /** Individuals are counted, never named. */
  individuals: string | null;
}
export interface EnrichmentView {
  hospitals: ContextSection;
  /** Individuals: four files; organizations: revalidation only. */
  enrollment: ContextSection;
  medicare: ContextSection | null;
  area: ContextSection;
  hospital_facts: ContextSection | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `2026-12-18` becomes `December 2026`. */
export function monthYear(asOf: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(asOf);
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : asOf;
}

/** `2026-12-10` becomes `December 10, 2026`. */
export function dayDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : iso;
}

/** `2026-09-30` becomes `Q3 2026`. */
export function quarterOf(iso: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
  return m ? `Q${Math.ceil(Number(m[2]) / 3)} ${m[1]}` : iso;
}

const num = (n: number, digits = 0): string =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const notChecked = (name: string): ContextSection => ({ state: 'not_checked', lines: [`${name} could not be read just now.`], source: '' });

export function hospitalLine(h: Hospital): string {
  if (!h.known) return `CCN ${h.ccn}, not in Hospital General Information.`;
  const head = [h.name ?? `CCN ${h.ccn}`, h.city, h.state].filter((p): p is string => !!p).join(', ');
  const rating = h.rating == null ? 'no overall rating published' : `overall rating ${h.rating} of 5`;
  const lead = [h.type, h.ownership].filter((p): p is string => !!p);
  // The rating follows a semicolon after type or ownership; with neither it starts the second sentence.
  if (!lead.length) return `${head}. ${rating[0].toUpperCase()}${rating.slice(1)}.`;
  return `${head}. ${[...lead, rating].join('; ')}.`;
}

const DISCIPLINES: [keyof NonNullable<Area['hpsa']>, string][] = [
  ['primary_care', 'primary care'],
  ['mental_health', 'mental health'],
  ['dental', 'dental care'],
];

const OWNERS_SHOWN = 8;

/**
 * CMS role text to a group. INDIRECT is tested before DIRECT, which it contains.
 * Anything not listed falls into "Other roles" with its own role in lower case.
 */
function ownerGroupKey(role: string): 'direct' | 'indirect' | 'control' | 'other' {
  const r = role.toUpperCase();
  if (r.includes('INDIRECT OWNERSHIP')) return 'indirect';
  if (r.includes('DIRECT OWNERSHIP')) return 'direct';
  if (r.includes('OPERATIONAL/MANAGERIAL CONTROL')) return 'control';
  return 'other';
}

const OWNER_GROUP_LABELS: [ReturnType<typeof ownerGroupKey>, string][] = [
  ['direct', 'Direct owners (5% or more)'],
  ['indirect', 'Indirect owners (5% or more)'],
  ['control', 'Operational or managerial control'],
  ['other', 'Other roles'],
];

const pctOf = (pct: string | null): number | null => {
  if (pct == null || pct === '') return null;
  const n = Number(pct);
  return Number.isFinite(n) ? n : null;
};

export function ownerGroups(owners: { name: string; role: string; pct: string | null }[]): OwnerGroup[] {
  const buckets = new Map<string, { name: string; role: string; pct: number | null }[]>();
  for (const o of owners) {
    const k = ownerGroupKey(o.role);
    buckets.set(k, [...(buckets.get(k) ?? []), { name: o.name, role: o.role, pct: pctOf(o.pct) }]);
  }
  const out: OwnerGroup[] = [];
  for (const [key, label] of OWNER_GROUP_LABELS) {
    const list = (buckets.get(key) ?? []).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name));
    if (!list.length) continue;
    const items = list.slice(0, OWNERS_SHOWN).map((o) => {
      // A blank percentage is left out, never printed as "%".
      const pct = o.pct == null || key === 'control' ? '' : `, ${o.pct}%`;
      const role = key === 'other' ? ` (${o.role.toUpperCase() === 'OTHER' ? 'other role' : o.role.toLowerCase()})` : '';
      return `${o.name}${pct}${role}`;
    });
    if (list.length > OWNERS_SHOWN) items.push(`and ${list.length - OWNERS_SHOWN} more`);
    out.push({ label, items });
  }
  return out;
}

export function hospitalFact(f: HospitalFacts): HospitalFactView {
  const head = hospitalLine(f);
  if (!f.known) return { head, owners: [], missing: null, individuals: null };
  if (f.owners === null) return { head, owners: [], missing: 'Owners: not listed in the CMS hospital ownership files.', individuals: null };
  const owners = ownerGroups(f.owners);
  const n = f.individual_owners ?? 0;
  const individuals = n > 0 ? `Also listed: ${n === 1 ? '1 individual' : `${n} individuals`} with an ownership or control role.` : null;
  return { head, owners, missing: owners.length ? null : 'No organizations listed as owners.', individuals };
}

/** Plain-text form of one hospital: head, one line per owner group, then the notes. */
export function hospitalFactLines(v: HospitalFactView): string[] {
  return [
    v.head,
    ...v.owners.map((g) => `${g.label}: ${g.items.join('; ')}.`),
    ...(v.missing ? [v.missing] : []),
    ...(v.individuals ? [v.individuals] : []),
  ];
}

function areaSection(a: Area, zip: string, sources: Partial<Record<EnrichmentSourceKey, { as_of: string }>>): ContextSection {
  const county = a.county ?? `County ${a.fips}`;
  const lines: string[] = [`For the address shown at the top of this page, ZIP ${zip}.`];
  lines.push(
    a.county === null
      ? `County: code ${a.fips} (Census 2010), not named in the USDA 2023 file.`
      : `County: ${a.county}${a.state ? `, ${a.state}` : ''}.`,
  );
  if (a.share < 75) lines.push(`ZIP ${zip} spans more than one county; about ${num(a.share, 1)}% of its residents live in ${county}.`);
  if (!sources.rucc) lines.push('USDA Rural-Urban Continuum Codes could not be read just now.');
  else if (a.rucc === null) lines.push('Rural or metro: not matched for this county.');
  else if (a.rucc_text) lines.push(`Rural or metro: ${a.rucc_text} (USDA Rural-Urban Continuum Code ${a.rucc}, 2023).`);
  else lines.push(`Rural or metro: USDA Rural-Urban Continuum Code ${a.rucc} (2023).`);
  const hpsa = sources.hpsa;
  if (!hpsa) {
    lines.push('HRSA shortage areas could not be read just now.');
  } else if (!a.hpsa) {
    // The source was read; the county code did not match one HRSA uses.
    lines.push('Shortage areas: not matched for this county. The ZIP file uses 2010 county codes and HRSA uses current ones.');
  } else {
    for (const [key, word] of DISCIPLINES) {
      const v = a.hpsa[key];
      lines.push(
        v === 'whole'
          ? `${county} is a geographic shortage area for ${word} (HRSA, ${hpsa.as_of}).`
          : v === 'part'
            ? `Part of ${county} is a geographic shortage area for ${word} (HRSA, ${hpsa.as_of}). This page does not check whether this address is in that part.`
            : `Not in a geographic shortage area for ${word} (HRSA, ${hpsa.as_of}).`,
      );
    }
  }
  const src = ['Census 2010 ZIP-to-county file', ...(sources.rucc ? ['USDA ERS Rural-Urban Continuum Codes 2023'] : []), ...(hpsa ? [`HRSA shortage areas, ${hpsa.as_of}`] : [])];
  return { state: 'found', lines, source: `${src.join('; ')}.` };
}

// ---- Medicare enrollment ------------------------------------------------------

/** What each file is called in a sentence. */
export const ENROLLMENT_FILE_NAMES: Record<EnrollmentSourceKey, string> = {
  order_referring: "Medicare's Order and Referring file",
  fiss_attending: "Medicare's attending and rendering list",
  opt_out: "Medicare's opt-out list",
  revalidation: "Medicare's revalidation due date list",
  deactivated: 'the NPPES Deactivated NPI Report',
  no_digital_contact: "CMS's report of providers with no digital contact information",
};

/** The sentence for a file that is not relied on, or null when it was read. */
export function enrollmentUnread(key: EnrollmentSourceKey, f: FileFact<unknown>): string | null {
  if (f.state !== 'not_checked') return null;
  const name = ENROLLMENT_FILE_NAMES[key];
  if (f.reason === 'old' && f.as_of) return `Our copy of ${name} is from ${dayDate(f.as_of)}, too old to rely on.`;
  if (f.reason === 'undated') return `Our copy of ${name} has no usable date, so it is not relied on.`;
  return `${name[0].toUpperCase()}${name.slice(1)} could not be read just now.`;
}

const OR_WORDS: [keyof OrderReferring, string][] = [
  ['b', 'Part B services'],
  ['d', 'durable medical equipment'],
  ['h', 'home health'],
  ['p', 'power mobility devices'],
  ['s', 'hospice'],
];

const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function orderReferringValue(f: FileFact<OrderReferring>): string {
  const unread = enrollmentUnread('order_referring', f);
  if (unread) return unread;
  if (f.state === 'none') {
    return `Not on Medicare's Order and Referring file dated ${dayDate(f.as_of)}: Medicare does not list this NPI as eligible to order or refer.`;
  }
  if (f.state !== 'found') return '';
  const yes = OR_WORDS.filter(([k]) => f.value[k]).map(([, w]) => w);
  if (!yes.length) {
    return `On Medicare's Order and Referring file dated ${dayDate(f.as_of)}, eligible to order or refer none of the five kinds it lists (Part B services, durable medical equipment, home health, power mobility devices, hospice).`;
  }
  return `May order or refer ${andList(yes)}, per Medicare's Order and Referring file dated ${dayDate(f.as_of)}.`;
}

function attendingValue(f: FileFact<true>): string {
  const unread = enrollmentUnread('fiss_attending', f);
  if (unread) return unread;
  return f.state === 'found'
    ? `On Medicare's attending and rendering list dated ${dayDate(f.as_of)}, the list Medicare's claims system for hospitals and other institutions uses.`
    : `Not on Medicare's attending and rendering list dated ${dayDate(f.as_of as string)}.`;
}

/** "from S to E", "from S", or "" when the file gives no start date. */
function optOutSpan(v: { start: string | null; end: string | null }): string {
  if (!v.start) return v.end ? `until ${dayDate(v.end)}` : '';
  return v.end ? `from ${dayDate(v.start)} to ${dayDate(v.end)}` : `from ${dayDate(v.start)}`;
}

/**
 * Where an opt-out stands on the list's own date: the list keeps ended
 * opt-outs (1,030 NPIs on 2026-12-03) and ones that start later (211).
 */
export function optOutTiming(v: { start: string | null; end: string | null }, listDate: string): 'in_force' | 'ended' | 'not_started' {
  if (v.end && v.end < listDate) return 'ended';
  if (v.start && v.start > listDate) return 'not_started';
  return 'in_force';
}

function optOutValue(f: Enrollment['opt_out']): string {
  const unread = enrollmentUnread('opt_out', f);
  if (unread) return unread;
  // CMS titles the file by an older month; its date here is the newest "Last Updated" in it.
  if (f.state === 'none') return `Not on Medicare's opt-out list (entries updated through ${dayDate(f.as_of)}).`;
  if (f.state !== 'found') return '';
  const span = optOutSpan(f.value);
  const may = f.value.order_refer === null ? 'not stated' : f.value.order_refer ? 'yes' : 'no';
  const timing = optOutTiming(f.value, f.as_of);
  const note = timing === 'ended'
    ? ', an opt-out that had ended when CMS published the list'
    : timing === 'not_started'
      ? ', an opt-out that had not started when CMS published the list'
      : '';
  return `Opted out of Medicare${span ? ` ${span}` : ''}${note}; may still order and refer: ${may} (Medicare's opt-out list, entries updated through ${dayDate(f.as_of)}).`;
}

const REVALIDATION_SHOWN = 10;

/** "PA (Non-DME Part B)"; either part may be blank in the file. */
function enrollmentName(e: RevalidationEntry): string {
  return [e.state, e.type && `(${e.type})`].filter(Boolean).join(' ') || 'an enrollment';
}

function revalidationValue(f: FileFact<RevalidationEntry[]>): { value: string; items?: string[] } {
  const unread = enrollmentUnread('revalidation', f);
  if (unread) return { value: unread };
  if (f.state === 'none') return { value: `Not on Medicare's revalidation due date list dated ${dayDate(f.as_of)}.` };
  if (f.state !== 'found') return { value: '' };
  const byName = (a: RevalidationEntry, b: RevalidationEntry) => a.state.localeCompare(b.state) || a.type.localeCompare(b.type);
  const dated = f.value.filter((e) => e.due !== 'TBD').sort((a, b) => a.due.localeCompare(b.due) || byName(a, b));
  const open = f.value.filter((e) => e.due === 'TBD').sort(byName);
  const items = dated.slice(0, REVALIDATION_SHOWN).map((e) => {
    const where = e.state ? `the ${e.state} enrollment${e.type ? ` (${e.type})` : ''}` : enrollmentName(e);
    // The list carries due dates back to 2023; a date before the list's own is said to be one.
    const past = e.due < f.as_of ? ', a date already past when CMS published the list' : '';
    return `Due ${dayDate(e.due)} for ${where}${past}.`;
  });
  if (dated.length > REVALIDATION_SHOWN) items.push(`And ${dated.length - REVALIDATION_SHOWN} more with a due date.`);
  if (open.length) {
    const names = open.slice(0, REVALIDATION_SHOWN).map(enrollmentName);
    const more = open.length > REVALIDATION_SHOWN ? ` and ${open.length - REVALIDATION_SHOWN} more` : '';
    items.push(`Enrolled, with no due date listed: ${names.join(', ')}${more}. CMS sets a due date only within six months, so none is listed yet.`);
  }
  items.push(`Per Medicare's revalidation due date list dated ${dayDate(f.as_of)}.`);
  return { value: items.join(' '), items };
}

const ENROLLMENT_SOURCE_LABELS: Record<EnrollmentSourceKey, string> = {
  order_referring: 'CMS Order and Referring',
  fiss_attending: 'CMS FISS Attending and Rendering',
  opt_out: 'CMS Opt Out Affidavits',
  revalidation: 'CMS Revalidation Due Date List',
  deactivated: 'NPPES Deactivated NPI Report',
  no_digital_contact: 'CMS Public Reporting of Missing Digital Contact Information',
};

function enrollmentSection(en: Enrollment, individual: boolean): ContextSection {
  const keys: EnrollmentSourceKey[] = individual ? ['order_referring', 'fiss_attending', 'opt_out', 'revalidation'] : ['revalidation'];
  const rv = revalidationValue(en.revalidation);
  const rows: { label: string; value: string; items?: string[] }[] = individual
    ? [
        { label: 'Ordering and referring', value: orderReferringValue(en.order_referring) },
        { label: 'Attending or rendering on institutional claims', value: attendingValue(en.fiss_attending) },
        { label: 'Opt-out', value: optOutValue(en.opt_out) },
        { label: 'Revalidation', ...rv },
      ]
    : [{ label: 'Revalidation', ...rv }];
  // A build with none of these files says so once, not once per row.
  if (keys.every((k) => { const f = en[k]; return f.state === 'not_checked' && f.reason === 'missing'; })) {
    return notChecked(individual ? "Medicare's enrollment files" : "Medicare's revalidation due date list");
  }
  const read = keys.filter((k) => en[k].state !== 'not_checked');
  const src = read.map((k) => `${ENROLLMENT_SOURCE_LABELS[k]}, ${dayDate(en[k].as_of as string)}`);
  return {
    state: read.length ? 'found' : 'not_checked',
    rows,
    lines: rows.map((r) => `${r.label}: ${r.value}`),
    source: src.length ? `${src.join('; ')}. Matched by NPI only.` : '',
  };
}

/** The enrollment facts of a checked lookup; every file "missing" when the lookup carries none. */
export function enrollmentOf(profile: ProviderProfile): Enrollment | null {
  const e = profile.enrichment;
  if (!e || !e.configured || !e.checked) return null;
  return e.enrollment ?? enrollmentFacts(undefined, {}, 0);
}

/** null when enrichment is not configured: nothing renders, no nav group. */
export function enrichmentView(profile: ProviderProfile, view: ProfileView): EnrichmentView | null {
  const e = profile.enrichment;
  if (!e || !e.configured) return null;
  const individual = profile.kind === 'individual';
  const zip = view.header.zip;

  if (!e.checked) {
    return {
      hospitals: notChecked("Medicare's facility affiliation file"),
      enrollment: notChecked(individual ? "Medicare's enrollment files" : "Medicare's revalidation due date list"),
      medicare: individual ? notChecked("Medicare's by-provider file") : null,
      area: notChecked('The ZIP-to-county file'),
      hospital_facts: null,
    };
  }
  const s = e.sources;

  const hospitals: ContextSection =
    !s.facility_affiliation || !s.hospital_general
      ? notChecked("Medicare's facility affiliation file")
      : e.hospitals.length === 0
        ? { state: 'none', lines: [`No hospital affiliation in Medicare's facility affiliation file (${monthYear(s.facility_affiliation.as_of)}).`], count: 0, source: '' }
        : {
            state: 'found',
            lines: e.hospitals.map(hospitalLine),
            count: e.hospitals.length,
            source: `Medicare facility affiliation file, ${monthYear(s.facility_affiliation.as_of)}; Hospital General Information, ${monthYear(s.hospital_general.as_of)}.`,
          };

  let medicare: ContextSection | null = null;
  if (individual) {
    const src = s.medicare_by_provider;
    if (!src) medicare = notChecked("Medicare's by-provider file");
    else if (!e.medicare) {
      medicare = {
        state: 'none',
        lines: [`Not in Medicare's ${src.year} by-provider file. CMS leaves out clinicians with fewer than 11 Medicare patients and those who did not bill Medicare that year, so this does not mean the clinician sees no Medicare patients.`],
        source: '',
      };
    } else {
      const m = e.medicare;
      const NP = 'Not published';
      const rows = [
        { label: `Medicare patients (${src.year})`, value: m.benes == null ? NP : num(m.benes) },
        { label: 'Services billed', value: m.services == null ? NP : num(m.services) },
        { label: 'Average patient age', value: m.avg_age == null ? NP : num(m.avg_age) },
        { label: 'Share also on Medicaid', value: m.dual_pct == null ? NP : `${num(m.dual_pct, 1)}%` },
        { label: 'Average risk score (CMS HCC)', value: m.risk == null ? NP : num(m.risk, 2) },
      ];
      medicare = {
        state: 'found',
        rows,
        lines: [...rows.map((r) => `${r.label}: ${r.value}`), '1.0 is the Medicare average.'],
        source: `Medicare Physician & Other Practitioners, by Provider, ${src.year}. CMS publishes about two years behind.`,
      };
    }
  }

  let area: ContextSection;
  if (zip === null) area = { state: 'none', lines: ['No ZIP code on the address shown, so no county could be matched.'], source: '' };
  else if (!s.zip_county) area = notChecked('The ZIP-to-county file');
  else {
    const a = e.areas[zip];
    if (a === undefined) area = notChecked('The ZIP-to-county file');
    else if (a === null) area = { state: 'none', lines: [`No county could be matched to ${zip}.`], source: '' };
    else area = areaSection(a, zip, s);
  }

  let hospital_facts: ContextSection | null = null;
  if (!individual && e.hospital_facts.length > 0) {
    const own = s.hospital_ownership;
    const gen = s.hospital_general;
    if (!own || !gen) hospital_facts = notChecked('The CMS hospital ownership files');
    else {
      const facts = e.hospital_facts.map(hospitalFact);
      const groups = facts.map(hospitalFactLines);
      hospital_facts = {
        state: 'found',
        groups,
        facts,
        lines: groups.flat(),
        count: groups.length,
        source: `Hospital General Information, ${monthYear(gen.as_of)}; CMS hospital ownership files, ${monthYear(own.as_of)}.`,
      };
    }
  }
  const enrollment = enrollmentSection(enrollmentOf(profile)!, individual);
  return { hospitals, enrollment, medicare, area, hospital_facts };
}

/** The fix item for an NPI on CMS's missing digital contact report. */
export const DIGITAL_CONTACT_FIX = 'Add a Direct address or FHIR endpoint in NPPES';
/** The same item, short, for the fix card's list of things to check. */
export const DIGITAL_CONTACT_LABEL = 'Digital contact in NPPES';

/**
 * What the endpoints section and the fix card say about CMS's report of
 * providers with no digital contact information in NPPES, or null when the
 * report does not list the NPI or was not read (or is too old to rely on).
 * `both` is set when this page also shows a Direct address or endpoint: the
 * report reads NPPES, not the CMS directory, so the two can disagree.
 */
export function digitalContact(profile: ProviderProfile): { line: string; both: boolean } | null {
  const f = enrollmentOf(profile)?.no_digital_contact;
  if (f?.state !== 'found') return null;
  const line = `CMS lists this NPI on its public report of providers with no digital contact information in NPPES (${quarterOf(f.as_of)}).`;
  // A Direct address CMS marks inactive does not count.
  const both = profile.endpoints.length > 0 || profile.direct_addresses.some((d) => d.active);
  return {
    both,
    line: both
      ? `${line} This page shows a Direct address or FHIR endpoint linked to this NPI from other sources; the report is CMS's reading of NPPES alone, so the NPPES record can still lack one.`
      : line,
  };
}
