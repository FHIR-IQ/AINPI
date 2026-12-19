import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Navbar from '@/components/Navbar';
import { MAX_NPIS_PER_ADDRESS, NPIS_PER_RUN, MAX_WATCHED_NPIS, UNCONFIRMED_TTL_DAYS, isWatchEnabled } from '@/lib/watch';
import WatchForm from './WatchForm';

/**
 * /watch: sign up for an email when the public records of up to 25 NPIs
 * change. Not indexed, not in the sitemap. 404 unless WATCH_ENABLED=1.
 * `?npi=` prefills the list (10 digits only; checked again on submit).
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Watch an NPI',
  description: 'Get an email when the public records of an NPI change.',
  robots: { index: false, follow: false },
};

function prefill(v: string | string[] | undefined): string {
  const list = (Array.isArray(v) ? v : v ? [v] : [])
    .flatMap((s) => s.split(/[\s,;]+/))
    .filter((s) => /^\d{10}$/.test(s));
  return [...new Set(list)].slice(0, MAX_NPIS_PER_ADDRESS).join('\n');
}

export default function WatchPage({ searchParams }: { searchParams: { npi?: string | string[] } }) {
  if (!isWatchEnabled()) notFound();
  const everyDays = Math.ceil(MAX_WATCHED_NPIS / NPIS_PER_RUN);
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">Watch</p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">Get an email when an NPI&apos;s public records change</h1>
        <p className="lede measure mt-4">
          Enter up to {MAX_NPIS_PER_ADDRESS} NPIs, your own or ones you work with. Individuals and organizations both work.
          We email you only when something we check has changed. It is free.
        </p>

        <section className="mt-10 grid gap-6 sm:grid-cols-2">
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">What we check</h2>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-gray-600">
              <li>The CMS National Provider Directory record, when CMS publishes a new release</li>
              <li>NPPES status (active or deactivated), read live from the NPI Registry</li>
              <li>The OIG LEIE and SAM.gov exclusion lists, matched by NPI</li>
              <li>Medicare&apos;s Order and Referring file</li>
              <li>The Medicare opt-out list</li>
              <li>The Medicare revalidation due date list</li>
              <li>The NPPES deactivation report</li>
            </ul>
            <p className="mt-2 text-xs text-gray-500">
              A source is compared only when our copy of it is current. Each line of an alert names its source and that
              source&apos;s own date.
            </p>
          </div>
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">How often</h2>
            <p className="mt-1 text-sm text-gray-600">
              We run the check once a day, oldest check first, so every NPI is checked at least every {everyDays === 1 ? 'day' : `${everyDays} days`}.
              You get at most one email a day, and only when something changed. The first check after you confirm sets the
              starting point and sends nothing.
            </p>
            <h2 className="m-0 mt-4 text-base font-medium text-ink">How to stop</h2>
            <p className="mt-1 text-sm text-gray-600">
              Every alert has a one-click link that deletes your address and every NPI it watched. A request you do not
              confirm within {UNCONFIRMED_TTL_DAYS} days is deleted.
            </p>
          </div>
        </section>

        <section className="mt-12 border-t border-gray-200 pt-8">
          <h2 className="m-0 font-serif text-2xl text-ink">Start a watch</h2>
          <div className="mt-6">
            <WatchForm initialNpis={prefill(searchParams?.npi)} />
          </div>
        </section>

        <p className="measure mt-10 text-xs text-gray-600">
          AINPI is independent research on public CMS, NPPES, OIG and SAM.gov data. It is not produced or endorsed by CMS,
          HHS, OIG or GSA. A change in an alert is a reason to look at the source, not a finding about the provider. See our{' '}
          <Link href="/privacy" className="text-primary-600 underline underline-offset-2">privacy policy</Link>.
        </p>
      </main>
    </div>
  );
}
