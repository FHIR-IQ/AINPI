// @vitest-environment node
/**
 * The token endpoint's rate limit is per sign-in, not per IP alone, so users
 * of a hosted client that share its outbound addresses do not share a bucket.
 * Guessing from one IP, a looping client and total volume stay bounded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash } from 'node:crypto';

import {
  FAMILY_PER_MINUTE,
  HITS_PER_MINUTE,
  MISSES_PER_MINUTE,
  MISS_PER_MINUTE,
  checkTokenLimit,
  type TokenLimitDeps,
} from '@/lib/oauth-token-limit';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 30);
/** A SHA-256 hex digest, the shape of a real family id. */
const hex = (s: string) => createHash('sha256').update(s).digest('hex');

function memDeps(families: Record<string, string> = {}) {
  const counts = new Map<string, number>();
  const ids: string[] = [];
  const lookups: Record<string, string>[] = [];
  const deps: TokenLimitDeps = {
    bump: async (id, units) => {
      ids.push(id);
      const n = (counts.get(id) ?? 0) + units;
      counts.set(id, n);
      return n;
    },
    peek: async (id) => {
      ids.push(id);
      return counts.get(id) ?? 0;
    },
    family: async (f) => {
      lookups.push(f);
      return families[f.code ?? f.refresh_token ?? ''] ?? null;
    },
  };
  return { deps, counts, ids, lookups };
}

const code = (c: string) => ({ grant_type: 'authorization_code', code: c, client_id: 'c' });
const refresh = (t: string) => ({ grant_type: 'refresh_token', refresh_token: t, client_id: 'c' });

describe('checkTokenLimit', () => {
  it('lets many sign-ins from one shared IP through, past the old 60-a-minute per-IP cap', async () => {
    const families: Record<string, string> = {};
    for (let i = 0; i < 200; i++) families[`rt-${i}`] = hex(`s${i}`);
    const { deps } = memDeps(families);
    for (let i = 0; i < 200; i++) {
      expect(await checkTokenLimit('198.51.100.7', refresh(`rt-${i}`), deps, NOW), `sign-in ${i}`).toEqual({ ok: true });
    }
  });

  it('two sign-ins from one IP do not share a bucket', async () => {
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const { deps } = memDeps({ 'rt-a': a, 'rt-b': b });
    for (let i = 0; i < FAMILY_PER_MINUTE; i++) expect((await checkTokenLimit('198.51.100.7', refresh('rt-a'), deps, NOW)).ok).toBe(true);
    expect((await checkTokenLimit('198.51.100.7', refresh('rt-a'), deps, NOW)).ok).toBe(false);
    // Sign-in A is spent; sign-in B from the same IP is untouched.
    expect((await checkTokenLimit('198.51.100.7', refresh('rt-b'), deps, NOW)).ok).toBe(true);
  });

  it('a code exchange and the refreshes of the same sign-in share one bucket', async () => {
    const fam = 'c'.repeat(64);
    const { deps } = memDeps({ 'code-1': fam, 'rt-1': fam });
    expect((await checkTokenLimit('198.51.100.7', code('code-1'), deps, NOW)).ok).toBe(true);
    for (let i = 1; i < FAMILY_PER_MINUTE; i++) expect((await checkTokenLimit('198.51.100.7', refresh('rt-1'), deps, NOW)).ok).toBe(true);
    expect((await checkTokenLimit('198.51.100.7', refresh('rt-1'), deps, NOW)).ok).toBe(false);
  });

  it('guessing codes from one IP, with a new client_id each time, is refused after the miss limit', async () => {
    const { deps, lookups, counts } = memDeps();
    for (let i = 0; i < MISS_PER_MINUTE; i++) {
      const f = { ...code(`guess-${i}`), client_id: `client-${i}` };
      expect((await checkTokenLimit('203.0.113.9', f, deps, NOW)).ok, `guess ${i}`).toBe(true);
    }
    const written = new Map(counts);
    expect(await checkTokenLimit('203.0.113.9', { ...code('guess-x'), client_id: 'client-x' }, deps, NOW)).toEqual({ ok: false, retryAfter: 60 });
    // Refused without writing a counter.
    expect(counts).toEqual(written);
    expect(lookups.length).toBe(MISS_PER_MINUTE + 1);
    // Another IP is unaffected.
    expect((await checkTokenLimit('203.0.113.10', code('guess-y'), deps, NOW)).ok).toBe(true);
  });

  it('counts a request with no grant, or an unsupported one, as a miss', async () => {
    const { deps, counts } = memDeps();
    await checkTokenLimit('203.0.113.9', {}, deps, NOW);
    await checkTokenLimit('203.0.113.9', { grant_type: 'password' }, deps, NOW);
    const miss = [...counts.entries()].find(([k]) => k.startsWith('oauth:token:miss:203.0.113.9:'));
    expect(miss?.[1]).toBe(2);
  });

  it('holds the ceiling on requests that match a sign-in, from many IPs', async () => {
    const families: Record<string, string> = {};
    for (let i = 0; i <= HITS_PER_MINUTE; i++) families[`rt-${i}`] = hex(`g${i}`);
    const { deps } = memDeps(families);
    for (let i = 0; i < HITS_PER_MINUTE; i++) {
      expect((await checkTokenLimit(`10.0.${i >> 8}.${i & 255}`, refresh(`rt-${i}`), deps, NOW)).ok).toBe(true);
    }
    expect((await checkTokenLimit('192.0.2.1', refresh(`rt-${HITS_PER_MINUTE}`), deps, NOW)).ok).toBe(false);
  });

  it('holds the ceiling on requests that match nothing, from many IPs', async () => {
    const { deps } = memDeps();
    for (let i = 0; i < MISSES_PER_MINUTE; i++) {
      expect((await checkTokenLimit(`10.1.${i >> 8}.${i & 255}`, code(`junk-${i}`), deps, NOW)).ok).toBe(true);
    }
    expect((await checkTokenLimit('192.0.2.2', code('junk-x'), deps, NOW)).ok).toBe(false);
  });

  it('a real sign-in on an IP that has sent the most junk allowed still goes through', async () => {
    const fam = hex('real');
    const { deps } = memDeps({ 'rt-real': fam });
    for (let i = 0; i < MISS_PER_MINUTE + 5; i++) await checkTokenLimit('160.79.104.10', code(`junk-${i}`), deps, NOW);
    expect((await checkTokenLimit('160.79.104.10', code('junk-more'), deps, NOW)).ok).toBe(false);
    expect(await checkTokenLimit('160.79.104.10', refresh('rt-real'), deps, NOW)).toEqual({ ok: true });
  });

  it('junk from many IPs past the all-caller miss ceiling does not refuse a real sign-in', async () => {
    const fam = hex('real');
    const { deps } = memDeps({ 'rt-real': fam });
    for (let i = 0; i < MISSES_PER_MINUTE + 50; i++) await checkTokenLimit(`10.2.${i >> 8}.${i & 255}`, code(`junk-${i}`), deps, NOW);
    expect((await checkTokenLimit('192.0.2.3', code('junk-x'), deps, NOW)).ok).toBe(false);
    expect(await checkTokenLimit('192.0.2.3', refresh('rt-real'), deps, NOW)).toEqual({ ok: true });
  });

  it('starts fresh the next minute', async () => {
    const { deps } = memDeps();
    for (let i = 0; i < MISS_PER_MINUTE + 1; i++) await checkTokenLimit('203.0.113.9', code(`g${i}`), deps, NOW);
    expect((await checkTokenLimit('203.0.113.9', code('g'), deps, NOW)).ok).toBe(false);
    expect((await checkTokenLimit('203.0.113.9', code('g'), deps, NOW + 60_000)).ok).toBe(true);
  });

  it('allows when the counters cannot be reached', async () => {
    const deps: TokenLimitDeps = { bump: async () => null, peek: async () => null, family: async () => null };
    expect((await checkTokenLimit('203.0.113.9', code('x'), deps, NOW)).ok).toBe(true);
  });

  it('puts no request field in a bucket id, and at most a 32-character prefix of the family hash', async () => {
    const fam = 'f'.repeat(64);
    const { deps, ids } = memDeps({ 'ainpi_rt_secret': fam });
    await checkTokenLimit('198.51.100.7', { ...refresh('ainpi_rt_secret'), client_id: 'client-zzz' }, deps, NOW);
    await checkTokenLimit('198.51.100.7', { ...code('ainpi_ac_secret'), client_id: 'client-zzz' }, deps, NOW);
    for (const id of ids) {
      expect(id).not.toMatch(/ainpi_|secret|client-zzz/);
      expect(id).not.toContain(fam);
    }
    expect(ids).toContain(`oauth:token:fam:${'f'.repeat(32)}:m:${Math.floor(NOW / 60_000)}`);
  });
});

// ---------------------------------------------------------------------------
// Through the real route
// ---------------------------------------------------------------------------

const db = vi.hoisted(() => ({
  buckets: new Map<string, number>(),
  codes: new Map<string, Record<string, unknown>>(),
  tokens: new Map<string, Record<string, unknown>>(),
}));

vi.mock('@/lib/prisma', () => {
  const sql = (strings: TemplateStringsArray) => strings.join('?');
  const client = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = sql(strings);
      const id = values[0] as string;
      if (q.includes('INSERT INTO rate_limit_buckets')) {
        const n = (db.buckets.get(id) ?? 0) + (values[1] as number);
        db.buckets.set(id, n);
        return [{ units: n }];
      }
      if (q.includes('SELECT units FROM rate_limit_buckets')) {
        return db.buckets.has(id) ? [{ units: db.buckets.get(id) }] : [];
      }
      throw new Error(`unexpected query: ${q}`);
    },
    apiKey: {
      findUnique: async () => ({ id: 'key-1', active: true, revokedAt: null, expiresAt: null }),
    },
    oAuthCode: {
      findUnique: async ({ where }: { where: { codeHash: string } }) => db.codes.get(where.codeHash) ?? null,
      updateMany: async ({ where, data }: { where: { codeHash: string }; data: { usedAt: Date } }) => {
        const row = db.codes.get(where.codeHash);
        if (!row || row.usedAt) return { count: 0 };
        row.usedAt = data.usedAt;
        return { count: 1 };
      },
      create: async () => ({}),
      deleteMany: async () => ({ count: 0 }),
    },
    oAuthToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) => db.tokens.get(where.tokenHash) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        db.tokens.set(data.tokenHash as string, { ...data, revokedAt: null });
        return {};
      },
      updateMany: async ({ where, data }: { where: { tokenHash?: string; familyId?: string }; data: { revokedAt: Date } }) => {
        let count = 0;
        for (const row of db.tokens.values()) {
          if (row.revokedAt) continue;
          if ((where.tokenHash && row.tokenHash === where.tokenHash) || (where.familyId && row.familyId === where.familyId)) {
            row.revokedAt = data.revokedAt;
            count++;
          }
        }
        return { count };
      },
      deleteMany: async () => ({ count: 0 }),
    },
  };
  return { default: client, prisma: client };
});

import { POST } from '@/app/api/oauth/token/route';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

function seedCode(plain: string, clientId: string) {
  db.codes.set(sha(plain), {
    codeHash: sha(plain),
    clientId,
    apiKeyId: 'key-1',
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    codeChallenge: CHALLENGE,
    expiresAt: new Date(Date.now() + 600_000),
    usedAt: null,
  });
}

function post(form: Record<string, string>, ip: string) {
  return POST(
    new NextRequest('https://ainpi.dev/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
      body: new URLSearchParams(form).toString(),
    }),
  );
}

describe('POST /api/oauth/token rate limit', () => {
  beforeEach(() => {
    db.buckets.clear();
    db.codes.clear();
    db.tokens.clear();
  });

  it('serves more than 60 sign-ins a minute from one shared IP, then refreshes each', async () => {
    const ip = '160.79.104.10';
    const refreshTokens: string[] = [];
    for (let i = 0; i < 80; i++) {
      seedCode(`ainpi_ac_code${i}`, 'shared-client');
      const res = await post(
        { grant_type: 'authorization_code', code: `ainpi_ac_code${i}`, client_id: 'shared-client', code_verifier: VERIFIER, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' },
        ip,
      );
      expect(res.status, `code ${i}`).toBe(200);
      refreshTokens.push(((await res.json()) as { refresh_token: string }).refresh_token);
    }
    for (const rt of refreshTokens) {
      const res = await post({ grant_type: 'refresh_token', refresh_token: rt, client_id: 'shared-client' }, ip);
      expect(res.status).toBe(200);
    }
  });

  it('refuses a stream of bad codes from one IP with 429 after the miss limit', async () => {
    const statuses: number[] = [];
    for (let i = 0; i <= MISS_PER_MINUTE; i++) {
      const res = await post({ grant_type: 'authorization_code', code: `ainpi_ac_bad${i}`, client_id: `c${i}`, code_verifier: VERIFIER }, '203.0.113.50');
      statuses.push(res.status);
    }
    expect(statuses.slice(0, MISS_PER_MINUTE).every((s) => s === 400)).toBe(true);
    expect(statuses[MISS_PER_MINUTE]).toBe(429);
  });

  it('answers a real refresh with 200 from an IP that has just sent 60 bad codes', async () => {
    const ip = '160.79.104.11';
    seedCode('ainpi_ac_real', 'shared-client');
    const first = await post(
      { grant_type: 'authorization_code', code: 'ainpi_ac_real', client_id: 'shared-client', code_verifier: VERIFIER },
      ip,
    );
    const { refresh_token } = (await first.json()) as { refresh_token: string };
    for (let i = 0; i <= MISS_PER_MINUTE; i++) {
      await post({ grant_type: 'authorization_code', code: `ainpi_ac_junk${i}`, client_id: 'shared-client', code_verifier: VERIFIER }, ip);
    }
    const junk = await post({ grant_type: 'refresh_token', refresh_token: 'ainpi_rt_junk', client_id: 'shared-client' }, ip);
    expect(junk.status).toBe(429);
    const res = await post({ grant_type: 'refresh_token', refresh_token, client_id: 'shared-client' }, ip);
    expect(res.status).toBe(200);
  });

  it('writes no code, token or client_id into a bucket id', async () => {
    seedCode('ainpi_ac_visible', 'client-visible');
    const res = await post(
      { grant_type: 'authorization_code', code: 'ainpi_ac_visible', client_id: 'client-visible', code_verifier: VERIFIER },
      '198.51.100.20',
    );
    const { refresh_token } = (await res.json()) as { refresh_token: string };
    await post({ grant_type: 'refresh_token', refresh_token, client_id: 'client-visible' }, '198.51.100.20');
    await post({ grant_type: 'refresh_token', refresh_token: 'ainpi_rt_unknown', client_id: 'client-visible' }, '198.51.100.20');
    expect(db.buckets.size).toBeGreaterThan(0);
    for (const id of db.buckets.keys()) {
      expect(id).not.toMatch(/ainpi_|client-visible/);
      expect(id).not.toContain(sha('ainpi_ac_visible'));
    }
  });
});
