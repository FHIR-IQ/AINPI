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
 * Order, cheapest first:
 *   1. An IP that has sent MISS_PER_MINUTE requests this minute that matched
 *      no code or refresh token is refused before any lookup (a read of its
 *      counter, not a write).
 *   2. Every request counts toward GLOBAL_PER_MINUTE, which bounds database
 *      work whatever the source.
 *   3. The code or refresh token is looked up by its hash. A match is counted
 *      against its sign-in (the family id: the hash of the authorization code
 *      that started it, shared by every token that sign-in issues), at most
 *      FAMILY_PER_MINUTE. No match, or no grant at all, is counted against the
 *      IP's miss counter.
 *
 * A legitimate sign-in makes one code exchange and then one refresh an hour,
 * so FAMILY_PER_MINUTE only stops a client that loops. Guessing codes or
 * tokens from one IP stops at MISS_PER_MINUTE, as before.
 */
export const GLOBAL_PER_MINUTE = 1200;
export const MISS_PER_MINUTE = 60;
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
export function globalBucket(minute: number): string {
  return `oauth:token:global:m:${minute}`;
}

export async function checkTokenLimit(
  ip: string,
  f: Record<string, string>,
  deps: TokenLimitDeps,
  now: number,
): Promise<TokenLimit> {
  const minute = Math.floor(now / 60_000);
  const refused: TokenLimit = { ok: false, retryAfter: 60 };

  const misses = await deps.peek(missBucket(ip, minute));
  if (misses !== null && misses >= MISS_PER_MINUTE) return refused;
  if (over(await deps.bump(globalBucket(minute), 1, 120_000), GLOBAL_PER_MINUTE)) return refused;

  const family = await deps.family(f);
  if (family) {
    return over(await deps.bump(familyBucket(family, minute), 1, 120_000), FAMILY_PER_MINUTE) ? refused : { ok: true };
  }
  return over(await deps.bump(missBucket(ip, minute), 1, 120_000), MISS_PER_MINUTE) ? refused : { ok: true };
}
