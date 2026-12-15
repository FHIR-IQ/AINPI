import type { RecordCheck } from '@/lib/record-check';
import NoBreakDates from '@/components/NoBreakDates';
import { FIX_LINKS } from '@/lib/fix-links';
import { FACT_LABEL, VerdictBadge } from './RecordCheckTable';

/** Rows that failed a comparison (problem or review). Unchecked and clean rows are not listed. */
export default function FixList({ check }: { check: RecordCheck }) {
  const failed = check.rows.filter((r) => r.verdict === 'problem' || r.verdict === 'review');
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="fix-list-title">
      <h2 id="fix-list-title" className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
        For providers: what to fix and where
      </h2>
      {failed.length === 0 ? (
        <p className="text-sm text-gray-700">No row in the record check needs a fix.</p>
      ) : (
        <ul className="divide-y divide-gray-200">
          {failed.map((r) => (
            <li key={r.fact} className="py-3 text-sm text-gray-800">
              <p className="font-semibold text-gray-900">
                {FACT_LABEL[r.fact]} <VerdictBadge row={r} />
              </p>
              <p className="mt-1">
                <NoBreakDates text={r.summary} />
              </p>
              {r.fix_at.length > 0 && (
                <p className="mt-1 text-gray-700">
                  Fix it at:{' '}
                  {r.fix_at.map((t, i) => {
                    const f = FIX_LINKS[t];
                    return (
                      <span key={t}>
                        {i > 0 ? '; ' : ''}
                        {f.url ? (
                          <a href={f.url} className="underline" target="_blank" rel="noopener noreferrer">
                            {f.label}
                          </a>
                        ) : (
                          f.label
                        )}
                      </span>
                    );
                  })}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
