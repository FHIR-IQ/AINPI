import type { CheckRow, RecordCheck } from '@/lib/record-check';
import NoBreakDates from '@/components/NoBreakDates';
import { FIX_LINKS } from '@/lib/fix-links';
import { FACT_LABEL } from '@/lib/record-check-labels';
import { VerdictBadge } from './RecordCheckTable';

/** "Fully", because the exclusions row is not checked as soon as one of its two lists was not. */
function Unchecked({ rows }: { rows: CheckRow[] }) {
  return (
    <>
      {`${rows.length} ${rows.length === 1 ? 'row' : 'rows'} could not be fully checked: ${rows.map((r) => FACT_LABEL[r.fact]).join(', ')}.`}
    </>
  );
}

/** A fix that comes from outside the record check, with the one place to make it. */
export interface ExtraFix { title: string; text: string; fix: keyof typeof FIX_LINKS }

/** Rows that failed a comparison (problem or review). Clean rows are not listed; unchecked ones are counted and named. */
export default function FixList({ check, extra = [] }: { check: RecordCheck; extra?: ExtraFix[] }) {
  const failed = check.rows.filter((r) => r.verdict === 'problem' || r.verdict === 'review');
  const extraItems = extra.map((x) => {
    const f = FIX_LINKS[x.fix];
    return (
      <li key={x.title} className="py-3 text-sm text-gray-800">
        <p className="font-semibold text-gray-900">{x.title}</p>
        <p className="mt-1">
          <NoBreakDates text={x.text} />
        </p>
        <p className="mt-1 text-gray-700">
          Fix it at:{' '}
          {f.url ? (
            <a href={f.url} className="underline" target="_blank" rel="noopener noreferrer">
              {f.label}
            </a>
          ) : (
            f.label
          )}
        </p>
      </li>
    );
  });
  const unchecked = check.rows.filter((r) => r.verdict === 'not_checked');
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="fix-list-title">
      <h2 id="fix-list-title" className="eyebrow scroll-mt-20 border-b border-gray-300 pb-2 mb-4 block">
        For providers: what to fix and where
      </h2>
      {failed.length === 0 && extra.length === 0 ? (
        <p className="text-sm text-gray-700">
          {unchecked.length ? 'No row that was checked needs a fix. ' : 'No row in the record check needs a fix.'}
          {unchecked.length > 0 && <Unchecked rows={unchecked} />}
        </p>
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
          {extraItems}
        </ul>
      )}
      {failed.length + extra.length > 0 && unchecked.length > 0 && (
        <p className="text-sm text-gray-700 mt-3">
          <Unchecked rows={unchecked} />
        </p>
      )}
    </section>
  );
}
