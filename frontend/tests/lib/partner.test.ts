// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ackEmail, approveApplication, declineApplication, declinedEmail, loadPartnerCounts, movedEmail,
  keptEmail,
  newPartnerKeyEmail, parseApplication, planApproval, type PartnerApplicationRow, type PartnerDb, type PartnerKeyRow,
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

type K = PartnerKeyRow & Record<string, unknown>;
const key = (o: Partial<PartnerKeyRow> = {}): K => ({
  id: 'k1', tier: 'developer', active: true, revokedAt: null, expiresAt: null, keyPrefix: 'ainpi_live_abc', label: 'trial:s1',
  createdAt: new Date(NOW.getTime() - 5 * DAY), lastUsedAt: null, organization: 'Acme', contactEmail: 'pat@acme.org', ...o,
});
const OLD = new Date(NOW.getTime() - 200 * DAY);
const signup = (o = {}) => ({ id: 's1', apiKeyId: 'k1', revokedAt: null, ...o });
const APP: PartnerApplicationRow = {
  id: 'a1', organization: 'Acme Health', contactName: 'Pat Doe', email: 'pat+x@acme.org', emailNorm: 'pat@acme.org',
  status: 'pending', apiKeyId: null,
};

const hold = (keys: K[], s: ReturnType<typeof signup> | null = signup()) => ({ signup: s, keys, recorded: s ? ['k1'] : [] });

describe('planApproval', () => {
  it('moves a live self-serve key, issues one otherwise', () => {
    expect(planApproval(hold([key()]), {}, NOW).kind).toBe('move');
    expect(planApproval(hold([], null), {}, NOW).kind).toBe('issue');
    expect(planApproval(hold([key({ createdAt: OLD })]), {}, NOW).kind).toBe('issue');
    expect(planApproval(hold([key({ tier: 'trial', expiresAt: OLD })]), {}, NOW).kind).toBe('issue');
  });
  it('keeps a partner or enterprise key, and picks the highest key held', () => {
    for (const tier of ['partner', 'enterprise']) {
      expect(planApproval(hold([key(), key({ id: 'k2', tier })]), {}, NOW)).toMatchObject({ kind: 'keep', key: { id: 'k2' } });
    }
  });
  it('refuses when a recorded key was stopped by hand, unless a new one is asked for', () => {
    const dead = key({ revokedAt: NOW, active: false });
    expect(planApproval(hold([dead]), {}, NOW).kind).toBe('refuse');
    expect(planApproval(hold([key()], signup({ revokedAt: NOW })), {}, NOW).kind).toBe('refuse');
    expect(planApproval(hold([dead]), { fresh: true }, NOW)).toEqual({ kind: 'issue', replaces: [] });
    expect(planApproval(hold([dead], null), { keyId: 'k1' }, NOW).kind).toBe('refuse');
  });
  it('is not blocked by a key from an earlier failed delivery', () => {
    expect(planApproval(hold([key({ active: false })], null), {}, NOW).kind).toBe('issue');
  });
  it('--new replaces every working key, but never an enterprise one', () => {
    expect(planApproval(hold([key(), key({ id: 'k2', tier: 'partner' })]), { fresh: true }, NOW)).toMatchObject({
      kind: 'issue', replaces: [{ id: 'k1' }, { id: 'k2' }],
    });
    expect(planApproval(hold([key({ tier: 'enterprise' })]), { fresh: true }, NOW).kind).toBe('refuse');
  });
  it('refuses an override key that does not exist', () => {
    expect(planApproval(hold([], null), { keyId: 'nope' }, NOW).kind).toBe('refuse');
  });
});

type Row = Record<string, unknown>;
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    if (v && typeof v === 'object') {
      const c = v as { in?: unknown[]; not?: unknown; equals?: string };
      if ('in' in c) return c.in!.includes(row[k]);
      if ('not' in c) return row[k] !== c.not;
      if ('equals' in c) {
        // Prisma sends insensitive equals as ILIKE without escaping, so _ and % are wildcards.
        const like = c.equals!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/_/g, '.').replace(/%/g, '.*');
        return new RegExp(`^${like}$`, 'i').test(String(row[k]));
      }
    }
    return row[k] === v;
  });
}
/** An in-memory database whose transactions roll back. `failOn` makes the nth write inside one throw. */
function fakeDb(o: { app?: Partial<PartnerApplicationRow>; apps?: Row[]; signup?: Row; keys?: Row[]; failOn?: number } = {}) {
  const t = {
    apps: [{ ...APP, ...o.app } as Row, ...(o.apps ?? [])],
    signups: o.signup ? [{ ...o.signup } as Row] : [],
    keys: (o.keys ?? []).map((k) => ({ ...k })) as Row[],
  };
  let writes = 0;
  let inTx = false;
  const updateMany = (rows: () => Row[]) => async ({ where, data }: { where: Row; data: Row }) => {
    if (inTx && ++writes === o.failOn) throw new Error('db');
    const hit = rows().filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  };
  const db = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = structuredClone(t);
      inTx = true;
      try { return await fn(db); } catch (e) { Object.assign(t, before); throw e; } finally { inTx = false; }
    },
    partnerApplication: {
      findUnique: async ({ where }: { where: Row }) => structuredClone(t.apps.find((a) => matches(a, where)) ?? null),
      findMany: async ({ where }: { where: Row }) => structuredClone(t.apps.filter((a) => matches(a, where))),
      updateMany: updateMany(() => t.apps),
    },
    trialSignup: { findUnique: async () => structuredClone(t.signups[0] ?? null), updateMany: updateMany(() => t.signups) },
    apiKey: {
      findMany: async ({ where }: { where: Row }) => structuredClone(t.keys.filter((k) => matches(k, where))),
      create: async ({ data }: { data: Row }) => { t.keys.push({ id: 'new', revokedAt: null, ...data }); return { id: 'new' }; },
      updateMany: updateMany(() => t.keys),
    },
  };
  return { db: db as unknown as PartnerDb, t, k: (id: string) => t.keys.find((x) => x.id === id)! };
}

describe('approveApplication', () => {
  const send = vi.fn();
  beforeEach(() => { send.mockReset(); send.mockResolvedValue(true); });
  const run = (f: ReturnType<typeof fakeDb>, o = {}) => approveApplication('a1', o, NOW, f.db, send);

  it('moves a live developer key in place and never emails a key', async () => {
    const f = fakeDb({ signup: signup(), keys: [{ ...key(), dailyUnitCap: 5 }] });
    expect(await run(f)).toMatchObject({ kind: 'moved', emailed: true });
    expect(f.k('k1')).toMatchObject({ tier: 'partner', expiresAt: null, dailyUnitCap: null, active: true });
    expect(f.t.signups[0]).toMatchObject({ convertedAt: NOW, apiKeyId: 'k1' });
    expect(f.t.apps[0]).toMatchObject({ status: 'approved', reviewedAt: NOW, apiKeyId: 'k1' });
    expect(send.mock.calls[0][0].text).not.toContain('ainpi_live_');
    expect(send.mock.calls[0][0].to).toBe('pat+x@acme.org');
  });
  it('leaves a kept key as it is and claims no limits for it', async () => {
    const f = fakeDb({ keys: [{ ...key({ tier: 'enterprise', contactEmail: 'PAT+x@acme.org', label: 'x' }), dailyUnitCap: 5 }] });
    expect(await run(f)).toMatchObject({ kind: 'kept' });
    expect(f.k('k1')).toMatchObject({ tier: 'enterprise', dailyUnitCap: 5 });
    expect(send.mock.calls[0][0].text).not.toMatch(/100,000|no end date/);
  });
  it('issues a partner key that works only once the email is accepted, storing only its hash', async () => {
    const f = fakeDb();
    send.mockImplementation(async () => { expect(f.k('new').active).toBe(false); return true; });
    expect(await run(f)).toMatchObject({ kind: 'issued' });
    expect(f.k('new')).toMatchObject({ tier: 'partner', label: 'partner:a1', active: true });
    const plain = /ainpi_live_[\w-]+/.exec(send.mock.calls[0][0].text)![0];
    expect(JSON.stringify(f.t)).not.toContain(plain);
    expect(f.t.apps[0]).toMatchObject({ status: 'approved', apiKeyId: 'new' });
  });
  it.each([['is refused', () => Promise.resolve(false)], ['throws', () => Promise.reject(new Error('x'))]])(
    'when the email %s: no working key, and the application still waits', async (_n, impl) => {
      send.mockImplementation(impl);
      const f = fakeDb({ signup: signup(), keys: [key()] });
      expect((await run(f, { fresh: true })).kind).toBe('send-failed');
      expect(f.k('new').active).toBe(false);
      expect(f.k('k1')).toMatchObject({ active: true, tier: 'developer' });
      expect(f.t.apps[0]).toMatchObject({ status: 'pending', apiKeyId: null });
      send.mockResolvedValue(true);
      expect((await run(f)).kind).toBe('moved');
    });
  it.each([1, 2, 3, 4, 5])('a database error at write %i of an issue changes nothing', async (failOn) => {
    const f = fakeDb({ signup: signup(), keys: [key({ createdAt: OLD })], failOn });
    expect(await run(f)).toEqual({ kind: 'not-activated', keyId: 'new', certain: true });
    expect(f.k('new').active).toBe(false);
    expect(f.k('k1').active).toBe(true);
    expect(f.t.apps[0].status).toBe('pending');
    expect(f.t.signups[0].apiKeyId).toBe('k1');
  });
  it.each([1, 2, 3])('a database error at write %i of a move changes nothing', async (failOn) => {
    const f = fakeDb({ signup: signup(), keys: [key()], failOn });
    await expect(run(f)).rejects.toThrow();
    expect(f.k('k1').tier).toBe('developer');
    expect(f.t.apps[0].status).toBe('pending');
    expect(send).not.toHaveBeenCalled();
  });
  it('--new stops a lost partner key and points every record at the new one', async () => {
    const f = fakeDb({
      signup: signup({ revokedAt: NOW, apiKeyId: null }), keys: [key({ tier: 'partner', contactEmail: 'other@acme.org' })],
      apps: [{ ...APP, id: 'a0', status: 'approved', apiKeyId: 'k1' }],
    });
    expect((await run(f, { fresh: true })).kind).toBe('issued');
    expect(f.k('k1')).toMatchObject({ active: false, revokedAt: NOW });
    expect(f.t.apps.map((a) => a.apiKeyId)).toEqual(['new', 'new']);
    expect(f.t.signups[0]).toMatchObject({ apiKeyId: 'new', revokedAt: null });
  });
  it('finds a key an earlier approval issued, and refuses if it was revoked by hand', async () => {
    const apps = [{ ...APP, id: 'a0', status: 'approved', apiKeyId: 'k1' }];
    expect((await run(fakeDb({ apps, keys: [key({ tier: 'partner' })] }))).kind).toBe('kept');
    expect((await run(fakeDb({ apps, keys: [key({ tier: 'partner', active: false, revokedAt: NOW })] }))).kind).toBe('refused');
  });
  it.each(['pat_doe@acme.org', '%@acme.org'])('never reaches another address through a wildcard: %s', async (email) => {
    for (const fresh of [false, true]) {
      const f = fakeDb({ app: { email, emailNorm: email }, keys: [key({ contactEmail: 'pat.doe@acme.org' })] });
      expect((await run(f, { fresh })).kind).toBe('issued');
      expect(f.k('k1')).toMatchObject({ tier: 'developer', active: true, revokedAt: null });
    }
  });
  it('refuses --key for a key that has lapsed, so nothing else is replaced unseen', async () => {
    const f = fakeDb({ signup: signup({ apiKeyId: 'k2' }), keys: [key({ createdAt: OLD }), key({ id: 'k2' })] });
    expect((await run(f, { keyId: 'k1' })).kind).toBe('refused');
    expect(f.t.signups[0].apiKeyId).toBe('k2');
    expect(f.t.keys).toHaveLength(2);
  });
  it('reports a key as issued when the commit landed but its reply was lost', async () => {
    const f = fakeDb();
    const tx = f.db.$transaction;
    f.db.$transaction = async (fn) => { await tx(fn); throw new Error('connection lost'); };
    expect(await run(f)).toMatchObject({ kind: 'issued', keyId: 'new' });
  });
  it('says so when it cannot tell whether the key was switched on', async () => {
    const f = fakeDb();
    f.db.$transaction = async () => {
      f.db.partnerApplication.findUnique = async () => { throw new Error('down'); };
      throw new Error('down');
    };
    expect(await run(f)).toEqual({ kind: 'not-activated', keyId: 'new', certain: false });
  });
  it('leaves a working-group key alone', async () => {
    const f = fakeDb({ keys: [key({ tier: 'free', label: 'npd-mcp:p1', contactEmail: 'pat+x@acme.org' })] });
    expect((await run(f, { fresh: true })).kind).toBe('issued');
    expect(f.k('k1')).toMatchObject({ tier: 'free', active: true });
  });
  it('never revives a key revoked between the read and the write', async () => {
    const f = fakeDb({ signup: signup(), keys: [key()] });
    const tx = f.db.$transaction;
    f.db.$transaction = (fn) => { Object.assign(f.k('k1'), { active: false, revokedAt: NOW }); return tx(fn); };
    expect((await run(f)).kind).toBe('refused');
    expect(f.k('k1')).toMatchObject({ active: false, tier: 'developer' });
    expect(f.t.apps[0].status).toBe('pending');
  });
  it('approves once: an application already reviewed changes nothing', async () => {
    for (const status of ['approved', 'declined']) {
      const f = fakeDb({ app: { status } });
      expect((await run(f)).kind).toBe('refused');
      expect(f.t.keys).toHaveLength(0);
    }
    expect(send).not.toHaveBeenCalled();
  });
});

describe('declineApplication', () => {
  it('declines once and emails only when asked', async () => {
    const send = vi.fn().mockResolvedValue(true);
    const f = fakeDb();
    expect(await declineApplication('a1', false, NOW, f.db, send)).toMatchObject({ kind: 'declined', emailed: false });
    expect(send).not.toHaveBeenCalled();
    expect(f.t.apps[0].status).toBe('declined');
    expect((await declineApplication('a1', true, NOW, f.db, send)).kind).toBe('refused');
    const g = fakeDb();
    expect(await declineApplication('a1', true, NOW, g.db, send)).toMatchObject({ emailed: true });
  });
});

describe('emails', () => {
  const all = [ackEmail(APP.email), movedEmail(APP), newPartnerKeyEmail(APP, 'KEY'), declinedEmail(APP), keptEmail(APP)];
  it('state the partner limits the code enforces', () => {
    expect(TIERS.partner).toMatchObject({ perMinute: 3000, perDay: 100_000, survivesBreaker: true });
    expect(BATCH_LIMITS.partner).toBe(200);
    for (const e of [all[1], all[2]]) {
      expect(e.text).toContain('100,000 units a day');
      expect(e.text).toContain('3,000 units a minute');
      expect(e.text).toContain('up to 200 NPIs');
    }
  });
  it('the acknowledgement repeats nothing from the form', () => {
    expect(all[0].text).not.toMatch(/Acme|Pat/);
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
