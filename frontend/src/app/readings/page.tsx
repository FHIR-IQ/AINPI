import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Navbar from '@/components/Navbar';
import { DatasetJsonLd } from '@/components/JsonLd';
import ReadingsTable from '@/components/readings/ReadingsTable';
import CitationBlock from '@/components/readings/CitationBlock';
import {
  RAW_JSON_PATH,
  REPO_URL,
  RUN_DOC_PATH,
  RUN_DOC_URL,
  commitHref,
  releaseHref,
} from '@/lib/directory-readings';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';

/**
 * /readings: Directory Readings, every rule against every archived release of
 * the CMS National Provider Directory, from frontend/public/api/v1/dq-results.json.
 * Static: the numbers change only when a commit changes that file.
 */
export const dynamic = 'force-static';

const DESCRIPTION =
  'Directory Readings: dated results of open data-quality rules run against every archived release of the CMS National Provider Directory, with numerators, denominators and the commit that ran them.';

export const metadata: Metadata = {
  title: 'Directory Readings',
  description: DESCRIPTION,
  alternates: { canonical: 'https://ainpi.dev/readings' },
  openGraph: {
    title: 'Directory Readings | AINPI',
    description: DESCRIPTION,
    url: 'https://ainpi.dev/readings',
    type: 'website',
  },
};

const RULES_URL = `${REPO_URL}/tree/main/ndh_quality`;

export default function ReadingsPage() {
  const data = loadDirectoryReadings();
  if (!data || data.releases.length === 0) notFound();
  const first = data.releases[0];
  const latest = data.releases[data.releases.length - 1];

  return (
    <div className="min-h-screen bg-paper">
      <DatasetJsonLd
        name="Directory Readings: CMS National Provider Directory, every archived release"
        description="Per-release results of open data-quality rules run against each archived release of the CMS National Provider Directory bulk FHIR export, with each rule's numerator, denominator, version and run commit."
        url="/readings"
        distributionUrls={[{ url: RAW_JSON_PATH, format: 'application/json' }]}
        dateModified={data.generatedAt.slice(0, 10)}
        temporalCoverage={`${first.release}/${latest.release}`}
        variableMeasured="For each rule and archived release: the rule's numerator, denominator and value, its pass or fail status where a threshold is registered, the rule version and the commit that ran it."
        measurementTechnique="Open CC0 data-quality rules (the ndh_quality package) run with duckdb against the archived Delta tables, one release partition at a time."
        keywords={['CMS National Provider Directory', 'NDH', 'FHIR', 'data quality', 'provider directory']}
      />
      <Navbar />
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">Published by AINPI</p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">Directory Readings</h1>

        <div className="measure mt-4 space-y-4">
          <p className="lede m-0">
            A reading is the dated result of one published rule run against one archived release
            of the CMS National Provider Directory file. AINPI reads every release in its archive
            with the same rules, and reads again each time it archives a new release.
          </p>
          <p className="m-0 text-sm text-gray-700">
            A reading counts what the file holds. It does not judge, rank or certify any
            provider, organization or agency.
          </p>
          <p className="m-0 text-sm text-gray-700">
            Each row is a rule and each column a release. A cell gives the value as the rule
            reports it, with its numerator and denominator below. Where a rule has a registered
            expectation, the row label states it and the cell says Pass or Fail. A rule with no
            threshold has no Pass or Fail; we record it every release so you can see it move. A hatched cell
            labelled Not measured has no reading for that release. It is not a zero. A row
            marked as a control checks our own read of the file: if it fails, our read is
            wrong, not the directory.
          </p>
        </div>

        <section className="mt-8">
          <ReadingsTable data={data} />
          <p className="mt-2 text-xs text-gray-500">
            Release dates link to the page for that release, which lists each rule&apos;s
            detail and its change from the release before. Rule titles link to the finding that
            registered the hypothesis, where one exists.
          </p>
        </section>

        <section className="mt-10">
          <h2 className="rule-heading m-0 font-serif text-xl font-normal text-ink">
            When each release was read
          </h2>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500">
                  <th scope="col" className="py-1 pr-4 font-semibold">Release</th>
                  <th scope="col" className="py-1 pr-4 font-semibold">Read (UTC)</th>
                  <th scope="col" className="py-1 font-semibold">Commit</th>
                </tr>
              </thead>
              <tbody>
                {data.releases.map((r) => (
                  <tr key={r.release} className="border-t border-gray-200 align-top">
                    <td className="py-1.5 pr-4">
                      <Link href={releaseHref(r.release)} className="text-primary-600 hover:underline">
                        {r.release}
                      </Link>
                    </td>
                    <td className="py-1.5 pr-4 font-mono text-xs">
                      {r.runAts.map((t) => (
                        <span key={t} className="block">
                          {t}
                        </span>
                      ))}
                    </td>
                    <td className="py-1.5 font-mono text-xs">
                      {r.gitShas.map((sha) => {
                        const href = commitHref(sha);
                        return (
                          <span key={sha} className="block">
                            {href ? (
                              <a href={href} className="text-primary-600 hover:underline">
                                {sha.slice(0, 7)}
                              </a>
                            ) : (
                              sha.slice(0, 7)
                            )}
                          </span>
                        );
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-10">
          <h2 className="rule-heading m-0 font-serif text-xl font-normal text-ink">Sources</h2>
          <ul className="m-0 list-none space-y-1.5 p-0 text-sm">
            <li>
              Raw rows:{' '}
              <a href={RAW_JSON_PATH} className="font-mono text-primary-600 hover:underline">
                {RAW_JSON_PATH}
              </a>
              . This page shows only rows whose{' '}
              <code className="font-mono text-xs">superseded_by</code> is null; earlier runs stay
              in the file, marked.
            </li>
            <li>
              How the releases were read:{' '}
              <a href={RUN_DOC_URL} className="text-primary-600 hover:underline">
                {RUN_DOC_PATH}
              </a>
            </li>
            <li>
              The rules, CC0:{' '}
              <a href={RULES_URL} className="text-primary-600 hover:underline">
                ndh_quality
              </a>
            </li>
            <li>
              The archive the releases are read from:{' '}
              <Link href="/archive" className="text-primary-600 hover:underline">
                the release archive
              </Link>
            </li>
          </ul>
        </section>

        <CitationBlock
          release={latest.release}
          readOn={latest.readOn}
          note="This line cites the newest release. Each release page carries its own."
        />
      </main>
    </div>
  );
}
