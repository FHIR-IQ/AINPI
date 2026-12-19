/**
 * The Medicare enrollment facts of one NPI as an answer: one entry per file,
 * each found, none or not_checked with a reason and the file's own date.
 * Shared by the `check_medicare_enrollment` MCP tool and roster verification.
 * Pure: the facts come from `provider-enrichment.ts`, which read them from
 * AINPI's enrichment build (CMS public bulk files, copied weekly).
 *
 * found means the file lists the NPI. none means a copy inside its age limit
 * was read and does not list it. not_checked means no copy was relied on: the
 * build lacks the file, the copy is too old or undated, or the read failed or
 * was late. A failed read is never none.
 */
import { optOutTiming } from '@/lib/enrichment-view';
import {
  ENROLLMENT_MAX_AGE_DAYS,
  type EnrichmentSource,
  type EnrichmentSourceKey,
  type Enrollment,
  type EnrollmentSourceKey,
  type FileFact,
} from '@/lib/provider-enrichment';

export type EnrollmentStatus = 'found' | 'none' | 'not_checked';

export const ENROLLMENT_FILES: EnrollmentSourceKey[] = [
  'order_referring', 'fiss_attending', 'opt_out', 'revalidation', 'deactivated', 'no_digital_contact',
];

/** Each file's name and its stable public page (the download links in the manifest rotate). */
export const ENROLLMENT_FILE_SOURCES: Record<EnrollmentSourceKey, { name: string; url: string }> = {
  order_referring: {
    name: 'CMS Order and Referring',
    url: 'https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/order-and-referring',
  },
  fiss_attending: {
    name: 'CMS FISS Attending and Rendering',
    url: 'https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/fiscal-intermediary-shared-system-attending-and-rendering',
  },
  opt_out: {
    name: 'CMS Opt Out Affidavits',
    url: 'https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/opt-out-affidavits',
  },
  revalidation: {
    name: 'CMS Revalidation Due Date List',
    url: 'https://data.cms.gov/provider-characteristics/medicare-provider-supplier-enrollment/revalidation-due-date-list',
  },
  deactivated: {
    name: 'NPPES Deactivated NPI Report',
    url: 'https://download.cms.gov/nppes/NPI_Files.html',
  },
  no_digital_contact: {
    name: 'CMS Public Reporting of Missing Digital Contact Information',
    url: 'https://data.cms.gov/provider-compliance/public-reporting-of-missing-digital-contact-information',
  },
};

export type EnrollmentFact =
  | { on_list: false }
  | { on_list: true; part_b: boolean; dme: boolean; home_health: boolean; power_mobility: boolean; hospice: boolean }
  | { on_list: true }
  | {
      on_list: true; start: string | null; end: string | null; order_refer: boolean | null;
      /** Where the opt-out stood on the list's own date. */
      timing: 'in_force' | 'ended' | 'not_started';
    }
  | { on_list: true; enrollments: { due: string; state: string; type: string }[] }
  | { on_list: true; deactivation_date: string };

/** One file's answer, compact: what roster verification returns per NPI. */
export interface EnrollmentFileState {
  status: EnrollmentStatus;
  /** Why not_checked: file_not_in_build, copy_too_old, copy_undated, copy_dated_in_future, source_unavailable or not_looked_up. */
  reason: string | null;
  as_of: string | null;
  /** null when not_checked. */
  fact: EnrollmentFact | null;
}

/** One file's answer in full: what the MCP tool returns. */
export interface EnrollmentFileAnswer extends EnrollmentFileState {
  file: EnrollmentSourceKey;
  source: string;
  source_url: string;
  /** The file AINPI's build read, as the manifest names it; null when the build has none. */
  file_url: string | null;
  summary: string;
}

const REASON = { missing: 'file_not_in_build', old: 'copy_too_old', undated: 'copy_undated', unread: 'source_unavailable' } as const;

function factOf(key: EnrollmentSourceKey, f: FileFact<unknown>): EnrollmentFact | null {
  if (f.state === 'not_checked') return null;
  if (f.state === 'none') return { on_list: false };
  const v = f.value as never;
  switch (key) {
    case 'order_referring': {
      const o = v as { b: boolean; d: boolean; h: boolean; p: boolean; s: boolean };
      return { on_list: true, part_b: o.b, dme: o.d, home_health: o.h, power_mobility: o.p, hospice: o.s };
    }
    case 'opt_out': {
      const o = v as { start: string | null; end: string | null; order_refer: boolean | null };
      return { on_list: true, start: o.start, end: o.end, order_refer: o.order_refer, timing: optOutTiming(o, f.as_of) };
    }
    case 'revalidation':
      return { on_list: true, enrollments: (v as { due: string; state: string; type: string }[]).map((e) => ({ ...e })) };
    case 'deactivated':
      return { on_list: true, deactivation_date: v as string };
    default:
      return { on_list: true };
  }
}

/** The compact answer for one file. `f` null: the NPI's facts could not be read. */
export function enrollmentFileState(key: EnrollmentSourceKey, f: FileFact<unknown> | null): EnrollmentFileState {
  if (!f) return { status: 'not_checked', reason: 'source_unavailable', as_of: null, fact: null };
  if (f.state === 'not_checked') {
    // The reader gives a date after its clock the reason undated, with the date kept: say what it is.
    const reason = f.reason === 'undated' && f.as_of ? 'copy_dated_in_future' : REASON[f.reason];
    return { status: 'not_checked', reason, as_of: f.as_of, fact: null };
  }
  return { status: f.state, reason: null, as_of: f.as_of, fact: factOf(key, f) };
}

/** Every file's compact answer. `en` null: the NPI's facts could not be read (or were not looked up). */
export function enrollmentStates(en: Enrollment | null): Record<EnrollmentSourceKey, EnrollmentFileState> {
  return Object.fromEntries(
    ENROLLMENT_FILES.map((k) => [k, enrollmentFileState(k, en ? (en[k] as FileFact<unknown>) : null)]),
  ) as Record<EnrollmentSourceKey, EnrollmentFileState>;
}

const OR_WORDS: [keyof Extract<EnrollmentFact, { part_b: boolean }>, string][] = [
  ['part_b', 'Part B services'],
  ['dme', 'durable medical equipment'],
  ['home_health', 'home health'],
  ['power_mobility', 'power mobility devices'],
  ['hospice', 'hospice'],
];

function listed(key: EnrollmentSourceKey, s: EnrollmentFileState): string {
  const name = ENROLLMENT_FILE_SOURCES[key].name;
  const d = s.as_of as string;
  const fact = s.fact as Record<string, unknown>;
  switch (key) {
    case 'order_referring': {
      const yes = OR_WORDS.filter(([k]) => fact[k] === true).map(([, w]) => w);
      return yes.length
        ? `${name}, dated ${d}, lists this NPI as able to order or refer: ${yes.join(', ')}.`
        : `${name}, dated ${d}, lists this NPI with none of its five kinds marked (Part B services, durable medical equipment, home health, power mobility devices, hospice).`;
    }
    case 'fiss_attending':
      return `${name}, dated ${d}, lists this NPI.`;
    case 'opt_out': {
      const o = fact as { start: string | null; end: string | null; order_refer: boolean | null; timing: string };
      const span = o.start ? (o.end ? ` from ${o.start} to ${o.end}` : ` from ${o.start}`) : o.end ? ` until ${o.end}` : '';
      const when = o.timing === 'ended'
        ? 'it had ended by the list date'
        : o.timing === 'not_started' ? 'it had not started by the list date' : 'it was in force on the list date';
      const may = o.order_refer === null ? 'not stated' : o.order_refer ? 'yes' : 'no';
      return `${name}, entries updated through ${d}, lists an opt-out of Medicare${span}; ${when}. May still order and refer: ${may}.`;
    }
    case 'revalidation': {
      const list = (fact.enrollments as { due: string; state: string; type: string }[]);
      const parts = list.map((e) => `${[e.state, e.type && `(${e.type})`].filter(Boolean).join(' ') || 'an enrollment'} due ${e.due}`);
      return `${name}, dated ${d}, lists ${list.length} ${list.length === 1 ? 'enrollment' : 'enrollments'}: ${parts.join('; ')}. ` +
        'TBD means CMS lists no date yet; it sets one only within six months.';
    }
    case 'deactivated':
      return `${name}, dated ${d}, lists this NPI as deactivated on ${String(fact.deactivation_date)}.`;
    case 'no_digital_contact':
      return `${name}, dated ${d}, lists this NPI: NPPES held no Direct address or FHIR endpoint for it. The report reads NPPES, not the CMS directory.`;
  }
}

function summaryOf(key: EnrollmentSourceKey, s: EnrollmentFileState): string {
  const name = ENROLLMENT_FILE_SOURCES[key].name;
  if (s.status === 'found') return listed(key, s);
  if (s.status === 'none') {
    return key === 'opt_out'
      ? `Not on ${name} (entries updated through ${s.as_of}).`
      : `Not on ${name} dated ${s.as_of}.`;
  }
  switch (s.reason) {
    case 'copy_too_old':
      return `Not checked: AINPI's copy of ${name} is dated ${s.as_of}, and a copy more than ${ENROLLMENT_MAX_AGE_DAYS[key]} days old is not relied on.`;
    case 'copy_undated':
      return `Not checked: AINPI's copy of ${name} has no usable date, so it is not relied on.`;
    case 'copy_dated_in_future':
      return `Not checked: AINPI's copy of ${name} is dated ${s.as_of}, after today, so it is not relied on.`;
    case 'file_not_in_build':
      return `Not checked: ${name} is not in AINPI's current build.`;
    default:
      return `Not checked: ${name} could not be read just now. This is not an empty result.`;
  }
}

/** Every file's full answer, in a fixed order. */
export function enrollmentAnswers(
  en: Enrollment | null,
  sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>,
): EnrollmentFileAnswer[] {
  const states = enrollmentStates(en);
  return ENROLLMENT_FILES.map((k) => ({
    file: k,
    source: ENROLLMENT_FILE_SOURCES[k].name,
    source_url: ENROLLMENT_FILE_SOURCES[k].url,
    file_url: sources[k]?.url ?? null,
    ...states[k],
    summary: summaryOf(k, states[k]),
  }));
}

/**
 * Every file's answer for an NPI under a removal request: not looked up,
 * the same reason and wording check_exclusions uses. Nothing is read for it,
 * so no date and no file URL.
 */
export function enrollmentNotLookedUp(): EnrollmentFileAnswer[] {
  return ENROLLMENT_FILES.map((k) => ({
    file: k,
    source: ENROLLMENT_FILE_SOURCES[k].name,
    source_url: ENROLLMENT_FILE_SOURCES[k].url,
    file_url: null,
    status: 'not_checked' as const,
    reason: 'not_looked_up',
    as_of: null,
    fact: null,
    summary: `This NPI was not looked up in ${ENROLLMENT_FILE_SOURCES[k].name}. Check the file at the link given.`,
  }));
}

/** True only when every file was relied on: read, inside its age limit. */
export function enrollmentComplete(states: Record<EnrollmentSourceKey, EnrollmentFileState>): boolean {
  return ENROLLMENT_FILES.every((k) => states[k].status !== 'not_checked');
}

export const ENROLLMENT_NOTES = [
  'Read by NPI only from CMS public bulk files that AINPI copies weekly into its enrichment build. as_of is each ' +
    "file's own data date, never the build time.",
  'found: the file lists this NPI. none: a copy inside its age limit was read and does not list it. not_checked: no ' +
    'copy was relied on (missing from the build, too old, undated, or not read in time), which is never the same as none.',
  `Age limits: ${ENROLLMENT_FILES.map((k) => `${ENROLLMENT_FILE_SOURCES[k].name} ${ENROLLMENT_MAX_AGE_DAYS[k]} days`).join('; ')}.`,
  'Order and Referring, FISS Attending and Rendering and Opt Out Affidavits list individuals, so an organization NPI ' +
    'reads none on them.',
  'An opt-out is reported with where it stood on the list date (in force, ended, or not started); the list keeps ' +
    'ended opt-outs and ones that start later.',
  'The NPPES registry returns nothing for a deactivated NPI; the NPPES Deactivated NPI Report is what says one was deactivated.',
];
