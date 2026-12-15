import type { SearchOutcome } from '@/lib/provider-search';
import SearchResults, { Notes, summaryOf } from './SearchResults';
import type { Answer } from './run-search';

/** What the area under the form shows. A refusal is shown in the form, so it is not here. */
export type Shown = { state: 'idle' | 'loading' | 'opening' } | Exclude<Answer, { state: 'refused' }>;

function wait(seconds: number): string {
  if (seconds <= 90) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** Every source was asked and answered. Only then is an empty list a "no match". */
const allRead = ({ sources }: SearchOutcome): boolean =>
  sources.index !== 'not_checked' && sources.cms_live !== 'not_checked';

function headline(shown: Shown): string {
  switch (shown.state) {
    case 'idle':
      return '';
    case 'loading':
      return 'Searching the CMS directory.';
    case 'opening':
      return 'Opening the provider profile.';
    case 'limited':
      return `Too many searches from this address. Try again ${shown.retryAfter ? `in ${wait(shown.retryAfter)}` : 'later'}.`;
    case 'failed': {
      // The spend limit also answers here, with an hour; "a minute" would be untrue then.
      const when = shown.retryAfter && shown.retryAfter > 60 ? wait(shown.retryAfter) : 'a minute';
      return `The search could not run just now. Nothing was checked. Try again in ${when}.`;
    }
    case 'answered':
      if (shown.outcome.hits.length) return summaryOf(shown.outcome);
      return allRead(shown.outcome)
        ? 'No match for this search in the CMS data we searched'
        : 'Part of this search could not run, and the rest found nothing. Try again in a minute.';
  }
}

// Each kind of non-answer has its own frame and its own words; colour alone never tells them apart.
const QUIET = 'mb-4 text-sm text-gray-700';
const FRAME: Record<'none' | 'partial' | 'limited' | 'failed', string> = {
  none: 'bg-white border border-gray-300 p-6 mb-10',
  partial: 'bg-amber-50 border border-dashed border-amber-700 p-6 mb-10',
  limited: 'bg-gray-100 border-l-4 border-gray-600 px-6 py-4 mb-10',
  failed: 'bg-white border-2 border-signal p-6 mb-10',
};
const HEADLINE: Record<keyof typeof FRAME, string> = {
  none: 'font-serif text-2xl text-ink',
  partial: 'text-base font-semibold text-amber-900',
  limited: 'text-base font-semibold text-gray-900',
  failed: 'text-base font-semibold text-signal',
};

function frameOf(shown: Shown): keyof typeof FRAME | null {
  if (shown.state === 'limited' || shown.state === 'failed') return shown.state;
  if (shown.state === 'answered' && !shown.outcome.hits.length) return allRead(shown.outcome) ? 'none' : 'partial';
  return null;
}

function ThingsToTry({ exact }: { exact: boolean }) {
  return (
    <>
      <p id="things-to-try" className="text-sm font-semibold text-gray-900 mt-3">
        Things to try
      </p>
      <ul aria-labelledby="things-to-try" className="list-disc pl-5 text-sm text-gray-800 space-y-1 mt-1">
        <li>{exact ? 'Turn off "Exact match only".' : 'Try another spelling, or only the last name.'}</li>
        <li>Search a wider area: the whole state, or a longer distance from the ZIP code.</li>
        <li>If you know the NPI, type it in the box.</li>
      </ul>
      <p className="text-sm text-gray-800 mt-3">
        A provider can have an NPI and not be in the CMS directory.{' '}
        <a href="https://npiregistry.cms.hhs.gov/search" className="underline" target="_blank" rel="noopener noreferrer">
          Search the NPPES registry
        </a>
        , which lists NPIs.
      </p>
    </>
  );
}

/** The status line is always in the page, so a screen reader announces each change to it. */
export default function SearchAnswer({ shown }: { shown: Shown }) {
  const frame = frameOf(shown);
  const outcome = shown.state === 'answered' ? shown.outcome : null;
  return (
    <div>
      <div className={frame ? FRAME[frame] : undefined}>
        <p role="status" aria-live="polite" className={frame ? HEADLINE[frame] : QUIET}>
          {headline(shown)}
        </p>
        {frame === 'none' && <ThingsToTry exact={!!outcome?.query.exact} />}
        {frame && outcome && outcome.notes.length > 0 && (
          <div className="mt-4">
            <Notes outcome={outcome} />
          </div>
        )}
      </div>
      {outcome && outcome.hits.length > 0 && (
        <>
          <div className="mb-6">
            <Notes outcome={outcome} />
          </div>
          <SearchResults outcome={outcome} />
        </>
      )}
    </div>
  );
}
