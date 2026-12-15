'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { EMPTY_FORM, advancedInUse, formToQuery, planSearch, queryToForm, type SearchForm } from '@/lib/provider-search-params';
import SearchAnswer, { type Shown } from './SearchAnswer';
import SearchBox from './SearchBox';
import SearchFields from './SearchFields';
import { forgetSearches, runSearch } from './run-search';

/**
 * The search form and its answer. The URL holds the search: submitting only
 * changes the URL, and the effect below runs whatever the URL says, so a
 * shared link, Back and Forward all take the same path as a submit.
 */
export default function ProviderSearch() {
  const router = useRouter();
  const url = useSearchParams().toString();
  const [form, setForm] = useState<SearchForm>(() => queryToForm(new URLSearchParams(url)));
  const [open, setOpen] = useState(() => advancedInUse(form) > 0);
  const [shown, setShown] = useState<Shown>({ state: 'idle' });
  const [problem, setProblem] = useState<{ message: string; inBox: boolean } | null>(null);
  /** Counts repeats of a search the URL already holds. */
  const [again, setAgain] = useState(0);
  const running = useRef<AbortController | null>(null);
  const submitted = useRef<string | null>(null);

  useEffect(() => {
    const asked = queryToForm(new URLSearchParams(url));
    // After a submit the form is already right, and may hold newer typing.
    if (submitted.current !== url) {
      setForm(asked);
      if (advancedInUse(asked) > 0) setOpen(true);
    }
    submitted.current = null;

    const plan = planSearch(asked);
    setProblem(plan.kind === 'invalid' ? plan : null);
    if (plan.kind === 'profile') router.replace(plan.path);
    if (plan.kind !== 'search') {
      setShown({ state: plan.kind === 'profile' ? 'opening' : 'idle' });
      return;
    }
    const ctl = new AbortController();
    running.current = ctl;
    setShown({ state: 'loading' });
    void runSearch(plan.query, ctl.signal).then((answer) => {
      if (ctl.signal.aborted) return;
      if (answer.state === 'refused') {
        setProblem({ message: answer.message, inBox: asked.q !== '' });
        setShown({ state: 'idle' });
      } else {
        setShown(answer);
      }
    });
    return () => ctl.abort();
  }, [url, again, router]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const plan = planSearch(form);
    // The form now asks something else, so a running or shown answer to the old question goes first.
    running.current?.abort();
    if (plan.kind === 'search') {
      setProblem(null);
      setShown({ state: 'loading' });
      if (plan.query === formToQuery(queryToForm(new URLSearchParams(url)))) {
        forgetSearches(plan.query);
        submitted.current = url;
        setAgain((n) => n + 1);
      } else {
        submitted.current = plan.query;
        router.push(`/npd?${plan.query}`, { scroll: false });
      }
      return;
    }
    if (plan.kind === 'profile') {
      setProblem(null);
      setShown({ state: 'opening' });
      router.push(plan.path);
    } else {
      setShown({ state: 'idle' });
      setProblem(plan.kind === 'invalid' ? plan : { message: 'Enter a name, an NPI or a place.', inBox: true });
    }
  }

  const set = (fields: Partial<SearchForm>) => setForm((f) => ({ ...f, ...fields }));
  const inUse = advancedInUse(form);
  return (
    <>
      <form role="search" aria-label="Provider search" onSubmit={submit} className="bg-white border border-gray-300 p-4 sm:p-6 mb-8" noValidate>
        <SearchBox form={form} set={set} errorId={problem ? 'search-problem' : undefined} invalid={!!problem?.inBox} />
        {problem && (
          <p id="search-problem" role="alert" className="text-sm font-semibold text-signal border-l-2 border-signal pl-3 mt-3">
            {problem.message}
          </p>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-controls="search-fields"
          onClick={() => setOpen((v) => !v)}
          className="text-sm font-semibold text-primary-600 min-h-[44px] mt-1 text-left"
        >
          <span aria-hidden="true" className="inline-block w-4 text-left">
            {open ? '−' : '+'}
          </span>
          All fields{inUse > 0 && !open ? ` (${inUse} in use)` : ''}
        </button>
        <div id="search-fields">{open && <SearchFields form={form} set={set} clear={() => setForm(EMPTY_FORM)} />}</div>
      </form>
      <SearchAnswer shown={shown} />
    </>
  );
}
