import type { ProviderProfile } from '@/lib/provider-profile';
import { NOT_READ, safeHttpsUrl, type ProfileView } from '@/lib/provider-view';
import { readableName } from '@/lib/readable-name';

export function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby={id}>
      <h2 id={id} className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function AffiliationsSection({ view }: { view: ProfileView }) {
  const a = view.affiliations;
  return (
    <Section id="affiliations-title" title="Practices and affiliations">
      {a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          Affiliations could not be shown right now, because the list of organizations removed on request could not be
          read.
        </p>
      )}
      {!a.roles_read && !a.withheld && (
        <p className="text-sm text-gray-700 mb-2">The CMS practice list could not be read, so it is not shown.</p>
      )}
      {a.partly_read && !a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          Not every practice in the CMS record was read, so some may be missing.
        </p>
      )}
      {!a.medicare_read && (
        <p className="text-sm text-gray-700 mb-2">
          The Medicare clinician file could not be read, so its groups are not shown.
        </p>
      )}
      {a.items.length > 0 ? (
        <ul className="divide-y divide-gray-200">
          {a.items.map((i, k) => (
            <li key={`${i.source}-${i.name}-${k}`} className="py-2 text-sm text-gray-800">
              <span className="font-semibold text-gray-900">{i.name}</span>{' '}
              <span className="text-xs border border-gray-300 px-1.5 py-0.5 rounded-sm text-gray-700">{i.source}</span>
              {i.file_note && <span className="text-xs text-gray-600"> {i.file_note}{i.inactive ? ', marked inactive' : ''}</span>}
              {i.inactive && !i.file_note && <span className="text-xs text-gray-600"> (marked inactive in the record)</span>}
              {i.detail && <span className="block text-gray-600">{i.detail}</span>}
            </li>
          ))}
        </ul>
      ) : (
        a.roles_read && a.complete && a.medicare_read && !a.withheld && <p className="text-sm text-gray-700">No practice or group is named in the sources read.</p>
      )}
      {a.unread_orgs > 0 && (
        <p className="text-xs text-gray-600 mt-2">
          {a.unread_orgs} {a.unread_orgs === 1 ? 'practice' : 'practices'} in the{' '}
          {a.archived_release
            ? `${a.archived_release} release ${a.unread_orgs === 1 ? 'has no name there, so it is' : 'have no name there, so they are'} not shown.`
            : 'CMS record could not be read just now.'}
        </p>
      )}
      {a.unnamed_roles > 0 && (
        <p className="text-xs text-gray-600 mt-2">
          {a.unnamed_roles} {a.unnamed_roles === 1 ? 'role in the CMS record names' : 'roles in the CMS record name'} no
          organization, so {a.unnamed_roles === 1 ? 'it is' : 'they are'} not shown as an affiliation.
        </p>
      )}
    </Section>
  );
}

/** Individuals only. An organization's people and locations are in OrganizationSections. */
export function RecordFactsSection({ view }: { view: ProfileView }) {
  const { unread } = view;
  return (
    <Section id="locations-title" title="Locations, licenses, credentials, languages, telehealth">
      <h3 className="text-sm font-semibold text-gray-900">Locations</h3>
      {view.locations.length > 0 ? (
        <>
          <p className="text-xs text-gray-500 mb-1">
            From {view.locations_source}.
            {view.locations.length > 1 && view.locations.some((l) => l.has_status) ? ' Active first.' : ''}
          </p>
          <ul className="divide-y divide-gray-200 mb-4">
            {view.locations.map((l, i) => (
              <li key={`${l.address}-${i}`} className="py-2 text-sm text-gray-800">
                {l.name && <span className="font-semibold text-gray-900">{l.name}: </span>}
                {l.address}
                {l.phone && <span className="text-gray-600"> · {l.phone}</span>}
                {!l.active && <span className="text-xs text-gray-600"> (marked inactive)</span>}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-gray-700 mb-4">
          {unread.cms_locations
            ? 'The locations in the CMS record could not be read just now, so none is shown.'
            : `No location is listed in the sources read.${unread.nppes ? ' NPPES could not be read just now.' : ''}`}
        </p>
      )}
      <dl className="grid gap-2 text-sm text-gray-800 sm:grid-cols-[11rem_1fr]">
        <dt className="text-gray-600">Specialties</dt>
        <dd>{view.specialties.length ? view.specialties.map((s) => s.text).join('; ') : unread.specialty ? NOT_READ : 'Not listed'}</dd>
        <dt className="text-gray-600">License states</dt>
        <dd>
          CMS directory: {view.license_states_cms.length ? view.license_states_cms.join(', ') : unread.cms ? 'could not be read' : 'none listed'}. NPPES:{' '}
          {view.license_states_nppes.length ? view.license_states_nppes.join(', ') : unread.nppes ? 'could not be read' : 'none listed'}. License numbers
          are not shown here.
        </dd>
        <dt className="text-gray-600">Credentials</dt>
        <dd>{view.credentials.length ? view.credentials.map((c) => (c.full ? `${c.label} (${c.full})` : c.label)).join('; ') : unread.nppes || unread.clinician_file ? NOT_READ : 'Not listed'}</dd>
        <dt className="text-gray-600">Languages</dt>
        <dd>{view.languages.length ? view.languages.join(', ') : unread.cms ? NOT_READ : 'No spoken language is listed in the record'}</dd>
        <dt className="text-gray-600">Telehealth</dt>
        <dd>
          {view.telehealth === null
            ? unread.clinician_file
              ? NOT_READ
              : 'Not stated'
            : view.telehealth
              ? 'Offered, per the Medicare clinician file'
              : 'Not offered, per the Medicare clinician file'}
        </dd>
      </dl>
    </Section>
  );
}

const SOURCE_WORDS: Record<string, string> = {
  ndh: 'CMS directory',
  vendor_file: 'EHR vendor file (the vendor’s own claim)',
};

export function EndpointsSection({ profile }: { profile: ProviderProfile }) {
  const reach = profile.record_check.rows.find((r) => r.fact === 'reachable');
  const { endpoints, direct_addresses: direct } = profile;
  // With an address to show, the row's own sentence says what was and was not found beside it.
  const none = direct.length
    ? reach?.summary
    : reach?.verdict === 'not_checked'
      ? 'Endpoints could not be checked.'
      : 'No endpoint was found in the sources checked.';
  return (
    <Section id="endpoints-title" title="Electronic endpoints">
      {endpoints.length > 0 ? (
        <>
          <h3 className="text-sm font-semibold text-gray-900">FHIR endpoints</h3>
          <ul className="divide-y divide-gray-200">
            {endpoints.map((e) => {
              const href = safeHttpsUrl(e.url);
              return (
                <li key={e.url} className="py-2 text-sm text-gray-800">
                  <span className="font-mono break-all">
                    {href ? (
                      <a href={href} className="underline" target="_blank" rel="noopener noreferrer">
                        {e.url}
                      </a>
                    ) : (
                      e.url
                    )}
                  </span>
                  <span className="block text-xs text-gray-600">
                    {e.tier === 'deterministic' ? 'Direct link' : 'Inferred link'} · {SOURCE_WORDS[e.source] ?? e.source}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="text-sm text-gray-700">{none}</p>
      )}
      {direct.length > 0 && (
        <>
          <h3 className="text-sm font-semibold text-gray-900 mt-4">Direct address (secure messaging)</h3>
          <ul className="divide-y divide-gray-200">
            {direct.map((d, i) => (
              <li key={`${d.address}-${i}`} className="py-2 text-sm text-gray-800">
                <span className="font-mono break-all">{d.address}</span>
                {!d.active && <span className="text-xs text-gray-600"> (marked inactive)</span>}
                <span className="block text-xs text-gray-600">
                  {d.organization ? `For ${readableName(d.organization, 'organization')} · ` : ''}CMS directory
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
