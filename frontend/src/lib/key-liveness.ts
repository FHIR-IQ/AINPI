/**
 * Whether an API key may be used right now. One rule for every place a key
 * is accepted: identify() for API and MCP calls, and the OAuth sign-in and
 * token endpoints. Kept in its own module because rate-limit.ts and
 * oauth-store.ts both need it and rate-limit.ts already imports oauth-store.
 *
 * A key is live when it is active, not revoked, and before its expiresAt if
 * it has one (old 14-day trial keys). A self-serve developer key has no
 * expiresAt; it lapses instead after DEVELOPER_IDLE_DAYS without use,
 * counted from its last use, else from its creation. A refresh at the OAuth
 * token endpoint counts as use, so a connected client keeps its key.
 */
export const DEVELOPER_TIER = 'developer';
export const DEVELOPER_IDLE_DAYS = 90;
const IDLE_MS = DEVELOPER_IDLE_DAYS * 86_400_000;

export interface KeyRow {
  id: string;
  tier: string;
  active: boolean;
  revokedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The instant a developer key lapses if it is not used before then. */
export function lapseAt(k: { createdAt: Date; lastUsedAt: Date | null }): Date {
  const last = Math.max(k.createdAt.getTime(), k.lastUsedAt?.getTime() ?? 0);
  return new Date(last + IDLE_MS);
}

export function keyIsLive(k: KeyRow | null, now: number): k is KeyRow {
  if (!k || !k.active || k.revokedAt) return false;
  if (k.expiresAt) return k.expiresAt.getTime() > now;
  if (k.tier === DEVELOPER_TIER) return lapseAt(k).getTime() > now;
  return true;
}
