import Link from 'next/link';
import type { ProfileView } from '@/lib/provider-view';

/** Search, state, specialty (individuals with a code and a state), then the page itself. */
export default function ProfileBreadcrumb({ view, kind }: { view: ProfileView; kind: 'individual' | 'organization' }) {
  const { state, specialty, specialty_code, name } = view.header;
  const crumbs: { label: string; href: string }[] = [{ label: 'Provider search', href: '/npd' }];
  if (state) {
    crumbs.push({ label: state, href: `/npd?state=${encodeURIComponent(state)}` });
    if (kind === 'individual' && specialty_code) {
      crumbs.push({
        label: specialty ?? specialty_code,
        href: `/npd?state=${encodeURIComponent(state)}&specialty=${encodeURIComponent(specialty_code)}`,
      });
    }
  }
  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-xs text-gray-600">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {crumbs.map((c) => (
          <li key={c.href} className="flex items-center gap-x-2">
            <Link href={c.href} prefetch={false} className="underline">
              {c.label}
            </Link>
            <span aria-hidden="true">/</span>
          </li>
        ))}
        <li>
          <span aria-current="page" className="text-gray-900">
            {name}
          </span>
        </li>
      </ol>
    </nav>
  );
}
