// @vitest-environment node
/**
 * get_state_audit accepts a state code in either case, through the real route.
 *
 * allStateCodes() returns lowercase codes and the tool once compared an
 * upper-cased input against them, so every state, "VA" and "va" alike, read
 * as unknown. Global fetch is mocked; the tool must ask for the lowercase file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/prisma', () => {
  const client = {
    apiKey: { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
    usageLedger: { update: vi.fn() },
    $queryRaw: vi.fn().mockRejectedValue(new Error('no database in unit tests')),
  };
  return { default: client, prisma: client };
});

import { POST } from '@/app/api/mcp/route';

const fetched: string[] = [];

async function audit(state: string): Promise<string> {
  const res = await POST(
    new NextRequest('https://ainpi.dev/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': '203.0.113.41',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_state_audit', arguments: { state } },
      }),
    }),
  );
  const body = await res.text();
  const line = body.split('\n').find((l) => l.startsWith('data: '));
  const msg = JSON.parse(line ? line.slice(6) : body);
  return msg.result.content[0].text as string;
}

beforeEach(() => {
  fetched.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response(JSON.stringify({ state: 'synthetic' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('get_state_audit', () => {
  it.each(['VA', 'va', 'Dc'])('reads the state slice for %s', async (state) => {
    const out = await audit(state);
    expect(out).not.toMatch(/Unknown state/);
    expect(JSON.parse(out)).toEqual({ state: 'synthetic' });
    expect(fetched).toEqual([`https://ainpi.dev/api/v1/states/${state.toLowerCase()}.json`]);
  });

  it('refuses a code that is not a state, without a fetch', async () => {
    expect(await audit('ZZ')).toMatch(/^Unknown state "ZZ"/);
    expect(fetched).toEqual([]);
  });
});
