// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({ create: vi.fn(), alert: vi.fn(), mail: vi.fn(), bump: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { partnerApplication: { create: m.create } } }));
vi.mock('@/lib/admin-email', () => ({ sendPartnerApplicationAlert: m.alert, sendTrialEmail: m.mail }));
vi.mock('@/lib/rate-limit', () => ({ bump: m.bump, clientIp: () => '203.0.113.7' }));

import { POST } from '@/app/api/v1/partners/apply/route';

const VALID = {
  organization: 'Acme Health', orgType: 'payer', contactName: 'Pat', email: 'Pat+x@acme.org', useCase: 'Network checks',
  volume: '1k_10k', dataWanted: ['api'], listPublicly: false, acceptTerms: true,
};
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/v1/partners/apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'vitest', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

beforeEach(() => {
  vi.resetAllMocks();
  m.bump.mockResolvedValue(1);
  m.create.mockResolvedValue({ id: 'a1' });
  m.alert.mockResolvedValue(undefined);
  m.mail.mockResolvedValue(true);
});

describe('POST /api/v1/partners/apply', () => {
  it('stores one row, alerts the admin and acknowledges the applicant', async () => {
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.create.mock.calls[0][0].data).toMatchObject({
      organization: 'Acme Health', email: 'Pat+x@acme.org', emailNorm: 'pat@acme.org', volume: '1k_10k', dataWanted: ['api'],
      ipAddress: '203.0.113.7', userAgent: 'vitest',
    });
    expect(m.create.mock.calls[0][0].data).not.toHaveProperty('status');
    expect(m.alert.mock.calls[0][0]).toMatchObject({ id: 'a1', organization: 'Acme Health' });
    expect(m.mail.mock.calls[0][0].to).toBe('Pat+x@acme.org');
  });
  it('keeps the address out of every counter id', async () => {
    await POST(req(VALID));
    const ids = m.bump.mock.calls.map((c) => String(c[0]));
    expect(ids.every((i) => i.startsWith('partner:'))).toBe(true);
    expect(ids.join()).not.toMatch(/acme|pat@/i);
  });
  it('stores a repeat but acknowledges once a day per address', async () => {
    m.bump.mockImplementation(async (id: string) => (id.startsWith('partner:mailto:') ? 2 : 1));
    expect((await POST(req(VALID))).status).toBe(200);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.alert).toHaveBeenCalledTimes(1);
    expect(m.mail).not.toHaveBeenCalled();
  });
  it('stops acknowledging past the daily ceiling', async () => {
    m.bump.mockImplementation(async (id: string) => (id.startsWith('partner:ack:') ? 51 : 1));
    expect((await POST(req(VALID))).status).toBe(200);
    expect(m.mail).not.toHaveBeenCalled();
  });
  it('with the counter down: accepts the application, sends no acknowledgement', async () => {
    m.bump.mockResolvedValue(null);
    expect((await POST(req(VALID))).status).toBe(200);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.mail).not.toHaveBeenCalled();
  });
  it.each([[6, 1], [1, 21]])('limits per IP (%i a minute, %i a day)', async (min, d) => {
    m.bump.mockResolvedValueOnce(min).mockResolvedValueOnce(d);
    expect((await POST(req(VALID))).status).toBe(429);
    expect(m.create).not.toHaveBeenCalled();
  });
  it('refuses an oversized, unreadable or invalid body', async () => {
    expect((await POST(req(VALID, { 'content-length': '16385' }))).status).toBe(413);
    expect((await POST(req('{nope'))).status).toBe(400);
    expect((await POST(req({ ...VALID, volume: 'x' }))).status).toBe(400);
    expect(m.create).not.toHaveBeenCalled();
  });
  it('answers a filled honeypot like a success and stores nothing', async () => {
    const res = await POST(req({ website: 'x' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.create).not.toHaveBeenCalled();
  });
  it('503 with a contact address on a database error, logging no details', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.create.mockRejectedValue(Object.assign(new Error('pat@acme.org'), { code: 'P2021' }));
    const res = await POST(req(VALID));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain('@fhiriq.com');
    expect(spy.mock.calls.flat().join(' ')).not.toContain('acme');
    expect(m.mail).not.toHaveBeenCalled();
    spy.mockRestore();
  });
  it('a failed email does not fail a stored application', async () => {
    m.alert.mockRejectedValue(new Error('x'));
    m.mail.mockRejectedValue(new Error('x'));
    expect((await POST(req(VALID))).status).toBe(200);
  });
});
