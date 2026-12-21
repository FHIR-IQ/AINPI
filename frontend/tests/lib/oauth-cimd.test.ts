// @vitest-environment node
/**
 * OAuth Client ID Metadata Documents (src/lib/oauth-cimd.ts). Every network
 * call goes through injected deps: no test here reaches the internet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProbeDeps } from '@/lib/endpoint-capabilities';
import {
  CIMD_ALL_PER_MINUTE,
  CIMD_FETCH_MS,
  CIMD_IP_PER_DAY,
  CIMD_IP_PER_MINUTE,
  CIMD_MAX_BYTES,
  CIMD_MAX_TTL_MS,
  CIMD_MIN_TTL_MS,
  CIMD_REFUSE_LOOPBACK_REDIRECTS,
  CIMD_RETRY_AFTER_FAILURE_MS,
  cacheTtlMs,
  clientIdUrlRefusal,
  createCimdResolver,
  fetchClientDocument,
  isLoopbackRedirectUri,
  isUrlClientId,
  parseClientDocument,
  type CimdDeps,
} from '@/lib/oauth-cimd';
import { resolveClient } from '@/lib/oauth-client';
import { authorizationServerMetadata } from '@/lib/oauth';

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_DOC = {
  client_id: CLAUDE,
  client_name: 'Claude',
  client_uri: 'https://claude.ai',
  redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const CLAUDE_CODE_DOC = {
  client_id: CLAUDE_CODE,
  client_name: 'Claude Code',
  client_uri: 'https://claude.ai',
  redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  application_type: 'native',
  token_endpoint_auth_method: 'none',
};
const T0 = Date.parse('2026-12-21T12:00:00Z');
const IP = '203.0.113.7';

type Route = () => Response | Promise<Response>;

function jsonResponse(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });
}

function harness(
  routes: Record<string, Route> = {},
  opts: { refuseLoopback?: boolean; bumpNull?: boolean; onClientIdMismatch?: CimdDeps['onClientIdMismatch'] } = {},
) {
  let now = T0;
  const all: Record<string, Route> = { [CLAUDE]: () => jsonResponse(CLAUDE_DOC, { 'cache-control': 'public, max-age=300' }), ...routes };
  const fetchMock = vi.fn(async (url: string, _init: RequestInit & { dispatcher?: unknown }) => {
    const r = all[url];
    if (!r) throw new Error(`unexpected fetch ${url}`);
    return r();
  });
  const resolveHost = vi.fn(async () => ['93.184.216.34']);
  const buckets = new Map<string, number>();
  const bump = vi.fn(async (id: string, units: number, _ttlMs: number) => {
    if (opts.bumpNull) return null;
    const n = (buckets.get(id) ?? 0) + units;
    buckets.set(id, n);
    return n;
  });
  const probe: ProbeDeps = { fetch: fetchMock as unknown as ProbeDeps['fetch'], resolveHost, now: () => now, pin: () => null };
  const deps: CimdDeps = { probe, bump, now: () => now, refuseLoopback: opts.refuseLoopback, onClientIdMismatch: opts.onClientIdMismatch };
  const resolver = createCimdResolver(deps);
  return {
    resolver,
    fetchMock,
    resolveHost,
    buckets,
    bump,
    route: (url: string, r: Route) => {
      all[url] = r;
    },
    advance: (ms: number) => {
      now += ms;
    },
    probe,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('metadata', () => {
  it('advertises client_id_metadata_document_supported with the none auth method', () => {
    const m = authorizationServerMetadata();
    expect(m.client_id_metadata_document_supported).toBe(true);
    expect(m.token_endpoint_auth_methods_supported).toEqual(['none']);
    // Registration stays for clients that do not use a document.
    expect(m.registration_endpoint).toBe('https://ainpi.dev/api/oauth/register');
  });
});

describe('isUrlClientId', () => {
  it('tells a URL client_id from a registered one', () => {
    expect(isUrlClientId(CLAUDE)).toBe(true);
    expect(isUrlClientId('http://example.com/c')).toBe(true);
    expect(isUrlClientId('2b1c4f1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f')).toBe(false);
    expect(isUrlClientId('not-a-client')).toBe(false);
  });
});

describe('clientIdUrlRefusal', () => {
  it.each([
    ['http://example.com/client', 'not_https'],
    ['https://example.com:8443/client', 'non_default_port'],
    ['https://example.com:443/client', 'not_canonical'],
    ['https://93.184.216.34/client', 'ip_literal_host'],
    ['https://[2606:2800:220:1::]/client', 'ip_literal_host'],
    ['https://example.com/client?x=1', 'query_or_fragment'],
    ['https://example.com/client#a', 'query_or_fragment'],
    ['https://example.com/a/../client', 'not_canonical'],
    ['https://example.com/./client', 'not_canonical'],
    ['https://example.com/a/%2e%2e/client', 'not_canonical'],
    ['https://example.com/a/%2E/client', 'not_canonical'],
    ['https://example.com', 'no_path'],
    ['https://example.com/', 'no_path'],
    ['https://user:pw@example.com/client', 'credentials_in_url'],
    ['https://localhost/client', 'local_host_name'],
    ['https://Example.com/client', 'not_canonical'],
    ['https://example.com/' + 'a'.repeat(600), 'too_long'],
  ])('refuses %s (%s)', (url, reason) => {
    expect(clientIdUrlRefusal(url)).toBe(reason);
  });

  it('accepts the hosted client documents', () => {
    expect(clientIdUrlRefusal(CLAUDE)).toBeNull();
    expect(clientIdUrlRefusal(CLAUDE_CODE)).toBeNull();
    expect(clientIdUrlRefusal('https://app.example.com/oauth/client.json')).toBeNull();
  });

  it.each([
    'http://example.com/client',
    'https://example.com:8443/client',
    'https://10.0.0.1/client',
    'https://example.com/client?x=1',
    'https://example.com/client#f',
    'https://example.com/a/../client',
    'https://example.com',
  ])('refuses %s with nothing fetched and no counter touched', async (url) => {
    const h = harness();
    const r = await h.resolver.resolve(url, IP);
    expect(r.ok).toBe(false);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.resolveHost).not.toHaveBeenCalled();
    expect(h.bump).not.toHaveBeenCalled();
  });
});

describe('parseClientDocument', () => {
  const parse = (doc: unknown, url = CLAUDE, refuseLoopback = true) =>
    parseClientDocument(url, typeof doc === 'string' ? doc : JSON.stringify(doc), { refuseLoopback });

  it("accepts claude.ai's document", () => {
    const r = parse(CLAUDE_DOC);
    expect(r).toEqual({ ok: true, client: { clientName: 'Claude', redirectUris: ['https://claude.ai/api/mcp/auth_callback'] } });
  });

  it('requires client_id to equal the URL exactly', () => {
    expect(parse({ ...CLAUDE_DOC, client_id: CLAUDE + '/' })).toMatchObject({ ok: false, reason: 'client_id_mismatch' });
    expect(parse({ ...CLAUDE_DOC, client_id: CLAUDE.replace('claude.ai', 'Claude.ai') })).toMatchObject({ ok: false, reason: 'client_id_mismatch' });
    expect(parse({ ...CLAUDE_DOC, client_id: 'https://claude.ai:443/oauth/mcp-oauth-client-metadata' })).toMatchObject({
      ok: false,
      reason: 'client_id_mismatch',
    });
    const { client_id: _omit, ...without } = CLAUDE_DOC;
    // Absent or not a string: an invalid document, not a mismatch.
    expect(parse(without)).toMatchObject({ ok: false, reason: 'missing_client_id' });
    expect(parse({ ...CLAUDE_DOC, client_id: null })).toMatchObject({ ok: false, reason: 'missing_client_id' });
    expect(parse({})).toMatchObject({ ok: false, reason: 'missing_client_id' });
  });

  it('validates redirect_uris with validRedirectUri', () => {
    expect(parse({ ...CLAUDE_DOC, redirect_uris: ['javascript:alert(1)'] })).toMatchObject({ ok: false, reason: 'invalid_redirect_uri' });
    expect(parse({ ...CLAUDE_DOC, redirect_uris: ['http://evil.example/cb'] })).toMatchObject({ ok: false, reason: 'invalid_redirect_uri' });
    expect(parse({ ...CLAUDE_DOC, redirect_uris: ['https://claude.ai/cb#frag'] })).toMatchObject({ ok: false, reason: 'invalid_redirect_uri' });
    expect(parse({ ...CLAUDE_DOC, redirect_uris: [] })).toMatchObject({ ok: false, reason: 'invalid_redirect_uri' });
    expect(parse({ ...CLAUDE_DOC, redirect_uris: undefined })).toMatchObject({ ok: false, reason: 'invalid_redirect_uri' });
  });

  it('refuses a client secret', () => {
    expect(parse({ ...CLAUDE_DOC, client_secret: 's3cret' })).toMatchObject({ ok: false, reason: 'client_secret' });
    expect(parse({ ...CLAUDE_DOC, client_secret_expires_at: 0 })).toMatchObject({ ok: false, reason: 'client_secret' });
  });

  it('refuses token_endpoint_auth_method other than none', () => {
    for (const m of ['client_secret_basic', 'client_secret_post', 'client_secret_jwt', 'private_key_jwt', '']) {
      expect(parse({ ...CLAUDE_DOC, token_endpoint_auth_method: m })).toMatchObject({ ok: false, reason: 'auth_method' });
    }
    const { token_endpoint_auth_method: _m, ...absent } = CLAUDE_DOC;
    expect(parse(absent).ok).toBe(true);
  });

  it('reads token_endpoint_auth_methods_supported: none must be offered, no shared-secret method may be', () => {
    expect(parse({ ...CLAUDE_DOC, token_endpoint_auth_method: undefined, token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] }).ok).toBe(true);
    expect(
      parse({ ...CLAUDE_DOC, token_endpoint_auth_method: undefined, token_endpoint_auth_methods_supported: ['private_key_jwt'] }),
    ).toMatchObject({ ok: false, reason: 'auth_method' });
    expect(
      parse({ ...CLAUDE_DOC, token_endpoint_auth_method: undefined, token_endpoint_auth_methods_supported: ['none', 'client_secret_post'] }),
    ).toMatchObject({ ok: false, reason: 'auth_method' });
    // Both present: the single value must be one of the list.
    expect(
      parse({ ...CLAUDE_DOC, token_endpoint_auth_method: 'none', token_endpoint_auth_methods_supported: ['private_key_jwt'] }),
    ).toMatchObject({ ok: false, reason: 'auth_method' });
  });

  it('accepts loopback redirect URIs by default (owner decision 2026-12-21)', () => {
    expect(CIMD_REFUSE_LOOPBACK_REDIRECTS).toBe(false);
    expect(parseClientDocument(CLAUDE_CODE, JSON.stringify(CLAUDE_CODE_DOC))).toMatchObject({ ok: true });
  });

  it('refuses loopback redirect URIs when the switch is on', () => {
    expect(parse(CLAUDE_CODE_DOC, CLAUDE_CODE)).toMatchObject({ ok: false, reason: 'loopback_redirect_uri' });
    for (const u of ['http://localhost:3000/cb', 'http://127.0.0.1/cb', 'http://[::1]/cb']) {
      expect(parse({ ...CLAUDE_DOC, redirect_uris: ['https://claude.ai/api/mcp/auth_callback', u] })).toMatchObject({
        ok: false,
        reason: 'loopback_redirect_uri',
      });
    }
  });

  it('accepts loopback redirect URIs when the switch is off', () => {
    expect(parse(CLAUDE_CODE_DOC, CLAUDE_CODE, false)).toEqual({
      ok: true,
      client: { clientName: 'Claude Code', redirectUris: ['http://localhost/callback', 'http://127.0.0.1/callback'] },
    });
  });

  it('refuses malformed documents', () => {
    expect(parse('not json')).toMatchObject({ ok: false, reason: 'not_json' });
    expect(parse('[]')).toMatchObject({ ok: false, reason: 'not_an_object' });
    expect(parse({ ...CLAUDE_DOC, client_name: undefined })).toMatchObject({ ok: false, reason: 'missing_client_name' });
    expect(parse({ ...CLAUDE_DOC, client_name: '<>' })).toMatchObject({ ok: false, reason: 'missing_client_name' });
    expect(parse({ ...CLAUDE_DOC, grant_types: ['refresh_token'] })).toMatchObject({ ok: false, reason: 'invalid_client_metadata' });
    expect(parse({ ...CLAUDE_DOC, response_types: ['token'] })).toMatchObject({ ok: false, reason: 'invalid_client_metadata' });
    expect(parse({ ...CLAUDE_DOC, jwks: { keys: [] }, jwks_uri: 'https://claude.ai/jwks' })).toMatchObject({
      ok: false,
      reason: 'invalid_client_metadata',
    });
  });

  it('cleans client_name as registration does', () => {
    const r = parse({ ...CLAUDE_DOC, client_name: '  <b>Claude</b>\u0007 ' + 'x'.repeat(200) });
    expect(r.ok && r.client.clientName.startsWith('bClaude/b')).toBe(true);
    expect(r.ok && r.client.clientName.length).toBe(100);
  });
});

describe('fetchClientDocument', () => {
  it('sends one GET asking for JSON, with no credentials and redirects not followed', async () => {
    const h = harness();
    const r = await fetchClientDocument(CLAUDE, h.probe);
    expect(r.ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    const init = h.fetchMock.mock.calls[0][1];
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Record<string, string>;
    expect(headers.accept).toBe('application/json');
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('authorization');
  });

  it('does not follow a redirect, even to the same host', async () => {
    const h = harness({
      [CLAUDE]: () => new Response(null, { status: 302, headers: { location: 'https://claude.ai/other' } }),
      'https://claude.ai/other': () => jsonResponse(CLAUDE_DOC),
    });
    const r = await fetchClientDocument(CLAUDE, h.probe);
    expect(r).toMatchObject({ ok: false, reason: 'redirect' });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a status other than 200', async () => {
    const h = harness({ [CLAUDE]: () => new Response('nope', { status: 404 }) });
    expect(await fetchClientDocument(CLAUDE, h.probe)).toMatchObject({ ok: false, reason: 'http_404', transient: false });
    const h2 = harness({ [CLAUDE]: () => new Response('down', { status: 503 }) });
    expect(await fetchClientDocument(CLAUDE, h2.probe)).toMatchObject({ ok: false, reason: 'http_503', transient: true });
  });

  it(`refuses a body over ${CIMD_MAX_BYTES} bytes, by header or by count`, async () => {
    expect(CIMD_MAX_BYTES).toBe(5 * 1024);
    const big = JSON.stringify({ ...CLAUDE_DOC, pad: 'x'.repeat(CIMD_MAX_BYTES) });
    const h = harness({ [CLAUDE]: () => new Response(big, { status: 200 }) });
    expect(await fetchClientDocument(CLAUDE, h.probe)).toMatchObject({ ok: false, reason: 'too_large' });
    const h2 = harness({
      [CLAUDE]: () => new Response('{}', { status: 200, headers: { 'content-length': String(CIMD_MAX_BYTES + 1) } }),
    });
    expect(await fetchClientDocument(CLAUDE, h2.probe)).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('refuses a host that resolves to a private address, before any fetch', async () => {
    const h = harness();
    h.resolveHost.mockResolvedValueOnce(['10.0.0.8']);
    expect(await fetchClientDocument(CLAUDE, h.probe)).toMatchObject({ ok: false, reason: 'host_not_public' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it(`gives up on slow headers after ${CIMD_FETCH_MS} ms`, async () => {
    expect(CIMD_FETCH_MS).toBe(5000);
    vi.useFakeTimers();
    const h = harness({ [CLAUDE]: () => new Promise<Response>(() => {}) });
    const p = fetchClientDocument(CLAUDE, h.probe);
    await vi.advanceTimersByTimeAsync(CIMD_FETCH_MS + 10);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout', transient: true });
  });

  it('gives up on a slow body inside the same deadline', async () => {
    vi.useFakeTimers();
    const h = harness({
      [CLAUDE]: () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"client_id":'));
              // never closes
            },
          }),
          { status: 200 },
        ),
    });
    const p = fetchClientDocument(CLAUDE, h.probe);
    await vi.advanceTimersByTimeAsync(CIMD_FETCH_MS + 10);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
  });
});

describe('cacheTtlMs', () => {
  it('clamps max-age to 5 minutes .. 24 hours', () => {
    expect(CIMD_MIN_TTL_MS).toBe(5 * 60_000);
    expect(CIMD_MAX_TTL_MS).toBe(24 * 3_600_000);
    expect(cacheTtlMs('public, max-age=60')).toBe(CIMD_MIN_TTL_MS);
    expect(cacheTtlMs('max-age=3600')).toBe(3_600_000);
    expect(cacheTtlMs('max-age=604800')).toBe(CIMD_MAX_TTL_MS);
    expect(cacheTtlMs(null)).toBe(CIMD_MIN_TTL_MS);
    expect(cacheTtlMs('no-store')).toBe(CIMD_MIN_TTL_MS);
    expect(cacheTtlMs('max-age=abc')).toBe(CIMD_MIN_TTL_MS);
  });
});

describe('resolver cache', () => {
  it('serves a document from memory until max-age passes (clamped up to 5 minutes)', async () => {
    const h = harness({ [CLAUDE]: () => jsonResponse(CLAUDE_DOC, { 'cache-control': 'max-age=30' }) });
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: true, client: { id: CLAUDE, clientName: 'Claude', metadataHost: 'claude.ai' } });
    h.advance(CIMD_MIN_TTL_MS - 1000);
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    h.advance(2000);
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('honours a longer max-age, up to 24 hours', async () => {
    const h = harness({ [CLAUDE]: () => jsonResponse(CLAUDE_DOC, { 'cache-control': 'max-age=31536000' }) });
    await h.resolver.resolve(CLAUDE, IP);
    h.advance(CIMD_MAX_TTL_MS - 1000);
    await h.resolver.resolve(CLAUDE, IP);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    h.advance(2000);
    await h.resolver.resolve(CLAUDE, IP);
    expect(h.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not fetch a URL again for 1 minute after a failure, then tries again', async () => {
    expect(CIMD_RETRY_AFTER_FAILURE_MS).toBe(60_000);
    const url = 'https://app.example.com/client.json';
    const h = harness({ [url]: () => new Response('gone', { status: 404 }) });
    expect(await h.resolver.resolve(url, IP)).toMatchObject({ ok: false, busy: false });
    h.advance(30_000);
    expect((await h.resolver.resolve(url, IP)).ok).toBe(false);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    h.advance(31_000);
    h.route(url, () => jsonResponse({ ...CLAUDE_DOC, client_id: url }));
    expect((await h.resolver.resolve(url, IP)).ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('an invalid document is never served from the cache', async () => {
    const url = 'https://app.example.com/client.json';
    const h = harness({ [url]: () => jsonResponse({ ...CLAUDE_DOC, client_id: 'https://other.example/client' }) });
    expect(await h.resolver.resolve(url, IP)).toMatchObject({ ok: false });
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(url, () => jsonResponse({ ...CLAUDE_DOC, client_id: url }));
    expect((await h.resolver.resolve(url, IP)).ok).toBe(true);
  });

  it('keeps a valid document through a transient failure, and drops it on a terminal one', async () => {
    const h = harness();
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    h.advance(CIMD_MIN_TTL_MS + 1);
    h.route(CLAUDE, () => new Response('down', { status: 503 }));
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => jsonResponse({ ...CLAUDE_DOC, client_id: 'https://evil.example/x' }));
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(false);
  });

  it('joins a fetch already in progress for the same URL', async () => {
    const h = harness();
    const [a, b] = await Promise.all([h.resolver.resolve(CLAUDE, IP), h.resolver.resolve(CLAUDE, '198.51.100.2')]);
    expect(a.ok && b.ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts the Claude Code document (loopback only) by default', async () => {
    const h = harness({ [CLAUDE_CODE]: () => jsonResponse(CLAUDE_CODE_DOC) });
    const r = await h.resolver.resolve(CLAUDE_CODE, IP);
    expect(r).toEqual({
      ok: true,
      client: {
        id: CLAUDE_CODE,
        clientName: 'Claude Code',
        redirectUris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
        metadataHost: 'claude.ai',
      },
    });
  });

  it('refuses the Claude Code document with a message that says why when the switch is on', async () => {
    const h = harness({ [CLAUDE_CODE]: () => jsonResponse(CLAUDE_CODE_DOC) }, { refuseLoopback: true });
    const r = await h.resolver.resolve(CLAUDE_CODE, IP);
    expect(r).toMatchObject({ ok: false, busy: false });
    expect(!r.ok && r.description).toMatch(/loopback/);
  });
});

describe('isLoopbackRedirectUri', () => {
  it('is true for http on localhost, 127.0.0.1 and [::1], any port', () => {
    for (const u of ['http://localhost/callback', 'http://localhost:3118/callback', 'http://127.0.0.1/cb', 'http://[::1]:8080/cb']) {
      expect(isLoopbackRedirectUri(u)).toBe(true);
    }
  });
  it('is false for https, other hosts, app schemes and junk', () => {
    for (const u of ['https://claude.ai/api/mcp/auth_callback', 'https://localhost/cb', 'http://localhost.example.com/cb', 'cursor://anysphere.cursor-mcp/oauth/callback', 'not a url']) {
      expect(isLoopbackRedirectUri(u)).toBe(false);
    }
  });
});

describe('fetch limit', () => {
  const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://app${i}.example.com/client.json`);

  it(`refuses the ${CIMD_IP_PER_MINUTE + 1}th uncached fetch a minute from one IP, with nothing fetched`, async () => {
    const h = harness();
    for (const u of urls(CIMD_IP_PER_MINUTE + 1)) h.route(u, () => jsonResponse({ ...CLAUDE_DOC, client_id: u }));
    const list = urls(CIMD_IP_PER_MINUTE + 1);
    for (const u of list.slice(0, CIMD_IP_PER_MINUTE)) expect((await h.resolver.resolve(u, IP)).ok).toBe(true);
    const r = await h.resolver.resolve(list[CIMD_IP_PER_MINUTE], IP);
    expect(r).toMatchObject({ ok: false, busy: true });
    expect(h.fetchMock).toHaveBeenCalledTimes(CIMD_IP_PER_MINUTE);
    expect(h.resolveHost).toHaveBeenCalledTimes(CIMD_IP_PER_MINUTE);
    // Another IP is not affected.
    expect((await h.resolver.resolve(list[CIMD_IP_PER_MINUTE], '198.51.100.9')).ok).toBe(true);
  });

  it(`refuses past ${CIMD_IP_PER_DAY} a day from one IP`, async () => {
    const h = harness();
    const list = urls(CIMD_IP_PER_DAY + 1);
    for (const u of list) h.route(u, () => jsonResponse({ ...CLAUDE_DOC, client_id: u }));
    for (let i = 0; i < CIMD_IP_PER_DAY; i++) {
      if (i > 0 && i % CIMD_IP_PER_MINUTE === 0) h.advance(60_000);
      expect((await h.resolver.resolve(list[i], IP)).ok).toBe(true);
    }
    h.advance(60_000);
    expect(await h.resolver.resolve(list[CIMD_IP_PER_DAY], IP)).toMatchObject({ ok: false, busy: true });
    expect(h.fetchMock).toHaveBeenCalledTimes(CIMD_IP_PER_DAY);
  });

  it(`refuses past ${CIMD_ALL_PER_MINUTE} uncached fetches a minute in all, across IPs`, async () => {
    const h = harness();
    const list = urls(CIMD_ALL_PER_MINUTE + 1);
    for (const u of list) h.route(u, () => jsonResponse({ ...CLAUDE_DOC, client_id: u }));
    for (let i = 0; i < CIMD_ALL_PER_MINUTE; i++) expect((await h.resolver.resolve(list[i], `198.51.100.${i}`)).ok).toBe(true);
    expect(await h.resolver.resolve(list[CIMD_ALL_PER_MINUTE], '192.0.2.200')).toMatchObject({ ok: false, busy: true });
    expect(h.fetchMock).toHaveBeenCalledTimes(CIMD_ALL_PER_MINUTE);
  });

  it('does not count a cached document, and a refusal is not cached', async () => {
    const h = harness();
    await h.resolver.resolve(CLAUDE, IP);
    for (let i = 0; i < 50; i++) expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    expect(h.bump.mock.calls.filter(([id]) => String(id).includes(':ip:') && String(id).includes(':m:'))).toHaveLength(1);

    const list = urls(CIMD_IP_PER_MINUTE);
    for (const u of list) h.route(u, () => jsonResponse({ ...CLAUDE_DOC, client_id: u }));
    for (const u of list.slice(0, CIMD_IP_PER_MINUTE - 1)) await h.resolver.resolve(u, IP);
    const last = list[CIMD_IP_PER_MINUTE - 1];
    expect(await h.resolver.resolve(last, IP)).toMatchObject({ ok: false, busy: true });
    h.advance(60_000);
    expect((await h.resolver.resolve(last, IP)).ok).toBe(true);
  });

  it('serves a held valid document when the limit refuses a refetch', async () => {
    const h = harness();
    await h.resolver.resolve(CLAUDE, IP);
    h.advance(CIMD_MIN_TTL_MS + 1);
    for (let i = 0; i < CIMD_ALL_PER_MINUTE + 1; i++) await h.bump(`oauth:cimd:all:m:${Math.floor((T0 + CIMD_MIN_TTL_MS + 1) / 60_000)}`, 1, 0);
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows the fetch when the counter table cannot be reached', async () => {
    const h = harness({}, { bumpNull: true });
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
  });

  it('never puts the client_id or its host in a bucket id', async () => {
    const h = harness();
    await h.resolver.resolve(CLAUDE, IP);
    for (const [id] of h.bump.mock.calls) {
      expect(String(id)).not.toContain('claude');
      expect(String(id)).not.toContain('oauth/');
    }
    expect(h.buckets.size).toBe(3);
  });
});

describe('resolveClient', () => {
  const UUID = '2b1c4f1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

  it('a registered client_id goes to the database, exactly as before, and fetches nothing', async () => {
    const h = harness();
    const registered = vi.fn(async () => ({ id: UUID, clientName: 'Cursor', redirectUris: ['cursor://anysphere.cursor-retrieval/oauth/callback'] }));
    const r = await resolveClient(UUID, IP, { registered, cimd: h.resolver });
    expect(r).toEqual({
      ok: true,
      client: { id: UUID, clientName: 'Cursor', redirectUris: ['cursor://anysphere.cursor-retrieval/oauth/callback'], metadataHost: null },
    });
    expect(registered).toHaveBeenCalledWith(UUID);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.bump).not.toHaveBeenCalled();
  });

  it('an unknown or missing client_id is unknown', async () => {
    const h = harness();
    const registered = vi.fn(async () => null);
    expect(await resolveClient(UUID, IP, { registered, cimd: h.resolver })).toMatchObject({ ok: false, busy: false });
    expect(await resolveClient(undefined, IP, { registered, cimd: h.resolver })).toMatchObject({ ok: false, busy: false });
    expect(await resolveClient('nonsense', IP, { registered, cimd: h.resolver })).toMatchObject({ ok: false, busy: false });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('a URL client_id is read from its document', async () => {
    const h = harness();
    const registered = vi.fn(async () => null);
    const r = await resolveClient(CLAUDE, IP, { registered, cimd: h.resolver });
    expect(r).toMatchObject({ ok: true, client: { id: CLAUDE, clientName: 'Claude', metadataHost: 'claude.ai' } });
    expect(registered).not.toHaveBeenCalled();
  });
});

describe('held documents', () => {
  it('drops a held document 24 hours after its fetch, even through a transient failure', async () => {
    const h = harness();
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    h.advance(CIMD_MAX_TTL_MS + 1);
    h.route(CLAUDE, () => new Response('down', { status: 503 }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'http_503' });
  });
});

describe('client_id mismatch (draft section 6.1)', () => {
  it('calls onClientIdMismatch once when a document names another client_id, and fails the lookup', async () => {
    const onClientIdMismatch = vi.fn(async () => {});
    const h = harness({}, { onClientIdMismatch });
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    h.advance(CIMD_MAX_TTL_MS + 1);
    h.route(CLAUDE, () => jsonResponse({ ...CLAUDE_DOC, client_id: 'https://evil.example/client' }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'client_id_mismatch' });
    expect(onClientIdMismatch).toHaveBeenCalledTimes(1);
    expect(onClientIdMismatch).toHaveBeenCalledWith(CLAUDE);
  });

  it('a mismatch drops the held document at once, even within its time to live', async () => {
    const onClientIdMismatch = vi.fn(async () => {});
    const h = harness({}, { onClientIdMismatch });
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(true);
    h.advance(CIMD_MIN_TTL_MS + 1);
    h.route(CLAUDE, () => jsonResponse({ ...CLAUDE_DOC, client_id: CLAUDE + '/' }));
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(false);
    // The failure backoff passes; the held document is not served again.
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => new Response('down', { status: 503 }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'http_503' });
  });

  it('does not call it on a transient failure or on any other refusal', async () => {
    const onClientIdMismatch = vi.fn(async () => {});
    const h = harness({}, { onClientIdMismatch });
    h.route(CLAUDE, () => new Response('down', { status: 503 }));
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(false);
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => {
      throw new TypeError('fetch failed');
    });
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(false);
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => jsonResponse({ ...CLAUDE_DOC, client_secret: 'x' }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'client_secret' });
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => new Response('gone', { status: 404 }));
    expect((await h.resolver.resolve(CLAUDE, IP)).ok).toBe(false);
    // A 200 that is an empty object or a JSON error body names no client.
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => jsonResponse({}));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'missing_client_id' });
    h.advance(CIMD_RETRY_AFTER_FAILURE_MS + 1);
    h.route(CLAUDE, () => jsonResponse({ error: 'internal', message: 'try later' }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'missing_client_id' });
    expect(onClientIdMismatch).not.toHaveBeenCalled();
  });

  it('still fails the lookup when the revocation itself fails', async () => {
    const h = harness({}, { onClientIdMismatch: async () => Promise.reject(new Error('db down')) });
    h.route(CLAUDE, () => jsonResponse({ ...CLAUDE_DOC, client_id: 'https://evil.example/client' }));
    expect(await h.resolver.resolve(CLAUDE, IP)).toMatchObject({ ok: false, reason: 'client_id_mismatch' });
  });
});
