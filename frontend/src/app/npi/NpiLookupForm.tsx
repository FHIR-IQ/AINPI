'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Report cards exist only for the pre-rendered high-risk cohort (by design:
 * no runtime lookups on /npi). A HEAD request to the static page tells us
 * whether this NPI has one; if not, send the user to the directory profile
 * at /provider/<npi> instead of a 404. The HEAD is served by the CDN, so it
 * touches no lambda and no warehouse.
 */
export default function NpiLookupForm() {
  const router = useRouter();
  const [npi, setNpi] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const clean = npi.replace(/\D/g, '');
    if (clean.length !== 10) {
      setErr('An NPI is exactly 10 digits.');
      return;
    }
    setErr(null);
    setBusy(true);
    let hasCard = false;
    try {
      const res = await fetch(`/npi/${clean}`, { method: 'HEAD' });
      hasCard = res.ok;
    } catch {
      hasCard = false;
    }
    router.push(hasCard ? `/npi/${clean}` : `/provider/${clean}`);
  }

  return (
    <form onSubmit={submit} className="flex gap-2 flex-wrap">
      <input
        type="text"
        inputMode="numeric"
        value={npi}
        onChange={(e) => setNpi(e.target.value)}
        placeholder="10-digit NPI, e.g. 1003027665"
        aria-label="NPI"
        className="flex-1 min-w-[220px] px-3 py-2 text-sm border border-gray-300 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-primary-500"
      />
      <button
        type="submit"
        disabled={busy}
        className="px-4 py-2 text-sm font-medium bg-primary-600 text-white rounded-md hover:bg-primary-700"
      >
        {busy ? 'Checking…' : 'Look up'}
      </button>
      {err && <p className="w-full text-xs text-red-600">{err}</p>}
    </form>
  );
}
