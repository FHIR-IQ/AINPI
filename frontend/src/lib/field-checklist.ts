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
export type FieldState = 'on_record' | 'missing' | 'not_checked';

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
};

export interface ChecklistRow {
  field: ChecklistField;
  state: FieldState;
  /** What the record holds, with its source; null unless the field is on the record. */
  value: string | null;
  /** A short sentence beside the state, e.g. why a field could not be checked. */
  note: string | null;
  /** Where to add the field. Set only when it is missing. */
  where: FixTarget[];
}

const row = (field: ChecklistField, state: FieldState, value: string | null, note: string | null, where: FixTarget[]): ChecklistRow => ({
  field,
  state,
  value: state === 'on_record' ? value : null,
  note,
  where: state === 'missing' ? where : [],
});

const checkRow = (profile: ProviderProfile, fact: CheckRow['fact']): CheckRow | undefined =>
  profile.record_check.rows.find((r) => r.fact === fact);

function specialty(view: ProfileView): ChecklistRow {
  const h = view.header;
  if (h.specialty) return row('specialty', 'on_record', h.specialty_source ? `${h.specialty}, per ${h.specialty_source}` : h.specialty, null, []);
  if (view.unread.specialty) return row('specialty', 'not_checked', null, 'A source that lists specialties could not be read in full.', []);
  return row('specialty', 'missing', null, null, ['nppes']);
}

function practiceAddress(view: ProfileView): ChecklistRow {
  const h = view.header;
  // An address for mail only is not a place to go to.
  const mailOnly = h.location_label === 'Address on the record';
  if (h.location && !mailOnly) {
    return row('practice_address', 'on_record', h.place_source ? `${h.location}, per ${h.place_source}` : h.location, null, []);
  }
  if (h.unread) return row('practice_address', 'not_checked', null, 'A source that lists addresses could not be read in full.', []);
  return row('practice_address', 'missing', null, mailOnly ? 'Only an address for mail is listed.' : null, ['nppes']);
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
  if (h.archived || numbers?.empty === NOT_HELD) return row('phone', 'not_checked', null, 'The archived release shown does not hold phone numbers.', []);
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
  const inferred = profile.endpoints.length > 0;
  const inactive = profile.direct_addresses.length > 0;
  const note = inferred
    ? 'An endpoint is likely available through an organization, but the link is inferred, not on this record.'
    : inactive
      ? 'The only Direct address listed is marked inactive.'
      : null;
  return row('endpoint', 'missing', null, note, ['nppes', 'organization']);
}

const AFFILIATION_SOURCE: Record<string, string> = {
  'CMS directory role': 'the CMS directory',
  'Medicare clinician file': 'the Medicare clinician file',
};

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
  const rolesKnown = a.no_record || (a.roles_read && a.complete);
  if (!rolesKnown || !a.medicare_read) return row('affiliation', 'not_checked', null, 'A source that lists affiliations could not be read in full.', []);
  return row('affiliation', 'missing', null, null, ['pecos']);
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
