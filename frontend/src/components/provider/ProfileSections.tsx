import { Fragment } from 'react';
import Link from 'next/link';
import type { ProviderProfile } from '@/lib/provider-profile';
import { npiPath, PREVIOUS_MAX, safeHttpsUrl, type PlaceFact, type ProfileView } from '@/lib/provider-view';
import { placeText } from '@/lib/provider-details';
import { readableName } from '@/lib/readable-name';
import { ENDPOINT_SOURCE_WORDS } from '@/lib/record-check';
import { digitalContact } from '@/lib/enrichment-view';

export function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby={id}>
      <h2 id={id} className="eyebrow scroll-mt-20 border-b border-gray-300 pb-2 mb-4 block">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The page shows the first of a long list; the verify sheet shows all of it. */
export type Variant = 'page' | 'sheet';
const LIST_MAX = 10;
const firstOf = <T,>(items: T[], variant: Variant, max = LIST_MAX): T[] => (variant === 'sheet' ? items : items.slice(0, max));

function More({ total, shown }: { total: number; shown: number }) {
  return total > shown ? <span className="block text-xs text-gray-600 mt-1">and {total - shown} more</span> : null;
}

export function AffiliationsSection({ view, variant }: { view: ProfileView; variant: Variant }) {
  const a = view.affiliations;
  const items = firstOf(a.items, variant);
  return (
    <Section id="affiliations-title" title="Practices and affiliations">
      {a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          Affiliations could not be shown right now, because the list of organizations removed on request could not be
          read.
        </p>
      )}
      {!a.roles_read && !a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          {a.no_record
            ? 'The CMS directory has no record of this provider, so it lists no practices.'
            : 'The CMS practice list could not be read, so it is not shown.'}
        </p>
      )}
      {a.partly_read && !a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          Not every practice in the CMS record was read, so some may be missing.
        </p>
      )}
      {!a.medicare_read && !a.withheld && (
        <p className="text-sm text-gray-700 mb-2">
          The Medicare clinician file could not be read, so its groups are not shown.
        </p>
      )}
      {a.items.length > 0 ? (
        <>
          <ul className="divide-y divide-gray-200">
            {items.map((i, k) => {
              const href = i.npi ? npiPath('/provider/', i.npi) : null;
              return (
                <li key={`${i.source}-${i.name}-${k}`} className="py-2 text-sm text-gray-800">
                  <span className="font-semibold text-gray-900">{i.name}</span>{' '}
                  <span className="text-xs border border-gray-300 px-1.5 py-0.5 rounded-sm text-gray-700">{i.source}</span>
                  {i.file_note && <span className="text-xs text-gray-600"> {i.file_note}{i.inactive ? ', marked inactive' : ''}</span>}
                  {i.inactive && !i.file_note && <span className="text-xs text-gray-600"> (marked inactive in the record)</span>}
                  {href && (
                    <span className="text-xs text-gray-600">
                      {i.file_note ? '; ' : ' '}
                      NPI{' '}
                      <Link href={href} prefetch={false} className="font-mono underline">
                        {i.npi}
                      </Link>
                    </span>
                  )}
                  {i.detail && <span className="block text-gray-600">{i.detail}</span>}
                  {i.parent && <span className="block text-xs text-gray-600">{capitalFirst(i.parent)}</span>}
                </li>
              );
            })}
          </ul>
          <More total={a.items.length} shown={items.length} />
        </>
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
      {a.no_org_roles > 0 && a.archived_release && (
        <p className="text-xs text-gray-600 mt-2">
          {a.no_org_roles} {a.no_org_roles === 1 ? 'role' : 'roles'} in the {a.archived_release} release{' '}
          {a.no_org_roles === 1 ? 'names' : 'name'} no organization that release resolves.
        </p>
      )}
      {a.unnamed_roles > 0 && (
        <p className="text-xs text-gray-600 mt-2">
          {a.unnamed_roles} {a.unnamed_roles === 1 ? 'role in the CMS record gives' : 'roles in the CMS record give'} an
          organization&apos;s NPI and no name, so {a.unnamed_roles === 1 ? 'it is' : 'they are'} not shown as an affiliation.
        </p>
      )}
      <PreviousAffiliationsList list={view.previous_affiliations} variant={variant} />
    </Section>
  );
}

const capitalFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Organizations the archived releases name and the current record does not. Not CMS's former affiliations. */
function PreviousAffiliationsList({ list, variant }: { list: ProfileView['previous_affiliations']; variant: Variant }) {
  if (!list) return null;
  const head = <h3 className="text-sm font-semibold text-gray-900 mt-4">Previously listed affiliations</h3>;
  if (!list.checked) {
    return (
      <>
        {head}
        <p className="text-sm text-gray-700">
          Could not be checked just now, because the archived releases or the current roles were not read in full.
        </p>
      </>
    );
  }
  const [first, last] = [list.releases[0], list.releases[list.releases.length - 1]];
  const shown = firstOf(list.items, variant, PREVIOUS_MAX);
  const span = !first ? null : first === last ? `the ${first} release` : `the releases from ${first} to ${last}`;
  return (
    <>
      {head}
      <p className="text-xs text-gray-600 mb-1">
        Organizations that earlier releases of CMS&apos;s file name for this provider and the current record does not,
        from AINPI&apos;s archive of that file{span ? ` (${span})` : ''}. This is not CMS&apos;s list of former
        affiliations, and the dates are those of CMS&apos;s files, not of the work. An organization can drop out because
        CMS rewrote its file rather than because the provider left.
      </p>
      {list.items.length > 0 ? (
        <>
          <ul className="divide-y divide-gray-200">
            {shown.map((o) => {
              const href = o.npi ? npiPath('/provider/', o.npi) : null;
              const when = o.first_release === o.last_release
                ? `listed in CMS's file of ${o.first_release}`
                : `listed in CMS's files from ${o.first_release} to ${o.last_release}`;
              return (
                <li key={`${o.npi ?? ''}-${o.name ?? ''}`} className="py-2 text-sm text-gray-800">
                  <span className="font-semibold text-gray-900">{o.name ?? 'Name not given in the file'}</span>
                  {href && (
                    <span className="text-xs text-gray-600">
                      {' '}
                      NPI{' '}
                      <Link href={href} prefetch={false} className="font-mono underline">
                        {o.npi}
                      </Link>
                    </span>
                  )}
                  <span className="block text-gray-600">
                    {capitalFirst(when)}
                    {o.since ? `; role start date ${o.since}` : ''}
                  </span>
                  {o.parent && <span className="block text-xs text-gray-600">{capitalFirst(o.parent)}</span>}
                </li>
              );
            })}
          </ul>
          <More total={list.total} shown={shown.length} />
        </>
      ) : (
        <p className="text-sm text-gray-700">
          {span ? 'Every organization the archived releases name is in the current record.' : "No earlier release of CMS's file is in AINPI's archive for this provider."}
        </p>
      )}
    </>
  );
}

function placeStatus(l: PlaceFact): string {
  if (!l.status) return '';
  return l.status === 'active' ? ' (active)' : ` (marked ${l.status})`;
}

/** Individuals only. An organization's people and locations are in OrganizationSections. */
export function LocationsSection({ view, variant }: { view: ProfileView; variant: Variant }) {
  const { unread } = view;
  const places = firstOf(view.locations, variant);
  const others = firstOf(view.other_places, variant);
  return (
    <Section id="locations-title" title="Locations">
      {places.length > 0 ? (
        <>
          <p className="text-xs text-gray-500 mb-1">
            From {view.locations_source}.
            {view.locations.length > 1 && view.locations.some((l) => l.status) ? ' Active first.' : ''}
          </p>
          <ul className="divide-y divide-gray-200">
            {places.map((l, i) => (
              <li key={`${l.address}-${i}`} className="py-2 text-sm text-gray-800">
                {l.name && <span className="font-semibold text-gray-900">{l.name}: </span>}
                {l.address}
                {l.phone && <span className="text-gray-600"> · {[l.phone, ...l.other_phones].join(', ')}</span>}
                {l.fax && <span className="text-gray-600"> · fax {l.fax}</span>}
                <span className="text-xs text-gray-600">{placeStatus(l)}</span>
                {l.role_since.length > 0 && (
                  <span className="block text-xs text-gray-600">
                    {l.role_since.length === 1
                      ? `Listed by a role since ${l.role_since[0]}, the role's start date in the CMS record`
                      : `Listed by roles since ${l.role_since.join(' and ')}, the roles' start dates in the CMS record`}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <More total={view.locations.length} shown={places.length} />
        </>
      ) : (
        <p className="text-sm text-gray-700">
          {unread.cms_locations
            ? 'The locations in the CMS record could not be read just now, so none is shown.'
            : `No location is listed in the sources read.${unread.nppes ? ' NPPES could not be read just now.' : ''}`}
        </p>
      )}
      {others.length > 0 && (
        <>
          <h3 className="text-sm font-semibold text-gray-900 mt-4">Other addresses</h3>
          <ul className="divide-y divide-gray-200">
            {others.map((p) => (
              <li key={p.address} className="py-2 text-sm text-gray-800">{placeText(p)}</li>
            ))}
          </ul>
          <More total={view.other_places.length} shown={others.length} />
        </>
      )}
    </Section>
  );
}

/** What the sources state about the record itself, one fact a row, for either kind. */
export function DetailsSection({ view, variant }: { view: ProfileView; variant: Variant }) {
  return (
    <Section id="details-title" title="Details on the record">
      <dl className="grid gap-x-4 gap-y-1 text-sm text-gray-800 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-y-2">
        {view.details.map((r) => {
          const items = firstOf(r.items, variant, r.max);
          return (
            <Fragment key={r.label}>
              <dt className="text-gray-600">{r.label}</dt>
              <dd className="mb-2 break-words sm:mb-0">
                {items.length > 0
                  ? items.map((t, i) => (
                      <span key={i} className="block">
                        {t}
                      </span>
                    ))
                  : r.empty}
                <More total={r.items.length} shown={items.length} />
                {r.note && <span className="block text-xs text-gray-600">{r.note}</span>}
              </dd>
            </Fragment>
          );
        })}
      </dl>
    </Section>
  );
}

export function EndpointsSection({ profile }: { profile: ProviderProfile }) {
  const reach = profile.record_check.rows.find((r) => r.fact === 'reachable');
  const { endpoints, direct_addresses: direct } = profile;
  const ndc = digitalContact(profile);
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
                    {e.tier === 'deterministic' ? 'Direct link' : 'Inferred link'} · {ENDPOINT_SOURCE_WORDS[e.source] ?? e.source}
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
      <AffiliationEndpointsList list={profile.affiliation_endpoints} />
      {ndc && <p className="text-sm text-gray-800 mt-4">{ndc.line}</p>}
    </Section>
  );
}

function EndpointLine({ e }: { e: { url: string; source: string; tier: string } }) {
  const href = safeHttpsUrl(e.url);
  return (
    <li className="text-sm text-gray-800">
      <span className="font-mono break-all">
        {href ? (
          <a href={href} className="underline" target="_blank" rel="noopener noreferrer">
            {e.url}
          </a>
        ) : (
          e.url
        )}
      </span>
      <span className="text-xs text-gray-600">
        {' '}
        · {e.tier === 'deterministic' ? 'Direct link' : 'Inferred link'} · {ENDPOINT_SOURCE_WORDS[e.source] ?? e.source}
      </span>
    </li>
  );
}

/** A person's: per organization of an active role, how many FHIR endpoints the index lists and the first few. */
function AffiliationEndpointsList({ list }: { list: ProviderProfile['affiliation_endpoints'] }) {
  if (!list) return null;
  if (!list.checked) {
    return (
      <>
        <h3 className="text-sm font-semibold text-gray-900 mt-4">FHIR endpoints of each affiliated organization</h3>
        <p className="text-sm text-gray-700">
          {list.reason === 'no_roles' ? 'No role list was read for this provider.' : 'Could not be checked just now.'}
        </p>
      </>
    );
  }
  if (!list.items.length) return null;
  return (
    <>
      <h3 className="text-sm font-semibold text-gray-900 mt-4">FHIR endpoints of each affiliated organization</h3>
      <p className="text-xs text-gray-600 mb-1">
        From AINPI&apos;s endpoint index: the endpoints the CMS file
        {list.index_release ? ` of ${list.index_release}` : ''} ties to each organization, and the lists EHR vendors
        publish. A vendor address listed for more than 10 NPIs is an inferred link.
        {list.complete ? '' : ' Some roles could not be matched to an organization, so this list may be short.'}
      </p>
      <ul className="divide-y divide-gray-200">
        {list.items.map((o) => {
          const href = npiPath('/provider/', o.org_npi);
          return (
            <li key={o.org_npi} className="py-2 text-sm text-gray-800">
              <span className="font-semibold text-gray-900">{o.name ? readableName(o.name, 'organization') : 'Organization'}</span>
              {o.name && o.name_from === 'endpoint_index' && (
                <span className="text-xs text-gray-600">
                  {' '}
                  (name from the endpoint index; the CMS record names none, and a vendor list can name a sibling department)
                </span>
              )}
              {href && (
                <span className="text-xs text-gray-600">
                  {' '}
                  NPI{' '}
                  <Link href={href} prefetch={false} className="font-mono underline">
                    {o.org_npi}
                  </Link>
                </span>
              )}
              <span className="block text-xs text-gray-600">
                {o.total === 0
                  ? 'None in the index. The CMS file ties few endpoints to an organization, so this is weak evidence that it has none.'
                  : `${o.total} in the index${o.total > o.items.length ? `, the first ${o.items.length} shown` : ''}.`}
              </span>
              {o.items.length > 0 && (
                <ul className="mt-1 space-y-1">
                  {o.items.map((e) => (
                    <EndpointLine key={e.url} e={e} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
