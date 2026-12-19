import type { RecordCheck } from '@/lib/record-check';
import { factChips } from '@/lib/profile-presentation';

// The verdict is written in every chip. Colour only reinforces it, and "not checked" is dashed, as in the table.
const TONE: Record<string, string> = {
  problem: 'border-signal text-signal',
  review: 'border-ink text-ink',
  not_checked: 'border-dashed border-gray-500 text-gray-700',
};

/**
 * One link per record-check row that is Problem, Review or Not checked, each to
 * its row. Plain anchors, so they work without JavaScript. Nothing at all when
 * no row qualifies.
 */
export default function FactChips({ check }: { check: RecordCheck }) {
  const chips = factChips(check);
  if (!chips.length) return null;
  return (
    <nav aria-label="Record check rows to look at" className="mb-6 print:hidden">
      <ul className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <li key={c.fact}>
            <a
              href={c.href}
              className={`inline-block border bg-white px-2 py-0.5 text-xs font-semibold rounded-sm hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 ${TONE[c.verdict] ?? ''}`}
            >
              {c.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
