import { MEDICARE_GROUP_FIRST_RELEASE, type History, type HistoryChange, type HistoryField } from '@/lib/provider-history';
import { tidyZips } from '@/lib/provider-view';
import { taxonomyTextWithCode } from '@/lib/provider-format';
import NoBreakDates from '@/components/NoBreakDates';
import { releaseTimeline } from '@/lib/profile-presentation';
import { readableName, readableWithState } from '@/lib/readable-name';

const FIELD: Record<HistoryField, string> = {
  name: 'Name',
  address: 'Address',
  affiliation: 'Practice affiliation',
  specialty: 'Specialty',
  active: 'Active status',
  new_patients: 'Accepting new patients',
  medicare_group: 'Medicare group',
};

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function uniq(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const i of items) {
    const k = key(i);
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(i);
    }
  }
  return out;
}

function itemText(field: HistoryField, v: string): string {
  if (field === 'specialty') return taxonomyTextWithCode(v);
  if (field === 'address') return tidyZips(readableWithState(v, 'address'));
  if (field === 'medicare_group') return readableWithState(v, 'organization');
  if (field === 'affiliation') return readableName(v, 'organization');
  return v;
}

const SHOWN_MAX = 5;
const PLACEHOLDER_NAME = /^(none|null|n\/a|unknown)$/i;

/** The first few values, then how many more there are. The JSON holds them all. */
function someOf(items: string[]): string {
  const more = items.length - SHOWN_MAX;
  return items.slice(0, SHOWN_MAX).join('; ') + (more > 0 ? ` and ${more.toLocaleString('en-US')} more` : '');
}

/** One line for one field in one release pair: what was added and what was removed. */
export function fieldLine(field: HistoryField, changes: HistoryChange[], kind: 'individual' | 'organization' = 'individual'): string {
  const label = FIELD[field];
  if (field === 'name') {
    // A name change record holds whole ordered lists. Compare the distinct names.
    const before = uniq(changes.flatMap((c) => (c.before ?? '').split('; ').filter(Boolean)));
    const after = uniq(changes.flatMap((c) => (c.after ?? '').split('; ').filter(Boolean)));
    const bk = new Set(before.map(key));
    const ak = new Set(after.map(key));
    // Some files put a word such as NONE where the name belongs. Say so rather than print it as a name.
    const read = (n: string) => (PLACEHOLDER_NAME.test(n.trim()) ? `the placeholder "${n.trim()}" in place of a name` : readableName(n, kind));
    const added = after.filter((n) => !bk.has(key(n))).map(read);
    const removed = before.filter((n) => !ak.has(key(n))).map(read);
    if (added.length === 0 && removed.length === 0) return `${label}: name labels changed, names did not.`;
    return `${label}: ${[added.length ? `added ${someOf(added)}` : '', removed.length ? `removed ${someOf(removed)}` : ''].filter(Boolean).join('. ')}.`;
  }
  const added = uniq(changes.filter((c) => c.change === 'added' && c.after).map((c) => itemText(field, c.after as string)));
  const removed = uniq(changes.filter((c) => c.change === 'removed' && c.before).map((c) => itemText(field, c.before as string)));
  const swaps = changes.filter((c) => c.change === 'changed').map((c) => `${c.before ?? 'none'} to ${c.after ?? 'none'}`);
  const parts = [
    added.length ? `added ${someOf(added)}` : '',
    removed.length ? `removed ${someOf(removed)}` : '',
    ...swaps,
  ].filter(Boolean);
  return `${label}: ${parts.join('. ')}${parts.length ? '.' : ''}`;
}

/**
 * Only a rate above zero is described, and once per field. A null or 0 rate
 * says nothing about how often CMS changes the field, so it never prints "0%".
 */
function rateNote(changes: HistoryChange[]): string | null {
  const p = changes.map((c) => c.directory_wide_pct).find((x) => typeof x === 'number' && x > 0);
  if (typeof p !== 'number') return null;
  return `CMS changed this field for about ${p}% of providers between these releases, so it is not necessarily something this provider did.`;
}

function byField(changes: HistoryChange[]): [HistoryField, HistoryChange[]][] {
  const m = new Map<HistoryField, HistoryChange[]>();
  for (const c of changes) m.set(c.field, [...(m.get(c.field) ?? []), c]);
  return [...m.entries()];
}

export default function HistoryList({
  history,
  historyReadable = true,
  medicareNote = true,
}: {
  history: History | null;
  historyReadable?: boolean;
  /** Individuals only: organizations carry no Medicare group. */
  medicareNote?: boolean;
}) {
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="history-title">
      <h2 id="history-title" className="eyebrow scroll-mt-20 border-b border-gray-300 pb-2 mb-4 block">
        What changed across releases
      </h2>
      {!history ? (
        <p className="text-sm text-gray-700">
          {historyReadable
            ? 'No archived release holds this NPI, so there is no history to show.'
            : 'The release history could not be read.'}
        </p>
      ) : (
        <>
          {/* The timeline: first seen, then one entry per release pair, named by date, with the fields that changed. */}
          <ol className="mb-3 border-l border-gray-300 pl-4 space-y-4">
            {releaseTimeline(history).map((line) => {
              const entry = line.from_release
                ? history.entries.find((e) => e.from_release === line.from_release && e.to_release === line.to_release)
                : undefined;
              return (
                <li key={line.when}>
                  <p className="text-sm font-semibold text-gray-900 font-mono">
                    <NoBreakDates text={line.when} />
                  </p>
                  <p className="text-sm text-gray-800">
                    <NoBreakDates text={line.text} />
                  </p>
                  {entry && entry.changes.length > 0 && (
                    <ul className="mt-1 space-y-1 text-sm text-gray-800">
                      {byField(entry.changes).map(([field, cs]) => {
                        const note = rateNote(cs);
                        return (
                          <li key={field}>
                            {fieldLine(field, cs, medicareNote ? 'individual' : 'organization')}
                            {note && <span className="block text-xs text-gray-600">{note}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
          {history.entries.length === 0 && (
            <p className="text-sm text-gray-700 mb-3">Only one archived release holds this NPI, so there is nothing to compare yet.</p>
          )}
          {history.absent_from.length > 0 && (
            <p className="text-sm text-gray-700 mb-3">
              <NoBreakDates text={`Archived releases that do not hold this NPI: ${history.absent_from.join(', ')}.`} />
            </p>
          )}
        </>
      )}
      {medicareNote && (
        <p className="text-xs text-gray-500">
          <NoBreakDates text={`Medicare group history starts at ${MEDICARE_GROUP_FIRST_RELEASE}; earlier releases are not compared for it.`} />
        </p>
      )}
    </section>
  );
}
