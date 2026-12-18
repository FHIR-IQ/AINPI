'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LogOut, User, ChevronDown, Menu as MenuIcon, X } from 'lucide-react';
import { MORE_NAV, PRIMARY_NAV } from './nav-items';

/**
 * Top-level navigation: five primary links and a "More" disclosure holding
 * the rest (lists in `nav-items.ts`). Icons are dropped from the desktop row
 * because six labelled items plus the sign-in icon read cleaner without them
 * at the `md` breakpoint.
 *
 * The More menu is a plain disclosure, not an ARIA menu: a button with
 * `aria-expanded`/`aria-controls` and a list of links. It closes on Escape
 * (focus returns to the button), on an outside press and on a link click.
 *
 * Below `md` the row is hidden and a Menu button opens a full-width sheet
 * listing all fourteen links. It closes the same ways (`useDismiss`), and
 * opening one of the two menus closes the other.
 */
const LINK_CLASS =
  'flex items-center px-2.5 py-2 text-[13px] font-medium text-gray-700 transition-colors hover:text-primary-600 border-b-2 border-transparent hover:border-primary-600';

/** Close an open menu on Escape (focus goes back to its button) and on a press outside `containerRef`. */
function useDismiss(
  open: boolean,
  close: () => void,
  buttonRef: React.RefObject<HTMLElement>,
  containerRef: React.RefObject<HTMLElement>,
) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        buttonRef.current?.focus();
      }
    };
    const onPress = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPress);
    };
  }, [open, close, buttonRef, containerRef]);
}

const SHEET_LINK_CLASS =
  'flex items-center min-h-[44px] px-4 text-[15px] text-gray-800 hover:text-primary-600 hover:bg-gray-100 border-b border-gray-200';

export default function Navbar() {
  const router = useRouter();
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetWrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setIsLoggedIn(!!localStorage.getItem('token'));
  }, []);

  const closeMore = useCallback(() => setMoreOpen(false), []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  useDismiss(moreOpen, closeMore, moreButtonRef, moreRef);
  useDismiss(sheetOpen, closeSheet, sheetButtonRef, sheetWrapRef);

  // The sheet is for phones: close it if the viewport grows to `md`.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setSheetOpen(false);
      else setMoreOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  /** Close when focus moves to something outside `wrap`. Focus is not sent back: the user moved on. */
  const closeOnFocusOut = (wrap: React.RefObject<HTMLElement>, close: () => void) => (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && wrap.current && !wrap.current.contains(next)) close();
  };

  useEffect(() => {
    if (sheetOpen) sheetRef.current?.querySelector('a')?.focus();
  }, [sheetOpen]);

  return (
    <nav className="bg-paper/85 backdrop-blur-sm border-b border-gray-300 sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Masthead. Set in the display serif with a hairline underline on
              hover, the way a publication's name behaves, not a logo button. */}
          <Link href="/" className="group flex items-baseline gap-2">
            <span className="font-serif text-2xl font-semibold tracking-tight text-ink">
              AINPI
            </span>
            <span className="hidden sm:inline text-[10px] uppercase text-gray-500 tracking-[0.16em] border-l border-gray-300 pl-2">
              Provider data audit
            </span>
          </Link>
          <div className="hidden md:flex items-center gap-1">
            {PRIMARY_NAV.map((item) => (
              <Link key={item.href} href={item.href} className={LINK_CLASS}>
                {item.label}
              </Link>
            ))}
            <div className="relative" ref={moreRef} onBlur={closeOnFocusOut(moreRef, closeMore)}>
              <button
                ref={moreButtonRef}
                type="button"
                aria-expanded={moreOpen}
                aria-controls="more-menu"
                onClick={() => {
                  setSheetOpen(false);
                  setMoreOpen((o) => !o);
                }}
                className={`${LINK_CLASS} gap-1`}
              >
                More
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              {moreOpen && (
                <ul
                  id="more-menu"
                  data-testid="more-menu"
                  className="absolute right-0 top-full mt-1 w-52 bg-paper border border-gray-300 rounded-sm py-1"
                >
                  {MORE_NAV.map((item) => (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMoreOpen(false)}
                        className="block px-3 py-2 text-[13px] text-gray-700 hover:text-primary-600 hover:bg-gray-100"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="md:hidden" ref={sheetWrapRef} onBlur={closeOnFocusOut(sheetWrapRef, closeSheet)}>
              <button
                ref={sheetButtonRef}
                type="button"
                aria-expanded={sheetOpen}
                aria-controls="site-menu"
                onClick={() => {
                  setMoreOpen(false);
                  setSheetOpen((o) => !o);
                }}
                className="flex items-center gap-1.5 min-h-[44px] px-2 text-[13px] font-medium text-gray-700 hover:text-primary-600"
              >
                {sheetOpen ? (
                  <X className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <MenuIcon className="w-4 h-4" aria-hidden="true" />
                )}
                Menu
              </button>
              {sheetOpen && (
                <nav
                  id="site-menu"
                  ref={sheetRef}
                  aria-label="Site menu"
                  className="absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] overflow-y-auto bg-paper border-t border-gray-300"
                >
                  <ul>
                    {PRIMARY_NAV.map((item) => (
                      <li key={item.href}>
                        <Link href={item.href} onClick={closeSheet} className={SHEET_LINK_CLASS}>
                          {item.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <p id="site-menu-more" className="eyebrow px-4 pt-4 pb-1">
                    More
                  </p>
                  <ul aria-labelledby="site-menu-more">
                    {MORE_NAV.map((item) => (
                      <li key={item.href}>
                        <Link href={item.href} onClick={closeSheet} className={SHEET_LINK_CLASS}>
                          {item.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
            </div>
            {isLoggedIn ? (
              <button
                type="button"
                onClick={() => {
                  localStorage.removeItem('token');
                  setIsLoggedIn(false);
                  router.push('/');
                }}
                aria-label="Sign out"
                className="text-slate-500 hover:text-slate-900 p-2 rounded-full"
              >
                <LogOut className="w-5 h-5" />
              </button>
            ) : (
              <Link
                href="/login"
                aria-label="Sign in"
                className="text-slate-500 hover:text-slate-900 p-2 rounded-full"
              >
                <User className="w-5 h-5" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
