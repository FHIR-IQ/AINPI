/**
 * Time limits for the sources of a page. A source past its limit is "not
 * checked"; it must never hold the rest.
 */

/**
 * Rejects when `call` has not settled after `ms`. The work is not cancelled:
 * a shared load that is slow for this visitor still fills the cache for the
 * next one.
 */
export async function withDeadline<T>(call: () => T | Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([call(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What ends a load that nobody is waiting for any more, so the next visit can start a new one. */
export const LOAD_ABORT_MS = 20_000;

/** The body of a file, headers and body within `LOAD_ABORT_MS`. Throws on any other status than success. */
export async function fetchText(url: string, init: RequestInit = {}): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), LOAD_ABORT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    if (!res.ok) throw new Error(`${url} returned ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** A failed first load is remembered this long, so a fault is not fetched again on every view. */
export const FAILED_LOAD_MS = 60_000;
