// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { hashToken, normalizeEmail, unsubscribeToken, type Email, type WatchSnapshot } from '@/lib/watch';
import {
  confirmWatch,
  runWatchCheck,
  subscribeWatch,
  unsubscribeWatch,
  type CheckDeps,
  type DeliverableRow,
  type QueueRow,
  type ReadCounts,
  type SubscriptionRow,
  type WatchDb,
} from '@/lib/watch-run';
import type { ExclusionLookup } from '@/lib/exclusions-index';
import type { NppesResult } from '@/lib/roster';

// Synthetic, check-digit-valid NPIs only.
const A = '1234567893';
const B = '1234567802';
const C = '1234567810';
const SECRET = 'test-secret';

interface Sub extends SubscriptionRow { confirmTokenHash: string | null; lastSentAt: Date | null; sendClaimedAt: Date | null }
interface Watch { id: string; subscriptionId: string; npi: string; addedAt: Date }
interface Pending { id: string; watchId: string; npi: string; lines: string[]; detectedAt: Date }

/** In-memory WatchDb with the same conditional-write rules as watch-store.ts. */
class FakeDb implements WatchDb {
  subs = new Map<string, Sub>();
  watches: Watch[] = [];
  snaps = new Map<string, { snapshot: WatchSnapshot; checkedAt: Date }>();
  pending: Pending[] = [];

  async findByEmailNorm(n: string) { return [...this.subs.values()].find((s) => s.emailNorm === n) ?? null; }
  async findByConfirmHash(h: string) { return [...this.subs.values()].find((s) => s.confirmTokenHash === h) ?? null; }
  async findById(id: string) { return this.subs.get(id) ?? null; }
  async createSubscription(r: Parameters<WatchDb['createSubscription']>[0]) {
    if (await this.findByEmailNorm(r.emailNorm)) throw Object.assign(new Error('dup'), { code: 'P2002' });
    this.subs.set(r.id, { ...r, confirmedAt: null, lastSentAt: null, sendClaimedAt: null });
  }
  async replacePending(id: string, d: Parameters<WatchDb['replacePending']>[1]) {
    const s = this.subs.get(id);
    if (!s || s.confirmedAt) return false;
    Object.assign(s, d);
    return true;
  }
  async deleteSubscription(id: string) { this.subs.delete(id); }
  async activate(id: string, hash: string, npis: string[], at: Date) {
    const s = this.subs.get(id);
    if (!s || s.confirmedAt || s.confirmTokenHash !== hash) return false;
    s.confirmedAt = at; s.pendingNpis = [];
    for (const npi of npis) {
      if (!this.watches.some((w) => w.subscriptionId === id && w.npi === npi)) {
        this.watches.push({ id: randomUUID(), subscriptionId: id, npi, addedAt: at });
      }
    }
    return true;
  }
  async counts() {
    return { addresses: [...this.subs.values()].filter((s) => s.confirmedAt).length, npis: new Set(this.watches.map((w) => w.npi)).size };
  }
  async watchedAmong(npis: string[]) { return new Set(this.watches.filter((w) => npis.includes(w.npi)).map((w) => w.npi)).size; }
  private orphans() {
    let n = 0;
    for (const npi of [...this.snaps.keys()]) if (!this.watches.some((w) => w.npi === npi)) { this.snaps.delete(npi); n++; }
    return n;
  }
  private cascade() {
    this.watches = this.watches.filter((w) => this.subs.has(w.subscriptionId));
    this.pending = this.pending.filter((p) => this.watches.some((w) => w.id === p.watchId));
  }
  /** Confirmed subscriptions left with no watch are deleted (watch-store's deleteEmptySubscriptions). */
  private empties() {
    for (const s of [...this.subs.values()]) {
      if (s.confirmedAt && !this.watches.some((w) => w.subscriptionId === s.id)) this.subs.delete(s.id);
    }
  }
  async unsubscribe(id: string) { this.subs.delete(id); this.cascade(); this.orphans(); }
  async cleanup(before: Date) {
    let expired = 0;
    for (const s of [...this.subs.values()]) {
      if (!s.confirmedAt && s.confirmSentAt && s.confirmSentAt < before) { this.subs.delete(s.id); expired++; }
    }
    this.cascade();
    this.empties();
    return { expired, orphans: this.orphans() };
  }
  async watchedNpis() { return [...new Set(this.watches.map((w) => w.npi))]; }
  async dropNpis(npis: string[]) {
    const before = this.watches.length;
    this.watches = this.watches.filter((w) => !npis.includes(w.npi));
    this.cascade();
    this.empties();
    for (const n of npis) this.snaps.delete(n);
    return before - this.watches.length;
  }
  async npisToCheck(limit: number, exclude: string[]) {
    return (await this.watchedNpis())
      .filter((npi) => !exclude.includes(npi))
      .map((npi) => ({ npi, snapshot: this.snaps.get(npi)?.snapshot ?? null, checkedAt: this.snaps.get(npi)?.checkedAt ?? null }))
      .sort((a, b) => (a.checkedAt?.getTime() ?? -1) - (b.checkedAt?.getTime() ?? -1))
      .slice(0, limit);
  }
  /** Set to make the next queue write fail inside saveCheck's transaction. */
  failQueue = false;
  async saveCheck(npi: string, snapshot: WatchSnapshot, prev: Date | null, at: Date, queue: QueueRow[]) {
    const cur = this.snaps.get(npi);
    if (prev === null ? cur !== undefined : cur?.checkedAt.getTime() !== prev.getTime()) return false;
    // One transaction: a failed queue write leaves the snapshot as it was.
    if (queue.length && this.failQueue) throw new Error('queue write failed');
    this.snaps.set(npi, { snapshot, checkedAt: at });
    for (const r of queue) this.pending.push({ id: randomUUID(), ...r });
    return true;
  }
  async watchesOf(npi: string) { return this.watches.filter((w) => w.npi === npi); }
  runs: { at: Date; checked: number; read: ReadCounts }[] = [];
  async recordRun(at: Date, checked: number, read: ReadCounts) { this.runs.push({ at, checked, read }); }
  async lastRun() { return this.runs.at(-1) ?? null; }
  async deliverable(limit: number, held: string[]): Promise<DeliverableRow[]> {
    const out: DeliverableRow[] = [];
    for (const s of this.subs.values()) {
      if (!s.confirmedAt) continue;
      const ids = new Set(this.watches.filter((w) => w.subscriptionId === s.id).map((w) => w.id));
      const p = this.pending.filter((x) => ids.has(x.watchId));
      if (p.some((x) => !held.includes(x.npi))) out.push({ id: s.id, email: s.email, emailNorm: s.emailNorm, pending: p.map(({ id, npi, lines }) => ({ id, npi, lines })) });
    }
    return out.slice(0, limit);
  }
  async claimSend(id: string, at: Date, expiredBefore: Date) {
    const s = this.subs.get(id);
    if (!s || !s.confirmedAt || (s.sendClaimedAt && s.sendClaimedAt >= expiredBefore)) return false;
    s.sendClaimedAt = at;
    return true;
  }
  async finishSend(id: string, at: Date, ids: string[]) {
    this.pending = this.pending.filter((p) => !ids.includes(p.id));
    const s = this.subs.get(id);
    if (s && s.sendClaimedAt?.getTime() === at.getTime()) { s.lastSentAt = at; s.sendClaimedAt = null; }
  }
  async releaseSend(id: string, at: Date) {
    const s = this.subs.get(id);
    if (s && s.sendClaimedAt?.getTime() === at.getTime()) s.sendClaimedAt = null;
  }
}

function subscribeDeps(db: FakeDb, over: Partial<Parameters<typeof subscribeWatch>[1]> = {}) {
  const sent: Email[] = [];
  const mailed = new Set<string>();
  const deps = {
    db,
    send: vi.fn(async (e: Email) => { sent.push(e); return true; }),
    removed: new Set<string>(),
    mailOnce: vi.fn(async (n: string) => (mailed.has(n) ? false : (mailed.add(n), true))),
    reserveEmail: vi.fn(async () => true),
    refundMail: vi.fn(async (n: string) => { mailed.delete(n); }),
    refundEmail: vi.fn(async () => {}),
    peekNew: vi.fn(async () => true),
    peekEmail: vi.fn(async () => true),
    reserveNew: vi.fn(async () => true),
    refundNew: vi.fn(async () => {}),
    capAlert: vi.fn(async () => {}),
    secret: SECRET,
    ...over,
  };
  return { deps, sent, mailed };
}

const tokenFrom = (e: Email) => decodeURIComponent(/confirm\?t=(\S+)/.exec(e.text)![1]);

async function confirmedSub(db: FakeDb, email: string, npis: string[], at = new Date('2026-12-01T00:00:00Z')) {
  const { deps, sent } = subscribeDeps(db, { now: () => at });
  expect(await subscribeWatch({ email, npis }, deps)).toBe('ok');
  expect(await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set<string>(), capAlert: async () => {}, now: () => at })).toBe('confirmed');
  return (await db.findByEmailNorm(normalizeEmail(email)))!;
}

describe('subscribeWatch', () => {
  it('stores pending NPIs and sends a confirmation; nothing is watched yet', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A, B] }, deps)).toBe('ok');
    expect(sent).toHaveLength(1);
    expect(db.watches).toHaveLength(0);
    const s = [...db.subs.values()][0];
    expect(s.pendingNpis).toEqual([A, B]);
    expect(s.confirmTokenHash).toBe(hashToken(tokenFrom(sent[0])));
    expect(s.unsubscribeTokenHash).toBe(hashToken(unsubscribeToken(s.id, SECRET)));
  });

  it('drops removed NPIs silently, and an all-removed list stores and sends nothing', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db, { removed: new Set([B]) });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A, B] }, deps)).toBe('ok');
    expect([...db.subs.values()][0].pendingNpis).toEqual([A]);
    const db2 = new FakeDb();
    const two = subscribeDeps(db2, { removed: new Set([A]) });
    expect(await subscribeWatch({ email: 'b@example.org', npis: [A] }, two.deps)).toBe('ok');
    expect(db2.subs.size).toBe(0);
    expect(two.sent).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  it('a confirmed address is never changed by a later post', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    const { deps, sent } = subscribeDeps(db);
    expect(await subscribeWatch({ email: 'A@Example.org', npis: [B] }, deps)).toBe('ok');
    expect(sent).toHaveLength(0);
    expect(db.watches.map((w) => w.npi)).toEqual([A]);
  });

  it('a pending address gets a new list and link once a day; the second post the same day changes nothing', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps);
    // Same UTC day: mailOnce refuses, so the first link stays valid.
    expect(await subscribeWatch({ email: 'a@example.org', npis: [B] }, deps)).toBe('ok');
    expect(sent).toHaveLength(1);
    expect([...db.subs.values()][0].pendingNpis).toEqual([A]);
    // Next day.
    const next = subscribeDeps(db);
    expect(await subscribeWatch({ email: 'a@example.org', npis: [B] }, next.deps)).toBe('ok');
    expect(next.sent).toHaveLength(1);
    expect([...db.subs.values()][0].pendingNpis).toEqual([B]);
    expect(await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set<string>(), capAlert: async () => {} })).toBe('invalid');
  });

  it('the daily ceiling pauses new addresses; the address cap answers full and alerts', async () => {
    const db = new FakeDb();
    const paused = subscribeDeps(db, { reserveNew: async () => false });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, paused.deps)).toBe('paused');
    expect(db.subs.size).toBe(0);
    vi.spyOn(db, 'counts').mockResolvedValue({ addresses: 500, npis: 1 });
    const full = subscribeDeps(db);
    expect(await subscribeWatch({ email: 'b@example.org', npis: [A] }, full.deps)).toBe('full');
    expect(full.deps.capAlert).toHaveBeenCalledWith('addresses');
  });

  it('a failed send keeps nothing and gives back the day\'s email, so a retry sends', async () => {
    const db = new FakeDb();
    const { deps, mailed } = subscribeDeps(db, { send: async () => false });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps)).toBe('send-failed');
    expect(db.subs.size).toBe(0);
    const retry = subscribeDeps(db, { mailOnce: deps.mailOnce, refundMail: deps.refundMail });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, retry.deps)).toBe('ok');
    expect(retry.sent).toHaveLength(1);
    expect(db.subs.size).toBe(1);
    expect(mailed.has('a@example.org')).toBe(true);
  });

  it('the email cap pauses the confirmation', async () => {
    const db = new FakeDb();
    const { deps } = subscribeDeps(db, { reserveEmail: async () => false });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps)).toBe('paused');
    expect(db.subs.size).toBe(0);
  });

  it('peeks the global gates before looking at the address, so every address gets the same answer', async () => {
    for (const over of [{ peekNew: async () => false }, { peekEmail: async () => false }]) {
      const db = new FakeDb();
      await confirmedSub(db, 'confirmed@example.org', [A]);
      const pending = subscribeDeps(db);
      await subscribeWatch({ email: 'pending@example.org', npis: [A] }, pending.deps);
      const answers: string[] = [];
      for (const email of ['confirmed@example.org', 'pending@example.org', 'new@example.org']) {
        const { deps, sent } = subscribeDeps(db, over);
        const find = vi.spyOn(db, 'findByEmailNorm');
        answers.push(await subscribeWatch({ email, npis: [B] }, deps));
        expect(find).not.toHaveBeenCalled();
        find.mockRestore();
        expect(sent).toHaveLength(0);
        expect(deps.mailOnce).not.toHaveBeenCalled();
        expect(deps.reserveNew).not.toHaveBeenCalled();
      }
      expect(answers).toEqual(['paused', 'paused', 'paused']);
    }
  });

  it('keeps an NPI with an unverified removal request (held), drops one in full force', async () => {
    const db = new FakeDb();
    // B unverified: not in `removed`, which carries full-force requests only.
    const { deps } = subscribeDeps(db, { removed: new Set([C]) });
    await subscribeWatch({ email: 'a@example.org', npis: [A, B, C] }, deps);
    expect([...db.subs.values()][0].pendingNpis).toEqual([A, B]);
  });

  it('a pending address: the new link is sent first, and a failed send leaves the old link and list working', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps);
    const failing = subscribeDeps(db, { send: async () => false });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [B] }, failing.deps)).toBe('send-failed');
    expect([...db.subs.values()][0].pendingNpis).toEqual([A]);
    expect(failing.deps.refundMail).toHaveBeenCalledWith('a@example.org');
    expect(failing.deps.refundEmail).toHaveBeenCalledTimes(1);
    expect(await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set<string>(), capAlert: async () => {} })).toBe('confirmed');
  });

  it('a failed send for a new address gives back both the day\'s email and the place under the cap', async () => {
    const db = new FakeDb();
    const { deps } = subscribeDeps(db, { send: async () => false });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps)).toBe('send-failed');
    expect(deps.refundMail).toHaveBeenCalledWith('a@example.org');
    expect(deps.refundEmail).toHaveBeenCalledTimes(1);
    expect(deps.refundNew).toHaveBeenCalledTimes(1);
  });

  it('a new address that stores or sends nothing gives back its place under the new-address ceiling', async () => {
    const db = new FakeDb();
    // Already emailed today (or a racing post for the same address took mailOnce first).
    const raced = subscribeDeps(db, { mailOnce: vi.fn(async () => false) });
    expect(await subscribeWatch({ email: 'a@example.org', npis: [A] }, raced.deps)).toBe('ok');
    expect(raced.deps.refundNew).toHaveBeenCalledTimes(1);
    expect(db.subs.size).toBe(0);
    // Email cap reached after the reservation.
    const capped = subscribeDeps(db, { reserveEmail: vi.fn(async () => false) });
    expect(await subscribeWatch({ email: 'b@example.org', npis: [A] }, capped.deps)).toBe('paused');
    expect(capped.deps.refundNew).toHaveBeenCalledTimes(1);
    // A successful sign-up keeps it.
    const ok = subscribeDeps(db);
    expect(await subscribeWatch({ email: 'c@example.org', npis: [A] }, ok.deps)).toBe('ok');
    expect(ok.deps.refundNew).not.toHaveBeenCalled();
  });
});

describe('confirmWatch (double opt-in)', () => {
  it('creates watches only on confirm, once', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    await subscribeWatch({ email: 'a@example.org', npis: [A, B] }, deps);
    const t = tokenFrom(sent[0]);
    const cd = { db, removed: new Set([B]), capAlert: vi.fn(async () => {}) };
    expect(await confirmWatch(t, cd)).toBe('confirmed');
    expect(db.watches.map((w) => w.npi)).toEqual([A]); // B was removed between sign-up and confirm
    // A second click (or a mail scanner's first) reads "already confirmed", never "not valid".
    expect(await confirmWatch(t, cd)).toBe('already');
    expect(db.watches).toHaveLength(1);
    expect(await confirmWatch('', cd)).toBe('invalid');
  });

  it('deletes the sign-up when nothing is left to watch after removals', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps);
    expect(await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set([A]), capAlert: async () => {} })).toBe('empty');
    expect(db.subs.size).toBe(0);
    expect(db.watches).toHaveLength(0);
  });

  it('expires after 7 days', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db, { now: () => new Date('2026-12-01T00:00:00Z') });
    await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps);
    const r = await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set<string>(), capAlert: async () => {}, now: () => new Date('2026-12-09T00:00:00Z') });
    expect(r).toBe('expired');
    expect(db.watches).toHaveLength(0);
  });

  it('refuses a confirmation that would pass the watched-NPI cap, and alerts', async () => {
    const db = new FakeDb();
    const { deps, sent } = subscribeDeps(db);
    await subscribeWatch({ email: 'a@example.org', npis: [A, B] }, deps);
    vi.spyOn(db, 'counts').mockResolvedValue({ addresses: 3, npis: 1999 });
    const capAlert = vi.fn(async () => {});
    expect(await confirmWatch(tokenFrom(sent[0]), { db, removed: new Set<string>(), capAlert })).toBe('full');
    expect(capAlert).toHaveBeenCalledWith('npis');
  });
});

describe('unsubscribeWatch', () => {
  it('one click deletes the address, its watches, queued changes and orphan snapshots', async () => {
    const db = new FakeDb();
    const s = await confirmedSub(db, 'a@example.org', [A, B]);
    const other = await confirmedSub(db, 'b@example.org', [B]);
    db.snaps.set(A, { snapshot: { v: 1 }, checkedAt: new Date() });
    db.snaps.set(B, { snapshot: { v: 1 }, checkedAt: new Date() });
    db.pending.push({ id: randomUUID(), watchId: db.watches[0].id, npi: A, lines: ['x'], detectedAt: new Date() });
    expect(await unsubscribeWatch(unsubscribeToken(s.id, SECRET), { db, secret: SECRET })).toBe('done');
    expect(db.subs.has(s.id)).toBe(false);
    expect(db.watches.every((w) => w.subscriptionId === other.id)).toBe(true);
    expect(db.pending).toHaveLength(0);
    expect(db.snaps.has(A)).toBe(false);
    expect(db.snaps.has(B)).toBe(true); // still watched by the other address
  });

  it('a forged or unknown token deletes nothing', async () => {
    const db = new FakeDb();
    const s = await confirmedSub(db, 'a@example.org', [A]);
    expect(await unsubscribeWatch(`${s.id}.forged`, { db, secret: SECRET })).toBe('invalid');
    expect(await unsubscribeWatch('garbage', { db, secret: SECRET })).toBe('invalid');
    expect(db.subs.has(s.id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Daily check
// ---------------------------------------------------------------------------

const leieClean: ExclusionLookup = {
  checked: true, generated_at: '2026-12-18', hits: [],
  sources: { leie: { as_of: '2026-12-01', current: true }, sam: { as_of: '2026-12-01', current: true } },
};
const leieHit: ExclusionLookup = {
  ...leieClean,
  sources: { leie: { as_of: '2026-12-15', current: true }, sam: { as_of: '2026-12-15', current: true } },
  hits: [{ source: 'leie', date: '2026-12-10', excl_type: '1128a1', sam_first: null, sam_last: null, sam_agency: null, sam_name: null }],
};

function checkDeps(db: FakeDb, over: Partial<CheckDeps> = {}) {
  const sent: Email[] = [];
  const mailed = new Set<string>();
  const deps: CheckDeps = {
    db,
    suppression: async () => ({ set: new Set<string>(), orgSet: new Set<string>(), dbRows: 0 }),
    exclusions: async () => leieClean,
    shard: async () => ({ checked: false }),
    nppes: async (npis) => new Map(npis.map((n): [string, NppesResult] => [n, { checked: false }])),
    digest: vi.fn(async () => ({ checked: false as const })),
    releases: ['2026-11-03', '2026-12-10'],
    send: async (e) => { sent.push(e); return true; },
    capAlert: vi.fn(async () => {}),
    secret: SECRET,
    mailOnce: async (n) => (mailed.has(n) ? false : (mailed.add(n), true)),
    reserveEmail: async () => true,
    refundMail: async (n) => { mailed.delete(n); },
    refundEmail: vi.fn(async () => {}),
    adminAlert: vi.fn(async () => {}),
    now: () => new Date('2026-12-18T06:37:00Z'),
    ...over,
  };
  return { deps, sent };
}

describe('runWatchCheck', () => {
  it('first snapshot after confirmation sends nothing; a later change sends one email with source and dates', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    const first = checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') });
    const s1 = await runWatchCheck(first.deps);
    expect(s1).toMatchObject({ checked: 1, firstSnapshots: 1, sent: 0 });
    expect(first.sent).toHaveLength(0);
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-12-10' }); // baseline, no query
    expect(first.deps.digest).not.toHaveBeenCalled();

    const second = checkDeps(db, { exclusions: async () => leieHit });
    const s2 = await runWatchCheck(second.deps);
    expect(s2).toMatchObject({ checked: 1, changedNpis: 1, queued: 1, sent: 1 });
    expect(second.sent).toHaveLength(1);
    expect(second.sent[0].text).toMatch(/The OIG LEIE exclusion list dated 2026-12-15 lists this NPI \(exclusion date 2026-12-10, type 1128a1\); our copy dated 2026-12-01 did not\./);
    expect(second.sent[0].text).toContain('/api/v1/watch/unsubscribe?t=');
    expect(db.pending).toHaveLength(0);

    // Unchanged next day: nothing sent.
    const third = checkDeps(db, { exclusions: async () => leieHit, now: () => new Date('2026-12-19T06:37:00Z') });
    expect(await runWatchCheck(third.deps)).toMatchObject({ changedNpis: 0, sent: 0 });
  });

  it('reports, per source, how many NPIs it was actually read for (positive control)', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    const r = await runWatchCheck(checkDeps(db, {
      nppes: async (npis) => new Map(npis.map((n): [string, NppesResult] => [n, n === A ? { checked: true, found: false } : { checked: false }])),
      shard: async () => ({ checked: true, sources: { order_referring: { as_of: '2026-12-15' } }, record: null }),
    }).deps);
    expect(r.checked).toBe(2);
    expect(r.read).toEqual({ directory: 0, nppes: 1, leie: 2, sam: 2, or: 2, ar: 0, oo: 0, rv: 0, dx: 0 });
    expect(db.runs.at(-1)).toMatchObject({ checked: 2, read: r.read });
    const down = await runWatchCheck(checkDeps(db, { exclusions: async () => ({ checked: false }) }).deps);
    expect(down.read.leie).toBe(0);
  });

  it('a source not read is not compared and does not overwrite the stored value', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    const down = checkDeps(db, { exclusions: async () => ({ checked: false }) });
    expect(await runWatchCheck(down.deps)).toMatchObject({ changedNpis: 0, sent: 0 });
    expect(db.snaps.get(A)!.snapshot.leie).toEqual({ as_of: '2026-12-01', hits: [] });
  });

  it('a watch added after the last snapshot gets no alert for that change', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A], new Date('2026-12-01T00:00:00Z'));
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    await confirmedSub(db, 'late@example.org', [A], new Date('2026-12-10T00:00:00Z'));
    const r = checkDeps(db, { exclusions: async () => leieHit });
    await runWatchCheck(r.deps);
    expect(r.sent.map((e) => e.to)).toEqual(['a@example.org']);
  });

  it('skips the whole run when the removal list cannot be read', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    const exclusions = vi.fn(async () => leieClean);
    const pend = subscribeDeps(db, { now: () => new Date('2026-12-01T00:00:00Z') });
    await subscribeWatch({ email: 'stale@example.org', npis: [B] }, pend.deps);
    const r = await runWatchCheck(checkDeps(db, { suppression: async () => ({ set: new Set<string>(), orgSet: new Set<string>(), dbRows: null }), exclusions }).deps);
    expect(r.skipped).toBe('removal list unreadable');
    expect(exclusions).not.toHaveBeenCalled();
    // Unconfirmed sign-ups past 7 days are still deleted on this run.
    expect(r.expired).toBe(1);
    expect(await db.findByEmailNorm('stale@example.org')).toBeNull();
  });

  it('drops watches, queued changes and snapshots of an NPI whose removal is in full force, before any lookup', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    db.snaps.set(B, { snapshot: { v: 1 }, checkedAt: new Date('2026-12-01T00:00:00Z') });
    const looked: string[] = [];
    const r = await runWatchCheck(checkDeps(db, {
      suppression: async () => ({ set: new Set([B]), orgSet: new Set([B]), dbRows: 1 }),
      exclusions: async (n) => { looked.push(n); return leieClean; },
    }).deps);
    expect(r.suppressedDropped).toBe(1);
    expect(looked).toEqual([A]);
    expect(db.watches.map((w) => w.npi)).toEqual([A]);
    expect(db.snaps.has(B)).toBe(false);
  });

  it('claim before send: a claimed subscription is skipped, a failed send is released and retried later', async () => {
    const db = new FakeDb();
    const s = await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    // Another run holds a fresh claim.
    const clock = Date.parse('2026-12-18T06:37:00Z');
    db.subs.get(s.id)!.sendClaimedAt = new Date(clock - 60_000);
    const held = checkDeps(db, { exclusions: async () => leieHit, clock: () => clock });
    expect(await runWatchCheck(held.deps)).toMatchObject({ queued: 1, sent: 0, alreadyClaimed: 1 });
    expect(held.sent).toHaveLength(0);
    expect(db.pending).toHaveLength(1);
    // Claim expired; send fails: released, pending kept.
    db.subs.get(s.id)!.sendClaimedAt = new Date(clock - 16 * 60_000);
    const failing = checkDeps(db, { exclusions: async () => leieHit, clock: () => clock, send: async () => false });
    expect(await runWatchCheck(failing.deps)).toMatchObject({ sendFailed: 1 });
    expect(db.subs.get(s.id)!.sendClaimedAt).toBeNull();
    expect(db.pending).toHaveLength(1);
    // Next run sends the queued change.
    const ok = checkDeps(db, { exclusions: async () => leieHit, clock: () => clock + 1 });
    expect(await runWatchCheck(ok.deps)).toMatchObject({ sent: 1 });
    expect(ok.sent[0].text).toMatch(/OIG LEIE/);
    expect(db.pending).toHaveLength(0);
  });

  it('one email per address per day: a second address-day is deferred with the claim released', async () => {
    const db = new FakeDb();
    const s = await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    const r = await runWatchCheck(checkDeps(db, { exclusions: async () => leieHit, mailOnce: async () => false }).deps);
    expect(r).toMatchObject({ sent: 0, deferred: 1 });
    expect(db.subs.get(s.id)!.sendClaimedAt).toBeNull();
    expect(db.pending).toHaveLength(1);
  });

  it('the daily email cap stops delivery', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    const r = await runWatchCheck(checkDeps(db, { exclusions: async () => leieHit, reserveEmail: async () => false }).deps);
    expect(r).toMatchObject({ sent: 0, emailCapReached: true });
    expect(db.pending).toHaveLength(1);
  });

  it('caps: alerts when the address or NPI cap is reached', async () => {
    const db = new FakeDb();
    vi.spyOn(db, 'counts').mockResolvedValue({ addresses: 500, npis: 2000 });
    const { deps } = checkDeps(db);
    await runWatchCheck(deps);
    expect(deps.capAlert).toHaveBeenCalledWith('addresses');
    expect(deps.capAlert).toHaveBeenCalledWith('npis');
  });

  it('checks at most N NPIs per run, least recently checked first', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B, C]);
    db.snaps.set(A, { snapshot: { v: 1 }, checkedAt: new Date('2026-12-10T00:00:00Z') });
    db.snaps.set(B, { snapshot: { v: 1 }, checkedAt: new Date('2026-12-05T00:00:00Z') });
    const looked: string[] = [];
    const r = await runWatchCheck(checkDeps(db, { npisPerRun: 2, exclusions: async (n) => { looked.push(n); return leieClean; } }).deps);
    expect(r.checked).toBe(2);
    expect(looked.sort()).toEqual([B, C].sort()); // C never checked, B older than A
  });

  it('a newer directory release is queried once per NPI and recorded only when read', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B, C]);
    await runWatchCheck(checkDeps(db, { releases: ['2026-11-03'], now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-11-03' });
    // Refused (daily ceiling): release not recorded.
    const refused = checkDeps(db, { digest: vi.fn(async () => ({ checked: false as const, refused: true as const })) });
    expect(await runWatchCheck(refused.deps)).toMatchObject({ digestReads: 3 });
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-11-03' });
    // Read: A is absent from the newest release, B and C are in it.
    const row = (npi: string, release_date: string) => ({ npi, release_date, kind: 'individual' }) as never;
    const read = checkDeps(db, {
      digest: vi.fn(async (npi: string) => ({
        checked: true as const,
        rows: npi === A ? [row(npi, '2026-11-03')] : [row(npi, '2026-11-03'), row(npi, '2026-12-10')],
      })),
      now: () => new Date('2026-12-19T06:37:00Z'),
    });
    const r = await runWatchCheck(read.deps);
    expect(r).toMatchObject({ digestReads: 3, digestHeld: 0, sent: 1 });
    expect(r.read.directory).toBe(3);
    expect(read.sent[0].text).toMatch(/release 2026-12-10 does not include this NPI; release 2026-11-03 did\./);
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-12-10' });
    // Next run: not due.
    const again = checkDeps(db);
    await runWatchCheck(again.deps);
    expect(again.deps.digest).not.toHaveBeenCalled();
  });

  it('holds removals when most NPIs read are absent from the newest release, and alerts the admin once', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    await runWatchCheck(checkDeps(db, { releases: ['2026-11-03'], now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    // The newest release returned nothing for anyone: more likely not loaded than emptied.
    const notLoaded = checkDeps(db, {
      digest: vi.fn(async (npi: string) => ({ checked: true as const, rows: [{ npi, release_date: '2026-11-03', kind: 'individual' } as never] })),
    });
    const r = await runWatchCheck(notLoaded.deps);
    expect(r).toMatchObject({ digestReads: 2, digestHeld: 2, queued: 0, sent: 0 });
    expect(r.read.directory).toBe(0);
    expect(notLoaded.sent).toHaveLength(0);
    expect(notLoaded.deps.adminAlert).toHaveBeenCalledWith('digest:2026-12-10', expect.stringMatching(/no row for 2 of 2 watched NPIs/), expect.any(Number));
    // Keyed on the release, kept longer than any release cycle: the daily purge cannot make it repeat.
    expect(vi.mocked(notLoaded.deps.adminAlert).mock.calls[0][2]).toBeGreaterThanOrEqual(365 * 86_400_000);
    // Not recorded: the next run reads the release again.
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-11-03' });
    const next = checkDeps(db, { now: () => new Date('2026-12-19T06:37:00Z') });
    await runWatchCheck(next.deps);
    expect(next.deps.digest).toHaveBeenCalledTimes(2);
  });

  it('an NPI listed in neither release does not count toward the majority rule', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    await runWatchCheck(checkDeps(db, { releases: ['2026-11-03'], now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    // A really left the directory; B was never in it. Only A counts, and it is reported.
    const r = checkDeps(db, {
      digest: vi.fn(async (npi: string) => ({
        checked: true as const,
        rows: npi === A ? [{ npi, release_date: '2026-11-03', kind: 'individual' } as never] : [],
      })),
    });
    const s = await runWatchCheck(r.deps);
    // One listed NPI, absent: present*2 <= compared, so it is held (a lone removal waits for company).
    expect(s.digestHeld).toBe(1);
    expect(r.deps.adminAlert).toHaveBeenCalledWith('digest:2026-12-10', expect.stringMatching(/no row for 1 of 1 watched NPIs/), expect.any(Number));
    // B, never listed, is recorded at the new release and not read again.
    expect(db.snaps.get(B)!.snapshot.digest).toMatchObject({ release: '2026-12-10' });
    expect(db.snaps.get(A)!.snapshot.digest).toEqual({ release: '2026-11-03' });
  });

  it('an unverified removal holds the watch: not read, not snapshotted, its lines not sent; declined resumes it, full force deletes it', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    // A change for B is queued, then a removal request for B arrives, unverified.
    await runWatchCheck(checkDeps(db, {
      exclusions: async (n) => (n === B ? leieHit : leieClean),
      send: async () => false,
      now: () => new Date('2026-12-03T06:37:00Z'),
    }).deps);
    expect(db.pending.map((p) => p.npi)).toEqual([B]);
    const snapB = db.snaps.get(B);
    const unverified = async () => ({ set: new Set([B]), orgSet: new Set<string>(), dbRows: 1 });
    const looked: string[] = [];
    const nppesAsked: string[] = [];
    const held = checkDeps(db, {
      suppression: unverified,
      exclusions: async (n) => { looked.push(n); return leieClean; },
      shard: async (n) => { looked.push(n); return { checked: false }; },
      digest: vi.fn(async (n: string) => { looked.push(n); return { checked: false as const }; }),
      nppes: async (npis) => { nppesAsked.push(...npis); return new Map(); },
      now: () => new Date('2026-12-04T06:37:00Z'),
    });
    const r = await runWatchCheck(held.deps);
    expect(r).toMatchObject({ held: 1, suppressedDropped: 0, checked: 1, sent: 0 });
    expect(looked.every((n) => n === A)).toBe(true);
    expect(nppesAsked).toEqual([A]);
    expect(db.snaps.get(B)).toBe(snapB);
    expect(db.watches.map((w) => w.npi).sort()).toEqual([A, B].sort());
    expect(db.pending.map((p) => p.npi)).toEqual([B]); // kept, unsent
    expect(held.sent).toHaveLength(0);

    // NPPES shows an organization: the request is declined, it leaves `set`, the watch resumes.
    const resumed = checkDeps(db, { exclusions: async (n) => (n === B ? leieHit : leieClean), now: () => new Date('2026-12-05T06:37:00Z') });
    expect(await runWatchCheck(resumed.deps)).toMatchObject({ held: 0, sent: 1 });
    expect(resumed.sent[0].text).toContain(`NPI ${B}`);

    // NPPES shows an individual: full force, the watch is deleted.
    const full = checkDeps(db, {
      suppression: async () => ({ set: new Set([B]), orgSet: new Set([B]), dbRows: 1 }),
      now: () => new Date('2026-12-06T06:37:00Z'),
    });
    expect(await runWatchCheck(full.deps)).toMatchObject({ suppressedDropped: 1, held: 0 });
    expect(db.watches.map((w) => w.npi)).toEqual([A]);
    expect(db.snaps.has(B)).toBe(false);
  });

  it('a held NPI confirmed while unverified is stored, and read once its request is declined', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [B]);
    expect(db.watches.map((w) => w.npi)).toEqual([B]);
    const unverified = await runWatchCheck(checkDeps(db, {
      suppression: async () => ({ set: new Set([B]), orgSet: new Set<string>(), dbRows: 1 }),
    }).deps);
    expect(unverified).toMatchObject({ held: 1, checked: 0 });
    expect(db.snaps.has(B)).toBe(false);
    expect(await runWatchCheck(checkDeps(db).deps)).toMatchObject({ held: 0, checked: 1, firstSnapshots: 1 });
  });

  it('dropping the last watched NPI of a confirmed address deletes the address', async () => {
    const db = new FakeDb();
    const s = await confirmedSub(db, 'a@example.org', [B]);
    const other = await confirmedSub(db, 'b@example.org', [A, B]);
    await runWatchCheck(checkDeps(db, { suppression: async () => ({ set: new Set([B]), orgSet: new Set([B]), dbRows: 1 }) }).deps);
    expect(db.subs.has(s.id)).toBe(false);
    expect(db.subs.has(other.id)).toBe(true);
  });

  it('snapshot and queue are one write: a failed queue write keeps the old baseline, so the change is found again', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    const before = db.snaps.get(A);
    db.failQueue = true;
    const r = await runWatchCheck(checkDeps(db, { exclusions: async () => leieHit }).deps);
    expect(r).toMatchObject({ failed: 1, queued: 0, sent: 0 });
    expect(db.snaps.get(A)).toBe(before);
    db.failQueue = false;
    const again = checkDeps(db, { exclusions: async () => leieHit, now: () => new Date('2026-12-19T06:37:00Z') });
    expect(await runWatchCheck(again.deps)).toMatchObject({ queued: 1, sent: 1 });
  });

  it('positive control: records the run, and alerts once a day naming a source read for no NPI', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    const { deps } = checkDeps(db, {
      nppes: async (npis) => new Map(npis.map((n): [string, NppesResult] => [n, { checked: true, found: false }])),
    });
    const r = await runWatchCheck(deps);
    expect(r.unreadSources).toEqual(['or', 'ar', 'oo', 'rv', 'dx']);
    expect(deps.adminAlert).toHaveBeenCalledWith('sources:d:2026-12-18', expect.stringMatching(/checked 1 NPIs and read none of them in: or, ar, oo, rv, dx/), 2 * 86_400_000);
    expect(db.runs).toHaveLength(1);
    // A run that checked nothing records nothing and does not alert.
    const empty = new FakeDb();
    const e = checkDeps(empty);
    expect(await runWatchCheck(e.deps)).toMatchObject({ checked: 0, unreadSources: [] });
    expect(e.deps.adminAlert).not.toHaveBeenCalled();
    expect(empty.runs).toHaveLength(0);
  });

  it('a failed alert send gives back the day\'s email and the place under the cap', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    const refundMail = vi.fn(async () => {});
    const failing = checkDeps(db, { exclusions: async () => leieHit, send: async () => false, refundMail });
    expect(await runWatchCheck(failing.deps)).toMatchObject({ sendFailed: 1 });
    expect(refundMail).toHaveBeenCalledWith('a@example.org');
    expect(failing.deps.refundEmail).toHaveBeenCalledTimes(1);
  });

  it('a run with NPIs due and none checked records an empty run and alerts the admin once a day', async () => {
    const db = new FakeDb();
    await confirmedSub(db, 'a@example.org', [A, B]);
    const { deps } = checkDeps(db, { exclusions: async () => { throw new Error('down'); } });
    vi.spyOn(db, 'saveCheck').mockRejectedValue(new Error('db down'));
    const r = await runWatchCheck(deps);
    expect(r).toMatchObject({ checked: 0, failed: 2 });
    expect(db.runs).toHaveLength(1);
    expect(db.runs[0]).toMatchObject({ checked: 0 });
    expect(deps.adminAlert).toHaveBeenCalledWith('nocheck:d:2026-12-18', expect.stringMatching(/2 watched NPIs were due and none was checked \(failed 2, not reached 0\)/), 2 * 86_400_000);
  });

  it('a subscription whose queued lines are all held is not offered for delivery, so it cannot block the queue', async () => {
    const db = new FakeDb();
    const heldSub = await confirmedSub(db, 'held@example.org', [B]);
    await confirmedSub(db, 'other@example.org', [A]);
    await runWatchCheck(checkDeps(db, { now: () => new Date('2026-12-02T06:37:00Z') }).deps);
    await runWatchCheck(checkDeps(db, { exclusions: async () => leieHit, send: async () => false, now: () => new Date('2026-12-03T06:37:00Z') }).deps);
    expect(db.pending.map((p) => p.npi).sort()).toEqual([A, B].sort());
    const deliverable = vi.spyOn(db, 'deliverable');
    const claim = vi.spyOn(db, 'claimSend');
    const r = checkDeps(db, {
      suppression: async () => ({ set: new Set([B]), orgSet: new Set<string>(), dbRows: 1 }),
      exclusions: async () => leieHit,
      now: () => new Date('2026-12-04T06:37:00Z'),
    });
    expect(await runWatchCheck(r.deps)).toMatchObject({ sent: 1 });
    expect(deliverable.mock.calls[0][1]).toEqual([B]);
    expect(claim.mock.calls.map((c) => c[0])).not.toContain(heldSub.id);
    expect(r.sent.map((e) => e.to)).toEqual(['other@example.org']);
  });

  it('expires unconfirmed sign-ups older than 7 days', async () => {
    const db = new FakeDb();
    const { deps } = subscribeDeps(db, { now: () => new Date('2026-12-01T00:00:00Z') });
    await subscribeWatch({ email: 'a@example.org', npis: [A] }, deps);
    const r = await runWatchCheck(checkDeps(db).deps);
    expect(r.expired).toBe(1);
    expect(db.subs.size).toBe(0);
  });
});
