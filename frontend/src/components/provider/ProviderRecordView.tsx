import Link from 'next/link';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildProfileView, npiPath } from '@/lib/provider-view';
import DataSources, { type DataSource } from '@/components/DataSources';
import PrintButton from '@/components/PrintButton';
import RemovalRequestLink from '@/components/RemovalRequestLink';
import ProfileHeader, { fmtUtc, PartialNotice } from './ProfileHeader';
import { DIGEST_RELEASES } from '@/lib/provider-digest';
import { EXCLUSION_SEARCH } from '@/lib/fix-links';
import RecordCheckTable from './RecordCheckTable';
import FixList from './FixList';
import HistoryList from './HistoryList';
import OrganizationSections from './OrganizationSections';
import ParityNote from './ParityNote';
import { AffiliationsSection, DetailsSection, EndpointsSection, LocationsSection } from './ProfileSections';

const PRINT_BTN =
  'border border-gray-400 bg-white px-3 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-100';

/** The date of our copy of one list, never the day the file was built. */
function copyDate(ex: ProviderProfile['exclusions'], list: 'leie' | 'sam'): string {
  if (!ex.checked) return 'Could not be read';
  const { as_of, current } = ex.sources[list];
  if (!as_of) return 'Our copy has no date';
  return `Copy from ${as_of}${current ? '' : ', too old to count as a check'}`;
}

export function sourcesFor(profile: ProviderProfile): DataSource[] {
  const s = profile.record_source;
  const individual = profile.kind === 'individual';
  const rows = profile.digest.checked ? profile.digest.rows : [];
  const newest = rows.length ? rows[rows.length - 1].release_date : null;
  const nppes = profile.nppes;
  const out: DataSource[] = [
    {
      name: 'CMS National Provider Directory',
      provides: individual
        ? 'The directory record: names, gender, locations, roles, specialties, licenses, languages, Direct addresses and Medicare enrollment flag.'
        : 'The directory record: names, type, addresses, the people with a role there and the locations it manages.',
      asOf:
        s.kind === 'live'
          ? `Read live ${fmtUtc(s.fetched_at)}`
          : s.kind === 'archive'
            ? `Archived release ${s.release}`
            : 'Not available',
      href: 'https://directory.cms.gov/fhir',
      hrefLabel: 'CMS FHIR API',
    },
    {
      name: 'NPPES registry',
      provides: individual
        ? 'Whether the NPI is active, the current and other names, addresses, phone and fax numbers, taxonomy codes, licenses and dates.'
        : 'Whether the NPI is active, the organization names, parent organization, addresses, phone and fax numbers, taxonomy codes and dates.',
      asOf: !nppes.checked
        ? 'Could not be read'
        : `Read live ${fmtUtc(nppes.fetched_at)}${nppes.found && nppes.last_updated ? `. Record last updated ${nppes.last_updated}` : ''}`,
      href: nppes.page_url || undefined,
      hrefLabel: 'NPPES record',
    },
    ...(['leie', 'sam'] as const).map((list) => ({
      name: list === 'leie' ? 'OIG LEIE' : 'SAM exclusions',
      provides: `Whether this NPI is on the federal exclusion list kept by ${list === 'leie' ? 'the HHS Office of Inspector General' : 'SAM.gov'}. Matched by NPI only.`,
      asOf: copyDate(profile.exclusions, list),
      href: EXCLUSION_SEARCH[list].url,
      hrefLabel: 'Search by name',
    })),
  ];
  if (individual) {
    out.push({
      name: 'CMS Doctors and Clinicians file',
      provides: 'Medicare groups, credentials and telehealth.',
      asOf: !profile.digest.checked ? 'Could not be read' : newest ? `Joined to CMS release ${newest}` : 'No row for this NPI',
    });
  }
  out.push({
    name: 'Archived CMS releases',
    provides: 'The release history on this page.',
    asOf: !profile.digest.checked ? 'Could not be read' : `Newest archived release ${newest ?? DIGEST_RELEASES[DIGEST_RELEASES.length - 1]}`,
  });
  return out;
}

/**
 * The whole profile for a built `ProviderProfile`. The page and the verify
 * sheet differ only in `variant`.
 */
export default function ProviderRecordView({
  profile,
  variant = 'page',
}: {
  profile: ProviderProfile;
  variant?: 'page' | 'sheet';
}) {
  const view = buildProfileView(profile);
  const individual = profile.kind === 'individual';
  const verifyHref = npiPath('/provider/', profile.npi);
  const sheetHref = verifyHref ? `${verifyHref}/verify` : null;
  const jsonHref = npiPath('/api/npd/search?npi=', profile.npi);
  const actions =
    variant === 'page' ? (
      <>
        {sheetHref && (
          <Link href={sheetHref} prefetch={false} className={PRINT_BTN} rel="nofollow">
            Verify sheet
          </Link>
        )}
        <PrintButton label="Print" className={PRINT_BTN} />
      </>
    ) : (
      <PrintButton label="Print" className={PRINT_BTN} />
    );

  return (
    <>
      <ProfileHeader profile={profile} view={view} />
      {variant === 'sheet' && (
        <p className="text-sm text-gray-800 mb-6">
          Checked {fmtUtc(profile.record_check.checked_at)}.{' '}
          {jsonHref && (
            <Link href={jsonHref} prefetch={false} className="underline print:no-underline" rel="nofollow">
              The same record as JSON
            </Link>
          )}{' '}
          <span className="hidden print:inline">({jsonHref ? `ainpi.dev${jsonHref}` : ''})</span>
        </p>
      )}
      <RecordCheckTable check={profile.record_check} actions={actions} />
      <PartialNotice profile={profile} />
      {individual && <AffiliationsSection view={view} variant={variant} />}
      {!individual && <EndpointsSection profile={profile} />}
      {individual ? <LocationsSection view={view} variant={variant} /> : <OrganizationSections profile={profile} />}
      <DetailsSection view={view} variant={variant} />
      {individual && <EndpointsSection profile={profile} />}
      <ParityNote gaps={profile.parity_gaps} cmsPageUrl={profile.cms_page_url} />
      {variant === 'page' && (
        <>
          <HistoryList history={profile.history} historyReadable={profile.digest.checked} medicareNote={individual} />
          <FixList check={profile.record_check} />
        </>
      )}
      <DataSources sources={sourcesFor(profile)} />
      {variant === 'page' && individual && <RemovalRequestLink npi={profile.npi} />}
    </>
  );
}
