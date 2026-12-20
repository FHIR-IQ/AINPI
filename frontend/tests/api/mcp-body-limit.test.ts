// @vitest-environment node
/**
 * The MCP endpoints refuse a request body over MCP_MAX_BODY_BYTES (1 MiB).
 *
 * The MCP SDK has a 4 MiB limit of its own, but mcp-handler 2.6 parses the
 * body itself and hands the parsed value on, so that limit never runs. These
 * pin AINPI's own limit in `guarded()`: refused before the rate limiter (no
 * database call) whether the length is declared or the body streams without
 * one, while a body the size of the largest legitimate call still goes through.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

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
import { POST as accountPOST } from '@/app/api/account/mcp/route';
import { MCP_MAX_BODY_BYTES } from '@/lib/mcp-server';

const HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'x-forwarded-for': '203.0.113.31',
};

/** A tools/call whose JSON is padded to about `bytes` long. */
function paddedCall(bytes: number): string {
  const shell = JSON.stringify({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'get_finding', arguments: { slug: '' } },
  });
  const pad = 'x'.repeat(Math.max(0, bytes - shell.length));
  return shell.replace('"slug":""', `"slug":"${pad}"`);
}

/** The same bytes as a stream with no Content-Length, as a chunked upload sends them. */
function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + 64 * 1024));
      at += 64 * 1024;
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.queryRaw.mockRejectedValue(new Error('no database in unit tests'));
  m.findUnique.mockResolvedValue(null);
});

describe('MCP request body limit', () => {
  it('refuses a declared length over the limit before the rate limiter', async () => {
    const body = paddedCall(MCP_MAX_BODY_BYTES + 1024);
    const res = await POST(new NextRequest('https://ainpi.dev/api/mcp', { method: 'POST', headers: HEADERS, body }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe(-32600);
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it('refuses a streamed body with no length once it passes the limit', async () => {
    const req = new NextRequest('https://ainpi.dev/api/mcp', {
      method: 'POST',
      headers: HEADERS,
      body: streamOf(paddedCall(MCP_MAX_BODY_BYTES * 2)),
      duplex: 'half',
    } as ConstructorParameters<typeof NextRequest>[1]);
    expect(req.headers.get('content-length')).toBeNull();
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(m.queryRaw).not.toHaveBeenCalled();
  });

  it('refuses an oversized body on the sign-in endpoint too', async () => {
    const body = paddedCall(MCP_MAX_BODY_BYTES + 1024);
    const res = await accountPOST(
      new NextRequest('https://ainpi.dev/api/account/mcp', {
        method: 'POST',
        headers: { ...HEADERS, authorization: 'Bearer ainpi_test_cccccccccccccccccccccccccccc' },
        body,
      }),
    );
    expect(res.status).toBe(413);
  });

  it('serves a 300 KB call, larger than the largest legitimate report', async () => {
    const body = paddedCall(300 * 1024);
    const res = await POST(new NextRequest('https://ainpi.dev/api/mcp', { method: 'POST', headers: HEADERS, body }));
    expect(res.status).toBe(200);
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const msg = JSON.parse(line ? line.slice(6) : text);
    expect(msg.result.content[0].text).toMatch(/^Unknown slug/);
  });
});
