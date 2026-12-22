// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ackEmail, approveApplication, declineApplication, declinedEmail, loadPartnerCounts, movedEmail,
  newPartnerKeyEmail, parseApplication, planApproval, type PartnerApplicationRow, type PartnerDb,
} from '@/lib/partner';
import { BATCH_LIMITS } from '@/lib/roster';
import { TIERS } from '@/lib/rate-limit';

const NOW = new Date('2026-12-22T12:00:00Z');
const DAY = 86_400_000;
const VALID = {
  organization: 'Acme Health', orgType: 'payer', contactName: 'Pat Doe', email: 'Pat+x@acme.org', role: 'Data lead',
  useCase: 'Check our network', volume: '1k_10k', dataWanted: ['api', 'mcp'], listPublicly: true, acceptTerms: true,
};

describe('parseApplication', () => {
  it('accepts a full application and collapses whitespace in names', () => {
    const r = parseApplication({ ...VALID, organization: ' Acme\n\n Health ' });
    expect(r).toEqual({
      ok: true,
      value: {
        organization: 'Acme Health', orgType: 'payer', contactName: 'Pat Doe', email: 'Pat+x@acme.org', role: 'Data lead',
        useCase: 'Check our network', volume: '1k_10k', dataWanted: ['api', 'mcp'], listPublicly: true,
      },
    });
  });
  it.each([
    ['organization', ''], ['orgType', 'nope'], ['contactName', ' '], ['email', 'nope'], ['useCase', ''], ['volume', 'x'],
    ['dataWanted', []], ['dataWanted', ['nope']], ['dataWanted', 'api'], ['acceptTerms', 'true'],
    ['organization', 'see www.spam.example'], ['contactName', 'https://spam.example'],
  ])('refuses %s = %j', (k, v) => {
    expect(parseApplication({ ...VALID, [k]: v }).ok).toBe(false);
  });
  it('drops unknown and repeated data codes, and lists publicly only on a true', () => {
    const r = parseApplication({ ...VALID, dataWanted: ['api', 'api', 'x', 3], listPublicly: 'yes' });
    expect(r.ok && r.value.dataWanted).toEqual(['api']);
    expect(r.ok && r.value.listPublicly).toBe(false);
  });
  it('refuses a body that is not an object', () => {
    for (const b of [null, [], 'x']) expect(parseApplication(b).ok).toBe(false);
  });
});

const key = (o = {}) => ({
  id: 'k1', tier: 'developer', active: true, revokedAt: null, expiresAt: null, keyPrefix: 'ainpi_live_abc',
  createdAt: new Date(NOW.getTime() - 5 * DAY), lastUsedAt: null, organization: 'Acme', contactEmail: 'pat@acme.org', ...o,
}) as never;
const signup = (o = {}) => ({ id: 's1', apiKeyId: 'k1', revokedAt: null, ...o }) as never;

describe('planApproval', () => {
  it('moves a live self-serve key, issues one otherwise', () => {
    expect(planApproval(signup(), key(), {}, NOW).kind).toBe('move');
    expect(planApproval(null, null, {}, NOW).kind).toBe('issue');
    expect(planApproval(signup(), key({ createdAt: new Date(NOW.getTime() - 200 * DAY) }), {}, NOW).kind).toBe('issue');
    expect(planApproval(signup(), key({ tier: 'trial', expiresAt: new Date(NOW.getTime() - DAY) }), {}, NOW).kind).toBe('issue');
  });
  it('never downgrades a partner or enterprise key', () => {
    expect(planApproval(signup(), key({ tier: 'enterprise' }), {}, NOW).kind).toBe('keep');
    expect(planApproval(signup(), key({ tier: 'partner' }), {}, NOW).kind).toBe('keep');
  });
  it('refuses a key stopped by hand unless a new one is asked for', () => {
    expect(planApproval(signup(), key({ revokedAt: NOW, active: false }), {}, NOW).kind).toBe('refuse');
    expect(planApproval(signup({ revokedAt: NOW }), key(), {}, NOW).kind).toBe('refuse');
    expect(planApproval(signup(), key({ revokedAt: NOW, active: false }), { fresh: true }, NOW).kind).toBe('issue');
  });
  it('refuses an override key that does not exist', () => {
    expect(planApproval(null, null, { keyId: 'nope' }, NOW).kind).toBe('refuse');
  });
});

const APP: PartnerApplicationRow = {
  id: 'a1', organization: 'Acme Health', contactName: 'Pat Doe', email: 'pat+x@acme.org', emailNorm: 'pat@acme.org',
  status: 'pending', apiKeyId: null,
};

function fakeDb(o: { app?: Partial<PartnerApplicationRow>; signup?: unknown; key?: unknown } = {}) {
  const app = { ...APP, ...o.app } as Record<string, unknown>;
  const s = o.signup ? { ...(o.signup as object) } as Record<string, unknown> : null;
  const keys = new Map<string, Record<string, unknown>>();
  if (o.key) keys.set((o.key as { id: string }).id, { ...(o.key as object) });
  const db = {
    partnerApplication: {
      findUnique: async () => ({ ...app }),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
        if (Object.entries(where).some(([k, v]) => app[k] !== v)) return { count: 0 };
        Object.assign(app, data);
        return { count: 1 };
      },
    },
    trialSignup: {
      findUnique: async () => (s ? { ...s } : null),
      update: async ({ data }: { data: object }) => Object.assign(s!, data),
    },
    apiKey: {
      findUnique: async ({ where }: { where: { id: string } }) => keys.get(where.id) ?? null,
      create: async ({ data }: { data: object }) => { keys.set('new', { id: 'new', ...data }); return { id: 'new' }; },
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(keys.get(where.id)!, data),
    },
  };
  return { db: db as unknown as PartnerDb, app, s, keys };
}

describe('approveApplication', () => {
  const send = vi.fn();
  beforeEach(() => { send.mockReset(); send.mockResolvedValue(true); });

  it('moves a live developer key in place and never emails a key', async () => {
    const f = fakeDb({ signup: signup(), key: key({ dailyUnitCap: 5 }) });
    expect(await approveApplication('a1', {}, NOW, f.db, send)).toMatchObject({ kind: 'moved', emailed: true });
    expect(f.keys.get('k1')).toMatchObject({ tier: 'partner', expiresAt: null, dailyUnitCap: null, active: true });
    expect(f.s).toMatchObject({ convertedAt: NOW, apiKeyId: 'k1' });
    expect(f.app).toMatchObject({ status: 'approved', reviewedAt: NOW, apiKeyId: 'k1' });
    expect(send.mock.calls[0][0].text).not.toContain('ainpi_live_');
    expect(send.mock.calls[0][0].to).toBe('pat+x@acme.org');
  });
  it('issues a partner key when there is none, storing only its hash', async () => {
    const f = fakeDb();
    expect(await approveApplication('a1', {}, NOW, f.db, send)).toMatchObject({ kind: 'issued' });
    const k = f.keys.get('new')!;
    expect(k).toMatchObject({ tier: 'partner', label: 'partner:a1' });
    const plain = /ainpi_live_[\w-]+/.exec(send.mock.calls[0][0].text)![0];
    expect(JSON.stringify([...f.keys.values(), f.app])).not.toContain(plain);
    expect(f.app).toMatchObject({ status: 'approved', apiKeyId: 'new' });
  });
  it.each([['returns false', () => Promise.resolve(false)], ['throws', () => Promise.reject(new Error('x'))]])(
    'revokes the new key and reopens the application when the email %s', async (_n, impl) => {
      send.mockImplementation(impl);
      const f = fakeDb();
      expect((await approveApplication('a1', {}, NOW, f.db, send)).kind).toBe('send-failed');
      expect(f.keys.get('new')).toMatchObject({ active: false, revokedAt: NOW });
      expect(f.app).toMatchObject({ status: 'pending', reviewedAt: null, apiKeyId: null });
    });
  it('replaces a lapsed key: the sign-up points at the new one and the old one is stopped', async () => {
    const f = fakeDb({ signup: signup(), key: key({ createdAt: new Date(NOW.getTime() - 200 * DAY) }) });
    expect((await approveApplication('a1', {}, NOW, f.db, send)).kind).toBe('issued');
    expect(f.s).toMatchObject({ apiKeyId: 'new', convertedAt: NOW });
    expect(f.keys.get('k1')).toMatchObject({ active: false });
  });
  it('leaves the old key alone when the replacement email fails', async () => {
    send.mockResolvedValue(false);
    const f = fakeDb({ signup: signup(), key: key() });
    await approveApplication('a1', { fresh: true }, NOW, f.db, send);
    expect(f.keys.get('k1')).toMatchObject({ active: true, tier: 'developer' });
    expect(f.s).toMatchObject({ apiKeyId: 'k1' });
  });
  it('approves once: an application already reviewed changes nothing', async () => {
    for (const status of ['approved', 'declined'] as const) {
      const f = fakeDb({ app: { status } });
      expect((await approveApplication('a1', {}, NOW, f.db, send)).kind).toBe('refused');
      expect(f.keys.size).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
  });
  it('reopens the application when the key cannot be written', async () => {
    const f = fakeDb({ signup: signup(), key: key() });
    f.db.apiKey.update = async () => { throw new Error('db'); };
    await expect(approveApplication('a1', {}, NOW, f.db, send)).rejects.toThrow();
    expect(f.app).toMatchObject({ status: 'pending', reviewedAt: null });
  });
});

describe('declineApplication', () => {
  it('declines once and emails only when asked', async () => {
    const send = vi.fn().mockResolvedValue(true);
    const f = fakeDb();
    expect(await declineApplication('a1', false, NOW, f.db, send)).toMatchObject({ kind: 'declined', emailed: false });
    expect(send).not.toHaveBeenCalled();
    expect(f.app.status).toBe('declined');
    expect((await declineApplication('a1', true, NOW, f.db, send)).kind).toBe('refused');
    const g = fakeDb();
    expect(await declineApplication('a1', true, NOW, g.db, send)).toMatchObject({ emailed: true });
  });
});

describe('emails', () => {
  const all = [ackEmail(APP), movedEmail(APP), newPartnerKeyEmail(APP, 'KEY'), declinedEmail(APP)];
  it('state the partner limits the code enforces', () => {
    expect(TIERS.partner).toMatchObject({ perMinute: 3000, perDay: 100_000, survivesBreaker: true });
    expect(BATCH_LIMITS.partner).toBe(200);
    for (const e of [all[1], all[2]]) {
      expect(e.text).toContain('100,000 units a day');
      expect(e.text).toContain('3,000 a minute');
      expect(e.text).toContain('up to 200 NPIs');
    }
  });
  it('carry no em dash, price, or endorsement', () => {
    for (const e of all) expect(e.text + e.subject).not.toMatch(/\u2014|\$\d|endorsed|certified/i);
  });
});

describe('loadPartnerCounts', () => {
  it('counts received, pending and overdue, and never throws', async () => {
    const count = vi.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    expect(await loadPartnerCounts({ partnerApplication: { count } }, NOW)).toEqual({ status: 'ok', received: 3, pending: 2, overdue: 1 });
    const bad = vi.fn().mockRejectedValue(Object.assign(new Error('pat@acme.org'), { code: 'P2021' }));
    expect(await loadPartnerCounts({ partnerApplication: { count: bad } }, NOW)).toEqual({ status: 'unavailable', reason: 'P2021' });
  });
});
