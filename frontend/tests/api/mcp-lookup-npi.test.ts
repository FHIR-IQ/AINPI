// @vitest-environment node
/**
 * lookup_npi through the real /api/mcp route handler. The tool calls
 * /api/npd/search over HTTP; global fetch is stubbed, so nothing here touches
 * a network.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const NPI = '1234567893';
const m = vi.hoisted(() => ({ queryRaw: vi.fn(), findUnique: vi.fn(), suppressed: vi.fn() }));

vi.mock('@/lib/prisma', () => {
  const client = {
    apiKey: { findUnique: m.findUnique, update: vi.fn() },
    usageLedger: { update: vi.fn() },
    $queryRaw: m.queryRaw,
  };
  return { default: client, prisma: client };
});
vi.mock('@/lib/suppression', async (orig) => ({
  ...(await orig<typeof import('@/lib/suppression')>()),
  getSuppressedNpis: m.suppressed,
}));

import { POST } from '@/app/api/mcp/route';

const NOT_FOUND = 'No record of this NPI was found in the sources AINPI checks.';
const rows = [{ fact: 'identity', verdict: 'ok', summary: 's', detail: null, sources: [], fix_at: [] }];
const profile = {
  npi: NPI,
  kind: 'individual',
  record_source: { kind: 'live', fetched_at: '2026-12-15T12:00:00.000Z' },
  cms: { secret_marker: 'full-cms-record' },
  record_check: { kind: 'individual', rows, checked_at: '2026-12-15T12:00:00.000Z' },
  history: {
    releases: ['2026-10-07', '2026-11-03', '2026-12-10'],
    first_seen: '2026-10-07',
    absent_from: ['2026-05-08'],
    entries: [
      { from_release: '2026-10-07', to_release: '2026-11-03', changes: [{ field: 'name' }, { field: 'address' }] },
      { from_release: '2026-11-03', to_release: '2026-12-10', changes: [] },
    ],
  },
  endpoints: [{ url: 'https://a.example/fhir', source: 'ndh', tier: 'deterministic' }],
  direct_addresses: [{ address: 'jane.example@direct.example', organization: 'SHOWN CLINIC', organization_npi: null, active: true }],
};

let fetchMock: ReturnType<typeof vi.fn>;

function stub(res: () => Response | Promise<Response>) {
  fetchMock = vi.fn(async () => res());
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.queryRaw.mockRejectedValue(new Error('no database in unit tests'));
  m.suppressed.mockResolvedValue(new Set<string>());
});

function callTool(npi: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://ainpi.dev/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-forwarded-for': '203.0.113.11',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'lookup_npi', arguments: { npi } },
    }),
  });
}

async function result(res: Response) {
  const body = await res.text();
  const line = body.split('\n').find((l) => l.startsWith('data: '));
  const msg = JSON.parse(line ? line.slice(6) : body);
  return msg.result as { isError?: boolean; content: { text: string }[] };
}

describe('lookup_npi via /api/mcp', () => {
  it('returns record_check, record_source, endpoints, direct_addresses and profile_url, and only those fields', async () => {
    stub(() => Response.json({ type: 'provider_profile', data: profile }));
    const r = await result(await POST(callTool(NPI)));
    expect(r.isError).toBeFalsy();
    const out = JSON.parse(r.content[0].text);
    expect(Object.keys(out).sort()).toEqual(
      ['direct_addresses', 'endpoints', 'history_summary', 'kind', 'npi', 'profile_url', 'record_check', 'record_source'],
    );
    expect(out.record_check.rows).toEqual(rows);
    expect(out.profile_url).toBe(`https://ainpi.dev/provider/${NPI}`);
    expect(out.endpoints).toEqual(profile.endpoints);
    expect(out.direct_addresses).toEqual(profile.direct_addresses);
    expect(out.history_summary).toEqual({
      first_seen: '2026-10-07', releases: 3, absent_from: ['2026-05-08'], changes: 2, last_change: '2026-11-03',
    });
    expect(r.content[0].text).not.toContain('full-cms-record');
    expect(String(fetchMock.mock.calls[0][0])).toBe(`https://ainpi.dev/api/npd/search?npi=${NPI}`);
  });

  it("passes the caller's key on, so the lookup counts against that key and not an address every caller shares", async () => {
    const key = 'ainpi_test_0000000000000000000000000000';
    const hash = createHash('sha256').update(key).digest('hex');
    m.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
      where.keyHash === hash ? { id: 'k1', tier: 'free', active: true, revokedAt: null, dailyUnitCap: null } : null);
    const sent = () => new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers).get('x-api-key');
    for (const headers of [{ 'x-api-key': key }, { authorization: `Bearer ${key}` }] as Record<string, string>[]) {
      stub(() => Response.json({ type: 'provider_profile', data: profile }));
      expect((await result(await POST(callTool(NPI, headers)))).isError).toBeFalsy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sent()).toBe(key);
    }
    stub(() => Response.json({ type: 'provider_profile', data: profile }));
    await result(await POST(callTool(NPI)));
    expect(sent()).toBeNull();
  });

  it('history_summary is null when the profile has no history', async () => {
    stub(() => Response.json({ type: 'provider_profile', data: { ...profile, history: null } }));
    const out = JSON.parse((await result(await POST(callTool(NPI)))).content[0].text);
    expect(out.history_summary).toBeNull();
  });

  it('says not found only when the route answered data null', async () => {
    stub(() => Response.json({ type: 'provider_profile', data: null, status: 'not_found', message: NOT_FOUND }));
    const r = await result(await POST(callTool(NPI)));
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0].text)).toEqual({ npi: NPI, found: false, message: NOT_FOUND });
  });

  it('a suppressed NPI returns the same not-found text without calling the route', async () => {
    m.suppressed.mockResolvedValue(new Set([NPI]));
    stub(() => Response.json({}));
    const r = await result(await POST(callTool(NPI)));
    expect(JSON.parse(r.content[0].text)).toEqual({ npi: NPI, found: false, message: NOT_FOUND });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a 429 from the route is a tool error, not "not found"', async () => {
    stub(() => new Response('{}', { status: 429 }));
    const r = await result(await POST(callTool(NPI)));
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/429/);
    expect(r.content[0].text).not.toMatch(/found/i);
  });

  it('a 5xx is a tool error', async () => {
    stub(() => new Response('{}', { status: 502 }));
    const r = await result(await POST(callTool(NPI)));
    expect(r.isError).toBe(true);
  });

  it('a network failure is a tool error', async () => {
    stub(() => { throw new Error('socket hang up'); });
    const r = await result(await POST(callTool(NPI)));
    expect(r.isError).toBe(true);
  });

  it('a 400 for a bad check digit says the NPI is not valid', async () => {
    stub(() => new Response(JSON.stringify({ error: 'x' }), { status: 400 }));
    const r = await result(await POST(callTool('1234567890')));
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/not a valid NPI/);
    expect(r.content[0].text).not.toMatch(/not found/i);
  });
});
