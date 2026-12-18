/**
 * The common questions at the foot of a provider profile. Pure: every answer
 * is a row of the record check, or a fixed sentence. A question whose row is
 * missing is left out rather than answered with a guess.
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import type { Fact } from '@/lib/record-check';
import { fmtUtc } from '@/lib/format-time';

const sentence = (t: string): string => (/[.!?]$/.test(t) ? t : `${t}.`);

export function commonQuestions(profile: ProviderProfile, view: ProfileView): { q: string; a: string }[] {
  const rows = profile.record_check.rows;
  const summaryOf = (fact: Fact): string | null => rows.find((r) => r.fact === fact)?.summary ?? null;
  const fallback = view.header.name === `NPI ${profile.npi}`;
  const who = fallback ? (profile.kind === 'organization' ? 'this organization' : 'this provider') : view.header.name;
  const out: { q: string; a: string }[] = [];

  out.push({
    q: `What is ${who}'s NPI?`,
    a: `${fallback ? who.charAt(0).toUpperCase() + who.slice(1) : who}'s NPI is ${profile.npi}.`,
  });

  const exclusionRow = rows.find((r) => r.fact === 'exclusions');
  if (exclusionRow) {
    // "None found" matched the NPI only; the row's own caveat about name searches goes with it.
    const caveat = exclusionRow.verdict === 'none_found' && exclusionRow.detail ? ` ${sentence(exclusionRow.detail)}` : '';
    out.push({ q: `Is ${who} on a federal exclusion list?`, a: `${caveat ? sentence(exclusionRow.summary) : exclusionRow.summary}${caveat}` });
  }

  const identity = summaryOf('identity');
  if (identity) {
    const src = profile.record_source;
    const tail =
      src.kind === 'live'
        ? ` This page shows the record CMS served live at ${fmtUtc(src.fetched_at)}.`
        : src.kind === 'archive'
          ? ` CMS could not serve a current record, so this page shows its archived release ${src.release}.`
          : '';
    out.push({ q: `Is ${who}'s record in the CMS directory current?`, a: `${sentence(identity)}${tail}` });
  }

  out.push({
    q: 'How can the record be corrected?',
    a: 'The section "What to fix and where" on this page lists each fact that needs a fix and the place to fix it.',
  });

  const reachable = summaryOf('reachable');
  if (reachable) out.push({ q: `Can software reach ${who} electronically?`, a: sentence(reachable) });

  out.push({ q: 'Does AINPI work for CMS?', a: 'No. AINPI is independent research; CMS did not make or review this page.' });
  return out;
}
