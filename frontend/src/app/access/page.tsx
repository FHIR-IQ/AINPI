import type { Metadata } from 'next';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { DEVELOPER_IDLE_DAYS } from '@/lib/key-liveness';
import { TIERS } from '@/lib/rate-limit';
import DeveloperKeyForm from './DeveloperKeyForm';

/**
 * /access: how to get access to AINPI's API and MCP server. A free developer
 * key from the form (it replaced the 14-day trial on 2026-12-22; /trial
 * redirects here), and the partner process. Static page; the form posts to
 * /api/v1/trial, which emails the key. No prices are shown.
 */
export const dynamic = 'force-static';

const DESCRIPTION =
  'Get a free AINPI developer key for the API and MCP server: higher limits on provider-directory search across the CMS National Provider Directory, NPPES and payer directories, and sign-in for Claude and other assistants. Or apply to partner with AINPI.';

export const metadata: Metadata = {
  title: 'Developer access',
  description: DESCRIPTION,
  openGraph: { title: 'AINPI developer access', description: DESCRIPTION, url: 'https://ainpi.dev/access', type: 'website' },
};

const anon = TIERS.anonymous;
const dev = TIERS.developer;

export default function AccessPage() {
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">Developer access</p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">Build on AINPI</h1>
        <p className="lede measure mt-4">
          For teams that build on provider directory data: analytics firms, payer and market access teams, health systems,
          consultants and app developers. A developer key is free and arrives by email in about a minute. No card is needed.
        </p>

        <section className="mt-10 grid gap-6 sm:grid-cols-2">
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">Roster verification</h2>
            <p className="mt-1 text-sm text-gray-600">
              Check up to 25 NPIs per call against the CMS National Provider Directory, the live NPPES registry, OIG and SAM
              exclusions, and FHIR endpoint reach. Each check also reads six CMS public files: four from Medicare enrollment, the
              NPPES deactivation report and the missing digital contact report. Every source comes with its date. Results are
              signals to verify at the source, not a clearance.
            </p>
          </div>
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">Higher limits</h2>
            <p className="mt-1 text-sm text-gray-600">
              {(dev.perDay / anon.perDay).toFixed(0)} times the anonymous daily quota and{' '}
              {Math.floor(dev.perMinute / anon.perMinute)} times the per-minute rate on the search API.
            </p>
          </div>
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">Cross-source search</h2>
            <p className="mt-1 text-sm text-gray-600">
              One query across the CMS National Provider Directory, NPPES and four payer directories, with each source shown
              side by side.
            </p>
          </div>
          <div className="border-t border-gray-300 pt-3">
            <h2 className="m-0 text-base font-medium text-ink">MCP server</h2>
            <p className="mt-1 text-sm text-gray-600">
              Add <code>https://ainpi.dev/api/account/mcp</code> to Claude, ChatGPT or another assistant and sign in with your
              key, or connect an agent directly.
            </p>
          </div>
        </section>

        <p className="measure mt-8 text-sm text-gray-600">
          The published findings and files under <code>/api/v1/</code> are free with no key. A key covers the live search
          routes, which cost money to run. See the{' '}
          <Link href="/developer" className="text-primary-600 underline underline-offset-2">developer docs</Link> for every
          route.
        </p>

        <section id="developer-key" className="mt-12 scroll-mt-20 border-t border-gray-200 pt-8">
          <h2 className="m-0 font-serif text-2xl text-ink">Developer key</h2>
          <p className="measure mt-2 text-sm text-gray-600">
            The key has no end date. It keeps working while you use it and lapses after {DEVELOPER_IDLE_DAYS} days without
            use. A request with the key, or a connected assistant refreshing its sign-in, counts as use.
          </p>
          <div className="mt-6">
            <DeveloperKeyForm />
          </div>
        </section>

        <section id="partner" className="mt-12 scroll-mt-20 border-t border-gray-200 pt-8">
          <h2 className="m-0 font-serif text-2xl text-ink">Partner with AINPI</h2>
          <p className="measure mt-2 text-sm text-gray-600">
            For organizations that need higher limits, larger roster batches, the release archive on Databricks, or a named
            contact. A partner key keeps working when the daily spend ceiling pauses anonymous and self-serve traffic. We
            agree terms case by case. Applications open here shortly; until then,{' '}
            <a href="mailto:gene@fhiriq.com?subject=Partnering%20with%20AINPI" className="text-primary-600 underline underline-offset-2">
              email us
            </a>{' '}
            with your organization and what you want to build.
          </p>
        </section>

        <section id="terms" className="mt-12 scroll-mt-20 border-t border-gray-200 pt-8">
          <h2 className="m-0 font-serif text-2xl text-ink">Developer key terms</h2>
          <ul className="measure mt-3 list-disc space-y-1 pl-5 text-sm text-gray-700">
            <li>
              The key lapses after {DEVELOPER_IDLE_DAYS} days without use. We email you about ten days before, and once when it
              lapses. After that it returns 401; request a new key here with the same address.
            </li>
            <li>
              If total daily use of the site passes its spend ceiling, developer keys are paused along with anonymous traffic
              until the next UTC day. Partner keys keep working.
            </li>
            <li>
              All self-serve keys share a daily capacity. On a day it runs out, developer keys get 503 until the next UTC
              day.
            </li>
            <li>One key per email address at a time.</li>
            <li>Keep the key private. All use of it counts against your quota.</li>
            <li>
              AINPI is research on public CMS and federal data, provided as is with no service commitment. Verify any number
              against the primary source before acting on it.
            </li>
            <li>We may end a key that is used to bulk-copy the data or to harm the service.</li>
          </ul>
        </section>
      </main>
    </div>
  );
}
