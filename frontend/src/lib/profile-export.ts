/**
 * Files a reader can save from a provider profile. Pure. The CSV is built in
 * the browser from the record check on the page; the JSON from the profile the
 * download menu fetches on click (ProfileDownloads).
 */
import type { ProviderProfile } from '@/lib/provider-profile';
import { FIX_LINKS } from '@/lib/fix-links';
import { badgeFor, FACT_LABEL } from '@/lib/record-check-labels';

const EOL = '\r\n';

/** RFC 4180 quoting, after a guard so a spreadsheet never reads a cell as a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const line = (cells: string[]) => cells.map(cell).join(',');

export function recordCheckCsv(profile: Pick<ProviderProfile, 'npi' | 'record_check'>): string {
  const check = profile.record_check;
  const lines = [
    line(['NPI', profile.npi, 'Checked at', check.checked_at]),
    line(['Fact', 'Verdict', 'Summary', 'Sources', 'Source dates', 'Fix at']),
    ...check.rows.map((row) =>
      line([
        FACT_LABEL[row.fact],
        badgeFor(row).label,
        row.summary,
        row.sources.map((s) => s.name).join('; '),
        row.sources.map((s) => `${s.name}: ${s.as_of ?? 'no date'}`).join('; '),
        row.fix_at.map((t) => FIX_LINKS[t].url ?? FIX_LINKS[t].label).join('; '),
      ]),
    ),
  ];
  return lines.join(EOL) + EOL;
}

export function profileJson(profile: ProviderProfile): string {
  return JSON.stringify({ type: 'provider_profile', data: profile }, null, 2);
}

export function exportFileName(profile: Pick<ProviderProfile, 'npi'>, kind: 'csv' | 'json'): string {
  return kind === 'csv' ? `ainpi-${profile.npi}-record-check.csv` : `ainpi-${profile.npi}.json`;
}
