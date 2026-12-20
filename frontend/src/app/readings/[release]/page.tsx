import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Navbar from '@/components/Navbar';
import { DatasetJsonLd } from '@/components/JsonLd';
import ReleaseReadings from '@/components/readings/ReleaseReadings';
import CitationBlock from '@/components/readings/CitationBlock';
import {
  RAW_JSON_PATH,
  RUN_DOC_PATH,
  RUN_DOC_URL,
  commitHref,
  isReleaseDate,
  releaseHref,
} from '@/lib/directory-readings';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';

/**
 * /readings/<release>: the citable edition of one release's readings. One
 * static page per release in the live rows of dq-results.json; any other path
 * is a 404, never a live lookup.
 */
export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  const data = loadDirectoryReadings();
  return data.releases.map((r) => ({ release: r.release }));
}

type Props = { params: Promise<{ release: string }> };

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params;
  const release = params.release;
  const description = `Directory Readings for the CMS National Provider Directory release ${release}: each open data-quality rule's value, numerator, denominator, status and change from the previous archived release.`;
  return {
    title: `Directory Readings: release ${release}`,
    description,
    alternates: { canonical: `https://ainpi.dev/readings/${release}` },
    openGraph: {
      title: `Directory Readings: release ${release} | AINPI`,
      description,
      url: `https://ainpi.dev/readings/${release}`,
      type: 'article',
    },
  };
}

export default async function ReleaseReadingsPage(props: Props) {
  const params = await props.params;
  const data = loadDirectoryReadings();
  const release = params.release;
  if (!isReleaseDate(release)) notFound();
  const idx = data.releases.findIndex((r) => r.release === release);
  if (idx < 0) notFound();
  const info = data.releases[idx];
  const previous = idx > 0 ? data.releases[idx - 1] : null;
  const next = idx < data.releases.length - 1 ? data.releases[idx + 1] : null;

  return (
    <div className="min-h-screen bg-paper">
      <DatasetJsonLd
        name={`Directory Readings: CMS National Provider Directory release ${release}`}
        description={`Results of open data-quality rules run against the ${release} release of the CMS National Provider Directory bulk FHIR export, read from the AINPI archive, with each rule's numerator, denominator and version.`}
        url={releaseHref(release)}
        distributionUrls={[{ url: RAW_JSON_PATH, format: 'application/json' }]}
        dateModified={info.readOn}
        temporalCoverage={release}
        variableMeasured="For each rule: its numerator, denominator and value for this release, its pass or fail status where a threshold is registered, the rule version and the commit that ran it."
        measurementTechnique="Open CC0 data-quality rules (the ndh_quality package) run with duckdb against the archived Delta table partition for this release."
        keywords={['CMS National Provider Directory', 'NDH', 'FHIR', 'data quality', release]}
      />
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">
          <Link href="/readings" className="hover:underline">
            Directory Readings
          </Link>{' '}
          · Published by AINPI
        </p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">Release {release}</h1>

        <div className="measure mt-4 space-y-4">
          <p className="lede m-0">
            Readings of the CMS National Provider Directory release {release}, read from the
            AINPI archive on {info.readOn}. Each rule shows its value, numerator and denominator,
            its expectation where it has one, and the change from the previous archived release.
          </p>
          <p className="m-0 text-sm text-gray-700">
            The page prints a change only when both readings use the same rule version and
            nothing on record changes what the rule counts. Otherwise the entry says not
            comparable, and why. A reading counts what the file holds and passes no judgment on
            any provider, organization or agency.
          </p>
          <p className="m-0 text-xs text-gray-500">
            Read at{' '}
            <span className="font-mono">{info.runAts.join(', ')}</span> UTC by commit{' '}
            {info.gitShas.map((sha, i) => {
              const href = commitHref(sha);
              return (
                <span key={sha} className="font-mono">
                  {i > 0 ? ', ' : ''}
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
            {info.engines.length ? ` with ${info.engines.join(', ')}` : ''}.
          </p>
        </div>

        <nav aria-label="Other releases" className="mt-6 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {previous ? (
            <Link href={releaseHref(previous.release)} className="text-primary-600 hover:underline">
              Previous release: {previous.release}
            </Link>
          ) : null}
          {next ? (
            <Link href={releaseHref(next.release)} className="text-primary-600 hover:underline">
              Next release: {next.release}
            </Link>
          ) : null}
          <Link href="/readings" className="text-primary-600 hover:underline">
            All releases
          </Link>
        </nav>

        <section className="mt-6">
          <ReleaseReadings data={data} release={release} />
        </section>

        <section className="mt-6 border-t border-gray-300 pt-6 text-sm">
          <ul className="m-0 list-none space-y-1.5 p-0">
            <li>
              Raw rows:{' '}
              <a href={RAW_JSON_PATH} className="font-mono text-primary-600 hover:underline">
                {RAW_JSON_PATH}
              </a>
            </li>
            <li>
              How the releases were read:{' '}
              <a href={RUN_DOC_URL} className="text-primary-600 hover:underline">
                {RUN_DOC_PATH}
              </a>
            </li>
          </ul>
        </section>

        <CitationBlock release={release} readOn={info.readOn} />
      </main>
    </div>
  );
}
