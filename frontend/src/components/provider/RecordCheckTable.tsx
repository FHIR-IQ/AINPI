import type { CheckRow, RecordCheck } from '@/lib/record-check';
import { badgeFor, FACT_LABEL } from '@/lib/record-check-labels';
import NoBreakDates from '@/components/NoBreakDates';
import { safeHttpsUrl } from '@/lib/provider-view';
import { checkRowId, sourceLabel } from '@/lib/profile-presentation';

export { badgeFor, FACT_LABEL };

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
          <li key={r.fact} id={checkRowId(r.fact)} tabIndex={-1} className="py-3 grid gap-1 sm:grid-cols-[12rem_1fr] sm:gap-4 scroll-mt-20 focus:outline-none">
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
              {/* Every row names its sources and their own dates, open on the page and on the print sheet. */}
              <p className="text-xs text-gray-600 mt-1">
                <span className="font-semibold text-gray-700">{r.sources.length === 1 ? 'Source' : 'Sources'}:</span>{' '}
                {r.sources.length === 0
                  ? 'None named for this row.'
                  : r.sources.map((s, i) => {
                      const href = safeHttpsUrl(s.url);
                      const label = sourceLabel(s);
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
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
