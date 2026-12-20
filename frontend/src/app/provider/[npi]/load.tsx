import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import Navbar from '@/components/Navbar';
import { enforceRateLimitFromHeaders } from '@/lib/rate-limit';
import { getProviderProfile, type ProviderProfile } from '@/lib/provider-profile';

export type Loaded = { refused: { status: number; retryAfter: number } } | { profile: ProviderProfile };

/**
 * Rate limit first, then one profile build. A refused visitor reaches no
 * source: getProviderProfile is not called. An invalid, suppressed or unknown
 * NPI is a 404.
 */
export async function loadProfile(npi: string, path: string): Promise<Loaded> {
  const limit = await enforceRateLimitFromHeaders(await headers(), path, { shape: 'provider/profile' });
  if (!limit.ok) {
    // A refused view renders HTTP 200: a server component cannot set the status.
    const raw = Number(limit.response?.headers.get('retry-after'));
    return { refused: { status: limit.response?.status ?? 429, retryAfter: Number.isFinite(raw) && raw > 0 ? raw : 60 } };
  }
  const out = await getProviderProfile(npi);
  if (out.status !== 'ok') notFound();
  return { profile: out.profile };
}

export function RefusedView({ status, retryAfter }: { status: number; retryAfter: number }) {
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <h1 className="font-serif text-2xl text-ink mb-3">
          {status === 401 ? 'API key not recognised' : 'Too many lookups'}
        </h1>
        <p className="lede measure">
          {status === 401
            ? 'This request carried an API key that is not recognised, has been revoked or has expired.'
            : `Too many lookups from this address; try again in ${retryAfter} seconds`}
          {status === 401 ? '' : '.'}
        </p>
      </main>
    </div>
  );
}
