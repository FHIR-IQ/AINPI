'use client';

import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { useDismiss } from '../useDismiss';
import { exportFileName, profileJson, recordCheckCsv } from '@/lib/profile-export';
import type { ProviderProfile } from '@/lib/provider-profile';

const BTN = 'border border-gray-400 bg-white px-3 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-100';
/** Past this the full record reads as not downloaded; the profile page itself allows about 20 s per source. */
const JSON_TIMEOUT_MS = 30_000;

const JSON_MESSAGE: Record<'idle' | 'loading' | 'busy' | 'failed', string> = {
  idle: '',
  loading: 'Preparing the full record…',
  busy: 'Too many lookups from this address just now. Try the download again in a minute.',
  failed: 'The full record could not be downloaded just now. Try again in a minute.',
};

const ITEM = 'block w-full px-3 py-1.5 text-left text-xs text-gray-900 hover:bg-gray-100';

/** Hands `text` to the browser as a file. Nothing is requested: the text is already in memory. */
function saveText(text: string, type: string, name: string, bom = false) {
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(new Blob([bom ? `\uFEFF${text}` : text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Revoked a moment later: some browsers start the save after click() returns.
  if (typeof URL.revokeObjectURL === 'function') setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Download menu: a disclosure (button, aria-expanded, aria-controls), not an
 * ARIA menu, like the Navbar's More. The CSV is built in the browser from the
 * record check passed in. The JSON is fetched on click from the profile API,
 * the same builder the page uses: passing the whole profile here as props put
 * it in the page's React payload, 2.0 MB of a 2.5 MB page for a person linked
 * to 63 organizations (2026-12-20). It can differ from the page when a source
 * changed in between, and it counts as one lookup.
 */
export default function ProfileDownloads({
  profile,
  sheetHref,
}: {
  profile: Pick<ProviderProfile, 'npi' | 'record_check'>;
  sheetHref: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [jsonState, setJsonState] = useState<'idle' | 'loading' | 'busy' | 'failed'>('idle');
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, buttonRef, wrapRef);

  /** After a download the menu closes and focus goes back to the button, so keyboard users keep their place. */
  const done = () => {
    close();
    buttonRef.current?.focus();
  };

  /** One request, the page's own profile API. Nothing is saved unless it answers with this NPI's profile. */
  const downloadJson = async () => {
    done();
    setJsonState('loading');
    try {
      const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(JSON_TIMEOUT_MS) : undefined;
      const res = await fetch(`/api/npd/search?npi=${encodeURIComponent(profile.npi)}`, {
        headers: { accept: 'application/json' },
        signal,
      });
      if (res.status === 429) {
        setJsonState('busy');
        return;
      }
      const body = res.ok ? ((await res.json()) as { type?: string; data?: ProviderProfile | null }) : null;
      if (body?.type !== 'provider_profile' || !body.data || body.data.npi !== profile.npi) {
        setJsonState('failed');
        return;
      }
      saveText(profileJson(body.data), 'application/json', exportFileName(profile, 'json'));
      setJsonState('idle');
    } catch {
      setJsonState('failed');
    }
  };

  /** Close when focus moves to something outside the wrapper. Focus is not sent back: the user moved on. */
  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && wrapRef.current && !wrapRef.current.contains(next)) close();
  };

  return (
    <div className="relative inline-block" ref={wrapRef} onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls="download-menu"
        onClick={() => setOpen((o) => !o)}
        className={BTN}
      >
        Download
      </button>
      {open && (
        <ul id="download-menu" className="absolute right-0 top-full z-30 mt-1 w-48 border border-gray-300 bg-paper py-1 rounded-sm">
          <li>
            <button
              type="button"
              className={ITEM}
              onClick={() => {
                // The BOM is in the file only, so Excel reads accented names as UTF-8.
                saveText(recordCheckCsv(profile), 'text/csv;charset=utf-8', exportFileName(profile, 'csv'), true);
                done();
              }}
            >
              Record check (CSV)
            </button>
          </li>
          <li>
            <button
              type="button"
              className={ITEM}
              onClick={() => void downloadJson()}
            >
              Full record (JSON)
            </button>
          </li>
          {sheetHref && (
            <li>
              <Link href={`${sheetHref}/verify`} prefetch={false} rel="nofollow" className={ITEM} onClick={close}>
                Verify sheet (print)
              </Link>
            </li>
          )}
        </ul>
      )}
      <span id="download-status" aria-live="polite" className="ml-2 text-xs text-gray-700">
        {JSON_MESSAGE[jsonState]}
      </span>
    </div>
  );
}
