// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  bump: vi.fn(),
  subscribeWatch: vi.fn(),
  confirmWatch: vi.fn(),
  unsubscribeWatch: vi.fn(),
  runWatchCheck: vi.fn(),
  subscribeDeps: vi.fn(),
  confirmDeps: vi.fn(),
  cleanup: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/rate-limit', () => ({ bump: m.bump, clientIp: () => '203.0.113.7' }));
vi.mock('@/lib/watch-run', () => ({
  subscribeWatch: m.subscribeWatch,
  confirmWatch: m.confirmWatch,
  unsubscribeWatch: m.unsubscribeWatch,
  runWatchCheck: m.runWatchCheck,
}));
vi.mock('@/lib/watch-deps', () => ({
  subscribeDeps: m.subscribeDeps,
  confirmDeps: m.confirmDeps,
  checkDeps: () => ({}),
  currentSources: async () => [],
}));
vi.mock('@/lib/watch-store', () => ({ prismaWatchDb: () => ({ cleanup: m.cleanup }) }));

import { POST as subscribe } from '@/app/api/v1/watch/subscribe/route';
import { GET as confirm, POST as confirmPost } from '@/app/api/v1/watch/confirm/route';
import { GET as unsubscribe, POST as unsubscribePost } from '@/app/api/v1/watch/unsubscribe/route';
import { GET as check } from '@/app/api/v1/admin/watch-check/route';

const A = '1234567893'; // synthetic, check-digit-valid

function post(body: unknown, raw = false, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/v1/watch/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw ? (body as string) : JSON.stringify(body),
  });
}
const get = (path: string, headers: Record<string, string> = {}) => new NextRequest(`http://localhost${path}`, { headers });
const postTo = (path: string) => new NextRequest(`http://localhost${path}`, { method: 'POST' });

const ENV = { ...process.env };
beforeEach(() => {
  vi.resetAllMocks();
  m.bump.mockResolvedValue(1);
  m.subscribeWatch.mockResolvedValue('ok');
  m.subscribeDeps.mockResolvedValue({});
  m.confirmDeps.mockResolvedValue({});
  m.cleanup.mockResolvedValue({ expired: 2, orphans: 0 });
  process.env.CRON_SECRET = 'cron';
  delete process.env.WATCH_SECRET;
  delete process.env.WATCH_ENABLED;
});
afterEach(() => {
  process.env = { ...ENV };
});

describe('disabled (WATCH_ENABLED unset)', () => {
  it('subscribe answers 404 with a sentence and touches nothing', async () => {
    const res = await subscribe(post({ email: 'a@example.org', npis: A }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Watch alerts are not open yet.');
    expect(m.bump).not.toHaveBeenCalled();
    expect(m.subscribeWatch).not.toHaveBeenCalled();
  });
  it('confirm answers 404 with a sentence, GET and POST', async () => {
    const res = await confirm(get('/api/v1/watch/confirm?t=x'));
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('Watch alerts are not open yet.');
    expect((await confirmPost(postTo('/api/v1/watch/confirm?t=x'))).status).toBe(404);
    expect(m.confirmWatch).not.toHaveBeenCalled();
  });
  it('the cron returns {skipped:"not enabled"} after auth', async () => {
    expect((await check(get('/api/v1/admin/watch-check'))).status).toBe(401);
    const res = await check(get('/api/v1/admin/watch-check', { authorization: 'Bearer cron' }));
    // Unconfirmed sign-ups past 7 days are deleted even while watch is off.
    expect(await res.json()).toEqual({ skipped: 'not enabled', expired: 2 });
    expect(m.cleanup).toHaveBeenCalledTimes(1);
    expect(m.runWatchCheck).not.toHaveBeenCalled();
    // Tables never created: nothing to expire, still a quiet answer.
    m.cleanup.mockRejectedValueOnce(new Error('relation does not exist'));
    const none = await check(get('/api/v1/admin/watch-check', { authorization: 'Bearer cron' }));
    expect(await none.json()).toEqual({ skipped: 'not enabled', expired: null });
  });
  it('unsubscribe still works, so anyone who signed up can always leave', async () => {
    m.unsubscribeWatch.mockResolvedValue('done');
    const res = await unsubscribePost(postTo('/api/v1/watch/unsubscribe?t=tok'));
    expect(res.status).toBe(200);
    expect(m.unsubscribeWatch).toHaveBeenCalledWith('tok', expect.anything());
  });
});

describe('enabled', () => {
  beforeEach(() => {
    process.env.WATCH_ENABLED = '1';
  });

  it('a valid post is 200 {ok:true}', async () => {
    const res = await subscribe(post({ email: 'a@example.org', npis: A }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(m.subscribeWatch).toHaveBeenCalledWith({ email: 'a@example.org', npis: [A] }, {});
  });

  it('per-IP limit: 429 past 3 a minute, using the watch: namespace', async () => {
    m.bump.mockResolvedValueOnce(4).mockResolvedValueOnce(4);
    const res = await subscribe(post({ email: 'a@example.org', npis: A }));
    expect(res.status).toBe(429);
    expect(m.bump.mock.calls[0][0]).toMatch(/^watch:ip:203\.0\.113\.7:m:/);
    expect(m.subscribeWatch).not.toHaveBeenCalled();
  });

  it('an address spelling that cannot be sent is a 400 before any lookup, confirmed address or not', async () => {
    for (const email of ['a+x!@example.org', 'a+{x}@example.org', 'a+..@example.org', 'a@example', 'a@exa_mple.org', '"a"@example.org', 'a@-example.org']) {
      const res = await subscribe(post({ email, npis: A }));
      expect(res.status).toBe(400);
    }
    expect(m.subscribeDeps).not.toHaveBeenCalled();
    expect(m.subscribeWatch).not.toHaveBeenCalled();
    expect((await subscribe(post({ email: 'a+tag@example.org', npis: A }))).status).toBe(200);
  });

  it('16 KB cap: 413', async () => {
    const res = await subscribe(post(JSON.stringify({ email: 'a@example.org', npis: 'x'.repeat(17_000) }), true));
    expect(res.status).toBe(413);
  });

  it('honeypot: same 200, nothing done', async () => {
    const res = await subscribe(post({ email: 'a@example.org', npis: A, website: 'spam' }));
    expect(res.status).toBe(200);
    expect(m.subscribeWatch).not.toHaveBeenCalled();
  });

  it('links and bad NPIs are refused with 400', async () => {
    expect((await subscribe(post({ email: 'a@example.org', npis: `${A} http://x.example` }))).status).toBe(400);
    expect((await subscribe(post({ email: 'a@example.org', npis: '1234567890' }))).status).toBe(400);
    expect((await subscribe(post('{', true))).status).toBe(400);
    expect(m.subscribeWatch).not.toHaveBeenCalled();
  });

  it('maps outcomes to plain sentences', async () => {
    m.subscribeWatch.mockResolvedValueOnce('paused');
    expect((await subscribe(post({ email: 'a@example.org', npis: A }))).status).toBe(503);
    m.subscribeWatch.mockResolvedValueOnce('full');
    const full = await subscribe(post({ email: 'a@example.org', npis: A }));
    expect((await full.json()).error).toMatch(/full/);
    m.subscribeWatch.mockRejectedValueOnce(Object.assign(new Error('no table'), { code: 'P2021' }));
    const err = await subscribe(post({ email: 'a@example.org', npis: A }));
    expect(err.status).toBe(503);
  });

  it('a GET on the confirm or stop link changes nothing: it shows one button that POSTs back, with no script', async () => {
    const c = await confirm(get('/api/v1/watch/confirm?t=abc'));
    expect(c.status).toBe(200);
    const ch = await c.text();
    expect(ch).toContain('<form method="post" action="/api/v1/watch/confirm?t=abc">');
    expect(ch).toContain('>Confirm</button>');
    expect(ch).not.toMatch(/<script/i);
    const u = await unsubscribe(get('/api/v1/watch/unsubscribe?t=tok'));
    expect(u.status).toBe(200);
    const uh = await u.text();
    expect(uh).toContain('<form method="post" action="/api/v1/watch/unsubscribe?t=tok">');
    expect(uh).not.toMatch(/<script/i);
    expect(m.confirmWatch).not.toHaveBeenCalled();
    expect(m.confirmDeps).not.toHaveBeenCalled();
    expect(m.unsubscribeWatch).not.toHaveBeenCalled();
  });

  it('confirm POST maps outcomes and never redirects', async () => {
    m.confirmWatch.mockResolvedValueOnce('confirmed');
    const ok = await confirmPost(postTo('/api/v1/watch/confirm?t=abc'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-robots-tag')).toBe('noindex');
    expect(m.confirmWatch).toHaveBeenCalledWith('abc', {});
    m.confirmWatch.mockResolvedValueOnce('expired');
    expect((await confirmPost(postTo('/api/v1/watch/confirm?t=abc'))).status).toBe(410);
  });

  it('503 at subscribe and confirm when the removal list cannot be read', async () => {
    m.subscribeDeps.mockResolvedValueOnce(null);
    expect((await subscribe(post({ email: 'a@example.org', npis: A }))).status).toBe(503);
    m.confirmDeps.mockResolvedValueOnce(null);
    expect((await confirmPost(postTo('/api/v1/watch/confirm?t=abc'))).status).toBe(503);
    expect(m.subscribeWatch).not.toHaveBeenCalled();
    expect(m.confirmWatch).not.toHaveBeenCalled();
  });

  it('unsubscribe accepts the one-click POST (RFC 8058)', async () => {
    m.unsubscribeWatch.mockResolvedValue('invalid');
    const res = await unsubscribePost(postTo('/api/v1/watch/unsubscribe?t=tok'));
    expect(res.status).toBe(404);
    expect(m.unsubscribeWatch).toHaveBeenCalledWith('tok', expect.anything());
  });

  it('the cron runs the check and returns counts', async () => {
    m.runWatchCheck.mockResolvedValue({ checked: 3, sent: 1 });
    const res = await check(get('/api/v1/admin/watch-check', { authorization: 'Bearer cron' }));
    expect(await res.json()).toEqual({ checked: 3, sent: 1 });
  });
});
