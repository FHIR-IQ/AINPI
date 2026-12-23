// @vitest-environment node
/**
 * A failed read is a tool error, never an empty or "not found" answer.
 *
 * Every AINPI source is found, none found or not checked. When a tool's own
 * read fails, the MCP answer must say so (isError, with the tool's message),
 * not come back as a clean result. Pinned through the real route so a change
 * in how the MCP library reports a thrown handler is caught here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/prisma', () => {
  const client = {
    apiKey: { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
    usageLedger: { update: vi.fn() },
    $queryRaw: vi.fn().mockRejectedValue(new Error('no database in unit tests')),
    npiSuppression: { findMany: vi.fn().mockResolvedValue([]) },
  };
  return { default: client, prisma: client };
});

import { POST } from '@/app/api/mcp/route';

async function call(name: string, args: Record<string, unknown>) {
  const res = await POST(
    new NextRequest('https://ainpi.dev/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': '203.0.113.51',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: args } }),
    }),
  );
  const body = await res.text();
  const line = body.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(line ? line.slice(6) : body);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream down', { status: 500 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MCP tool read failures', () => {
  it('lookup_npi reports a failed profile read as a tool error', async () => {
    const msg = await call('lookup_npi', { npi: '1234567893' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/^NPI lookup failed: .* returned 500/);
  });

  it('get_finding reports a failed read as a tool error, never as pre-registered', async () => {
    const msg = await call('get_finding', { slug: 'endpoint-liveness' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/endpoint-liveness.* returned 500/);
    expect(msg.result.content[0].text).not.toMatch(/pre-registered/);
  });

  it('get_finding reports a network failure as a tool error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const msg = await call('get_finding', { slug: 'endpoint-liveness' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).not.toMatch(/pre-registered/);
  });

  it('get_finding answers with the registration when an unpublished finding has no file', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    const msg = await call('get_finding', { slug: 'cehrt-endpoint-coverage-gap' });
    expect(msg.result.isError).toBeFalsy();
    expect(JSON.parse(msg.result.content[0].text)).toMatchObject({
      slug: 'cehrt-endpoint-coverage-gap',
      status: 'pre-registered',
    });
  });

  it('get_finding treats a missing file for a published finding as a tool error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    const msg = await call('get_finding', { slug: 'endpoint-org-linkage' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).not.toMatch(/pre-registered/);
  });

  it('lookup_organization reports a failed index read as a tool error', async () => {
    const msg = await call('lookup_organization', { npi: '1234567893' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/could not load its source files/);
  });
});
