import { MEDICARE_GROUP_FIRST_RELEASE, type History, type HistoryChange, type HistoryField } from '@/lib/provider-history';

const FIELD: Record<HistoryField, string> = {
  name: 'Name',
  address: 'Address',
  affiliation: 'Practice affiliation',
  specialty: 'Specialty',
  active: 'Active status',
  new_patients: 'Accepting new patients',
  medicare_group: 'Medicare group',
};

function line(c: HistoryChange): string {
  const f = FIELD[c.field];
  if (c.change === 'added') return `${f}: added ${c.after ?? ''}`.trim();
  if (c.change === 'removed') return `${f}: removed ${c.before ?? ''}`.trim();
  return `${f}: ${c.before ?? 'none'} to ${c.after ?? 'none'}`;
}

/**
 * Only a rate above zero is described. A null or 0 rate says nothing about
 * how often CMS changes the field, so it never prints "0%".
 */
function rateNote(c: HistoryChange): string | null {
  const p = c.directory_wide_pct;
  if (typeof p !== 'number' || !(p > 0)) return null;
  return `CMS changed this field for about ${p}% of providers between these releases, so it is not necessarily something this provider did.`;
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
      <h2 id="history-title" className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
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
          <p className="text-sm text-gray-800 mb-3">
            First seen in the {history.first_seen} release. Releases compared: {history.releases.join(', ')}.
            {history.absent_from.length > 0 && ` Not present in: ${history.absent_from.join(', ')}.`}
          </p>
          {history.entries.every((e) => e.changes.length === 0) ? (
            <p className="text-sm text-gray-700 mb-3">No change was recorded between releases.</p>
          ) : (
            <ol className="space-y-4 mb-3">
              {history.entries
                .filter((e) => e.changes.length > 0)
                .map((e) => (
                  <li key={`${e.from_release}|${e.to_release}`}>
                    <p className="text-sm font-semibold text-gray-900 font-mono">
                      {e.from_release} to {e.to_release}
                    </p>
                    <ul className="mt-1 space-y-1 text-sm text-gray-800">
                      {e.changes.map((c, i) => (
                        <li key={i}>
                          {line(c)}
                          {rateNote(c) && <span className="block text-xs text-gray-600">{rateNote(c)}</span>}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
            </ol>
          )}
        </>
      )}
      {medicareNote && (
        <p className="text-xs text-gray-500">
          Medicare group history starts at {MEDICARE_GROUP_FIRST_RELEASE}; earlier releases are not compared for it.
        </p>
      )}
    </section>
  );
}
