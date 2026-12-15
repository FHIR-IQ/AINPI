import type { SearchOutcome } from '@/lib/provider-search';

/** What came back, kept apart so that no kind of failure can be shown as an empty result. */
export type Answer =
  | { state: 'answered'; outcome: SearchOutcome }
  /** 400: the search cannot run as asked; the sentence says what to change. */
  | { state: 'refused'; message: string }
  /** 429. `retryAfter` is in seconds, null when the server did not say. */
  | { state: 'limited'; retryAfter: number | null }
  /** Nothing was checked: a source failure, a network failure or an answer this page cannot read. */
  | { state: 'failed'; retryAfter: number | null };

/**
 * Answers from this visit, so that going back from a profile to the list does
 * not run (and pay for, and count against the visitor's limit) the same search
 * again. Only answers in which every source was read are kept. An old copy of
 * an exclusion list was read, and asking again would read the same copy.
 */
const KEEP_MS = 10 * 60 * 1000;
const kept = new Map<string, { at: number; answer: Answer }>();

/** Forget one search, or all of them. */
export function forgetSearches(query?: string): void {
  if (query === undefined) kept.clear();
  else kept.delete(query);
}

const allRead = ({ sources: s }: SearchOutcome): boolean =>
  ![s.cms_live, s.index, s.exclusions.leie.status, s.exclusions.sam.status].includes('not_checked');

async function request(query: string, signal: AbortSignal): Promise<Answer> {
  const res = await fetch(`/api/npd/search?${query}`, { signal });
  const seconds = Number(res.headers.get('retry-after'));
  const retryAfter = seconds > 0 ? seconds : null;
  if (res.status === 429) return { state: 'limited', retryAfter };
  if (res.status === 400) {
    const { error } = (await res.json()) as { error?: unknown };
    if (typeof error === 'string') return { state: 'refused', message: error };
  }
  if (!res.ok) return { state: 'failed', retryAfter };
  const body = (await res.json()) as { type?: string } & SearchOutcome;
  if (body.type !== 'provider_search' || !Array.isArray(body.hits)) return { state: 'failed', retryAfter: null };
  return { state: 'answered', outcome: body };
}

/** Never throws. After `signal` aborts the answer means nothing and must be ignored. */
export async function runSearch(query: string, signal: AbortSignal): Promise<Answer> {
  const earlier = kept.get(query);
  if (earlier && Date.now() - earlier.at < KEEP_MS) return earlier.answer;
  try {
    const answer = await request(query, signal);
    if (answer.state === 'answered' && allRead(answer.outcome)) {
      kept.set(query, { at: Date.now(), answer });
    }
    return answer;
  } catch {
    return { state: 'failed', retryAfter: null };
  }
}
