'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import SearchBox from '@/components/provider-search/SearchBox';
import { EMPTY_FORM, formToQuery, type SearchForm } from '@/lib/provider-search-params';

/** Searches the homepage offers. `query` is the string after `/npd?`. Organizations, specialties and places only. */
export const HOME_EXAMPLES: { label: string; query: string }[] = [
  { label: 'UPMC in Pennsylvania', query: 'q=UPMC&state=PA' },
  { label: 'Cardiologists in Harrisburg, PA', query: 'specialty=207RC0000X&city=Harrisburg&state=PA' },
  { label: 'Providers near ZIP 17101', query: 'near_zip=17101' },
];

/** The homepage search box. It only navigates to /npd, which runs the search; it never fetches. */
export default function HomeSearch() {
  const router = useRouter();
  const [form, setForm] = useState<SearchForm>(EMPTY_FORM);
  const [empty, setEmpty] = useState(false);
  const set = (fields: Partial<SearchForm>) => {
    if (fields.q !== undefined && fields.q.trim()) setEmpty(false);
    setForm((f) => ({ ...f, ...fields }));
  };

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.q.trim()) {
      setEmpty(true);
      document.getElementById('search-q')?.focus();
      return;
    }
    setEmpty(false);
    router.push('/npd?' + formToQuery(form));
  }

  return (
    <div>
      <form role="search" aria-label="Provider search" onSubmit={submit} noValidate>
        <SearchBox form={form} set={set} errorId={empty ? 'search-problem' : undefined} invalid={empty} />
        {empty && (
          <p id="search-problem" role="alert" className="text-sm font-semibold text-signal border-l-2 border-signal pl-3 mt-3">
            Enter a name, an NPI or a place.
          </p>
        )}
      </form>
      <p className="mt-4 text-sm text-gray-700">
        <span className="mr-2 text-gray-600">Try:</span>
        {HOME_EXAMPLES.map((ex) => (
          <Link
            key={ex.query}
            href={'/npd?' + ex.query}
            prefetch={false}
            className="mr-3 inline-block underline text-primary-700 hover:text-signal"
          >
            {ex.label}
          </Link>
        ))}
      </p>
      <p className="mt-2 text-sm text-gray-600">Each provider page names the source of every fact and marks where sources disagree.</p>
      <p className="mt-2 text-sm text-gray-700">
        <Link href="/npd" className="underline text-primary-700 hover:text-signal">
          Open the full NPI lookup and provider search
        </Link>
        , with every field and answers to common questions about NPIs.
      </p>
    </div>
  );
}
