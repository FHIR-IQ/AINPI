// @vitest-environment node
/**
 * A tool call runs as the caller who sent it, through the real /api/mcp route.
 *
 * `guarded()` puts the caller in an AsyncLocalStorage; tools that wrap
 * /api/npd/search read it to forward the caller's key, so that route charges
 * the caller's quota and not the anonymous bucket every keyless MCP user
 * shares. report_interaction reads the same store to name the reporter. If a
 * transport ever runs a tool outside the request's async context (the reason
 * mcp-handler 1.x had `disableSse: true`), a tool would act as nobody, or as
 * another caller. These pin that it does not, with two callers at once.
 *
 * Prisma and global fetch are mocked; the limiter, the route wrapper and
 * mcp-handler run for real.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const KEY_A = 'ainpi_test_aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const KEY_B = 'ainpi_test_bbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const m = vi.hoisted(() => ({ findUnique: vi.fn(), queryRaw: vi.fn() }));

vi.mock('@/lib/prisma', () => {
  const client = {
    apiKey: { findUnique: m.findUnique, update: vi.fn().mockResolvedValue({}) },
    usageLedger: { update: vi.fn().mockResolvedValue({}) },
    $queryRaw: m.queryRaw,
  };
  return { default: client, prisma: client };
});

import { POST } from '@/app/api/mcp/route';

/** Search URL -> the x-api-key header it was fetched with ('' for none). */
const seen = new Map<string, string>();

/**
 * A tools/call for search_organizations. `modern` sends it the way a client
 * on the 2026-07-28 protocol does (version headers and a per-request _meta
 * envelope, shape captured from @modelcontextprotocol/client 2.6.0), which
 * mcp-handler 2 serves on a different path from 2025-era requests.
 */
function callSearch(name: string, key?: string, modern = false): Promise<Response> {
  const params: Record<string, unknown> = { name: 'search_organizations', arguments: { name } };
  if (modern) {
    params._meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'vitest', version: '0' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
  }
  return POST(
    new NextRequest('https://ainpi.dev/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': '203.0.113.21',
        ...(modern
          ? { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'search_organizations' }
          : {}),
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params }),
    }),
  );
}

async function resultText(res: Response, modern = false): Promise<string> {
  const body = await res.text();
  const line = body.split('\n').find((l) => l.startsWith('data: '));
  const msg = JSON.parse(line ? line.slice(6) : body);
  expect(msg.error, JSON.stringify(msg.error)).toBeUndefined();
  // Only the 2026-07-28 path answers with the server named in _meta.
  const served = msg.result._meta?.['io.modelcontextprotocol/serverInfo'];
  if (modern) expect(served).toEqual({ name: 'ainpi', version: '1.0.0' });
  else expect(served).toBeUndefined();
  return msg.result.content[0].text as string;
}

beforeEach(() => {
  seen.clear();
  m.queryRaw.mockRejectedValue(new Error('no database in unit tests'));
  m.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) => {
    if (where.keyHash === sha(KEY_A)) return { id: 'ka', tier: 'free', active: true, revokedAt: null, dailyUnitCap: null };
    if (where.keyHash === sha(KEY_B)) return { id: 'kb', tier: 'free', active: true, revokedAt: null, dailyUnitCap: null };
    return null;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      const org = new URL(url).searchParams.get('org') ?? '';
      seen.set(org, init?.headers?.['x-api-key'] ?? '');
      // Interleave the two calls: the first caller's fetch finishes last.
      await new Promise((r) => setTimeout(r, org === 'first caller org' ? 40 : 5));
      return new Response(JSON.stringify({ org }), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MCP tool calls keep their caller', () => {
  it('forwards each caller\'s own key when two callers overlap', async () => {
    const [a, b] = await Promise.all([callSearch('first caller org', KEY_A), callSearch('second caller org', KEY_B)]);
    expect(await resultText(a)).toContain('first caller org');
    expect(await resultText(b)).toContain('second caller org');
    expect(seen.get('first caller org')).toBe(KEY_A);
    expect(seen.get('second caller org')).toBe(KEY_B);
  });

  it('keeps each caller on the 2026-07-28 protocol path too', async () => {
    const [a, b] = await Promise.all([
      callSearch('first caller org', KEY_A, true),
      callSearch('second caller org', KEY_B, true),
    ]);
    expect(await resultText(a, true)).toContain('first caller org');
    expect(await resultText(b, true)).toContain('second caller org');
    expect(seen.get('first caller org')).toBe(KEY_A);
    expect(seen.get('second caller org')).toBe(KEY_B);
  });

  it('forwards no key for an anonymous caller beside a keyed one', async () => {
    await Promise.all([callSearch('first caller org'), callSearch('second caller org', KEY_B)]);
    expect(seen.get('first caller org')).toBe('');
    expect(seen.get('second caller org')).toBe(KEY_B);
  });
});
