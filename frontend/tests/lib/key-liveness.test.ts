import { describe, expect, it } from 'vitest';

import { DEVELOPER_IDLE_DAYS, keyIsLive, type KeyRow } from '@/lib/key-liveness';
import { SELF_SERVE_POOL_TIERS, TIERS } from '@/lib/rate-limit';
import { BATCH_LIMITS } from '@/lib/roster';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 86_400_000;

function key(over: Partial<KeyRow> = {}): KeyRow {
  return {
    id: 'k1',
    tier: 'developer',
    active: true,
    revokedAt: null,
    expiresAt: null,
    createdAt: new Date(NOW - 200 * DAY),
    lastUsedAt: new Date(NOW - 1 * DAY),
    ...over,
  };
}

describe('keyIsLive', () => {
  it('keeps a developer key live until 90 days without use', () => {
    expect(DEVELOPER_IDLE_DAYS).toBe(90);
    expect(keyIsLive(key({ lastUsedAt: new Date(NOW - 89 * DAY) }), NOW)).toBe(true);
    expect(keyIsLive(key({ lastUsedAt: new Date(NOW - 90 * DAY) }), NOW)).toBe(false);
  });

  it('counts from creation when a developer key was never used', () => {
    expect(keyIsLive(key({ lastUsedAt: null, createdAt: new Date(NOW - 10 * DAY) }), NOW)).toBe(true);
    expect(keyIsLive(key({ lastUsedAt: null, createdAt: new Date(NOW - 91 * DAY) }), NOW)).toBe(false);
  });

  it('never lapses a key of another tier for inactivity', () => {
    expect(keyIsLive(key({ tier: 'partner', lastUsedAt: new Date(NOW - 400 * DAY) }), NOW)).toBe(true);
    expect(keyIsLive(key({ tier: 'free', lastUsedAt: null, createdAt: new Date(NOW - 400 * DAY) }), NOW)).toBe(true);
  });

  it('still ends a trial key on its date', () => {
    expect(keyIsLive(key({ tier: 'trial', expiresAt: new Date(NOW - 1) }), NOW)).toBe(false);
    expect(keyIsLive(key({ tier: 'trial', expiresAt: new Date(NOW + DAY) }), NOW)).toBe(true);
  });

  it('refuses a revoked, inactive or missing key whatever its tier', () => {
    expect(keyIsLive(key({ revokedAt: new Date(NOW - 1) }), NOW)).toBe(false);
    expect(keyIsLive(key({ tier: 'partner', active: false }), NOW)).toBe(false);
    expect(keyIsLive(null, NOW)).toBe(false);
  });
});

describe('developer tier', () => {
  it("has the free tier's limits and does not survive the breaker", () => {
    expect(TIERS.developer).toEqual({ name: 'developer', perMinute: 600, perDay: 20_000, survivesBreaker: false });
  });

  it('shares the self-serve pool with trial keys', () => {
    expect(SELF_SERVE_POOL_TIERS).toEqual(expect.arrayContaining(['trial', 'developer']));
  });

  it('gives every keyed tier a roster batch limit, so no tier is silently refused', () => {
    for (const name of Object.keys(TIERS)) {
      if (name === 'anonymous') continue;
      expect(BATCH_LIMITS[name], name).toBeGreaterThan(0);
    }
    expect(BATCH_LIMITS.developer).toBe(25);
  });
});
