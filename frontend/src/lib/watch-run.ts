/**
 * Watch alerts: the flows. Sign-up, confirmation, unsubscribe and the daily
 * check. All I/O is injected (a WatchDb, the senders, the counters and the
 * source readers), so the routes, the cron and the tests share one
 * implementation. The production wiring is in src/lib/watch-deps.ts.
 *
 * Nothing here logs an NPI or an email address; summaries are counts.
 */
import { randomUUID } from 'node:crypto';

import {
  MAX_ACTIVE_ADDRESSES,
  MAX_EMAILS_PER_DAY,
  MAX_WATCHED_NPIS,
  DIGEST_READS_PER_RUN,
  NPIS_PER_RUN,
  SEND_CLAIM_EXPIRY_MS,
  UNCONFIRMED_TTL_DAYS,
  alertEmail,
  confirmationEmail,
  diffSnapshots,
  hashToken,
  mergeSnapshot,
  newConfirmToken,
  normalizeEmail,
  subscriptionIdOf,
  unsubscribeToken,
  unsubscribeTokenValid,
  ENROLL_KEYS,
  type AlertItem,
  type EnrollKey,
  type Email,
  type WatchCap,
  type WatchReading,
  type WatchRequest,
  type WatchSnapshot,
} from '@/lib/watch';
import type { ExclusionLookup } from '@/lib/exclusions-index';
import type { DigestLookup } from '@/lib/provider-digest';
import type { NppesResult } from '@/lib/roster';
import {
  digestBaseline,
  digestDue,
  digestReading,
  enrollReading,
  exclusionsReading,
  newestRelease,
  nppesReading,
  type ShardRead,
} from '@/lib/watch-sources';

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export interface SubscriptionRow {
  id: string;
  email: string;
  emailNorm: string;
  confirmedAt: Date | null;
  confirmSentAt: Date | null;
  pendingNpis: unknown;
  unsubscribeTokenHash: string;
}

export interface PendingRow {
  id: string;
  npi: string;
  lines: unknown;
}

export interface DeliverableRow {
  id: string;
  email: string;
  emailNorm: string;
  pending: PendingRow[];
}

/** The storage the flows need. src/lib/watch-store.ts implements it with Prisma. */
export interface WatchDb {
  findByEmailNorm(emailNorm: string): Promise<SubscriptionRow | null>;
  findByConfirmHash(hash: string): Promise<SubscriptionRow | null>;
  findById(id: string): Promise<SubscriptionRow | null>;
  createSubscription(row: {
    id: string; email: string; emailNorm: string; confirmTokenHash: string;
    pendingNpis: string[]; unsubscribeTokenHash: string; confirmSentAt: Date;
  }): Promise<void>;
  /** Replaces the list and token of an unconfirmed subscription. False when it is confirmed (or gone). */
  replacePending(id: string, data: { email: string; confirmTokenHash: string; pendingNpis: string[]; confirmSentAt: Date }): Promise<boolean>;
  deleteSubscription(id: string): Promise<void>;
  /**
   * Confirms an unconfirmed subscription and writes its watch rows, in one
   * transaction keyed on the token hash. False when it was already confirmed.
   */
  activate(id: string, confirmTokenHash: string, npis: string[], at: Date): Promise<boolean>;
  /** Confirmed addresses, and distinct NPIs they watch. */
  counts(): Promise<{ addresses: number; npis: number }>;
  /** How many of these NPIs someone already watches. */
  watchedAmong(npis: string[]): Promise<number>;
  /** Deletes the subscription, its watches and queued changes, and snapshots nobody watches any more. */
  unsubscribe(id: string): Promise<void>;
  /** Deletes unconfirmed subscriptions created before `before`, and snapshots nobody watches. */
  cleanup(before: Date): Promise<{ expired: number; orphans: number }>;
  /** Distinct watched NPIs. */
  watchedNpis(): Promise<string[]>;
  /** Deletes every watch, queued change and snapshot of these NPIs. */
  dropNpis(npis: string[]): Promise<number>;
  /** Watched NPIs, least recently checked first (never checked first). */
  npisToCheck(limit: number): Promise<{ npi: string; snapshot: WatchSnapshot | null; checkedAt: Date | null }[]>;
  /**
   * Writes the snapshot only if the stored one is still the one this run read
   * (`prevCheckedAt`; null means none existed). False when another run won.
   */
  saveSnapshot(npi: string, snapshot: WatchSnapshot, prevCheckedAt: Date | null, at: Date): Promise<boolean>;
  watchesOf(npi: string): Promise<{ id: string; addedAt: Date }[]>;
  queue(rows: { watchId: string; npi: string; lines: string[]; detectedAt: Date }[]): Promise<void>;
  /** Confirmed subscriptions with queued changes, oldest change first. */
  deliverable(limit: number): Promise<DeliverableRow[]>;
  /** Takes the send claim if it is free or older than `expiredBefore`. */
  claimSend(id: string, at: Date, expiredBefore: Date): Promise<boolean>;
  /** Deletes the sent changes, stamps last_sent_at and frees the claim, keyed on the claim. */
  finishSend(id: string, at: Date, pendingIds: string[]): Promise<void>;
  releaseSend(id: string, at: Date): Promise<void>;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export type Send = (e: Email) => Promise<boolean>;

export interface MailGates {
  /** One automated email per address per UTC day (fails closed). */
  mailOnce(emailNorm: string): Promise<boolean>;
  /** One of MAX_EMAILS_PER_DAY a day; alerts the admin once when the cap is first passed. */
  reserveEmail(): Promise<boolean>;
  /** Gives back today's email to this address after a send that did not go out, so a retry can send. */
  refundMail(emailNorm: string): Promise<void>;
}

function npiList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^\d{10}$/.test(x)) : [];
}

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Sign-up
// ---------------------------------------------------------------------------

export interface SubscribeDeps extends MailGates {
  db: WatchDb;
  send: Send;
  /** NPIs whose removal is in force: dropped silently. */
  suppressed: Set<string>;
  /** Today's ceiling on new addresses; alerts the admin once when reached. */
  reserveNew(): Promise<boolean>;
  capAlert(cap: WatchCap): Promise<void>;
  /** WATCH_SECRET (or CRON_SECRET): signs the unsubscribe link. */
  secret: string;
  now?: () => Date;
  site?: string;
}

/**
 * ok          the same answer for a new address, an unconfirmed one and a
 *             confirmed one (whose list is never changed by a sign-up)
 * paused      today's ceiling of new addresses or emails is reached
 * full        the 500-address cap is reached
 * send-failed the confirmation could not be sent; nothing was kept
 */
export type SubscribeOutcome = 'ok' | 'paused' | 'full' | 'send-failed';

export async function subscribeWatch(req: WatchRequest, deps: SubscribeDeps): Promise<SubscribeOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const npis = req.npis.filter((n) => !deps.suppressed.has(n));
  if (npis.length === 0) return 'ok';
  const emailNorm = normalizeEmail(req.email);
  const existing = await deps.db.findByEmailNorm(emailNorm);

  // A confirmed watch is never changed by an unauthenticated post.
  if (existing?.confirmedAt) return 'ok';

  if (existing) {
    // Replace the list only when the new link can be sent today, so the link
    // already in the inbox keeps working otherwise.
    if (!(await deps.mailOnce(emailNorm))) return 'ok';
    if (!(await deps.reserveEmail())) {
      await deps.refundMail(emailNorm).catch(() => {});
      return 'paused';
    }
    const token = newConfirmToken();
    const replaced = await deps.db.replacePending(existing.id, {
      email: req.email, confirmTokenHash: hashToken(token), pendingNpis: npis, confirmSentAt: now,
    });
    if (!replaced) return 'ok';
    const sent = await deps.send(confirmationEmail(req.email, npis, token, deps.site)).catch(() => false);
    if (sent) return 'ok';
    await deps.refundMail(emailNorm).catch(() => {});
    return 'send-failed';
  }

  const { addresses } = await deps.db.counts();
  if (addresses >= MAX_ACTIVE_ADDRESSES) {
    await deps.capAlert('addresses').catch(() => {});
    return 'full';
  }
  if (!(await deps.reserveNew())) return 'paused';
  // Already emailed today (an earlier sign-up that was deleted or unsubscribed): same answer, nothing sent.
  if (!(await deps.mailOnce(emailNorm))) return 'ok';
  if (!(await deps.reserveEmail())) {
    await deps.refundMail(emailNorm).catch(() => {});
    return 'paused';
  }

  const id = randomUUID();
  const token = newConfirmToken();
  try {
    await deps.db.createSubscription({
      id,
      email: req.email,
      emailNorm,
      confirmTokenHash: hashToken(token),
      pendingNpis: npis,
      unsubscribeTokenHash: hashToken(unsubscribeToken(id, deps.secret)),
      confirmSentAt: now,
    });
  } catch (e) {
    // Two posts for one address at once: the other one won.
    if (typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002') return 'ok';
    throw e;
  }
  const sent = await deps.send(confirmationEmail(req.email, npis, token, deps.site)).catch(() => false);
  if (!sent) {
    await deps.db.deleteSubscription(id).catch(() => {});
    await deps.refundMail(emailNorm).catch(() => {});
    return 'send-failed';
  }
  return 'ok';
}

// ---------------------------------------------------------------------------
// Confirmation
// ---------------------------------------------------------------------------

export interface ConfirmDeps {
  db: WatchDb;
  suppressed: Set<string>;
  capAlert(cap: WatchCap): Promise<void>;
  now?: () => Date;
}

export type ConfirmOutcome = 'confirmed' | 'already' | 'invalid' | 'expired' | 'full';

export async function confirmWatch(token: string, deps: ConfirmDeps): Promise<ConfirmOutcome> {
  if (!token || token.length > 200) return 'invalid';
  const now = (deps.now ?? (() => new Date()))();
  const hash = hashToken(token);
  const row = await deps.db.findByConfirmHash(hash);
  if (!row) return 'invalid';
  if (row.confirmedAt) return 'already';
  const sentAt = row.confirmSentAt?.getTime() ?? 0;
  if (now.getTime() - sentAt > UNCONFIRMED_TTL_DAYS * 86_400_000) return 'expired';

  const npis = npiList(row.pendingNpis).filter((n) => !deps.suppressed.has(n));
  const { addresses, npis: watched } = await deps.db.counts();
  if (addresses >= MAX_ACTIVE_ADDRESSES) {
    await deps.capAlert('addresses').catch(() => {});
    return 'full';
  }
  const already = npis.length ? await deps.db.watchedAmong(npis) : 0;
  if (watched + (npis.length - already) > MAX_WATCHED_NPIS) {
    await deps.capAlert('npis').catch(() => {});
    return 'full';
  }
  return (await deps.db.activate(row.id, hash, npis, now)) ? 'confirmed' : 'already';
}

// ---------------------------------------------------------------------------
// Unsubscribe
// ---------------------------------------------------------------------------

export async function unsubscribeWatch(
  token: string,
  deps: { db: WatchDb; secret: string | null },
): Promise<'done' | 'invalid'> {
  if (!token || token.length > 200) return 'invalid';
  const id = subscriptionIdOf(token);
  if (!id) return 'invalid';
  const row = await deps.db.findById(id);
  if (!row || !unsubscribeTokenValid(token, row.unsubscribeTokenHash, deps.secret)) return 'invalid';
  await deps.db.unsubscribe(id);
  return 'done';
}

// ---------------------------------------------------------------------------
// Daily check
// ---------------------------------------------------------------------------

export interface CheckDeps extends MailGates {
  db: WatchDb;
  /** The removal list as the profile reads it; `dbRows` null means the table could not be read. */
  suppression(): Promise<{ set: Set<string>; dbRows: number | null }>;
  exclusions(npi: string): Promise<ExclusionLookup>;
  shard(npi: string): Promise<ShardRead>;
  /** Live NPPES for a batch; stops starting lookups at `deadline` (epoch ms). */
  nppes(npis: string[], deadline: number): Promise<Map<string, NppesResult>>;
  digest(npi: string): Promise<DigestLookup>;
  /** Releases loaded into the digest table (DIGEST_RELEASES). */
  releases: readonly string[];
  send: Send;
  capAlert(cap: WatchCap): Promise<void>;
  secret: string;
  site?: string;
  now?: () => Date;
  /** Clock for deadlines; defaults to Date.now. */
  clock?: () => number;
  npisPerRun?: number;
  digestPerRun?: number;
  /** Time for the check phase and for both phases together, in ms. */
  checkMs?: number;
  totalMs?: number;
  /** Pause between alert emails (Resend allows about 2 a second). */
  throttleMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface CheckSummary {
  skipped?: string;
  expired: number;
  orphanSnapshots: number;
  suppressedDropped: number;
  checked: number;
  firstSnapshots: number;
  changedNpis: number;
  queued: number;
  lostRace: number;
  failed: number;
  digestReads: number;
  /**
   * Positive control: NPIs for which each source was actually read and current
   * this run. A run that checked N NPIs with a source at 0 compared nothing
   * for it, which is not the same as "no change".
   */
  read: { leie: number; sam: number; nppes: number; digest: number; enroll: Record<EnrollKey, number> };
  notReached: number;
  sent: number;
  deferred: number;
  sendFailed: number;
  alreadyClaimed: number;
  emailCapReached: boolean;
}

const BATCH = 8;

/** One NPI: read the sources, compare, store, queue. Returns what happened. */
async function checkOne(
  t: { npi: string; snapshot: WatchSnapshot | null; checkedAt: Date | null },
  nppes: NppesResult | undefined,
  deps: CheckDeps,
  now: Date,
  digestBudget: { left: number },
  newest: string | null,
): Promise<{ kind: 'first' | 'same' | 'changed' | 'lost'; queued: number; digestRead: boolean; reading: WatchReading }> {
  const prev = t.snapshot;
  const [excl, shard] = await Promise.all([
    deps.exclusions(t.npi).catch((): ExclusionLookup => ({ checked: false })),
    deps.shard(t.npi).catch((): ShardRead => ({ checked: false })),
  ]);
  const reading: WatchReading = {
    ...exclusionsReading(excl),
    nppes: nppesReading(nppes, utcDay(now)),
    enroll: enrollReading(shard, now.getTime()),
  };
  if (!reading.nppes) delete reading.nppes;
  if (!reading.enroll) delete reading.enroll;

  let digestRead = false;
  if (newest && !prev?.digest) {
    reading.digest = digestBaseline(newest);
  } else if (newest && digestDue(prev, newest) && digestBudget.left > 0) {
    digestBudget.left--;
    digestRead = true;
    const d = await deps.digest(t.npi).catch((): DigestLookup => ({ checked: false }));
    const r = digestReading(prev!.digest!.release, newest, d, deps.releases);
    if (r) reading.digest = r;
  }

  const lines = diffSnapshots(prev, reading);
  const merged = mergeSnapshot(prev, reading);
  const won = await deps.db.saveSnapshot(t.npi, merged, t.checkedAt, now);
  if (!won) return { kind: 'lost', queued: 0, digestRead, reading };
  if (!prev) return { kind: 'first', queued: 0, digestRead, reading };
  if (lines.length === 0) return { kind: 'same', queued: 0, digestRead, reading };

  // Only watches that existed when the previous snapshot was taken: a newer
  // watch has no baseline of its own for this change.
  const since = t.checkedAt ?? now;
  const watches = (await deps.db.watchesOf(t.npi)).filter((w) => w.addedAt.getTime() <= since.getTime());
  if (watches.length) {
    await deps.db.queue(watches.map((w) => ({ watchId: w.id, npi: t.npi, lines, detectedAt: now })));
  }
  return { kind: 'changed', queued: watches.length, digestRead, reading };
}

export async function runWatchCheck(deps: CheckDeps): Promise<CheckSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const checkUntil = started + (deps.checkMs ?? 150_000);
  const allUntil = started + (deps.totalMs ?? 270_000);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const s: CheckSummary = {
    expired: 0, orphanSnapshots: 0, suppressedDropped: 0, checked: 0, firstSnapshots: 0, changedNpis: 0,
    queued: 0, lostRace: 0, failed: 0, digestReads: 0,
    read: { leie: 0, sam: 0, nppes: 0, digest: 0, enroll: { or: 0, ar: 0, oo: 0, rv: 0, dx: 0 } },
    notReached: 0, sent: 0, deferred: 0, sendFailed: 0,
    alreadyClaimed: 0, emailCapReached: false,
  };

  const c = await deps.db.cleanup(new Date(now.getTime() - UNCONFIRMED_TTL_DAYS * 86_400_000));
  s.expired = c.expired;
  s.orphanSnapshots = c.orphans;

  // Suppression first: with the removal list unreadable, nothing is looked up or sent.
  const supp = await deps.suppression();
  if (supp.dbRows === null) return { ...s, skipped: 'removal list unreadable' };
  const drop = (await deps.db.watchedNpis()).filter((n) => supp.set.has(n));
  if (drop.length) s.suppressedDropped = await deps.db.dropNpis(drop);

  const counts = await deps.db.counts();
  if (counts.addresses >= MAX_ACTIVE_ADDRESSES) await deps.capAlert('addresses').catch(() => {});
  if (counts.npis >= MAX_WATCHED_NPIS) await deps.capAlert('npis').catch(() => {});

  // ---- check ---------------------------------------------------------------
  const targets = (await deps.db.npisToCheck(deps.npisPerRun ?? NPIS_PER_RUN)).filter((t) => !supp.set.has(t.npi));
  const newest = newestRelease(deps.releases);
  const digestBudget = { left: deps.digestPerRun ?? DIGEST_READS_PER_RUN };
  let i = 0;
  for (; i < targets.length && clock() < checkUntil; i += BATCH) {
    const batch = targets.slice(i, i + BATCH);
    const nppes = await deps.nppes(batch.map((t) => t.npi), checkUntil).catch(() => new Map<string, NppesResult>());
    const results = await Promise.all(
      batch.map((t) => checkOne(t, nppes.get(t.npi), deps, now, digestBudget, newest).catch(() => null)),
    );
    for (const r of results) {
      if (!r) { s.failed++; continue; }
      s.checked++;
      if (r.digestRead) s.digestReads++;
      if (r.reading.leie) s.read.leie++;
      if (r.reading.sam) s.read.sam++;
      if (r.reading.nppes) s.read.nppes++;
      if (r.reading.digest?.previous) s.read.digest++;
      for (const k of ENROLL_KEYS) if (r.reading.enroll?.[k]) s.read.enroll[k]++;
      if (r.kind === 'first') s.firstSnapshots++;
      else if (r.kind === 'lost') s.lostRace++;
      else if (r.kind === 'changed') { s.changedNpis++; s.queued += r.queued; }
    }
  }
  s.notReached = Math.max(0, targets.length - i);

  // ---- deliver -------------------------------------------------------------
  const subs = await deps.db.deliverable(MAX_EMAILS_PER_DAY);
  for (const sub of subs) {
    if (clock() >= allUntil) break;
    const at = new Date(clock());
    if (!(await deps.db.claimSend(sub.id, at, new Date(at.getTime() - SEND_CLAIM_EXPIRY_MS)))) {
      s.alreadyClaimed++;
      continue;
    }
    if (!(await deps.mailOnce(sub.emailNorm).catch(() => false))) {
      await deps.db.releaseSend(sub.id, at);
      s.deferred++;
      continue;
    }
    if (!(await deps.reserveEmail().catch(() => false))) {
      await deps.db.releaseSend(sub.id, at);
      s.emailCapReached = true;
      break;
    }
    const byNpi = new Map<string, string[]>();
    for (const p of sub.pending) {
      const lines = Array.isArray(p.lines) ? p.lines.filter((l): l is string => typeof l === 'string') : [];
      const cur = byNpi.get(p.npi) ?? [];
      for (const l of lines) if (!cur.includes(l)) cur.push(l);
      byNpi.set(p.npi, cur);
    }
    const items: AlertItem[] = [...byNpi].filter(([, l]) => l.length).map(([npi, lines]) => ({ npi, lines }));
    const ids = sub.pending.map((p) => p.id);
    if (!items.length) {
      await deps.db.finishSend(sub.id, at, ids);
      continue;
    }
    const email = alertEmail(sub.email, items, unsubscribeToken(sub.id, deps.secret), utcDay(now), deps.site);
    const ok = await deps.send(email).catch(() => false);
    if (ok) {
      await deps.db.finishSend(sub.id, at, ids);
      s.sent++;
    } else {
      await deps.db.releaseSend(sub.id, at);
      s.sendFailed++;
    }
    if (deps.throttleMs) await sleep(deps.throttleMs);
  }
  return s;
}
