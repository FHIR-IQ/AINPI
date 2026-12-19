'use client';

import { useRef, useState } from 'react';

/**
 * Watch sign-up form. Posts JSON to /api/v1/watch/subscribe. The server
 * answers the same way for a new address and one that already watches, so
 * the form shows one message for every accepted post.
 */
const FIELD =
  'w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary-600';

export default function WatchForm({ initialNpis = '' }: { initialNpis?: string }) {
  const [email, setEmail] = useState('');
  const [npis, setNpis] = useState(initialNpis);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current || done) return;
    inFlight.current = true;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/v1/watch/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, npis, website }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.ok) setDone(true);
      else setErr(body?.error || 'Something went wrong. Please try again later.');
    } catch {
      setErr('Something went wrong. Please try again later.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5 text-sm">
      <label className="block">
        <span className="mb-1 block font-medium text-ink">NPIs, up to 25</span>
        <span className="mb-1 block text-gray-500">One per line, or separated by spaces or commas.</span>
        <textarea name="npis" rows={5} required maxLength={2000} spellCheck={false}
          value={npis} onChange={(e) => setNpis(e.target.value)} className={`${FIELD} font-mono`} />
      </label>
      <label className="block max-w-md">
        <span className="mb-1 block font-medium text-ink">Your email</span>
        <input type="email" name="email" required maxLength={254} autoComplete="email"
          value={email} onChange={(e) => setEmail(e.target.value)} className={FIELD} />
      </label>

      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label>
          Leave this field empty
          <input type="text" name="website" tabIndex={-1} autoComplete="off"
            value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>

      <p className="text-xs text-gray-600">
        We email you a link to confirm. Nothing is watched until you open it. We use your address only for these emails.
      </p>

      <button type="submit" disabled={busy || done}
        className="rounded-sm bg-primary-600 px-4 py-2 font-medium text-white hover:bg-primary-700 disabled:opacity-60">
        {busy ? 'Sending…' : 'Email me a confirmation link'}
      </button>

      {done && (
        <p role="status" className="border-l-2 border-primary-600 pl-3 font-medium text-ink">
          Check your inbox at {email}. If this address already watches NPIs, its list is unchanged.
        </p>
      )}
      {err && (
        <p role="alert" className="text-signal">
          {err}
        </p>
      )}
    </form>
  );
}
