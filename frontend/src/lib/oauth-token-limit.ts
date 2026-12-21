/**
 * Rate limit for POST /api/oauth/token, keyed on the sign-in a request
 * belongs to rather than on the IP address alone.
 *
 * Why: the limit used to be 60 requests a minute per IP. A hosted client such
 * as a claude.ai connector calls the token endpoint from its provider's
 * servers, so every user of that client shares a handful of IP addresses and
 * so shares one bucket. Each signed-in user refreshes about once an hour
 * (access tokens last ACCESS_TTL_S), which a per-IP bucket of 60 a minute
 * would cap at a few thousand users for the whole client.
 *
 * Bucket ids carry only values read back from the database or from the
 * network, never a raw request field: a client-chosen string (client_id, a
 * made-up code) in a bucket id would let one IP mint a fresh bucket, and a
 * fresh row, per request.
 *
 * Each request is first resolved: its code or refresh token is looked up by
 * hash (one primary-key read). Then one of two paths, which share nothing,
 * so junk cannot lock out a real sign-in on the same address:
 *
 *   - It matches a sign-in. It counts against that sign-in (the family id:
 *     the hash of the authorization code that started it, shared by every
 *     token it issues), at most FAMILY_PER_MINUTE, and against
 *     HITS_PER_MINUTE across all callers. Never against its IP.
 *   - It matches nothing, or carries no grant. It counts against its IP, at
 *     most MISS_PER_MINUTE (an IP already at that cap is refused without a
 *     write), and against MISSES_PER_MINUTE across all callers.
 *
 * A legitimate sign-in makes one code exchange and then one refresh an hour,
 * so FAMILY_PER_MINUTE only stops a client that loops. Guessing codes or
 * tokens from one IP stops at MISS_PER_MINUTE, as before.
 */
/** Requests that match a sign-in, all callers together. */
export const HITS_PER_MINUTE = 1200;
/** Requests that match nothing, all callers together. */
export const MISSES_PER_MINUTE = 600;
/** Requests that match nothing, per IP. */
export const MISS_PER_MINUTE = 60;
/** Requests per sign-in. */
export const FAMILY_PER_MINUTE = 10;

/** Characters of the family id (a SHA-256 hex digest) kept in a bucket id. */
const FAMILY_ID_CHARS = 32;

export interface TokenLimitDeps {
  /** Atomic increment-and-read; null when the counter cannot be reached (allow). */
  bump(id: string, units: number, ttlMs: number): Promise<number | null>;
  /** Read without changing; null when unreadable (allow). */
  peek(id: string): Promise<number | null>;
  /** The family id of the code or refresh token in the form, or null when it matches none. */
  family(f: Record<string, string>): Promise<string | null>;
}

export type TokenLimit = { ok: true } | { ok: false; retryAfter: number };

const over = (n: number | null, cap: number) => n !== null && n > cap;

export function missBucket(ip: string, minute: number): string {
  return `oauth:token:miss:${ip}:m:${minute}`;
}
export function familyBucket(family: string, minute: number): string {
  return `oauth:token:fam:${family.slice(0, FAMILY_ID_CHARS)}:m:${minute}`;
}
export function hitsBucket(minute: number): string {
  return `oauth:token:hits:m:${minute}`;
}
export function missesBucket(minute: number): string {
  return `oauth:token:misses:m:${minute}`;
}

export async function checkTokenLimit(
  ip: string,
  f: Record<string, string>,
  deps: TokenLimitDeps,
  now: number,
): Promise<TokenLimit> {
  const minute = Math.floor(now / 60_000);
  const refused: TokenLimit = { ok: false, retryAfter: 60 };

  const family = await deps.family(f);
  if (family) {
    if (over(await deps.bump(familyBucket(family, minute), 1, 120_000), FAMILY_PER_MINUTE)) return refused;
    if (over(await deps.bump(hitsBucket(minute), 1, 120_000), HITS_PER_MINUTE)) return refused;
    return { ok: true };
  }
  const misses = await deps.peek(missBucket(ip, minute));
  if (misses !== null && misses >= MISS_PER_MINUTE) return refused;
  if (over(await deps.bump(missesBucket(minute), 1, 120_000), MISSES_PER_MINUTE)) return refused;
  if (over(await deps.bump(missBucket(ip, minute), 1, 120_000), MISS_PER_MINUTE)) return refused;
  return { ok: true };
}
