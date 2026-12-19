/**
 * Watch alerts: the flows. Sign-up, confirmation, unsubscribe and the daily
 * check. All I/O is injected (a WatchDb, the senders, the counters and the
 * source readers), so the routes, the cron and the tests share one
 * implementation. The production wiring is in src/lib/watch-deps.ts.
 *
 * Removal requests, two kinds (src/lib/suppression.ts):
 *  - in full force (`orgSet`): the NPI is never stored, its watches, queued
 *    changes and snapshot are deleted;
 *  - unverified (in `set`, not in `orgSet`): the NPI is held. It is stored at
 *    sign-up and confirm, but never read, never snapshotted, and its queued
 *    lines are not sent. If NPPES later shows an organization the request is
 *    declined and the watch resumes; an individual moves it to full force.
 *
 * Nothing here logs an NPI or an email address; summaries are counts.
 */
import { randomUUID } from 'node:crypto';

import {
  DIGEST_READS_PER_RUN,
  ENROLL_KEYS,
  MAX_ACTIVE_ADDRESSES,
  MAX_EMAILS_PER_DAY,
  MAX_WATCHED_NPIS,
  NPIS_PER_RUN,
  SEND_CLAIM_EXPIRY_MS,
  UNCONFIRMED_TTL_DAYS,
  WATCH_SOURCE_KEYS,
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
  type AlertItem,
  type Email,
  type WatchCap,
  type WatchReading,
  type WatchRequest,
  type WatchSnapshot,
  type WatchSourceKey,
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

export interface QueueRow {
  watchId: string;
  npi: string;
  lines: string[];
  detectedAt: Date;
}

/** Per source, how many NPIs a run actually read it for. */
export type ReadCounts = Record<WatchSourceKey, number>;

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
   * transaction keyed on the token hash. The hash is kept, so a second click
   * reads "already confirmed". False when it was already confirmed.
   */
  activate(id: string, confirmTokenHash: string, npis: string[], at: Date): Promise<boolean>;
  /** Confirmed addresses, and distinct NPIs they watch. */
  counts(): Promise<{ addresses: number; npis: number }>;
  /** How many of these NPIs someone already watches. */
  watchedAmong(npis: string[]): Promise<number>;
  /** Deletes the subscription, its watches and queued changes, and snapshots nobody watches any more. */
  unsubscribe(id: string): Promise<void>;
  /**
   * Deletes unconfirmed subscriptions whose link was sent before `before`,
   * confirmed subscriptions left with no watch, and snapshots nobody watches.
   */
  cleanup(before: Date): Promise<{ expired: number; orphans: number }>;
  /** Distinct watched NPIs. */
  watchedNpis(): Promise<string[]>;
  /**
   * Deletes every watch, queued change and snapshot of these NPIs, and any
   * confirmed subscription left with no watch. Returns the watches deleted.
   */
  dropNpis(npis: string[]): Promise<number>;
  /** Watched NPIs not in `exclude`, least recently checked first (never checked first). */
  npisToCheck(limit: number, exclude: string[]): Promise<{ npi: string; snapshot: WatchSnapshot | null; checkedAt: Date | null }[]>;
  watchesOf(npi: string): Promise<{ id: string; addedAt: Date }[]>;
  /**
   * In one transaction: writes the snapshot only if the stored one is still
   * the one this run read (`prevCheckedAt`; null means none existed), then
   * queues the change rows. False, with nothing written, when another run won;
   * a failed queue write rolls the snapshot back, so the change is found again.
   */
  saveCheck(npi: string, snapshot: WatchSnapshot, prevCheckedAt: Date | null, at: Date, queue: QueueRow[]): Promise<boolean>;
  /**
   * Confirmed subscriptions with a queued change for an NPI not in `held`,
   * oldest such change first. A subscription whose queued lines are all held
   * is left out, so it cannot fill the head of the queue. `pending` still
   * carries every queued row; the caller filters the held ones.
   */
  deliverable(limit: number, held: string[]): Promise<DeliverableRow[]>;
  /** Takes the send claim if it is free or older than `expiredBefore`. */
  claimSend(id: string, at: Date, expiredBefore: Date): Promise<boolean>;
  /** Deletes the sent changes, stamps last_sent_at and frees the claim, keyed on the claim. */
  finishSend(id: string, at: Date, pendingIds: string[]): Promise<void>;
  releaseSend(id: string, at: Date): Promise<void>;
  /** Stores a run's counts (the positive control) and keeps only recent runs. */
  recordRun(at: Date, checked: number, read: ReadCounts): Promise<void>;
  /** The newest recorded run, or null before any. */
  lastRun(): Promise<{ at: Date; checked: number; read: Partial<ReadCounts> } | null>;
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
  /** Gives back the reserved place under the daily email cap. */
  refundEmail(): Promise<void>;
}

async function refund(g: MailGates, emailNorm: string): Promise<void> {
  await g.refundMail(emailNorm).catch(() => {});
  await g.refundEmail().catch(() => {});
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
  /** NPIs whose removal is in full force: dropped silently. Unverified ones are kept (held). */
  removed: Set<string>;
  /** Peeks, without consuming: is there room today for a new address, and for an email? */
  peekNew(): Promise<boolean>;
  peekEmail(): Promise<boolean>;
  /** Today's ceiling on new addresses; alerts the admin once when reached. */
  reserveNew(): Promise<boolean>;
  /** Gives back the place under the new-address ceiling when no sign-up was stored or sent. */
  refundNew(): Promise<void>;
  capAlert(cap: WatchCap): Promise<void>;
  /** WATCH_SECRET (or CRON_SECRET): signs the unsubscribe link. */
  secret: string;
  /** The sources to name in the confirmation email (from the last run). */
  sources?: readonly WatchSourceKey[];
  now?: () => Date;
  site?: string;
}

/**
 * ok          the same answer for a new address, an unconfirmed one and a
 *             confirmed one (whose list is never changed by a sign-up)
 * paused      today's ceiling of new addresses or emails is reached
 * full        the 500-address cap is reached
 * send-failed the confirmation could not be sent; nothing changed
 *
 * The global gates are peeked before the address is looked at, so a full or
 * paused service answers every address the same way. A gate that fills
 * between the peek and the use answers "paused" for that one request.
 */
export type SubscribeOutcome = 'ok' | 'paused' | 'full' | 'send-failed';

export async function subscribeWatch(req: WatchRequest, deps: SubscribeDeps): Promise<SubscribeOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const npis = req.npis.filter((n) => !deps.removed.has(n));

  const { addresses } = await deps.db.counts();
  if (addresses >= MAX_ACTIVE_ADDRESSES) {
    await deps.capAlert('addresses').catch(() => {});
    return 'full';
  }
  if (!(await deps.peekNew()) || !(await deps.peekEmail())) return 'paused';
  if (npis.length === 0) return 'ok';

  const emailNorm = normalizeEmail(req.email);
  const existing = await deps.db.findByEmailNorm(emailNorm);

  // A confirmed watch is never changed by an unauthenticated post.
  if (existing?.confirmedAt) return 'ok';

  const email = (token: string) => confirmationEmail(req.email, npis, token, deps.site, deps.sources);

  if (existing) {
    // Replace the list only when the new link can be sent today, so the link
    // already in the inbox keeps working otherwise. Send first, then replace
    // the token: a failed send leaves the old link working.
    if (!(await deps.mailOnce(emailNorm))) return 'ok';
    if (!(await deps.reserveEmail())) {
      await deps.refundMail(emailNorm).catch(() => {});
      return 'paused';
    }
    const token = newConfirmToken();
    const sent = await deps.send(email(token)).catch(() => false);
    if (!sent) {
      await refund(deps, emailNorm);
      return 'send-failed';
    }
    await deps.db.replacePending(existing.id, {
      email: req.email, confirmTokenHash: hashToken(token), pendingNpis: npis, confirmSentAt: now,
    });
    return 'ok';
  }

  if (!(await deps.reserveNew())) return 'paused';
  const giveBackNew = () => deps.refundNew().catch(() => {});
  // Already emailed today: an earlier sign-up that was deleted or unsubscribed,
  // or a second post for the same new address racing this one (both passed the
  // lookup above; the first to take mailOnce sends, the other lands here). Same
  // answer, nothing sent, and this request's place under the ceiling given back.
  if (!(await deps.mailOnce(emailNorm))) {
    await giveBackNew();
    return 'ok';
  }
  if (!(await deps.reserveEmail())) {
    await deps.refundMail(emailNorm).catch(() => {});
    await giveBackNew();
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
    await refund(deps, emailNorm);
    await giveBackNew();
    // Two posts for one address at once: the other one won.
    if (typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002') return 'ok';
    throw e;
  }
  const sent = await deps.send(email(token)).catch(() => false);
  if (!sent) {
    await deps.db.deleteSubscription(id).catch(() => {});
    await refund(deps, emailNorm);
    await giveBackNew();
    return 'send-failed';
  }
  return 'ok';
}

// ---------------------------------------------------------------------------
// Confirmation
// ---------------------------------------------------------------------------

export interface ConfirmDeps {
  db: WatchDb;
  /** Full-force removals: not stored. Unverified ones are stored and held. */
  removed: Set<string>;
  capAlert(cap: WatchCap): Promise<void>;
  now?: () => Date;
}

/** `empty`: nothing left to watch after removals; the sign-up was deleted. */
export type ConfirmOutcome = 'confirmed' | 'already' | 'invalid' | 'expired' | 'full' | 'empty';

export async function confirmWatch(token: string, deps: ConfirmDeps): Promise<ConfirmOutcome> {
  if (!token || token.length > 200) return 'invalid';
  const now = (deps.now ?? (() => new Date()))();
  const hash = hashToken(token);
  const row = await deps.db.findByConfirmHash(hash);
  if (!row) return 'invalid';
  if (row.confirmedAt) return 'already';
  const sentAt = row.confirmSentAt?.getTime() ?? 0;
  if (now.getTime() - sentAt > UNCONFIRMED_TTL_DAYS * 86_400_000) return 'expired';

  const npis = npiList(row.pendingNpis).filter((n) => !deps.removed.has(n));
  if (npis.length === 0) {
    await deps.db.deleteSubscription(row.id);
    return 'empty';
  }
  // Read then write, without a lock: see the cap note in src/lib/watch.ts.
  const { addresses, npis: watched } = await deps.db.counts();
  if (addresses >= MAX_ACTIVE_ADDRESSES) {
    await deps.capAlert('addresses').catch(() => {});
    return 'full';
  }
  const already = await deps.db.watchedAmong(npis);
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
  /**
   * The removal list as the profile reads it. `set`: every request in force,
   * unverified ones included; `orgSet`: full force only. `dbRows` null means
   * the table could not be read.
   */
  suppression(): Promise<{ set: Set<string>; orgSet: Set<string>; dbRows: number | null }>;
  exclusions(npi: string): Promise<ExclusionLookup>;
  shard(npi: string): Promise<ShardRead>;
  /** Live NPPES for a batch; stops starting lookups at `deadline` (epoch ms). */
  nppes(npis: string[], deadline: number): Promise<Map<string, NppesResult>>;
  digest(npi: string): Promise<DigestLookup>;
  /** Releases loaded into the digest table (DIGEST_RELEASES). */
  releases: readonly string[];
  send: Send;
  capAlert(cap: WatchCap): Promise<void>;
  /**
   * One admin alert per `key` for `ttlMs` (the caller puts a day or a release
   * in the key). The bucket expires after `ttlMs` and the daily purge deletes
   * it, so a key without a day in it needs a TTL longer than the condition can
   * last. Counts only in `text`.
   */
  adminAlert(key: string, text: string, ttlMs: number): Promise<void>;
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
  /** Watched NPIs with an unverified removal request: not read, not sent. */
  held: number;
  checked: number;
  firstSnapshots: number;
  changedNpis: number;
  queued: number;
  lostRace: number;
  failed: number;
  digestReads: number;
  /** Removals from the newest release not reported because most reads found nothing. */
  digestHeld: number;
  /**
   * Positive control: NPIs for which each source was actually read and current
   * this run. A run that checked N NPIs with a source at 0 compared nothing
   * for it, which is not the same as "no change". `directory` counts NPIs
   * compared across two releases, so it is 0 on days with no new release.
   */
  read: ReadCounts;
  /** Sources at 0 while NPIs were checked (the directory excluded). */
  unreadSources: WatchSourceKey[];
  notReached: number;
  sent: number;
  deferred: number;
  sendFailed: number;
  alreadyClaimed: number;
  emailCapReached: boolean;
}

const BATCH = 8;
const DAY_ALERT_TTL_MS = 2 * 86_400_000;
/** Longer than any gap between CMS releases, so one unloaded release alerts once. */
const RELEASE_ALERT_TTL_MS = 400 * 86_400_000;

type Target = { npi: string; snapshot: WatchSnapshot | null; checkedAt: Date | null };
type DigestPart = WatchReading['digest'];

/** One NPI: read the sources, compare, store and queue in one write. */
async function checkOne(
  t: Target,
  nppes: NppesResult | undefined,
  digest: DigestPart | undefined,
  deps: CheckDeps,
  now: Date,
): Promise<{ kind: 'first' | 'same' | 'changed' | 'lost'; queued: number; reading: WatchReading }> {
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
  if (digest) reading.digest = digest;

  const lines = diffSnapshots(prev, reading);
  const merged = mergeSnapshot(prev, reading);
  // Only watches that existed when the previous snapshot was taken: a newer
  // watch has no baseline of its own for this change.
  let queue: QueueRow[] = [];
  if (prev && lines.length) {
    const since = t.checkedAt ?? now;
    queue = (await deps.db.watchesOf(t.npi))
      .filter((w) => w.addedAt.getTime() <= since.getTime())
      .map((w) => ({ watchId: w.id, npi: t.npi, lines, detectedAt: now }));
  }
  const won = await deps.db.saveCheck(t.npi, merged, t.checkedAt, now, queue);
  if (!won) return { kind: 'lost', queued: 0, reading };
  if (!prev) return { kind: 'first', queued: 0, reading };
  if (lines.length === 0) return { kind: 'same', queued: 0, reading };
  return { kind: 'changed', queued: queue.length, reading };
}

/**
 * The directory comparison for every due NPI, read before the main loop so
 * the run can judge the newest release as a whole. When most NPIs read are
 * absent from it, the release is more likely not loaded than emptied:
 * removals are not reported or recorded (they are read again next run), and
 * the admin is told once per release.
 */
async function readDigests(
  targets: Target[], newest: string, deps: CheckDeps, until: number, clock: () => number, s: CheckSummary,
): Promise<Map<string, DigestPart>> {
  const out = new Map<string, DigestPart>();
  for (const t of targets) if (!t.snapshot?.digest) out.set(t.npi, digestBaseline(newest));
  const due = targets.filter((t) => digestDue(t.snapshot, newest)).slice(0, deps.digestPerRun ?? DIGEST_READS_PER_RUN);
  for (let i = 0; i < due.length && clock() < until; i += BATCH) {
    const chunk = due.slice(i, i + BATCH);
    s.digestReads += chunk.length;
    const got = await Promise.all(
      chunk.map(async (t) => {
        const d = await deps.digest(t.npi).catch((): DigestLookup => ({ checked: false }));
        return [t.npi, digestReading(t.snapshot!.digest!.release, newest, d, deps.releases)] as const;
      }),
    );
    for (const [npi, r] of got) if (r) out.set(npi, r);
  }
  // Only NPIs the stored release listed can be "removed"; one in neither release says nothing about the load.
  const wasListed = (r: DigestPart): r is NonNullable<DigestPart> => Boolean(r?.previous) && r?.was_present === true;
  const compared = [...out.values()].filter(wasListed);
  const absent = compared.filter((r) => r.present === false).length;
  const present = compared.filter((r) => r.present === true).length;
  if (absent > 0 && present * 2 <= compared.length) {
    for (const [npi, r] of out) if (wasListed(r) && r.present === false) out.delete(npi);
    s.digestHeld = absent;
    await deps.adminAlert(
      `digest:${newest}`,
      `Watch alerts: release ${newest} of the CMS directory digest returned no row for ${absent} of ${compared.length} watched NPIs read in this run. ` +
        'Removals were not reported and will be read again. Check that the release is loaded into provider_npi_digest.',
      RELEASE_ALERT_TTL_MS,
    ).catch(() => {});
  }
  return out;
}

function emptyRead(): ReadCounts {
  return Object.fromEntries(WATCH_SOURCE_KEYS.map((k) => [k, 0])) as ReadCounts;
}

export async function runWatchCheck(deps: CheckDeps): Promise<CheckSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const checkUntil = started + (deps.checkMs ?? 150_000);
  const allUntil = started + (deps.totalMs ?? 270_000);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const s: CheckSummary = {
    expired: 0, orphanSnapshots: 0, suppressedDropped: 0, held: 0, checked: 0, firstSnapshots: 0, changedNpis: 0,
    queued: 0, lostRace: 0, failed: 0, digestReads: 0, digestHeld: 0, read: emptyRead(), unreadSources: [],
    notReached: 0, sent: 0, deferred: 0, sendFailed: 0, alreadyClaimed: 0, emailCapReached: false,
  };

  // Expiry first: it reads no source and must happen on every run, even one
  // that stops below because the removal list cannot be read.
  const c = await deps.db.cleanup(new Date(now.getTime() - UNCONFIRMED_TTL_DAYS * 86_400_000));
  s.expired = c.expired;
  s.orphanSnapshots = c.orphans;

  // Then the removal list: with it unreadable, nothing is looked up or sent.
  const supp = await deps.suppression();
  if (supp.dbRows === null) return { ...s, skipped: 'removal list unreadable' };

  const watched = await deps.db.watchedNpis();
  const drop = watched.filter((n) => supp.orgSet.has(n));
  if (drop.length) s.suppressedDropped = await deps.db.dropNpis(drop);
  const held = new Set(watched.filter((n) => supp.set.has(n) && !supp.orgSet.has(n)));
  s.held = held.size;

  const counts = await deps.db.counts();
  if (counts.addresses >= MAX_ACTIVE_ADDRESSES) await deps.capAlert('addresses').catch(() => {});
  if (counts.npis >= MAX_WATCHED_NPIS) await deps.capAlert('npis').catch(() => {});

  // ---- check ---------------------------------------------------------------
  const targets = await deps.db.npisToCheck(deps.npisPerRun ?? NPIS_PER_RUN, [...held]);
  const newest = newestRelease(deps.releases);
  const digests = newest ? await readDigests(targets, newest, deps, checkUntil, clock, s) : new Map<string, DigestPart>();
  let i = 0;
  for (; i < targets.length && clock() < checkUntil; i += BATCH) {
    const batch = targets.slice(i, i + BATCH);
    const nppes = await deps.nppes(batch.map((t) => t.npi), checkUntil).catch(() => new Map<string, NppesResult>());
    const results = await Promise.all(
      batch.map((t) => checkOne(t, nppes.get(t.npi), digests.get(t.npi), deps, now).catch(() => null)),
    );
    for (const r of results) {
      if (!r) { s.failed++; continue; }
      s.checked++;
      if (r.reading.leie) s.read.leie++;
      if (r.reading.sam) s.read.sam++;
      if (r.reading.nppes) s.read.nppes++;
      if (r.reading.digest?.previous) s.read.directory++;
      for (const k of ENROLL_KEYS) if (r.reading.enroll?.[k]) s.read[k]++;
      if (r.kind === 'first') s.firstSnapshots++;
      else if (r.kind === 'lost') s.lostRace++;
      else if (r.kind === 'changed') { s.changedNpis++; s.queued += r.queued; }
    }
  }
  s.notReached = Math.max(0, targets.length - i);

  if (s.checked > 0) {
    s.unreadSources = WATCH_SOURCE_KEYS.filter((k) => k !== 'directory' && s.read[k] === 0);
    await deps.db.recordRun(now, s.checked, s.read).catch(() => {});
    if (s.unreadSources.length) {
      await deps.adminAlert(
        `sources:d:${utcDay(now)}`,
        `Watch alerts: the run checked ${s.checked} NPIs and read none of them in: ${s.unreadSources.join(', ')}. ` +
          'Those sources were not compared. Check the exclusions index dates, the enrichment build on R2 and NPPES.',
        DAY_ALERT_TTL_MS,
      ).catch(() => {});
    }
  } else if (targets.length > 0) {
    // NPIs were due and none was checked: record the empty run, so the page
    // names no source as read, and tell the admin once a day.
    await deps.db.recordRun(now, 0, s.read).catch(() => {});
    await deps.adminAlert(
      `nocheck:d:${utcDay(now)}`,
      `Watch alerts: ${targets.length} watched NPIs were due and none was checked (failed ${s.failed}, not reached ${s.notReached}). ` +
        'Nothing was compared. Check the cron logs.',
      DAY_ALERT_TTL_MS,
    ).catch(() => {});
  }

  // ---- deliver -------------------------------------------------------------
  const subs = await deps.db.deliverable(MAX_EMAILS_PER_DAY, [...held]);
  for (const sub of subs) {
    if (clock() >= allUntil) break;
    // Lines of a held NPI stay queued, unsent, until its request is decided.
    const sendable = sub.pending.filter((p) => !held.has(p.npi));
    if (!sendable.length) continue;
    const at = new Date(clock());
    if (!(await deps.db.claimSend(sub.id, at, new Date(at.getTime() - SEND_CLAIM_EXPIRY_MS)))) {
      s.alreadyClaimed++;
      continue;
    }
    const byNpi = new Map<string, string[]>();
    for (const p of sendable) {
      const lines = Array.isArray(p.lines) ? p.lines.filter((l): l is string => typeof l === 'string') : [];
      const cur = byNpi.get(p.npi) ?? [];
      for (const l of lines) if (!cur.includes(l)) cur.push(l);
      byNpi.set(p.npi, cur);
    }
    const items: AlertItem[] = [...byNpi].filter(([, l]) => l.length).map(([npi, lines]) => ({ npi, lines }));
    const ids = sendable.map((p) => p.id);
    if (!items.length) {
      await deps.db.finishSend(sub.id, at, ids);
      continue;
    }
    if (!(await deps.mailOnce(sub.emailNorm).catch(() => false))) {
      await deps.db.releaseSend(sub.id, at);
      s.deferred++;
      continue;
    }
    if (!(await deps.reserveEmail().catch(() => false))) {
      await deps.refundMail(sub.emailNorm).catch(() => {});
      await deps.db.releaseSend(sub.id, at);
      s.emailCapReached = true;
      break;
    }
    const email = alertEmail(sub.email, items, unsubscribeToken(sub.id, deps.secret), utcDay(now), deps.site);
    const ok = await deps.send(email).catch(() => false);
    if (ok) {
      await deps.db.finishSend(sub.id, at, ids);
      s.sent++;
    } else {
      await refund(deps, sub.emailNorm);
      await deps.db.releaseSend(sub.id, at);
      s.sendFailed++;
    }
    if (deps.throttleMs) await sleep(deps.throttleMs);
  }
  return s;
}
