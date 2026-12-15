import type { CheckRow, Fact, RecordCheck, Verdict } from '@/lib/record-check';
import NoBreakDates from '@/components/NoBreakDates';
import { safeHttpsUrl } from '@/lib/provider-view';

export const FACT_LABEL: Record<Fact, string> = {
  identity: 'Identity',
  name: 'Name',
  practice_location: 'Practice location',
  specialty: 'Specialty',
  license: 'License',
  exclusions: 'Exclusions',
  medicare: 'Medicare',
  reachable: 'Reachable electronically',
  new_patients: 'Accepting new patients',
};

// The verdict is always written out. Colour only reinforces it, and
// "not checked" has its own dashed style so it never reads as a clean result.
const BADGE: Record<Verdict, { label: string; tone: string }> = {
  ok: { label: 'OK', tone: 'border-green-700 bg-green-50 text-green-900' },
  problem: { label: 'Problem', tone: 'border-signal bg-red-50 text-signal' },
  review: { label: 'Review', tone: 'border-amber-700 bg-amber-50 text-amber-900' },
  not_checked: { label: 'Not checked', tone: 'border-dashed border-gray-500 bg-white text-gray-700' },
  not_stated: { label: 'Not stated', tone: 'border-gray-400 bg-gray-100 text-gray-700' },
  none_found: { label: 'None found', tone: 'border-gray-500 bg-gray-50 text-gray-800' },
};

export function badgeFor(row: CheckRow): { label: string; tone: string } {
  // "Not accepting" is also verdict `ok`, so this row never says OK.
  if (row.fact === 'new_patients' && row.verdict === 'ok') {
    return { label: 'As stated', tone: 'border-gray-400 bg-gray-100 text-gray-800' };
  }
  return BADGE[row.verdict];
}

export function VerdictBadge({ row }: { row: CheckRow }) {
  const b = badgeFor(row);
  return (
    <span className={`inline-block border px-2 py-0.5 text-xs font-semibold rounded-sm ${b.tone}`}>{b.label}</span>
  );
}

export default function RecordCheckTable({ check, actions }: { check: RecordCheck; actions?: React.ReactNode }) {
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="record-check-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-300 pb-2 mb-4">
        <h2 id="record-check-title" className="eyebrow">
          Record check
        </h2>
        {actions && <div className="flex gap-3 print:hidden">{actions}</div>}
      </div>
      <p className="text-xs text-gray-600 mb-3">
        Each row compares public sources for one fact. A result is a comparison of those sources, not a score and not a
        judgment by CMS. Checked <NoBreakDates text={check.checked_at.slice(0, 10)} />.
      </p>
      <ul className="divide-y divide-gray-200">
        {check.rows.map((r) => (
          <li key={r.fact} className="py-3 grid gap-1 sm:grid-cols-[12rem_1fr] sm:gap-4">
            <div className="text-sm font-semibold text-gray-900">{FACT_LABEL[r.fact]}</div>
            <div className="text-sm text-gray-800">
              <p>
                <VerdictBadge row={r} /> <span><NoBreakDates text={r.summary} /></span>
              </p>
              {r.detail && (
                <p className="text-gray-600 mt-1">
                  <NoBreakDates text={r.detail} />
                </p>
              )}
              {!!r.links?.length && (
                <p className="text-gray-600 mt-1">
                  Search by name:{' '}
                  {r.links.map((l, i) => (
                    <span key={l.url}>
                      {i > 0 ? '; ' : ''}
                      <a href={l.url} className="underline" target="_blank" rel="noopener noreferrer">
                        {l.label}
                      </a>
                    </span>
                  ))}
                </p>
              )}
              {r.sources.length > 0 && (
                <p className="text-xs text-gray-500 mt-1">
                  Sources:{' '}
                  {r.sources.map((s, i) => {
                    const href = safeHttpsUrl(s.url);
                    const label = `${s.name}, ${s.as_of ? `as of ${s.as_of}` : s.joined_to ? `joined to CMS release ${s.joined_to}` : 'date not available'}`;
                    return (
                      <span key={`${s.name}-${i}`}>
                        {i > 0 ? '; ' : ''}
                        {href ? (
                          <a href={href} className="underline" target="_blank" rel="noopener noreferrer">
                            <NoBreakDates text={label} />
                          </a>
                        ) : (
                          <NoBreakDates text={label} />
                        )}
                      </span>
                    );
                  })}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
