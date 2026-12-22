'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { ORG_TYPES } from '@/data/npd-mcp';
import { DATA_WANTED, VOLUMES } from '@/data/partner-access';

/** Partner application. Posts JSON to /api/v1/partners/apply; each one is reviewed by hand. */
const FIELD =
  'w-full px-3 py-2 bg-white border border-gray-300 rounded-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary-600';
const LABEL = 'mb-1 block font-medium text-ink';
const LINK = 'text-primary-600 underline underline-offset-2';

export default function PartnerForm() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlight.current || done) return;
    const f = new FormData(e.currentTarget);
    const dataWanted = f.getAll('dataWanted');
    if (!dataWanted.length) {
      setErr('Please choose at least one kind of access.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/v1/partners/apply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...Object.fromEntries(f),
          dataWanted,
          listPublicly: f.has('listPublicly'),
          acceptTerms: f.has('acceptTerms'),
        }),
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
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block">
          <span className={LABEL}>Organization</span>
          <input type="text" name="organization" required maxLength={200} autoComplete="organization" className={FIELD} />
        </label>
        <label className="block">
          <span className={LABEL}>Organization type</span>
          <select name="orgType" required defaultValue="" className={FIELD}>
            <option value="">Choose one</option>
            {ORG_TYPES.map((t) => (
              <option key={t.code} value={t.code}>{t.label}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={LABEL}>Your name</span>
          <input type="text" name="contactName" required maxLength={200} autoComplete="name" className={FIELD} />
        </label>
        <label className="block">
          <span className={LABEL}>Work email</span>
          <input type="email" name="email" required maxLength={254} autoComplete="email" className={FIELD} />
        </label>
        <label className="block">
          <span className={LABEL}>
            Role <span className="font-normal text-gray-500">(optional)</span>
          </span>
          <input type="text" name="role" maxLength={120} autoComplete="organization-title" className={FIELD} />
        </label>
        <label className="block">
          <span className={LABEL}>Expected volume</span>
          <select name="volume" required defaultValue="" className={FIELD}>
            <option value="">Choose one</option>
            {VOLUMES.map((v) => (
              <option key={v.code} value={v.code}>{v.label}</option>
            ))}
          </select>
        </label>
      </div>

      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label>
          Leave this field empty
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <fieldset>
        <legend className="mb-2 font-medium text-ink">Access you want</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DATA_WANTED.map((d) => (
            <label key={d.code} className="flex items-start gap-2">
              <input type="checkbox" name="dataWanted" value={d.code} className="mt-1" />
              <span>{d.label}</span>
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-gray-600">
          The <Link href="/databricks" className={LINK}>Databricks archive</Link> and the published files are open without an
          application. Choose them if you need help using them.
        </p>
      </fieldset>

      <label className="block">
        <span className={LABEL}>What you want to build or answer</span>
        <textarea name="useCase" required rows={4} maxLength={2000} className={FIELD} />
      </label>

      <label className="flex items-start gap-2">
        <input type="checkbox" name="listPublicly" className="mt-1" />
        <span>
          If approved, list our organization&apos;s name and type on the{' '}
          <Link href="/partners" className={LINK}>partners page</Link>{' '}
          <span className="text-gray-500">(optional)</span>
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="acceptTerms" required className="mt-1" />
        <span>
          I have read and accept <a href="#partner-terms" className={LINK}>what partners agree to</a>.
        </span>
      </label>
      <p className="text-xs text-gray-600">
        We use your details only to review the application and work with you. See our{' '}
        <Link href="/privacy" className={LINK}>privacy policy</Link>.
      </p>

      <button
        type="submit"
        disabled={busy || done}
        className="rounded-sm bg-primary-600 px-4 py-2 font-medium text-white hover:bg-primary-700 disabled:opacity-60"
      >
        {busy ? 'Sending…' : 'Send application'}
      </button>
      {done && (
        <p role="status" className="border-l-2 border-primary-600 pl-3 font-medium text-ink">
          We have your application. We will reply by email within 5 business days.
        </p>
      )}
      {err && <p role="alert" className="text-signal">{err}</p>}
    </form>
  );
}
