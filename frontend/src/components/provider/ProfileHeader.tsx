import type { ProviderProfile } from '@/lib/provider-profile';
import { NOT_HELD, NOT_READ, type ProfileView } from '@/lib/provider-view';

export function fmtUtc(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

/**
 * Says which record the page rests on. A live CMS read shows nothing; an
 * archived or missing record is never described as a live CMS record.
 */
export function SourceBanner({ profile }: { profile: ProviderProfile }) {
  const s = profile.record_source;
  if (s.kind === 'live') return null;
  let text: string;
  if (s.kind === 'archive') {
    text = profile.cms.checked
      ? s.reason
      : `Showing the CMS record as of ${s.release}; the live record could not be read at ${fmtUtc(profile.cms.fetched_at)}.`;
  } else {
    text = s.reason;
  }
  return (
    <p role="status" className="border border-gray-300 bg-gray-100 text-sm text-gray-800 px-4 py-3 mb-6">
      {text}
    </p>
  );
}

/** A partial CMS read means some practices, people or locations may be missing from what follows. */
export function PartialNotice({ profile }: { profile: ProviderProfile }) {
  if (!(profile.cms.checked && profile.cms.found && profile.cms.partial)) return null;
  return (
    <p role="status" className="border border-amber-700 bg-amber-50 text-sm text-amber-900 px-4 py-3 mb-6">
      CMS did not return all of this record just now, so some{' '}
      {profile.kind === 'individual' ? 'practices' : 'people'} or locations may be missing. Reload in a few minutes.
    </p>
  );
}

export default function ProfileHeader({
  profile,
  view,
  actions,
}: {
  profile: ProviderProfile;
  view: ProfileView;
  actions?: React.ReactNode;
}) {
  const h = view.header;
  const individual = profile.kind === 'individual';
  const patients = profile.record_check.rows.find((r) => r.fact === 'new_patients');
  // A record that was not read cannot say a fact is missing from it.
  const missing = !profile.cms.checked ? NOT_READ : h.archived ? NOT_HELD : 'Not listed';
  return (
    <header className="mb-6">
      <SourceBanner profile={profile} />
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <p className="eyebrow mb-2">{individual ? 'Provider profile' : 'Organization profile'}</p>
          <h1 className="font-serif text-3xl text-ink">
            {h.name}
            {h.credential ? <span className="text-gray-600 text-xl">, {h.credential}</span> : null}
          </h1>
        </div>
        {actions && <div className="print:hidden">{actions}</div>}
      </div>
      {h.cms_listed_name && (
        <p className="text-sm text-gray-700 mt-1">
          The CMS directory lists this provider first as {h.cms_listed_name}. NPPES lists {h.name} as the current name.
        </p>
      )}
      <dl className="mt-3 grid gap-1 text-sm text-gray-800 sm:grid-cols-[11rem_1fr]">
        {individual && (
          <>
            <dt className="text-gray-600">Specialty</dt>
            <dd>{h.specialty ?? (view.unread.specialty ? NOT_READ : 'Not listed')}</dd>
          </>
        )}
        {!individual && (
          <>
            <dt className="text-gray-600">Type</dt>
            <dd>{h.organization_type ?? missing}</dd>
          </>
        )}
        <dt className="text-gray-600">{h.location_label}</dt>
        <dd>{h.location ?? (h.unread ? NOT_READ : individual ? 'No active location listed' : 'Not listed')}</dd>
        <dt className="text-gray-600">{h.phone_label}</dt>
        <dd>{h.phone ?? (h.unread ? NOT_READ : h.archived ? NOT_HELD : 'Not listed')}</dd>
        <dt className="text-gray-600">NPI</dt>
        <dd className="font-mono">{profile.npi}</dd>
        {individual && patients && (
          <>
            <dt className="text-gray-600">Accepting new patients</dt>
            <dd>{patients.verdict === 'not_stated' ? 'Not stated in any federal file' : patients.summary}</dd>
          </>
        )}
      </dl>
    </header>
  );
}
