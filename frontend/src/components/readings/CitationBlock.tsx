import { DESCRIPTOR, citationLine } from '@/lib/directory-readings';

/** The copy-paste citation for one release, and the fixed descriptor. */
export default function CitationBlock({
  release,
  readOn,
  note,
}: {
  release: string;
  readOn: string;
  note?: string;
}) {
  return (
    <section className="mt-10">
      <h2 className="rule-heading m-0 font-serif text-xl font-normal text-ink">Cite this reading</h2>
      <p className="m-0 text-sm text-gray-700">Copy this line as it stands:</p>
      <pre className="mt-2 whitespace-pre-wrap rounded-sm border border-gray-200 bg-white p-3 font-mono text-xs text-ink [overflow-wrap:anywhere]">
        {citationLine(release, readOn)}
      </pre>
      {note ? <p className="m-0 mt-2 text-xs text-gray-500">{note}</p> : null}
      <p className="mt-6 text-sm text-gray-600">{DESCRIPTOR}</p>
    </section>
  );
}
