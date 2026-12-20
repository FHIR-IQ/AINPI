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
import ProfileBreadcrumb from './ProfileBreadcrumb';
import ProfileSummary from './ProfileSummary';
import FixCard from './FixCard';
import CommonQuestions from './CommonQuestions';
import ProfileDataScript from './ProfileDataScript';
import ProfileDownloads from './ProfileDownloads';
import ProfileSectionNav, { type NavSection } from './ProfileSectionNav';
import ContextSections, { contextNav } from './ContextSections';
import { DIGITAL_CONTACT_FIX, DIGITAL_CONTACT_LABEL, dayDate, digitalContact, enrichmentView, enrollmentOf } from '@/lib/enrichment-view';
import type { CrosswalkAnswer, EnrollmentFactKey, FileFact } from '@/lib/provider-enrichment';
import { NOT_IN_BUILD } from '@/lib/provider-details';
import FactChips from './FactChips';
import FieldChecklist from './FieldChecklist';
import AskAnAgent from './AskAnAgent';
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

/** The date of our copy of one enrollment file, and whether it is relied on. */
function fileCopyDate(f: FileFact<unknown>): string {
  if (f.state !== 'not_checked') return `Copy from ${dayDate(f.as_of)}`;
  if (f.reason === 'old' && f.as_of) return `Copy from ${dayDate(f.as_of)}, too old to rely on`;
  if (f.reason === 'undated') return 'Our copy has no usable date';
  if (f.reason === 'missing') return NOT_IN_BUILD;
  return 'Could not be read';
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
  // The enrollment files, each with the date of our copy; only when the enrichment store is set up.
  if (profile.enrichment.configured) {
    const en = enrollmentOf(profile);
    const files: [EnrollmentFactKey, string, string][] = [
      ...(individual
        ? ([
            ['order_referring', 'CMS Order and Referring', 'Whether Medicare lists this NPI as eligible to order or refer, and for what.'],
            ['fiss_attending', 'CMS FISS Attending and Rendering', 'Whether this NPI is on the list of attending and rendering providers for hospital and other institutional claims.'],
            ['opt_out', 'CMS Opt Out Affidavits', 'Whether this NPI opted out of Medicare, with the dates.'],
          ] as [EnrollmentFactKey, string, string][])
        : []),
      ['revalidation', 'CMS Revalidation Due Date List', 'Medicare enrollments and their revalidation due dates.'],
      ['deactivated', 'NPPES Deactivated NPI Report', 'The deactivation date, when NPPES returns no record for this NPI.'],
      ['no_digital_contact', 'CMS Public Reporting of Missing Digital Contact Information', 'Whether CMS lists this NPI as having no digital contact information in NPPES.'],
      ['ppef', 'CMS Medicare Fee-For-Service Public Provider Enrollment', 'The Medicare provider type of each enrollment, as the file lists it.'],
    ];
    for (const [key, name, provides] of files) {
      const f = en?.[key];
      out.push({ name, provides: `${provides} Matched by NPI only.`, asOf: f ? fileCopyDate(f) : 'Could not be read' });
    }
    if (individual) {
      const x: CrosswalkAnswer | undefined = profile.enrichment.checked ? profile.enrichment.crosswalk : undefined;
      out.push({
        name: 'CMS Medicare Provider and Supplier Taxonomy Crosswalk',
        provides: 'The Medicare specialty codes CMS maps each taxonomy code to. Applied to this provider\'s taxonomy codes by AINPI, so the codes are derived, not read from this provider\'s record.',
        asOf: !x ? 'Could not be read' : x.state === 'checked' ? `Copy from ${dayDate(x.as_of)}` : x.reason === 'old' && x.as_of ? `Copy from ${dayDate(x.as_of)}, too old to rely on` : x.reason === 'undated' ? 'Our copy has no usable date' : x.reason === 'missing' ? NOT_IN_BUILD : 'Could not be read',
      });
    }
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
 * sheet differ only in `variant`: the sheet is the header, the summary and
 * then the record, with none of the page's navigation.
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
  const page = variant === 'page';
  const jsonHref = npiPath('/api/npd/search?npi=', profile.npi);
  const hasParity = profile.parity_gaps.length > 0;

  const ctx = enrichmentView(profile, view);
  const ndc = digitalContact(profile);
  const extraFixes = ndc ? [{ title: DIGITAL_CONTACT_FIX, label: DIGITAL_CONTACT_LABEL, text: ndc.line, fix: 'nppes' as const }] : [];

  // Each entry is built from the condition that renders its section below.
  const nav: NavSection[] = [];
  const CMS = 'On the CMS record';
  if (individual) {
    nav.push({ id: 'affiliations-title', label: 'Practices and affiliations', group: CMS });
    nav.push({ id: 'locations-title', label: 'Locations', group: CMS });
    nav.push({ id: 'details-title', label: 'Details on the record', group: CMS });
    nav.push({ id: 'endpoints-title', label: 'Electronic endpoints', group: CMS });
  } else {
    nav.push({ id: 'endpoints-title', label: 'Electronic endpoints', group: CMS });
    nav.push({ id: 'people-title', label: 'People who work here', group: CMS });
    nav.push({ id: 'locations-title', label: 'Locations', group: CMS });
    nav.push({ id: 'details-title', label: 'Details on the record', group: CMS });
  }
  for (const c of contextNav(ctx, individual)) nav.push({ ...c, group: 'Context' });
  // The checklist sits under the record check; it is listed with the fixes because it says where to add a field.
  nav.push({ id: 'checklist-title', label: 'Field checklist', group: 'Change and corrections' });
  nav.push({ id: 'history-title', label: 'What changed across releases', group: 'Change and corrections' });
  nav.push({ id: 'fix-list-title', label: 'What to fix and where', group: 'Change and corrections' });
  if (hasParity) nav.push({ id: 'parity-title', label: 'What this page does not show', group: 'About this page' });
  nav.push({ id: 'data-sources-title', label: 'Data sources', group: 'About this page' });
  nav.push({ id: 'questions-title', label: 'Common questions', group: 'About this page' });
  nav.push({ id: 'agent-title', label: 'Ask an agent', group: 'About this page' });

  const printOnly = <PrintButton label="Print" className={PRINT_BTN} />;

  if (!page) {
    return (
      <>
        <ProfileHeader profile={profile} view={view} />
        <ProfileSummary profile={profile} view={view} />
        <p className="text-sm text-gray-800 mb-6">
          Checked {fmtUtc(profile.record_check.checked_at)}.{' '}
          {jsonHref && (
            <Link href={jsonHref} prefetch={false} className="underline print:no-underline" rel="nofollow">
              The same record as JSON
            </Link>
          )}{' '}
          <span className="hidden print:inline">({jsonHref ? `ainpi.dev${jsonHref}` : ''})</span>
        </p>
        <RecordCheckTable check={profile.record_check} actions={printOnly} />
        <FieldChecklist profile={profile} view={view} />
        <PartialNotice profile={profile} />
        {individual && <AffiliationsSection view={view} variant="sheet" />}
        {!individual && <EndpointsSection profile={profile} />}
        {individual ? <LocationsSection view={view} variant="sheet" /> : <OrganizationSections profile={profile} />}
        <DetailsSection view={view} variant="sheet" />
        {individual && <EndpointsSection profile={profile} />}
        <ContextSections view={ctx} individual={individual} />
        <ParityNote gaps={profile.parity_gaps} cmsPageUrl={profile.cms_page_url} />
        <DataSources sources={sourcesFor(profile)} />
      </>
    );
  }

  return (
    <>
      <ProfileBreadcrumb view={view} kind={profile.kind} />
      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <div className="hidden lg:block print:hidden">
          <div className="sticky top-20">
            <ProfileSectionNav sections={nav} layout="column" />
          </div>
        </div>
        <div>
          <ProfileHeader profile={profile} view={view} actions={<ProfileDownloads profile={{ npi: profile.npi, record_check: profile.record_check }} sheetHref={npiPath('/provider/', profile.npi)} />} />
          <ProfileDataScript profile={profile} />
          <ProfileSummary profile={profile} view={view} />
          <FactChips check={profile.record_check} />
          <FixCard check={profile.record_check} extra={extraFixes.map((x) => x.label)} />
          <RecordCheckTable check={profile.record_check} actions={printOnly} />
          <FieldChecklist profile={profile} view={view} />
          <PartialNotice profile={profile} />
          <div className="lg:hidden print:hidden">
            <ProfileSectionNav sections={nav} layout="row" />
          </div>
          {individual ? (
            <>
              <AffiliationsSection view={view} variant="page" />
              <LocationsSection view={view} variant="page" />
              <DetailsSection view={view} variant="page" />
              <EndpointsSection profile={profile} />
            </>
          ) : (
            <>
              <EndpointsSection profile={profile} />
              <OrganizationSections profile={profile} />
              <DetailsSection view={view} variant="page" />
            </>
          )}
          <ContextSections view={ctx} individual={individual} />
          <HistoryList history={profile.history} historyReadable={profile.digest.checked} medicareNote={individual} />
          <FixList check={profile.record_check} extra={extraFixes} />
          <ParityNote gaps={profile.parity_gaps} cmsPageUrl={profile.cms_page_url} />
          <DataSources sources={sourcesFor(profile)} />
          <CommonQuestions profile={profile} view={view} />
          <AskAnAgent npi={profile.npi} kind={profile.kind} />
          {individual && <RemovalRequestLink npi={profile.npi} />}
        </div>
      </div>
    </>
  );
}
