/**
 * "Where this data comes from": one row per source, saying what that source
 * contributed to the page, how current it is, and where to check it.
 * Used by the /npd provider profile and the /npi report cards. No hooks, so
 * it renders in server and client components alike.
 */
import NoBreakDates from '@/components/NoBreakDates';

export interface DataSource {
  name: string;
  /** What this source contributes to the page, in plain words. */
  provides: string;
  /** How current it is, e.g. "Release 2026-10-07" or "Fetched 14 Dec 2026, 16:02 UTC". */
  asOf?: string | null;
  href?: string;
  hrefLabel?: string;
}

export default function DataSources({
  sources,
  note,
  title = 'Where this data comes from',
}: {
  sources: DataSource[];
  note?: React.ReactNode;
  title?: string;
}) {
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="data-sources-title">
      <h2 id="data-sources-title" className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
        {title}
      </h2>
      <dl className="divide-y divide-gray-200">
        {sources.map((s) => (
          <div key={s.name} className="py-3 grid gap-1 sm:grid-cols-[14rem_1fr] sm:gap-4">
            <dt className="text-sm font-semibold text-gray-900">
              {s.name}
              {s.asOf && (
                <span className="block text-xs font-normal text-gray-500 font-mono mt-0.5">
                  <NoBreakDates text={s.asOf} />
                </span>
              )}
            </dt>
            <dd className="text-sm text-gray-700">
              <NoBreakDates text={s.provides} />
              {s.href && (
                <>
                  {' '}
                  <a
                    href={s.href}
                    className="underline whitespace-nowrap"
                    {...(s.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  >
                    {s.hrefLabel ?? 'Source'} →
                  </a>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {note && <div className="text-xs text-gray-500 mt-3">{note}</div>}
    </section>
  );
}

/** "2026-12-14T16:02:11.123Z" → "2026-12-14 16:02 UTC"; passes anything else through. */
export function formatUtc(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}
