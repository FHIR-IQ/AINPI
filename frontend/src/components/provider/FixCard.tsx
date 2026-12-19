import type { RecordCheck } from '@/lib/record-check';
import { FACT_LABEL } from '@/lib/record-check-labels';

/**
 * A short prompt above the record check; nothing at all when no row needs a fix
 * and there is no extra item. `extra` names fixes that come from outside the
 * record check (CMS's missing digital contact report).
 */
export default function FixCard({ check, extra = [] }: { check: RecordCheck; extra?: string[] }) {
  const rows = check.rows.filter((r) => r.verdict === 'problem' || r.verdict === 'review');
  const n = rows.length + extra.length;
  if (n === 0) return null;
  const tone = rows.some((r) => r.verdict === 'problem') ? 'border-signal' : 'border-amber-700';
  return (
    <div className={`border-2 ${tone} bg-white p-4 mb-6`}>
      <p className="text-sm font-semibold text-gray-900">
        Is this your record? {n} {n === 1 ? 'thing' : 'things'} to check
      </p>
      <p className="mt-1 text-sm text-gray-800">{[...rows.map((r) => FACT_LABEL[r.fact]), ...extra].join(', ')}.</p>
      <p className="mt-2 text-sm">
        <a href="#fix-list-title" className="underline">
          See what to fix and where
        </a>
      </p>
    </div>
  );
}
