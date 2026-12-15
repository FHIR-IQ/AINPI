import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// No database: prisma and the OAuth token store are replaced, so the two entry
// points can be compared on the same inputs.
const { findUnique, update, keyIdForAccessToken } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(async () => ({})),
  keyIdForAccessToken: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ default: { apiKey: { findUnique, update } } }));
vi.mock('@/lib/oauth-store', () => ({ keyIdForAccessToken }));

import { clientIp, clientIpFromHeaders, identify, identifyFromHeaders } from '@/lib/rate-limit';

const KEY_ROW = {
  id: 'key-1',
  active: true,
  revokedAt: null,
  expiresAt: null,
  tier: 'free',
  dailyUnitCap: null,
};

function both(path: string, headers: Record<string, string>) {
  const req = new NextRequest(`https://ainpi.dev${path}`, { headers });
  return { req, h: new Headers(headers), path };
}

beforeEach(() => {
  findUnique.mockReset();
  update.mockClear();
  keyIdForAccessToken.mockReset();
});

describe('identifyFromHeaders', () => {
  it('identifyFromHeaders matches identify for the same headers (anonymous)', async () => {
    const { req, h, path } = both('/provider/1234567893', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
    const a = await identify(req);
    const b = await identifyFromHeaders(h, path);
    expect(b).toEqual(a);
    expect(b.subject).toBe('ip:203.0.113.9');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('matches identify for a valid API key sent as a bearer token', async () => {
    findUnique.mockResolvedValue(KEY_ROW);
    const { req, h, path } = both('/provider/1234567893', { authorization: 'Bearer ainpi_testkey' });
    const a = await identify(req);
    const b = await identifyFromHeaders(h, path);
    expect(b).toEqual(a);
    expect(b.subject).toBe('key:key-1');
  });

  it('matches identify for x-api-key, and for an unknown key (never downgraded to anonymous)', async () => {
    findUnique.mockResolvedValue(null);
    const { req, h, path } = both('/provider/1234567893', { 'x-api-key': 'nope' });
    const a = await identify(req);
    const b = await identifyFromHeaders(h, path);
    expect(b).toEqual(a);
    expect(b.subject.startsWith('badkey:')).toBe(true);
    expect(b.dailyUnitCap).toBe(0);
  });

  it('matches identify when the database is unreachable', async () => {
    findUnique.mockRejectedValue(new Error('down'));
    const { req, h, path } = both('/provider/1234567893', { 'x-real-ip': '198.51.100.4', authorization: 'Bearer k' });
    const a = await identify(req);
    const b = await identifyFromHeaders(h, path);
    expect(b).toEqual(a);
    expect(b.subject).toBe('dberror:198.51.100.4');
  });

  it('accepts an OAuth access token only on the token paths, by path alone', async () => {
    findUnique.mockResolvedValue(KEY_ROW);
    keyIdForAccessToken.mockResolvedValue('key-1');
    const token = 'ainpi_at_abc';
    const onMcp = await identifyFromHeaders(new Headers({ authorization: `Bearer ${token}` }), '/api/mcp');
    expect(onMcp.subject).toBe('key:key-1');
    const onPage = await identifyFromHeaders(new Headers({ authorization: `Bearer ${token}` }), '/provider');
    expect(keyIdForAccessToken).toHaveBeenCalledTimes(1);
    expect(onPage.subject.startsWith('badkey:')).toBe(true);
  });
});

describe('clientIpFromHeaders', () => {
  it('agrees with clientIp', () => {
    for (const headers of [{ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, { 'x-real-ip': '9.9.9.9' }, {}]) {
      const { req, h } = both('/x', headers as Record<string, string>);
      expect(clientIpFromHeaders(h)).toBe(clientIp(req));
    }
    expect(clientIpFromHeaders(new Headers())).toBe('unknown');
  });
});
