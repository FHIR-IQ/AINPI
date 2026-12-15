import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import Navbar from '@/components/Navbar';
import ProviderSearch from '@/components/provider-search/ProviderSearch';
import { FIX_LINKS } from '@/lib/fix-links';

const TITLE = 'Search US healthcare providers by name, NPI or place';
const DESCRIPTION =
  'Search the CMS National Provider Directory for people and organizations by name, NPI, specialty, city, ZIP code or distance. Each result opens a profile checked against other federal sources.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  // One page to index, whatever search a link carries.
  alternates: { canonical: '/npd' },
  openGraph: { title: `${TITLE} | AINPI`, description: DESCRIPTION, url: 'https://ainpi.dev/npd', type: 'website' },
};

export default function NpdSearchPage() {
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <p className="eyebrow mb-2">Provider search</p>
        <h1 className="font-serif text-3xl sm:text-4xl text-ink mb-3">Find a provider in the CMS directory</h1>
        <p className="lede measure mb-6">
          Search people and organizations with an NPI. Each result opens a profile that compares the CMS record with
          other federal sources.
        </p>

        {/* useSearchParams needs a boundary on a static page. */}
        <Suspense fallback={<p className="text-sm text-gray-700 min-h-[16rem]">Loading the search form.</p>}>
          <ProviderSearch />
        </Suspense>

        <section aria-labelledby="what-title" className="border-t border-gray-300 pt-6 mt-4 measure">
          <h2 id="what-title" className="font-serif text-2xl text-ink mb-3">
            What this searches
          </h2>
          <div className="space-y-3 text-sm text-gray-800">
            <p>
              Every search uses AINPI&rsquo;s index of the CMS file. A search by last name and state alone also asks the live
              CMS National Provider Directory. We rebuild the index after we load a new CMS file, so it can be behind the
              live directory. A profile reads the live record when you open it. AINPI is independent: CMS did not make or
              review this page.
            </p>
            <p>
              Compared with{' '}
              <a href="https://directory.cms.gov/search" className="underline" target="_blank" rel="noopener noreferrer">
                CMS&rsquo;s own search
              </a>
              :
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>One box takes a name, an NPI, an organization or a place. Most of CMS&rsquo;s fields are here too.</li>
              <li>
                CMS&rsquo;s form also takes the name of an organization&rsquo;s authorized official, and the genders Other
                and Unknown. This one does not. Here every search except one by NPI needs a state or a ZIP code.
              </li>
              <li>You can search by distance from a ZIP code, and for people listed as accepting new patients.</li>
              <li>
                A result is labelled when its NPI is in our copy of the OIG exclusion list (LEIE), or in our copy of the SAM
                exclusion list under a name that matches. A SAM entry under another name gets no label here. The profile
                shows it as needing a manual check. Most entries in both lists carry no NPI, so a result with no label is
                not cleared. The note above the results gives
                the date of each copy and links both name searches.
              </li>
              <li>A result also says when the provider is no longer in the current CMS file.</li>
            </ul>
            <p>
              Found an error in your own record? AINPI shows what the sources say and cannot change them. Open your
              profile: its section &ldquo;For providers: what to fix and where&rdquo; names the system to correct. Names,
              practice addresses and specialties are corrected in{' '}
              <a href={FIX_LINKS.nppes.url!} className="underline" target="_blank" rel="noopener noreferrer">
                NPPES
              </a>
              .
            </p>
            <p>
              See also{' '}
              <Link href="/findings" className="underline">
                what AINPI found across the whole directory
              </Link>{' '}
              and the{' '}
              <Link href="/npi" className="underline">
                report cards for single NPIs
              </Link>
              .
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
