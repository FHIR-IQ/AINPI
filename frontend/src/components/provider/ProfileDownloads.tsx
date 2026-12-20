'use client';

import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { useDismiss } from '../useDismiss';
import { exportFileName, PROFILE_DATA_ID, profileJsonFromScript, recordCheckCsv } from '@/lib/profile-export';
import type { ProviderProfile } from '@/lib/provider-profile';

const BTN = 'border border-gray-400 bg-white px-3 py-1 text-xs font-semibold text-gray-900 hover:bg-gray-100';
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
 * ARIA menu, like the Navbar's More. Both files are built from data already
 * on the page, never by a second request: the CSV from the record check passed
 * in, the JSON from the profile's script element (ProfileDataScript).
 */
export default function ProfileDownloads({
  profile,
  sheetHref,
}: {
  profile: Pick<ProviderProfile, 'npi' | 'record_check'>;
  sheetHref: string | null;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, buttonRef, wrapRef);

  /** After a download the menu closes and focus goes back to the button, so keyboard users keep their place. */
  const done = () => {
    close();
    buttonRef.current?.focus();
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
              onClick={() => {
                const text = document.getElementById(PROFILE_DATA_ID)?.textContent;
                if (text) saveText(profileJsonFromScript(text), 'application/json', exportFileName(profile, 'json'));
                done();
              }}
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
    </div>
  );
}
