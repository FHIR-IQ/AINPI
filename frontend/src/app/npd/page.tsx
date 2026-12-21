import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import Navbar from '@/components/Navbar';
import { FaqPageJsonLd } from '@/components/JsonLd';
import ProviderSearch from '@/components/provider-search/ProviderSearch';
import { NPD_FAQ, NPPES_REGISTRY_URL, faqAnswerText, type FaqPart } from '@/data/npd-faq';
import { FIX_LINKS } from '@/lib/fix-links';

// The words people type into a search engine for this page: NPI lookup,
// NPI search, NPPES lookup, doctor search. The page must still say plainly
// that AINPI is independent and that NPPES is the official registry.
const TITLE = 'NPI lookup and doctor search by name, specialty or place';
const DESCRIPTION =
  'Independent NPI lookup and provider search over the CMS National Provider Directory: doctors and organizations by name, specialty or ZIP. Not CMS or NPPES.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  // One page to index, whatever search a link carries.
  alternates: { canonical: '/npd' },
  openGraph: { title: `${TITLE} | AINPI`, description: DESCRIPTION, url: 'https://ainpi.dev/npd', type: 'website' },
  // Without this the page inherits the layout's card, which describes the audit, not the search.
  twitter: { card: 'summary_large_image', title: `${TITLE} | AINPI`, description: DESCRIPTION },
};

const EXTERNAL = { className: 'underline', target: '_blank', rel: 'noopener noreferrer' } as const;

function Answer({ parts }: { parts: FaqPart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : p.href.startsWith('/') ? (
          <Link key={i} href={p.href} className="underline">
            {p.text}
          </Link>
        ) : (
          <a key={i} href={p.href} {...EXTERNAL}>
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

export default function NpdSearchPage() {
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <p className="eyebrow mb-2">Provider search</p>
        <h1 className="font-serif text-3xl sm:text-4xl text-ink mb-3">NPI lookup and provider search</h1>
        <p className="lede measure mb-6">
          Look up a doctor, another clinician or an organization by NPI, name, specialty or place. Each result opens a
          profile that compares the CMS record with NPPES and other federal sources. AINPI is independent of CMS. It shows
          what federal records say, not who is open or takes your insurance: call before you go.
        </p>

        {/* useSearchParams needs a boundary on a static page. */}
        <Suspense fallback={<p className="text-sm text-gray-700 min-h-[16rem]">Loading the search form.</p>}>
          <ProviderSearch />
        </Suspense>

        <section aria-labelledby="lookup-title" className="border-t border-gray-300 pt-6 mt-4 measure">
          <h2 id="lookup-title" className="font-serif text-2xl text-ink mb-3">
            What you can look up
          </h2>
          <div className="space-y-3 text-sm text-gray-800">
            <p>
              People, such as doctors, nurses, therapists and other clinicians, and organizations, such as hospitals,
              group practices and pharmacies. Search by NPI, name, specialty, city, state, ZIP code or distance from a
              ZIP code. A profile lists the practices and locations on the CMS record, the NPPES record beside it, any
              match on the two federal exclusion lists, and Medicare enrollment facts from files CMS publishes.
            </p>
          </div>
        </section>

        <section aria-labelledby="nppes-title" className="border-t border-gray-300 pt-6 mt-8 measure">
          <h2 id="nppes-title" className="font-serif text-2xl text-ink mb-3">
            How this differs from the NPPES NPI Registry
          </h2>
          <div className="space-y-3 text-sm text-gray-800">
            <p>
              The{' '}
              <a href={NPPES_REGISTRY_URL} {...EXTERNAL}>
                NPPES NPI Registry
              </a>{' '}
              (npiregistry.cms.hhs.gov) is the official registry of NPI records, run by CMS. It shows what each
              provider reported to NPPES.
            </p>
            <p>
              AINPI does not replace it. A profile here reads NPPES live and sets it beside the CMS National Provider
              Directory, the exclusion lists and the Medicare files, so you can see where the sources agree and where
              they do not. Each fact names its source and date.
            </p>
          </div>
        </section>

        <section aria-labelledby="what-title" className="border-t border-gray-300 pt-6 mt-8 measure">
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
                report cards for NPIs flagged in federal data
              </Link>
              .
            </p>
          </div>
        </section>

        <section aria-labelledby="faq-title" className="border-t border-gray-300 pt-6 mt-8 measure">
          <h2 id="faq-title" className="font-serif text-2xl text-ink mb-3">
            Questions about NPI lookup
          </h2>
          <dl className="divide-y divide-gray-200">
            {NPD_FAQ.map((item) => (
              <div key={item.question} className="py-3">
                <dt className="font-serif text-lg text-ink">{item.question}</dt>
                <dd className="mt-1 text-sm text-gray-800">
                  <Answer parts={item.answer} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
        <FaqPageJsonLd items={NPD_FAQ.map((it) => ({ question: it.question, answer: faqAnswerText(it) }))} />
      </main>
    </div>
  );
}
