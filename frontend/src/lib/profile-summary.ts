/**
 * The plain summary at the top of a provider profile. Pure: it reads the
 * record check and the view, and adds no request of its own.
 *
 * Every sentence comes from a row the record check already holds, or from a
 * header field set together with its source. A source that was not read is
 * said to be unread; it is never turned into a clean result.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import type { CheckRow, Fact } from '@/lib/record-check';
import { dayDate, enrichmentView, enrollmentOf, monthYear, optOutTiming } from '@/lib/enrichment-view';
import { FACT_LABEL } from '@/lib/record-check-labels';

const sentence = (t: string): string => (/[.!?]$/.test(t) ? t : `${t}.`);

const labelOf = (fact: Fact): string => FACT_LABEL[fact].toLowerCase();

/** One fact "a"; two "a and b"; three or more "a, b and N more". */
function factList(rows: CheckRow[]): string {
  const labels = rows.map((r) => labelOf(r.fact));
  if (labels.length <= 2) return labels.join(' and ');
  return `${labels[0]}, ${labels[1]} and ${labels.length - 2} more`;
}

function verdictSentence(rows: CheckRow[]): string {
  const problem = rows.filter((r) => r.verdict === 'problem');
  const review = rows.filter((r) => r.verdict === 'review');
  const unchecked = rows.filter((r) => r.verdict === 'not_checked');
  const clauses: string[] = [];
  if (problem.length) clauses.push(`${problem.length} ${problem.length === 1 ? 'fact has' : 'facts have'} a problem: ${factList(problem)}`);
  if (review.length) clauses.push(`${review.length} ${review.length === 1 ? 'fact needs' : 'facts need'} review: ${factList(review)}`);
  if (unchecked.length) clauses.push(`${unchecked.length} ${unchecked.length === 1 ? 'fact' : 'facts'} could not be checked: ${factList(unchecked)}`);
  if (!clauses.length) return 'No fact on the record check has a problem or needs review.';
  return `${clauses.join('; ')}.`;
}

export function profileSummary(profile: ProviderProfile, view: ProfileView): string[] {
  const rows = profile.record_check.rows;
  const { header } = view;
  const out: string[] = [];

  const place = header.city && header.state && header.place_source ? `${header.city}, ${header.state}, per ${header.place_source}` : null;
  if (profile.kind === 'organization') {
    if (place) {
      const type = header.organization_type ? `${header.organization_type} organization` : 'Organization';
      // A managed location is not the organization's own address, so it is not called one.
      const managed = header.location_label === 'A location it manages';
      const typeSource = header.organization_type ? header.organization_type_source : null;
      const where = managed ? 'with a location it manages in' : 'in';
      if (typeSource && typeSource !== header.place_source) {
        out.push(`${type} per ${typeSource}, ${where} ${header.city}, ${header.state} per ${header.place_source}.`);
      } else {
        out.push(`${type} ${where} ${place}.`);
      }
    }
  } else if (place && header.specialty) {
    if (header.specialty_source && header.specialty_source !== header.place_source) {
      out.push(`${header.specialty} per ${header.specialty_source}, practicing in ${header.city}, ${header.state} per ${header.place_source}.`);
    } else {
      out.push(`${header.specialty} practicing in ${place}.`);
    }
  }

  if (profile.kind === 'individual') {
    const hosp = enrichmentView(profile, view)?.hospitals;
    const src = profile.enrichment.configured && profile.enrichment.checked ? profile.enrichment.sources.facility_affiliation : undefined;
    if (hosp?.state === 'found' && src) {
      const n = hosp.count ?? 0;
      const clause = `affiliated with ${n} ${n === 1 ? 'hospital' : 'hospitals'} per Medicare's facility affiliation file (${monthYear(src.as_of)})`;
      if (out.length) out[0] = `${out[0].replace(/\.$/, '')}, ${clause}.`;
      else out.push(`Clinician ${clause}.`);
    }
  }

  if (profile.kind === 'individual') {
    // The one enrollment fact the summary carries: a current copy of the list, and an opt-out in force on its date.
    const oo = enrollmentOf(profile)?.opt_out;
    if (oo?.state === 'found' && optOutTiming(oo.value, oo.as_of) === 'in_force') {
      const { start, end } = oo.value;
      const span = start ? (end ? ` from ${dayDate(start)} to ${dayDate(end)}` : ` from ${dayDate(start)}`) : end ? ` until ${dayDate(end)}` : '';
      const clause = `opted out of Medicare${span} per CMS's opt-out list (updated through ${monthYear(oo.as_of)})`;
      if (out.length) out[0] = `${out[0].replace(/\.$/, '')}, ${clause}.`;
      else out.push(`Clinician ${clause}.`);
    }
  }

  if (profile.kind === 'organization') {
    // Hospital facts are "found" only when the ownership and general files were both read.
    const facts = enrichmentView(profile, view)?.hospital_facts;
    const src = profile.enrichment.configured && profile.enrichment.checked ? profile.enrichment.sources.hospital_ownership : undefined;
    const e = profile.enrichment.configured && profile.enrichment.checked ? profile.enrichment.hospital_facts : [];
    if (facts?.state === 'found' && src && e.length) {
      const one = e.length === 1 && e[0].known && e[0].name ? e[0] : null;
      const what = one
        ? `the hospital ${[one.name, one.city, one.state].filter(Boolean).join(', ')}`
        : `${e.length} ${e.length === 1 ? 'hospital' : 'hospitals'}`;
      const clause = `enrolled in Medicare for ${what}, per CMS's hospital enrollment files (${monthYear(src.as_of)})`;
      if (out.length) out[0] = `${out[0].replace(/\.$/, '')}, ${clause}.`;
      else out.push(`Organization ${clause}.`);
    }
  }

  for (const fact of ['identity', 'exclusions'] as const) {
    const row = rows.find((r) => r.fact === fact);
    if (row) out.push(sentence(row.summary));
  }
  out.push(verdictSentence(rows));
  return out;
}
