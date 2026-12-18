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
  const set = (fields: Partial<SearchForm>) => setForm((f) => ({ ...f, ...fields }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.q.trim()) {
      document.getElementById('search-q')?.focus();
      return;
    }
    router.push('/npd?' + formToQuery(form));
  }

  return (
    <div>
      <form role="search" aria-label="Provider search" onSubmit={submit}>
        <SearchBox form={form} set={set} invalid={false} />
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
      <p className="mt-2 text-sm text-gray-600">Every result shows where each fact came from and what disagrees.</p>
    </div>
  );
}
