import Link from 'next/link';
import type { ProviderProfile } from '@/lib/provider-profile';
import { buildOrganizationLists } from '@/lib/organization-view';
import { npiPath } from '@/lib/provider-view';
import { Section } from './ProfileSections';

/** The people with a role at an organization, and the locations it manages. */
export default function OrganizationSections({ profile }: { profile: ProviderProfile }) {
  const { staff, locations } = buildOrganizationLists(profile.cms);
  return (
    <>
      <Section id="people-title" title="People who work here, according to the CMS file">
        <p className="text-sm text-gray-700">{staff.summary}</p>
        <p className="text-xs text-gray-600 mt-1">
          The CMS file lists roles, not employment. A person is named here because a role in the file names this
          organization.
        </p>
        {staff.items.length > 0 && (
          <ul className="divide-y divide-gray-200 mt-2">
            {staff.items.map((p, i) => {
              const href = p.npi ? npiPath('/provider/', p.npi) : null;
              const name = p.name ?? 'Name not returned by CMS';
              return (
                <li key={p.npi ?? `${name}-${i}`} className="py-2 text-sm text-gray-800">
                  {href ? (
                    <Link href={href} prefetch={false} rel="nofollow" className="font-semibold text-primary-600 underline underline-offset-2">
                      {name}
                    </Link>
                  ) : (
                    <span className="font-semibold text-gray-900">{name}</span>
                  )}
                  {p.inactive && <span className="text-xs text-gray-600"> (not active)</span>}
                  {p.npi && <span className="ml-2 text-xs text-gray-600 font-mono">NPI {p.npi}</span>}
                  {p.specialties.length > 0 && <span className="block text-gray-600">{p.specialties.join('; ')}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Section id="locations-title" title="Locations this organization manages">
        <p className="text-sm text-gray-700">{locations.summary}</p>
        {locations.items.length > 0 && (
          <ul className="divide-y divide-gray-200 mt-2">
            {locations.items.map((l, i) => (
              <li key={`${l.address}-${i}`} className="py-2 text-sm text-gray-800">
                {l.name && <span className="font-semibold text-gray-900">{l.name}: </span>}
                {l.address || (l.name ? 'no address listed' : 'No name or address listed')}
                {l.phone && <span className="text-gray-600"> · {[l.phone, ...l.other_phones].join(', ')}</span>}
                {l.fax && <span className="text-gray-600"> · fax {l.fax}</span>}
                {!l.active && <span className="text-xs text-gray-600"> (marked inactive)</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
