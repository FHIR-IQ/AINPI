import { describe, expect, it, vi } from 'vitest';

import { TIERS, USD_PER_UNIT } from '@/lib/rate-limit';
import { DEVELOPER_TIER, type KeyRow } from '@/lib/key-liveness';
import {
  lapseAction,
  lapseReminderEmail,
  lapsedEmail,
  normalizeEmail,
  parseTrial,
  requestDeveloperKey,
  type Email,
  type TrialDb,
} from '@/lib/trial';

const INPUT = {
  organization: 'Acme Analytics',
  contactName: 'Pat Example',
  email: 'Pat@Example.com',
  role: 'Data lead',
  useCase: 'Endpoint coverage by state',
  acceptTerms: true,
};
const NOW = new Date('2026-11-22T12:00:00Z');
const DAY = 86_400_000;
const META = { ip: '203.0.113.9', userAgent: 'test' };
const OPEN = { mailOnce: async () => true, reserveNew: async () => true };

type Row = {
  id: string;
  contactName: string;
  apiKeyId: string | null;
  revokedAt: Date | null;
  convertedAt: Date | null;
  expiresAt: Date | null;
  reminderSentAt: Date | null;
  endedSentAt: Date | null;
  lapseReminderSentAt: Date | null;
  lapsedSentAt: Date | null;
};

function fakeDb(
  opts: {
    existing?: boolean;
    row?: Partial<Row>;
    key?: Partial<KeyRow> | null;
    createError?: unknown;
    /** The row moved to another key between the read and the claim. */
    claimLost?: boolean;
  } = {},
) {
  const keys: Record<string, unknown>[] = [];
  const signups: Record<string, unknown>[] = [];
  const keyUpdates: Record<string, unknown>[] = [];
  const rowUpdates: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  const claims: { where: Record<string, unknown>; data: Record<string, unknown> }[] = [];
  const row: Row | null =
    opts.existing || opts.row
      ? {
          id: 's0',
          contactName: 'Earlier Name',
          apiKeyId: 'k0',
          revokedAt: null,
          convertedAt: null,
          expiresAt: null,
          reminderSentAt: null,
          endedSentAt: null,
          lapseReminderSentAt: null,
          lapsedSentAt: null,
          ...opts.row,
        }
      : null;
  const existingKey: KeyRow | null =
    opts.key === null
      ? null
      : {
          id: 'k0',
          tier: 'developer',
          active: true,
          revokedAt: null,
          expiresAt: null,
          createdAt: new Date(NOW.getTime() - 10 * DAY),
          lastUsedAt: new Date(NOW.getTime() - DAY),
          ...opts.key,
        };
  const db: TrialDb = {
    trialSignup: {
      findUnique: async () => row,
      create: async ({ data }) => {
        if (opts.createError) throw opts.createError;
        signups.push(data);
        return data;
      },
      update: async ({ data }) => {
        rowUpdates.push(data);
        return {};
      },
      updateMany: async ({ where, data }) => {
        claims.push({ where, data });
        rowUpdates.push(data);
        return { count: opts.claimLost ? 0 : 1 };
      },
      delete: async ({ where }) => {
        deleted.push(where.id);
        return {};
      },
    },
    apiKey: {
      findUnique: async ({ where }) => (where.id === 'k0' ? existingKey : null),
      create: async ({ data }) => {
        keys.push(data);
        return { id: 'k1' };
      },
      update: async ({ where, data }) => {
        keyUpdates.push({ id: where.id, ...data });
        return {};
      },
    },
  };
  return { db, keys, signups, keyUpdates, rowUpdates, deleted, claims };
}

function parsed() {
  const r = parseTrial(INPUT);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe('parseTrial', () => {
  it('accepts a complete form and trims', () => {
    const r = parseTrial({ ...INPUT, organization: '  Acme  ' });
    expect(r.ok && r.value.organization).toBe('Acme');
  });
  it('requires the terms box, an organization, a name and a valid email', () => {
    expect(parseTrial({ ...INPUT, acceptTerms: false }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, acceptTerms: 'true' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, organization: ' ' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, contactName: '' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, email: 'not-an-email' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, email: `${'a'.repeat(250)}@x.io` }).ok).toBe(false);
    expect(parseTrial(null).ok).toBe(false);
  });
  it('treats role and use case as optional', () => {
    const r = parseTrial({ ...INPUT, role: '', useCase: undefined });
    expect(r.ok && r.value.role).toBeNull();
    expect(r.ok && r.value.useCase).toBeNull();
  });
});

describe('normalizeEmail', () => {
  it('lowercases and trims, so case cannot buy a second trial', () => {
    expect(normalizeEmail('  Pat@Example.COM ')).toBe('pat@example.com');
  });
  it('drops +tags everywhere and Gmail dots, so aliases cannot buy more trials', () => {
    expect(normalizeEmail('pat+t1@example.com')).toBe('pat@example.com');
    expect(normalizeEmail('P.a.t+x@googlemail.com')).toBe('pat@gmail.com');
    expect(normalizeEmail('p.at@example.com')).toBe('p.at@example.com');
  });
});

describe('requestDeveloperKey', () => {
  it('issues a developer key with no end date and emails it, never returning it', async () => {
    const f = fakeDb();
    const sent: Email[] = [];
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
    expect(out.kind).toBe('issued');
    expect(JSON.stringify(out)).not.toContain('ainpi_live_');
    const key = f.keys[0];
    expect(key.tier).toBe(DEVELOPER_TIER);
    expect(String(key.label)).toMatch(/^trial:/);
    expect(key.expiresAt ?? null).toBeNull();
    expect(key).not.toHaveProperty('plaintext');
    expect(String(key.keyHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(f.signups[0].emailNorm).toBe('pat@example.com');
    expect(f.signups[0].apiKeyId).toBe('k1');
    expect(f.signups[0].expiresAt ?? null).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('Pat@Example.com');
    expect(sent[0].text).toMatch(/ainpi_live_[A-Za-z0-9_-]{43}/);
  });

  it('says in the key email how long the key lasts and where Claude connects', async () => {
    const f = fakeDb();
    const sent: Email[] = [];
    await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
    expect(sent[0].text).toContain('90 days');
    expect(sent[0].text).toContain('https://ainpi.dev/api/account/mcp');
    expect(sent[0].subject + sent[0].text).not.toMatch(/trial/i);
    expect(sent[0].text).not.toContain('\u2014');
  });

  it('converts a live trial key to a lasting developer key in place, sending no key', async () => {
    const f = fakeDb({ existing: true, key: { tier: 'trial', expiresAt: new Date(NOW.getTime() + 5 * DAY) } });
    const sent: Email[] = [];
    const reserveNew = vi.fn(async () => true);
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), {
      mailOnce: async () => true,
      reserveNew,
    });
    expect(out.kind).toBe('converted');
    expect(f.keys).toHaveLength(0);
    expect(reserveNew).not.toHaveBeenCalled();
    expect(f.keyUpdates[0]).toMatchObject({ id: 'k0', tier: DEVELOPER_TIER, expiresAt: null, lastUsedAt: NOW });
    expect(f.rowUpdates[0]).toMatchObject({ expiresAt: null });
    expect(sent[0].text).not.toContain('ainpi_live_');
    expect(sent[0].text).toContain('90 days');
  });

  it('for an address whose developer key still works: no new key, an "already" email', async () => {
    const f = fakeDb({ existing: true });
    const sent: Email[] = [];
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
    expect(out.kind).toBe('existing');
    expect(f.keys).toHaveLength(0);
    expect(f.keyUpdates).toHaveLength(0);
    expect(sent[0].text).not.toContain('ainpi_live_');
    expect(sent[0].text).toContain('A key was issued to this address before');
  });

  it('never re-issues for an address whose key was revoked by hand', async () => {
    const f = fakeDb({ row: { revokedAt: new Date(NOW.getTime() - DAY) }, key: { active: false, revokedAt: new Date(NOW.getTime() - DAY) } });
    const sent: Email[] = [];
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
    expect(out.kind).toBe('existing');
    expect(f.keys).toHaveLength(0);
    expect(sent[0].text).not.toContain('ainpi_live_');
  });

  it('never re-issues when only the key was revoked, or when the address became a customer', async () => {
    for (const opts of [
      { existing: true, key: { tier: 'trial', expiresAt: new Date(NOW.getTime() - DAY), active: false, revokedAt: new Date(NOW.getTime() - DAY) } },
      { existing: true, key: { tier: 'developer', active: false } },
      { row: { convertedAt: new Date(NOW.getTime() - 30 * DAY) }, key: { tier: 'partner', active: false, revokedAt: new Date(NOW.getTime() - DAY) } },
    ]) {
      const f = fakeDb(opts);
      const sent: Email[] = [];
      const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
      expect(out.kind).toBe('existing');
      expect(f.keys).toHaveLength(0);
      expect(f.rowUpdates).toHaveLength(0);
      expect(sent.every((e) => !e.text.includes('ainpi_live_'))).toBe(true);
    }
  });

  it('claims the row only if it still points at the old key, and retires the new key when another request won', async () => {
    const f = fakeDb({ existing: true, claimLost: true, key: { tier: 'trial', expiresAt: new Date(NOW.getTime() - DAY) } });
    const send = vi.fn(async () => true);
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, send, OPEN);
    expect(out.kind).toBe('existing');
    expect(f.claims[0].where).toMatchObject({ id: 's0', apiKeyId: 'k0' });
    expect(f.keyUpdates).toContainEqual(expect.objectContaining({ id: 'k1', active: false }));
    expect(send).not.toHaveBeenCalled();
  });

  it('on a failed re-issue send, restores every notice field, and only while the row still holds the new key', async () => {
    const lapsedSentAt = new Date(NOW.getTime() - 5 * DAY);
    const expiresAt = new Date(NOW.getTime() - 3 * DAY);
    const reminderSentAt = new Date(NOW.getTime() - 6 * DAY);
    const f = fakeDb({
      row: { expiresAt, reminderSentAt, lapsedSentAt },
      key: { tier: 'trial', expiresAt },
    });
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async () => false, OPEN);
    expect(out.kind).toBe('send-failed');
    const rollback = f.claims.at(-1)!;
    expect(rollback.where).toMatchObject({ id: 's0', apiKeyId: 'k1' });
    expect(rollback.data).toMatchObject({ apiKeyId: 'k0', expiresAt, reminderSentAt, endedSentAt: null, lapseReminderSentAt: null, lapsedSentAt });
  });

  it('issues a new key when the old one expired or lapsed, and points the row at it', async () => {
    for (const key of [
      { tier: 'trial', expiresAt: new Date(NOW.getTime() - DAY) },
      { tier: 'developer', createdAt: new Date(NOW.getTime() - 200 * DAY), lastUsedAt: new Date(NOW.getTime() - 100 * DAY) },
    ]) {
      const f = fakeDb({ existing: true, key });
      const sent: Email[] = [];
      const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async (e) => (sent.push(e), true), OPEN);
      expect(out.kind).toBe('issued');
      expect(f.keys[0].tier).toBe(DEVELOPER_TIER);
      expect(f.signups).toHaveLength(0);
      expect(f.rowUpdates[0]).toMatchObject({
        apiKeyId: 'k1',
        expiresAt: null,
        reminderSentAt: null,
        endedSentAt: null,
        lapseReminderSentAt: null,
        lapsedSentAt: null,
      });
      expect(sent[0].text).toMatch(/ainpi_live_/);
    }
  });

  it('on a failed send for a re-issue, revokes the new key and restores the old one on the row', async () => {
    const f = fakeDb({ existing: true, key: { tier: 'trial', expiresAt: new Date(NOW.getTime() - DAY) } });
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async () => false, OPEN);
    expect(out.kind).toBe('send-failed');
    expect(f.keyUpdates).toContainEqual(expect.objectContaining({ id: 'k1', active: false }));
    expect(f.rowUpdates.at(-1)).toMatchObject({ apiKeyId: 'k0' });
    expect(f.deleted).toHaveLength(0);
  });

  it('revokes the key when a concurrent sign-up for the same address wins', async () => {
    const f = fakeDb({ createError: Object.assign(new Error('dup'), { code: 'P2002' }) });
    const send = vi.fn(async () => true);
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, send, OPEN);
    expect(out.kind).toBe('existing');
    expect(f.keyUpdates[0]).toMatchObject({ active: false });
    expect(send).not.toHaveBeenCalled();
  });

  it('rolls back key and row when the email cannot be sent, so nobody-held keys never exist', async () => {
    const f = fakeDb();
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async () => false, OPEN);
    expect(out.kind).toBe('send-failed');
    expect(f.keyUpdates[0]).toMatchObject({ active: false });
    expect(f.deleted).toHaveLength(1);
  });

  it('also rolls back when the send throws', async () => {
    const f = fakeDb();
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async () => {
      throw new Error('network');
    }, OPEN);
    expect(out.kind).toBe('send-failed');
    expect(f.deleted).toHaveLength(1);
  });

  it('propagates other database errors after revoking the key', async () => {
    const f = fakeDb({ createError: Object.assign(new Error('no table'), { code: 'P2021' }) });
    await expect(requestDeveloperKey(parsed(), META, NOW, f.db, async () => true, OPEN)).rejects.toThrow();
    expect(f.keyUpdates[0]).toMatchObject({ active: false });
  });
});

describe('trial tier economics', () => {
  it('is bounded by the global breaker and costs at most ~$2 a key a day', () => {
    expect(TIERS.trial.survivesBreaker).toBe(false);
    expect(TIERS.trial.perDay * USD_PER_UNIT).toBeLessThanOrEqual(2);
  });
  it('bounds a developer key like a trial key: under the breaker, at most ~$2 a day', () => {
    expect(TIERS.developer.survivesBreaker).toBe(false);
    expect(TIERS.developer.perDay * USD_PER_UNIT).toBeLessThanOrEqual(2);
  });
  it('is never worse than a free key, so the trial is worth starting', () => {
    expect(TIERS.trial.perDay).toBeGreaterThanOrEqual(TIERS.free.perDay);
    expect(TIERS.trial.perMinute).toBeGreaterThanOrEqual(TIERS.free.perMinute);
  });
});

describe('review fixes', () => {
  it('refuses link-like names and organizations, so the key email cannot carry a phishing link', () => {
    expect(parseTrial({ ...INPUT, organization: 'Click https://evil.example' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, contactName: 'see www.evil.example' }).ok).toBe(false);
    expect(parseTrial({ ...INPUT, organization: 'Acme.com' }).ok).toBe(true);
  });
  it('does not charge the new-trial ceiling for an existing address, and mails it at most once a day', async () => {
    const f = fakeDb({ existing: true });
    const reserveNew = vi.fn(async () => true);
    const send = vi.fn(async () => true);
    await requestDeveloperKey(parsed(), META, NOW, f.db, send, { mailOnce: async () => false, reserveNew });
    expect(reserveNew).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('issues nothing when the daily ceiling is reached', async () => {
    const f = fakeDb();
    const out = await requestDeveloperKey(parsed(), META, NOW, f.db, async () => true, {
      mailOnce: async () => true,
      reserveNew: async () => false,
    });
    expect(out.kind).toBe('paused');
    expect(f.keys).toHaveLength(0);
  });
});

describe('lapse notices for developer keys', () => {
  const live = (lastUsedDaysAgo: number): KeyRow => ({
    id: 'k0',
    tier: DEVELOPER_TIER,
    active: true,
    revokedAt: null,
    expiresAt: null,
    createdAt: new Date(NOW.getTime() - 300 * DAY),
    lastUsedAt: new Date(NOW.getTime() - lastUsedDaysAgo * DAY),
  });
  const fresh = { lapseReminderSentAt: null, lapsedSentAt: null };

  it('reminds once within 10 days of the lapse, and not before', () => {
    expect(lapseAction(live(81), fresh, NOW)).toBe('remind');
    expect(lapseAction(live(79), fresh, NOW)).toBeNull();
    expect(lapseAction(live(85), { lapseReminderSentAt: NOW, lapsedSentAt: null }, NOW)).toBeNull();
  });

  it('sends the lapsed notice once, after the lapse', () => {
    expect(lapseAction(live(90), fresh, NOW)).toBe('lapsed');
    expect(lapseAction(live(120), { lapseReminderSentAt: NOW, lapsedSentAt: NOW }, NOW)).toBeNull();
  });

  it('re-arms the reminder when the key was used again after it', () => {
    expect(lapseAction(live(2), { lapseReminderSentAt: new Date(NOW.getTime() - 30 * DAY), lapsedSentAt: null }, NOW)).toBe('rearm');
  });

  it('ignores keys that are not live developer keys', () => {
    expect(lapseAction({ ...live(120), tier: 'partner' }, fresh, NOW)).toBeNull();
    expect(lapseAction({ ...live(120), revokedAt: NOW }, fresh, NOW)).toBeNull();
    expect(lapseAction({ ...live(120), active: false }, fresh, NOW)).toBeNull();
    expect(lapseAction(null, fresh, NOW)).toBeNull();
  });

  it('dates the reminder and names the restore path, with no trial wording', () => {
    const r = lapseReminderEmail('Pat Example', 'Acme Analytics', 'pat@example.com', new Date('2027-01-05T09:00:00Z'));
    expect(r.subject).toContain('2027-01-05');
    expect(r.text).toContain('Acme Analytics');
    expect(r.subject + r.text).not.toMatch(/trial/i);
    expect(r.text).not.toContain('\u2014');
    const l = lapsedEmail('Pat Example', 'Acme Analytics', 'pat@example.com');
    expect(l.text).toContain('https://ainpi.dev/access');
    expect(l.text).toContain('401');
    expect(l.subject + l.text).not.toMatch(/trial/i);
    expect(l.text).not.toContain('\u2014');
  });
});

describe('trial pool', () => {
  it('keeps every trial key together well under the global breaker', async () => {
    const { TRIAL_POOL_UNITS, DAILY_BREAKER_UNITS } = await import('@/lib/rate-limit');
    expect(TRIAL_POOL_UNITS).toBeLessThanOrEqual(DAILY_BREAKER_UNITS / 4);
  });
});
