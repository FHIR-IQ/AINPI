/**
 * The field checklist: for the fields a directory user looks for, whether the
 * sources this page read hold one, and where to add it when none does. Pure;
 * it reads the profile and the view and adds nothing to either, so the
 * downloads keep their shape.
 *
 * Three states, as everywhere on the page. A field is "missing" only when
 * every source that could hold it was read; when one was not, the field could
 * not be checked, which is never worded as missing. No count, share or rating
 * is derived from the rows.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import type { CheckRow } from '@/lib/record-check';
import { NOT_HELD, NOT_READ } from '@/lib/provider-details';
import { FIX_LINKS, type FixTarget } from '@/lib/fix-links';

export type ChecklistField = 'specialty' | 'practice_address' | 'phone' | 'endpoint' | 'affiliation' | 'new_patients';
/**
 * `not_linked` and `listed_inactive` are endpoint-only: something is listed,
 * but not as a usable link on this NPI. Neither is worded as missing.
 */
export type FieldState = 'on_record' | 'missing' | 'not_checked' | 'not_linked' | 'listed_inactive';

export const FIELD_LABEL: Record<ChecklistField, string> = {
  specialty: 'Specialty',
  practice_address: 'Practice address',
  phone: 'Phone',
  endpoint: 'Direct address or FHIR endpoint',
  affiliation: 'Organization affiliation',
  new_patients: 'Accepting new patients',
};

export const STATE_TEXT: Record<FieldState, string> = {
  on_record: 'On the record',
  missing: 'Missing',
  not_checked: 'Could not be checked just now',
  not_linked: 'Not linked to this NPI',
  listed_inactive: 'Listed, inactive',
};

/** States that offer a place to add the field. */
const OFFERS_WHERE: ReadonlySet<FieldState> = new Set(['missing', 'not_linked', 'listed_inactive']);

export interface ChecklistRow {
  field: ChecklistField;
  state: FieldState;
  /** What the record holds, with its source; null unless the field is on the record. */
  value: string | null;
  /** A short sentence beside the state, e.g. why a field could not be checked. */
  note: string | null;
  /** Where to add the field, as links. Set only when the field is not on the record and was checked. */
  where: FixTarget[];
  /** Said instead of a link when no public place to add the field is confirmed. */
  where_text: string | null;
}

const row = (field: ChecklistField, state: FieldState, value: string | null, note: string | null, where: FixTarget[], where_text: string | null = null): ChecklistRow => ({
  field,
  state,
  value: state === 'on_record' ? value : null,
  note,
  where: OFFERS_WHERE.has(state) ? where : [],
  where_text: OFFERS_WHERE.has(state) ? where_text : null,
});

/** The archived release holds only part of a record, so a field it lacks is not known to be missing. */
const archivedNote = (view: ProfileView, what: string): string => {
  const release = view.affiliations.archived_release;
  return `The CMS directory has no current record, and the ${release ? `${release} release` : 'archived release'} shown holds only part of one, so ${what} cannot be checked.`;
};

const checkRow = (profile: ProviderProfile, fact: CheckRow['fact']): CheckRow | undefined =>
  profile.record_check.rows.find((r) => r.fact === fact);

function specialty(view: ProfileView): ChecklistRow {
  const h = view.header;
  if (h.specialty) return row('specialty', 'on_record', h.specialty_source ? `${h.specialty}, per ${h.specialty_source}` : h.specialty, null, []);
  if (view.unread.specialty) return row('specialty', 'not_checked', null, 'A source that lists specialties could not be read in full.', []);
  if (h.archived) return row('specialty', 'not_checked', null, archivedNote(view, 'a specialty'), []);
  return row('specialty', 'missing', null, null, ['nppes']);
}

function practiceAddress(view: ProfileView): ChecklistRow {
  const h = view.header;
  // An address for mail only is not a place to go to.
  if (h.location && !h.mail_only) {
    return row('practice_address', 'on_record', h.place_source ? `${h.location}, per ${h.place_source}` : h.location, null, []);
  }
  if (h.unread) return row('practice_address', 'not_checked', null, 'A source that lists addresses could not be read in full.', []);
  // A known mail-only address is an answer, archived release or not.
  if (h.mail_only) return row('practice_address', 'missing', null, 'Only an address for mail is listed.', ['nppes']);
  if (h.archived) return row('practice_address', 'not_checked', null, archivedNote(view, 'a practice address'), []);
  return row('practice_address', 'missing', null, null, ['nppes']);
}

function phone(profile: ProviderProfile, view: ProfileView): ChecklistRow {
  const h = view.header;
  const label = profile.kind === 'organization' ? 'Other phone numbers' : 'Phone numbers';
  const numbers = view.details.find((d) => d.label === label);
  // The details row names its sources in each value; prefer the header number in that form.
  const digits = (x: string) => x.replace(/\D/g, '');
  if (h.phone) {
    const sourced = numbers?.items.find((i) => digits(i).includes(digits(h.phone as string)));
    return row('phone', 'on_record', sourced ?? `${h.phone} (${h.phone_label})`, null, []);
  }
  if (numbers?.items.length) return row('phone', 'on_record', numbers.items[0], null, []);
  if (h.unread || numbers?.empty === NOT_READ) return row('phone', 'not_checked', null, 'A source that lists phone numbers could not be read in full.', []);
  // The archived release keeps no phone, so its absence there says nothing.
  if (h.archived || numbers?.empty === NOT_HELD) {
    const release = view.affiliations.archived_release;
    return row('phone', 'not_checked', null, `The ${release ? `${release} release` : 'archived release'} shown does not hold phone numbers.`, []);
  }
  return row('phone', 'missing', null, null, ['nppes']);
}

function endpoint(profile: ProviderProfile): ChecklistRow {
  const fhir = profile.endpoints.filter((e) => e.tier === 'deterministic');
  const direct = profile.direct_addresses.filter((d) => d.active);
  if (fhir.length || direct.length) {
    const parts = [
      fhir.length ? `${fhir.length} FHIR ${fhir.length === 1 ? 'endpoint' : 'endpoints'} linked directly to this NPI` : '',
      direct.length ? `${direct.length} Direct ${direct.length === 1 ? 'address' : 'addresses'}, per the CMS directory` : '',
    ].filter(Boolean);
    return row('endpoint', 'on_record', parts.join('; '), null, []);
  }
  const reach = checkRow(profile, 'reachable');
  if (!reach || reach.verdict === 'not_checked') {
    return row('endpoint', 'not_checked', null, 'The endpoint sources could not be read in full.', []);
  }
  // Something is listed but not usable as a link on this NPI: say so, never "missing".
  const where: FixTarget[] = ['nppes', 'organization'];
  if (profile.endpoints.length) {
    return row('endpoint', 'not_linked', null, 'An endpoint is likely available through an organization, but the link is inferred, not on this record.', where);
  }
  if (profile.direct_addresses.length) return row('endpoint', 'listed_inactive', null, 'The only Direct address listed is marked inactive.', where);
  return row('endpoint', 'missing', null, null, where);
}

const AFFILIATION_SOURCE: Record<string, string> = {
  'CMS directory role': 'the CMS directory',
  'Medicare clinician file': 'the Medicare clinician file',
};

/** No public place to add an affiliation is confirmed, so none is linked. */
export const AFFILIATION_WHERE =
  "No public place to add it is confirmed. Medicare enrollment (PECOS) records reassignment to a group; the CMS directory's roles also come from other sources.";

function affiliation(view: ProfileView): ChecklistRow {
  const a = view.affiliations;
  // With the removal list unread no affiliation is shown, so none can be said to be on the record or missing.
  if (a.withheld) return row('affiliation', 'not_checked', null, 'Affiliations could not be shown just now.', []);
  const active = a.items.filter((i) => !i.inactive);
  if (active.length) {
    const sources = [...new Set(active.map((i) => AFFILIATION_SOURCE[i.source] ?? i.source))];
    const n = active.length;
    return row('affiliation', 'on_record', `${n} ${n === 1 ? 'organization' : 'organizations'}, per ${sources.join(' and ')}`, null, []);
  }
  if (view.header.archived) return row('affiliation', 'not_checked', null, archivedNote(view, 'an affiliation'), []);
  const rolesKnown = a.no_record || (a.roles_read && a.complete);
  if (!rolesKnown || !a.medicare_read) return row('affiliation', 'not_checked', null, 'A source that lists affiliations could not be read in full.', []);
  return row('affiliation', 'missing', null, null, [], AFFILIATION_WHERE);
}

function newPatients(profile: ProviderProfile): ChecklistRow {
  const r = checkRow(profile, 'new_patients');
  if (!r || r.verdict === 'not_checked') return row('new_patients', 'not_checked', null, 'The roles or locations that would say could not be read in full.', []);
  if (r.verdict === 'not_stated') return row('new_patients', 'missing', null, null, r.fix_at);
  return row('new_patients', 'on_record', r.summary, null, []);
}

/** The rows for this kind of provider. An organization has no specialty, affiliation or new-patients row. */
export function fieldChecklist(profile: ProviderProfile, view: ProfileView): ChecklistRow[] {
  if (profile.kind === 'organization') return [practiceAddress(view), phone(profile, view), endpoint(profile)];
  return [specialty(view), practiceAddress(view), phone(profile, view), endpoint(profile), affiliation(view), newPatients(profile)];
}

/** The places to add a field, as labels and links from `FIX_LINKS`. A null URL is a label only. */
export const whereLinks = (r: ChecklistRow): { label: string; url: string | null }[] => r.where.map((t) => FIX_LINKS[t]);
