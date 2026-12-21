import Link from 'next/link';
import type { SearchHit, SearchOutcome, SearchQuery } from '@/lib/provider-search';
import { providerPath } from '@/lib/provider-search-params';
import { readableName } from '@/lib/readable-name';
import { EXCLUSION_SEARCH } from '@/lib/fix-links';

type Kind = SearchHit['kind'];

const TONE = {
  bad: 'border-signal bg-red-50 text-signal',
  review: 'border-amber-700 bg-amber-50 text-amber-900',
  plain: 'border-gray-400 bg-gray-100 text-gray-800',
  // The profile's style for a check that was not made.
  unchecked: 'border-dashed border-gray-500 bg-white text-gray-700',
};

function Label({ tone, children }: { tone: keyof typeof TONE; children: React.ReactNode }) {
  return (
    <span className={`inline-block border px-2 py-0.5 text-xs font-semibold rounded-sm ${TONE[tone]}`}>{children}</span>
  );
}

/** What to call the lists that do not count as checked; null when both do. An old copy is one of them. */
function uncheckedLists({ exclusions: { leie, sam } }: SearchOutcome['sources']): string | null {
  const out = [leie, sam].map((l) => l.status === 'not_checked' || l.status === 'old_copy');
  if (out[0] && out[1]) return 'Exclusions';
  return out[0] ? 'OIG LEIE' : out[1] ? 'SAM' : null;
}

function placeOf(hit: SearchHit): string {
  const place = [hit.city && readableName(hit.city, 'place'), hit.state].filter(Boolean).join(', ');
  return place || 'No address in the CMS file';
}

/** Distances are between ZIP code centers, so nothing finer than a mile is claimed. */
function distanceOf(miles: number | null): string | null {
  if (miles === null) return null;
  if (miles === 0) return 'Same ZIP code';
  const n = Math.max(1, Math.round(miles));
  return `About ${n} ${n === 1 ? 'mile' : 'miles'} away`;
}

function labelsOf(hit: SearchHit): [keyof typeof TONE, string][] {
  const out: [keyof typeof TONE, string][] = [];
  if (hit.badges.includes('excluded')) out.push(['bad', 'On a federal exclusion list']);
  if (hit.badges.includes('not_in_current_cms_file')) out.push(['review', 'Not in the current CMS file']);
  if (hit.active === false) out.push(['review', 'Inactive in the CMS file']);
  // Never which name: it may be one the person no longer uses.
  if (hit.matched_other_name) out.push(['plain', 'Found by another name in the CMS record']);
  if (hit.new_patients === true) out.push(['plain', 'Listed as accepting new patients']);
  return out;
}

function Row({ hit }: { hit: SearchHit }) {
  const href = providerPath(hit.npi);
  const name = readableName(hit.display_name, hit.kind);
  const distance = distanceOf(hit.approx_miles);
  const labels = labelsOf(hit);
  return (
    <li className="py-4 grid gap-x-6 gap-y-1 sm:grid-cols-[1fr_15rem]">
      <div className="min-w-0 break-words">
        <p className="text-base text-gray-700">
          {href ? (
            <Link href={href} prefetch={false} rel="nofollow" className="font-semibold text-primary-600 underline underline-offset-2">
              {name}
            </Link>
          ) : (
            <span className="font-semibold text-ink">{name}</span>
          )}
          {hit.credentials.length > 0 && <span>, {hit.credentials.join(', ')}</span>}
        </p>
        {(hit.specialty || hit.kind === 'individual') && (
          <p className="text-sm text-gray-800">{hit.specialty ?? 'Specialty not listed'}</p>
        )}
      </div>
      <div className="text-sm text-gray-700 min-w-0 break-words">
        <p>{placeOf(hit)}</p>
        {distance && <p>{distance}</p>}
        <p>
          NPI <span className="font-mono">{hit.npi}</span>
        </p>
      </div>
      {labels.length > 0 && (
        <p className="flex flex-wrap gap-2 pt-1 sm:col-span-2">
          {labels.map(([tone, words]) => (
            <Label key={words} tone={tone}>
              {words}
            </Label>
          ))}
        </p>
      )}
    </li>
  );
}

/** How to get a cut-off group under the limit: only things the search does not already have. */
function narrowingTip(kind: Kind, q: SearchQuery): string {
  if (q.near) return `Choose a shorter distance${q.specialty ? '' : ' or add a specialty'} to narrow it.`;
  const add: string[] = [];
  if (!q.city && !q.zip) add.push('city');
  const hasFirstName = !!q.given || !!q.text?.includes(' ');
  if (kind === 'individual' && !hasFirstName) add.push('first name');
  if (!q.zip) add.push('ZIP code');
  if (!q.specialty) add.push('specialty');
  return add.length ? `Add a ${add.slice(0, 2).join(' or ')} to narrow it.` : 'Search for the NPI if you know it.';
}

const WORDS: Record<Kind, { title: string; one: string; many: string }> = {
  individual: { title: 'People', one: 'person', many: 'people' },
  organization: { title: 'Organizations', one: 'organization', many: 'organizations' },
};

const countOf = (kind: Kind, n: number): string => `${n} ${n === 1 ? WORDS[kind].one : WORDS[kind].many}`;

function Group({ kind, hits, outcome }: { kind: Kind; hits: SearchHit[]; outcome: SearchOutcome }) {
  const { sources, truncated, query } = outcome;
  const { title, one } = WORDS[kind];
  const id = `results-${kind}`;
  const unchecked = uncheckedLists(sources);
  // Live CMS answers for people only.
  const read = sources.index !== 'not_checked' && (kind === 'organization' || sources.cms_live !== 'not_checked');
  return (
    <section aria-labelledby={id} className="mb-10">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-gray-300 pb-2">
        <h2 id={id} className="font-serif text-2xl text-ink">
          {title}
        </h2>
        {hits.length > 0 && unchecked && <Label tone="unchecked">{unchecked} not checked</Label>}
      </div>
      {truncated[kind] && (
        <p className="text-sm text-gray-800 mt-3">
          Showing the first {hits.length}. {narrowingTip(kind, query)}
        </p>
      )}
      {hits.length > 0 ? (
        <ul className="divide-y divide-gray-200">
          {hits.map((h) => (
            <Row key={h.npi} hit={h} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-700 mt-3">
          {read ? `No ${one} matched.` : `${title} could not be checked.`}
          {read && kind === 'organization' && query.specialty
            ? ' An organization with no specialty in the CMS file cannot match a search by specialty.'
            : ''}
        </p>
      )}
    </section>
  );
}

/**
 * The sentences that qualify an answer. The one about exclusions stands out and
 * links both name searches: silence there reads as "clear".
 */
export function Notes({ outcome }: { outcome: SearchOutcome }) {
  const { leie, sam } = outcome.sources.exclusions;
  const unread = outcome.hits.length > 0 && (leie.status === 'not_checked' || sam.status === 'not_checked');
  const about =
    (outcome.hits.length > 0 ? outcome.notes.find((n) => /exclusion/i.test(n)) : undefined) ??
    (unread ? 'The federal exclusion lists could not be read.' : undefined);
  const rest = outcome.notes.filter((n) => n !== about);
  return (
    <div className="measure space-y-2">
      {about && (
        <p className="text-sm text-gray-800 border-l-2 border-amber-700 pl-3">
          {about}
          {unread && ' A result with no exclusion label has not been cleared.'} Search by name:{' '}
          <a href={EXCLUSION_SEARCH.leie.url} className="underline" target="_blank" rel="noopener noreferrer">
            {EXCLUSION_SEARCH.leie.label}
          </a>
          ;{' '}
          <a href={EXCLUSION_SEARCH.sam.url} className="underline" target="_blank" rel="noopener noreferrer">
            {EXCLUSION_SEARCH.sam.label}
          </a>
        </p>
      )}
      {rest.map((n) => (
        <p key={n} className="text-xs text-gray-600">
          {n}
        </p>
      ))}
    </div>
  );
}

/** One line for the live region: what is shown, never a total of what exists. */
export function summaryOf({ hits, truncated, sources }: SearchOutcome): string {
  const shown = (['individual', 'organization'] as const)
    .map((kind) => [kind, hits.filter((h) => h.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => countOf(kind, n))
    .join(' and ');
  const more = truncated.individual || truncated.organization;
  const unchecked = uncheckedLists(sources);
  return `Showing ${shown}.${more ? ' There are more than are shown.' : ''}${unchecked ? ` ${unchecked === 'Exclusions' ? unchecked : `${unchecked} exclusions`} were not checked.` : ''}`;
}

export default function SearchResults({ outcome }: { outcome: SearchOutcome }) {
  const kinds = (['individual', 'organization'] as const).filter(
    (kind) => outcome.query.type === 'all' || outcome.query.type === kind,
  );
  return (
    <>
      {kinds.map((kind) => (
        <Group key={kind} kind={kind} hits={outcome.hits.filter((h) => h.kind === kind)} outcome={outcome} />
      ))}
    </>
  );
}
