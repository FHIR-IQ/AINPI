import Link from 'next/link';
import type { ProfileView } from '@/lib/provider-view';

/** Search, state (text), specialty (individuals with a code and a state), then the page itself. */
export default function ProfileBreadcrumb({ view, kind }: { view: ProfileView; kind: 'individual' | 'organization' }) {
  const { state, specialty, specialty_code, name } = view.header;
  const crumbs: { label: string; href: string | null }[] = [{ label: 'Provider search', href: '/npd' }];
  if (state) {
    // Plain text: /npd refuses a search by state alone, so a link would land on an error.
    crumbs.push({ label: state, href: null });
    if (kind === 'individual' && specialty_code) {
      crumbs.push({
        label: specialty ?? specialty_code,
        href: `/npd?state=${encodeURIComponent(state)}&specialty=${encodeURIComponent(specialty_code)}`,
      });
    }
  }
  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-xs text-gray-600 print:hidden">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {crumbs.map((c) => (
          <li key={c.label} className="flex items-center gap-x-2">
            {c.href ? (
              <Link href={c.href} prefetch={false} className="underline">
                {c.label}
              </Link>
            ) : (
              <span>{c.label}</span>
            )}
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
