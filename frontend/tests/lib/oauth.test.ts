import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_PREFIX,
  authorizationServerMetadata,
  basicClientId,
  checkAuthorize,
  presentedClientAuth,
  redirectMatches,
  parseRegistration,
  pkceMatches,
  sha256Hex,
  validRedirectUri,
} from '@/lib/oauth';
import {
  issueCode,
  keyForSignIn,
  keyIdForAccessToken,
  redeemCode,
  refreshTokens,
  revokeClient,
  type OAuthDb,
} from '@/lib/oauth-store';

const NOW = Date.parse('2026-11-22T12:00:00Z');
const VERIFIER = 'a'.repeat(43) + '-._~0123456789';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const KEY = 'ainpi_live_' + 'k'.repeat(43);

function fakeDb(
  keyState: {
    active?: boolean;
    revokedAt?: Date | null;
    expiresAt?: Date | null;
    tier?: string;
    createdAt?: Date;
    lastUsedAt?: Date | null;
  } = {},
) {
  const key = {
    id: 'key1',
    tier: 'free',
    active: true,
    revokedAt: null,
    expiresAt: null,
    createdAt: new Date(NOW - 365 * 86_400_000),
    lastUsedAt: null,
    ...keyState,
  };
  const keyUpdates: { id: string; lastUsedAt: Date }[] = [];
  const codes = new Map<string, any>();
  const tokens = new Map<string, any>();
  const db: OAuthDb = {
    apiKey: {
      findUnique: async ({ where }) =>
        (where.keyHash && where.keyHash === sha256Hex(KEY)) || where.id === 'key1' ? key : null,
      update: async ({ where, data }) => {
        keyUpdates.push({ id: where.id, lastUsedAt: data.lastUsedAt });
        return {};
      },
    },
    oAuthCode: {
      create: async ({ data }) => codes.set(data.codeHash, { ...data, usedAt: null }),
      findUnique: async ({ where }) => codes.get(where.codeHash) ?? null,
      updateMany: async ({ where, data }) => {
        if (where.clientId) {
          let n = 0;
          for (const c of codes.values()) if (c.clientId === where.clientId && !c.usedAt) { c.usedAt = data.usedAt; n++; }
          return { count: n };
        }
        const c = codes.get(where.codeHash as string);
        if (!c || c.usedAt) return { count: 0 };
        c.usedAt = data.usedAt;
        return { count: 1 };
      },
    },
    oAuthToken: {
      create: async ({ data }) => tokens.set(data.tokenHash, { ...data, revokedAt: null }),
      findUnique: async ({ where }) => tokens.get(where.tokenHash) ?? null,
      updateMany: async ({ where, data }) => {
        if (where.familyId || where.clientId) {
          let n = 0;
          for (const t of tokens.values()) {
            if (t.revokedAt) continue;
            if ((where.familyId && t.familyId === where.familyId) || (where.clientId && t.clientId === where.clientId)) {
              t.revokedAt = data.revokedAt;
              n++;
            }
          }
          return { count: n };
        }
        const t = tokens.get(where.tokenHash as string);
        if (!t || t.revokedAt) return { count: 0 };
        t.revokedAt = data.revokedAt;
        return { count: 1 };
      },
    },
  };
  return { db, key, codes, tokens, keyUpdates };
}

const PARAMS = { clientId: 'c1', redirectUri: 'https://claude.ai/api/mcp/auth_callback', state: 's', codeChallenge: CHALLENGE, resource: null };

describe('metadata', () => {
  it('advertises only what is implemented', () => {
    const m = authorizationServerMetadata();
    expect(m.code_challenge_methods_supported).toEqual(['S256']);
    expect(m.token_endpoint_auth_methods_supported).toEqual(['none']);
    expect(m.registration_endpoint).toBe('https://ainpi.dev/api/oauth/register');
  });
});

describe('redirect URIs and registration', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', true],
    ['http://localhost:6274/oauth/callback', true],
    ['http://127.0.0.1:33418/cb', true],
    ['cursor://anysphere.cursor-retrieval/oauth/callback', true],
    ['com.evil.app:/cb', false],
    ['http://evil.example/cb', false],
    ['https://ok.example/cb#frag', false],
    ['javascript:alert(1)', false],
    ['https://user:pw@ok.example/cb', false],
    ['not a url', false],
  ])('%s -> %s', (uri, ok) => {
    expect(validRedirectUri(uri)).toBe(ok);
  });
  it('requires redirect URIs, strips markup from the name, dedupes', () => {
    expect(parseRegistration({}).ok).toBe(false);
    const r = parseRegistration({ client_name: '<b>Claude</b>', redirect_uris: ['https://a.example/cb', 'https://a.example/cb'] });
    expect(r).toEqual({ ok: true, value: { clientName: 'bClaude/b', redirectUris: ['https://a.example/cb'] } });
    expect(parseRegistration({ redirect_uris: ['https://a.example/cb'], grant_types: ['client_credentials'] }).ok).toBe(false);
  });
});

describe('checkAuthorize', () => {
  const client = { redirectUris: [PARAMS.redirectUri] };
  const q = { client_id: 'c1', redirect_uri: PARAMS.redirectUri, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 's' };
  it('accepts a valid request', () => {
    expect(checkAuthorize(q, client)).toMatchObject({ ok: true });
  });
  it('never redirects to an unregistered URI or for an unknown client', () => {
    expect(checkAuthorize({ ...q, redirect_uri: 'https://evil.example/cb' }, client)).toMatchObject({ ok: false, redirect: false });
    expect(checkAuthorize(q, null)).toMatchObject({ ok: false, redirect: false });
  });
  it('requires PKCE S256, and sends other errors back to the client', () => {
    expect(checkAuthorize({ ...q, code_challenge_method: 'plain' }, client)).toMatchObject({ ok: false, redirect: true, error: 'invalid_request' });
    expect(checkAuthorize({ ...q, response_type: 'token' }, client)).toMatchObject({ ok: false, redirect: true, error: 'unsupported_response_type' });
    expect(checkAuthorize({ ...q, resource: 'https://other.example/mcp' }, client)).toMatchObject({ error: 'invalid_target' });
  });
});

describe('redirectMatches', () => {
  it('lets a loopback redirect change port, nothing else', () => {
    expect(redirectMatches('http://127.0.0.1:1111/cb', 'http://127.0.0.1:2222/cb')).toBe(true);
    expect(redirectMatches('http://127.0.0.1:1111/cb', 'http://127.0.0.1:2222/other')).toBe(false);
    expect(redirectMatches('https://a.example/cb', 'https://a.example:444/cb')).toBe(false);
    expect(redirectMatches('http://localhost:1/cb', 'http://127.0.0.1:1/cb')).toBe(false);
  });
});

describe('PKCE', () => {
  it('matches only the right verifier', () => {
    expect(pkceMatches(VERIFIER, CHALLENGE)).toBe(true);
    expect(pkceMatches('b'.repeat(43), CHALLENGE)).toBe(false);
    expect(pkceMatches('short', CHALLENGE)).toBe(false);
  });
});

describe('grant flows', () => {
  it('sign-in accepts only a live key', async () => {
    expect(await keyForSignIn(KEY, fakeDb().db, NOW)).toMatchObject({ id: 'key1' });
    expect(await keyForSignIn('ainpi_live_wrong_wrong_wrong_wrong', fakeDb().db, NOW)).toBeNull();
    expect(await keyForSignIn(KEY, fakeDb({ expiresAt: new Date(NOW - 1) }).db, NOW)).toBeNull();
    expect(await keyForSignIn(KEY, fakeDb({ revokedAt: new Date(NOW - 1) }).db, NOW)).toBeNull();
  });

  it('code -> tokens once; the code cannot be replayed; wrong verifier fails', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    expect([...f.codes.keys()][0]).not.toContain(code); // stored hashed
    expect((await redeemCode({ code, client_id: 'c1', code_verifier: 'b'.repeat(43) }, f.db, NOW)).ok).toBe(false);
    const ok = await redeemCode({ code, client_id: 'c1', redirect_uri: PARAMS.redirectUri, code_verifier: VERIFIER }, f.db, NOW);
    expect(ok.ok && ok.tokens.access_token.startsWith(ACCESS_PREFIX)).toBe(true);
    expect((await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW)).ok).toBe(false);
  });

  it('rejects an expired code and a code for another client', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    expect((await redeemCode({ code, client_id: 'c2', code_verifier: VERIFIER }, f.db, NOW)).ok).toBe(false);
    expect((await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW + 11 * 60_000)).ok).toBe(false);
  });

  it('a lapsed developer key cannot sign in', async () => {
    const lapsed = { tier: 'developer', lastUsedAt: new Date(NOW - 91 * 86_400_000) };
    expect(await keyForSignIn(KEY, fakeDb(lapsed).db, NOW)).toBeNull();
    expect(await keyForSignIn(KEY, fakeDb({ tier: 'developer', lastUsedAt: new Date(NOW - 86_400_000) }).db, NOW)).toMatchObject({ id: 'key1' });
  });

  it('a refresh counts as use of the key, so a connected client keeps it from lapsing', async () => {
    const f = fakeDb({ tier: 'developer', lastUsedAt: new Date(NOW - 80 * 86_400_000) });
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const first = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!first.ok) throw new Error('fixture');
    f.keyUpdates.length = 0;
    const later = NOW + 3_600_000;
    expect((await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, later)).ok).toBe(true);
    expect(f.keyUpdates).toEqual([{ id: 'key1', lastUsedAt: new Date(later) }]);
  });

  it('a refresh for a developer key that lapsed is refused and issues nothing', async () => {
    const f = fakeDb({ tier: 'developer', lastUsedAt: new Date(NOW - 89 * 86_400_000) });
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const first = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!first.ok) throw new Error('fixture');
    f.key.lastUsedAt = new Date(NOW - 89 * 86_400_000); // no use since sign-in
    const tokensBefore = f.tokens.size;
    const r = await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, NOW + 2 * 86_400_000);
    expect(r).toMatchObject({ ok: false, error: 'invalid_grant' });
    expect(f.tokens.size).toBe(tokensBefore);
  });

  it('refresh rotates: the old refresh token works exactly once', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const first = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!first.ok) throw new Error('fixture');
    const second = await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, NOW);
    expect(second.ok).toBe(true);
    expect((await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, NOW)).ok).toBe(false);
  });

  it('an access token resolves to its key until it expires', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const r = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!r.ok) throw new Error('fixture');
    expect(await keyIdForAccessToken(r.tokens.access_token, f.db, NOW)).toBe('key1');
    expect(await keyIdForAccessToken(r.tokens.access_token, f.db, NOW + 3_601_000)).toBeNull();
    expect(await keyIdForAccessToken(r.tokens.refresh_token, f.db, NOW)).toBeNull();
  });

  it('a replayed code revokes every token from that sign-in', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const r = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!r.ok) throw new Error('fixture');
    expect((await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW)).ok).toBe(false);
    expect(await keyIdForAccessToken(r.tokens.access_token, f.db, NOW)).toBeNull();
  });

  it('a replayed, rotated-out refresh token revokes the whole family', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const first = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!first.ok) throw new Error('fixture');
    const second = await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, NOW);
    if (!second.ok) throw new Error('fixture');
    await refreshTokens({ refresh_token: first.tokens.refresh_token, client_id: 'c1' }, f.db, NOW); // replay
    expect(await keyIdForAccessToken(second.tokens.access_token, f.db, NOW)).toBeNull();
    expect((await refreshTokens({ refresh_token: second.tokens.refresh_token, client_id: 'c1' }, f.db, NOW)).ok).toBe(false);
  });

  it('a key revoked after sign-in cannot refresh', async () => {
    const f = fakeDb();
    const code = await issueCode(PARAMS, 'key1', f.db, NOW);
    const r = await redeemCode({ code, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW);
    if (!r.ok) throw new Error('fixture');
    f.key.revokedAt = new Date(NOW);
    expect((await refreshTokens({ refresh_token: r.tokens.refresh_token, client_id: 'c1' }, f.db, NOW)).ok).toBe(false);
  });
});

describe('client authentication in a token request', () => {
  const basic = (id: string, secret: string) => 'Basic ' + Buffer.from(`${encodeURIComponent(id)}:${secret}`).toString('base64');

  it('reads a Basic header, a non-empty client_secret and a client assertion as client authentication', () => {
    expect(presentedClientAuth({}, null)).toBeNull();
    expect(presentedClientAuth({ client_secret: '' }, null)).toBeNull();
    expect(presentedClientAuth({ client_secret: 's3cret' }, null)).toBe('client_secret_post');
    expect(presentedClientAuth({}, basic('c1', 'x'))).toBe('client_secret_basic');
    // An empty Basic password is no secret, like an empty client_secret field.
    expect(presentedClientAuth({}, basic('https://claude.ai/oauth/mcp-oauth-client-metadata', ''))).toBeNull();
    // An unreadable Basic header still counts.
    expect(presentedClientAuth({}, 'basic   abc=')).toBe('client_secret_basic');
    expect(presentedClientAuth({}, 'Basic')).toBe('client_secret_basic');
    expect(presentedClientAuth({ client_assertion: 'eyJ.x.y' }, null)).toBe('client_assertion');
    expect(presentedClientAuth({ client_assertion: '' }, null)).toBeNull();
    expect(presentedClientAuth({}, 'Bearer ainpi_at_x')).toBeNull();
  });

  it('decodes the client_id from a Basic header, form-encoded per RFC 6749', () => {
    const url = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    expect(basicClientId(basic(url, 'x'))).toBe(url);
    expect(basicClientId(basic('c1', ''))).toBe('c1');
    expect(basicClientId('Bearer abc')).toBeNull();
    expect(basicClientId(null)).toBeNull();
    expect(basicClientId('Basic ' + Buffer.from(':x').toString('base64'))).toBeNull();
  });
});

describe('revokeClient', () => {
  it("ends every sign-in of one client: tokens revoked, unused codes spent, other clients untouched", async () => {
    const f = fakeDb();
    const a = await redeemCode(
      { code: await issueCode(PARAMS, 'key1', f.db, NOW), client_id: 'c1', code_verifier: VERIFIER },
      f.db,
      NOW,
    );
    const b = await redeemCode(
      { code: await issueCode({ ...PARAMS, clientId: 'c2' }, 'key1', f.db, NOW), client_id: 'c2', code_verifier: VERIFIER },
      f.db,
      NOW,
    );
    if (!a.ok || !b.ok) throw new Error('fixture');
    const pending = await issueCode(PARAMS, 'key1', f.db, NOW);

    expect(await revokeClient('c1', f.db, NOW + 1000)).toEqual({ tokens: 2, codes: 1 });

    expect(await keyIdForAccessToken(a.tokens.access_token, f.db, NOW + 2000)).toBeNull();
    expect((await refreshTokens({ refresh_token: a.tokens.refresh_token, client_id: 'c1' }, f.db, NOW + 2000)).ok).toBe(false);
    expect((await redeemCode({ code: pending, client_id: 'c1', code_verifier: VERIFIER }, f.db, NOW + 2000)).ok).toBe(false);
    // Another client's sign-in is untouched.
    expect(await keyIdForAccessToken(b.tokens.access_token, f.db, NOW + 2000)).toBe('key1');
    expect((await refreshTokens({ refresh_token: b.tokens.refresh_token, client_id: 'c2' }, f.db, NOW + 2000)).ok).toBe(true);
    // Running it again finds nothing left.
    expect(await revokeClient('c1', f.db, NOW + 3000)).toEqual({ tokens: 0, codes: 0 });
  });
});
