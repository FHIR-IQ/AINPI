import type { Metadata } from 'next';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { DatasetJsonLd } from '@/components/JsonLd';
import PlanComparison from '@/components/PlanComparison';
import { PLAN_COMPARISON_JSON, loadPlanComparison } from '@/lib/load-plan-comparison';

/**
 * /plan-directories: counts from health plans' public directory files beside
 * one CMS release, one section per named plan company, alphabetical. Static.
 * Never a score or an ordering by result, and never a row about a person.
 */
export const dynamic = 'force-static';

const SEED = 'https://github.com/ftrotter-gov/CMSPayerEndpointSeed';
const SCRIPT = 'https://github.com/FHIR-IQ/AINPI/blob/main/analysis/plan_directory_compare.py';
const DESCRIPTION =
  'Counts from the provider directory files health plans publish for Medicare Advantage, set beside the CMS National Provider Directory: clinicians, practice ZIP codes and phone numbers, with every denominator.';

export const metadata: Metadata = {
  title: 'Health plan directories beside the CMS directory',
  description: DESCRIPTION,
  alternates: { canonical: 'https://ainpi.dev/plan-directories' },
  openGraph: {
    title: 'Health plan directories beside the CMS directory | AINPI',
    description: DESCRIPTION,
    url: 'https://ainpi.dev/plan-directories',
    type: 'website',
  },
};

export default function PlanDirectoriesPage() {
  const data = loadPlanComparison();
  return (
    <div className="min-h-screen bg-paper">
      <DatasetJsonLd
        name="Health plan provider directories beside the CMS National Provider Directory"
        description={DESCRIPTION}
        url="/plan-directories"
        distributionUrls={[{ url: PLAN_COMPARISON_JSON, format: 'application/json' }]}
        dateModified={data.generatedAt.slice(0, 10)}
        temporalCoverage={data.release}
        variableMeasured="For each plan company: distinct clinician NPIs in its public files, how many are in the CMS release, and how many share a practice ZIP code or a phone number with CMS, share none, or cannot be compared."
        measurementTechnique="The practitioner, role and location files in each listed plan's public FHIR directory are read and compared with one archived CMS release by NPI."
        keywords={['provider directory', 'Medicare Advantage', 'CMS National Provider Directory', 'FHIR']}
        basedOn={[
          { name: 'CMS National Provider Directory public use files', url: 'https://directory.cms.gov/' },
          {
            name: 'Health plan public provider directory files',
            url: SEED,
            description: 'Addresses of the provider directory files that Medicare Advantage plans publish, collected in a public repository.',
          },
        ]}
      />
      <Navbar />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">Exploratory · CMS release {data.release}</p>
        <h1 className="m-0 mt-2 text-balance font-serif text-4xl text-ink">Health plan directories beside the CMS directory</h1>
        <p className="lede measure mt-4">
          Medicare Advantage plans publish their provider directories as public files. For each company
          below we read every clinician, role and location file for the contracts listed, and counted where they list the same clinicians, practice ZIP codes and phone numbers as the CMS National Provider
          Directory.
        </p>

        <PlanComparison data={data} />

        <section className="measure mt-10 space-y-3 text-sm text-gray-700">
          <h2 className="m-0 font-serif text-xl font-normal text-ink">How this was counted</h2>
          <p className="m-0">
            Each clinician NPI counts once per company, however many of its contracts list it. Phone numbers
            come from the clinician&apos;s own record, their active roles and the locations on those roles. ZIP codes come
            from those locations only: the address on a clinician&apos;s own CMS record can be a billing address, so we do
            not compare it. On the CMS side we read roles that name an organization. Fax numbers are left out. Companies are
            listed alphabetically. AINPI chose which companies to read, and a company that is missing here has not been
            read; that says nothing about its directory. We publish counts only, with no clinician names or NPIs.
          </p>
          <p className="m-0">
            We do not know whether a plan and CMS took a value from the same source, so a value both list can still be
            wrong. This comparison is independent research. CMS and the plans did not produce or review it, and it does
            not measure whether a plan meets any requirement.
          </p>
          <p className="m-0">
            Data:{' '}
            <a href={PLAN_COMPARISON_JSON} className="text-primary-600 hover:underline">JSON file</a>. Method:{' '}
            <a href={SCRIPT} className="text-primary-600 hover:underline">the script that produced it</a>. Plan file
            addresses: <a href={SEED} className="text-primary-600 hover:underline">CMSPayerEndpointSeed</a>. CMS side:{' '}
            <Link href="/archive" className="text-primary-600 hover:underline">the release archive</Link>.
          </p>
        </section>
      </main>
    </div>
  );
}
