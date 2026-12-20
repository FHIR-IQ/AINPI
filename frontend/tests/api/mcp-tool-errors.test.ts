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

  it('get_finding never turns a failed read of a known slug into an error-free empty answer', async () => {
    const msg = await call('get_finding', { slug: 'endpoint-liveness' });
    // A missing published file is documented as the pre-registration view.
    expect(msg.result.content[0].text).toMatch(/pre-registered/);
  });

  it('lookup_organization reports a failed index read as a tool error', async () => {
    const msg = await call('lookup_organization', { npi: '1234567893' });
    expect(msg.result.isError).toBe(true);
    expect(msg.result.content[0].text).toMatch(/could not load its source files/);
  });
});
