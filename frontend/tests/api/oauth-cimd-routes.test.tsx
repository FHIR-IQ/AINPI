/**
 * Client ID Metadata Documents through the real sign-in page and routes:
 * /oauth/authorize (page), POST /api/oauth/authorize and POST /api/oauth/token.
 * The database is in memory and the document fetch is mocked: nothing here
 * reaches the network.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';

const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const UUID = '2b1c4f1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const KEY = 'ainpi_live_' + 'k'.repeat(43);

const state = vi.hoisted(() => ({
  buckets: new Map<string, number>(),
  codes: new Map<string, Record<string, unknown>>(),
  tokens: new Map<string, Record<string, unknown>>(),
  fetched: [] as string[],
  ip: '203.0.113.7',
}));

vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': state.ip }) }));
vi.mock('@/components/Navbar', () => ({ default: () => null }));

vi.mock('@/lib/endpoint-capabilities', async (orig) => {
  const real = await orig<typeof import('@/lib/endpoint-capabilities')>();
  const docs: Record<string, unknown> = {
    'https://claude.ai/oauth/mcp-oauth-client-metadata': {
      client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    'https://claude.ai/oauth/claude-code-client-metadata': {
      client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
      client_name: 'Claude Code',
      redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'none',
    },
  };
  return {
    ...real,
    defaultProbeDeps: {
      fetch: async (url: string) => {
        state.fetched.push(url);
        const doc = docs[url];
        return doc ? Response.json(doc, { headers: { 'cache-control': 'max-age=300' } }) : new Response('no', { status: 404 });
      },
      resolveHost: async () => ['93.184.216.34'],
      now: Date.now,
      pin: () => null,
    },
  };
});

vi.mock('@/lib/prisma', () => {
  const sql = (strings: TemplateStringsArray) => strings.join('?');
  const client = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = sql(strings);
      const id = values[0] as string;
      if (q.includes('INSERT INTO rate_limit_buckets')) {
        const n = (state.buckets.get(id) ?? 0) + (values[1] as number);
        state.buckets.set(id, n);
        return [{ units: n }];
      }
      if (q.includes('SELECT units FROM rate_limit_buckets')) {
        return state.buckets.has(id) ? [{ units: state.buckets.get(id) }] : [];
      }
      throw new Error(`unexpected query: ${q}`);
    },
    apiKey: {
      findUnique: async ({ where }: { where: { keyHash?: string; id?: string } }) =>
        where.id === 'key-1' || where.keyHash === createHash('sha256').update(KEY).digest('hex')
          ? { id: 'key-1', active: true, revokedAt: null, expiresAt: null }
          : null,
    },
    oAuthClient: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === UUID ? { id: UUID, clientName: 'Registered app', redirectUris: ['https://app.example.com/cb', 'http://127.0.0.1/cb'] } : null,
    },
    oAuthCode: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.codes.set(data.codeHash as string, { ...data, usedAt: null });
        return {};
      },
      findUnique: async ({ where }: { where: { codeHash: string } }) => state.codes.get(where.codeHash) ?? null,
      updateMany: async ({ where, data }: { where: { codeHash: string }; data: { usedAt: Date } }) => {
        const row = state.codes.get(where.codeHash);
        if (!row || row.usedAt) return { count: 0 };
        row.usedAt = data.usedAt;
        return { count: 1 };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    oAuthToken: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.tokens.set(data.tokenHash as string, { ...data, revokedAt: null });
        return {};
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => state.tokens.get(where.tokenHash) ?? null,
      updateMany: async ({ where, data }: { where: { tokenHash?: string; familyId?: string }; data: { revokedAt: Date } }) => {
        let count = 0;
        for (const row of state.tokens.values()) {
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

import AuthorizePage from '@/app/oauth/authorize/page';
import { POST as authorizePost } from '@/app/api/oauth/authorize/route';
import { POST as tokenPost } from '@/app/api/oauth/token/route';
import { defaultCimdResolver } from '@/lib/oauth-client';

const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

function query(clientId: string, redirectUri: string) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state: 'st',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    resource: 'https://ainpi.dev/api/account/mcp',
  };
}

async function renderPage(q: Record<string, string>) {
  render(await AuthorizePage({ searchParams: Promise.resolve(q) }));
}

function postForm(url: string, form: Record<string, string>) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': state.ip },
    body: new URLSearchParams(form).toString(),
  });
}

beforeEach(() => {
  state.buckets.clear();
  state.codes.clear();
  state.tokens.clear();
  state.fetched.length = 0;
  state.ip = '203.0.113.7';
  defaultCimdResolver().clear();
});

describe('/oauth/authorize page', () => {
  it("shows the client_id host beside the document's client_name", async () => {
    await renderPage(query(CLAUDE, CALLBACK));
    expect(screen.getByText('Claude', { selector: 'strong' })).toBeInTheDocument();
    const published = screen.getByTestId('client-id-host');
    expect(published.textContent).toBe('claude.ai');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(state.fetched).toEqual([CLAUDE]);
  });

  it('accepts a loopback document and warns that the sign-in returns to a program on this computer', async () => {
    await renderPage(query(CLAUDE_CODE, 'http://localhost:3118/callback'));
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByText('Claude Code', { selector: 'strong' })).toBeInTheDocument();
    const warning = screen.getByTestId('loopback-warning');
    expect(warning.textContent).toMatch(/return to a program on this computer/);
    expect(warning.textContent).toMatch(/Continue only if you started this sign-in from a program you trust/);
    expect(warning.textContent).not.toMatch(/\u2014/);
  });

  it("shows no loopback warning for claude.ai's document", async () => {
    await renderPage(query(CLAUDE, CALLBACK));
    expect(screen.queryByTestId('loopback-warning')).toBeNull();
  });

  it('shows no loopback warning for a registered client, even on a loopback redirect', async () => {
    await renderPage(query(UUID, 'http://127.0.0.1:4000/cb'));
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.queryByTestId('loopback-warning')).toBeNull();
  });

  it('refuses a redirect_uri the document does not list', async () => {
    await renderPage(query(CLAUDE, 'https://evil.example/cb'));
    expect(screen.getByRole('alert').textContent).toMatch(/redirect address does not match/);
  });

  it('refuses an http client_id without fetching it', async () => {
    await renderPage(query('http://claude.ai/oauth/mcp-oauth-client-metadata', CALLBACK));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(state.fetched).toEqual([]);
  });

  it('a registered client renders as before, with no published-at host', async () => {
    await renderPage(query(UUID, 'https://app.example.com/cb'));
    expect(screen.getByText('Registered app', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByTestId('client-id-host')).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(state.fetched).toEqual([]);
  });

  it('says to try again when the fetch limit refuses, and does not call the app unknown', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    state.buckets.set(`oauth:cimd:ip:${state.ip}:m:${minute}`, 1000);
    await renderPage(query(CLAUDE, CALLBACK));
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toMatch(/Try again/);
    expect(alert).not.toMatch(/Unknown application/);
    expect(state.fetched).toEqual([]);
  });
});

describe('sign-in with a URL client_id', () => {
  it('issues a code bound to the URL, and the token endpoint exchanges and refreshes it', async () => {
    const res = await authorizePost(
      postForm('https://ainpi.dev/api/oauth/authorize', { ...query(CLAUDE, CALLBACK), action: 'allow', api_key: KEY }),
    );
    expect(res.status).toBe(303);
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe(CALLBACK);
    const code = loc.searchParams.get('code')!;
    expect(code).toBeTruthy();
    expect([...state.codes.values()][0].clientId).toBe(CLAUDE);

    const t = await tokenPost(
      postForm('https://ainpi.dev/api/oauth/token', {
        grant_type: 'authorization_code',
        code,
        client_id: CLAUDE,
        redirect_uri: CALLBACK,
        code_verifier: VERIFIER,
      }),
    );
    expect(t.status).toBe(200);
    const pair = await t.json();
    expect(pair.access_token).toMatch(/^ainpi_at_/);

    const wrong = await tokenPost(
      postForm('https://ainpi.dev/api/oauth/token', { grant_type: 'refresh_token', refresh_token: pair.refresh_token, client_id: CLAUDE + 'x' }),
    );
    expect(wrong.status).toBe(400);

    const r = await tokenPost(
      postForm('https://ainpi.dev/api/oauth/token', { grant_type: 'refresh_token', refresh_token: pair.refresh_token, client_id: CLAUDE }),
    );
    expect(r.status).toBe(200);
    // The token endpoint never fetches the document.
    expect(state.fetched).toEqual([CLAUDE]);
  });

  it('never redirects to the client when its document cannot be used', async () => {
    const res = await authorizePost(
      postForm('https://ainpi.dev/api/oauth/authorize', {
        ...query('https://nowhere.example.com/client.json', 'https://nowhere.example.com/cb'),
        action: 'allow',
        api_key: KEY,
      }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('signs in Claude Code through its loopback document, returning to the port it asked for', async () => {
    const res = await authorizePost(
      postForm('https://ainpi.dev/api/oauth/authorize', {
        ...query(CLAUDE_CODE, 'http://localhost:3118/callback'),
        action: 'allow',
        api_key: KEY,
      }),
    );
    expect(res.status).toBe(303);
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe('http://localhost:3118/callback');
    expect(loc.searchParams.get('code')).toMatch(/^ainpi_ac_/);
  });

  it('answers 429 when the fetch limit refuses, without redirecting', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    state.buckets.set(`oauth:cimd:all:m:${minute}`, 1000);
    const res = await authorizePost(
      postForm('https://ainpi.dev/api/oauth/authorize', { ...query(CLAUDE, CALLBACK), action: 'allow', api_key: KEY }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('location')).toBeNull();
    expect(state.fetched).toEqual([]);
  });

  it('a registered client still signs in exactly as before', async () => {
    const res = await authorizePost(
      postForm('https://ainpi.dev/api/oauth/authorize', { ...query(UUID, 'https://app.example.com/cb'), action: 'allow', api_key: KEY }),
    );
    expect(res.status).toBe(303);
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    const t = await tokenPost(
      postForm('https://ainpi.dev/api/oauth/token', {
        grant_type: 'authorization_code',
        code,
        client_id: UUID,
        redirect_uri: 'https://app.example.com/cb',
        code_verifier: VERIFIER,
      }),
    );
    expect(t.status).toBe(200);
    expect(state.fetched).toEqual([]);
  });
});
