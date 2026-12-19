/**
 * Production wiring for watch alerts: the shared counter, Resend, the
 * removal list and the cheap sources, handed to the flows in watch-run.ts.
 * The routes and the cron build their deps here; tests build their own.
 *
 * Rate-limit bucket ids never hold an email address: the address is replaced
 * by addressKey() (a truncated HMAC over the watch secret).
 */
import { sendWatchAdminAlert, sendWatchCapAlert, sendWatchEmail } from '@/lib/admin-email';
import { lookupExclusions } from '@/lib/exclusions-index';
import { DIGEST_RELEASES, lookupDigest } from '@/lib/provider-digest';
import { bump, peekBucket } from '@/lib/rate-limit';
import { fetchNppes } from '@/lib/roster-sources';
import { getSuppressionState } from '@/lib/suppression';
import {
  MAX_ACTIVE_ADDRESSES,
  MAX_EMAILS_PER_DAY,
  MAX_WATCHED_NPIS,
  addressKey,
  watchedSources,
  type WatchCap,
  type WatchSourceKey,
} from '@/lib/watch';
import type { CheckDeps, ConfirmDeps, MailGates, SubscribeDeps } from '@/lib/watch-run';
import { createShardReader, scrubDigest } from '@/lib/watch-sources';
import { loadLastRun, prismaWatchDb } from '@/lib/watch-store';

const TWO_DAYS_MS = 172_800_000;

/** New addresses a UTC day, across everyone. */
export const WATCH_DAILY_CEILING = (): number => {
  const n = Number(process.env.WATCH_DAILY_CEILING ?? 50);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 50;
};

export const utcDay = (d = new Date()): string => d.toISOString().slice(0, 10);

const CAP_LIMIT: Record<WatchCap, number> = {
  addresses: MAX_ACTIVE_ADDRESSES,
  npis: MAX_WATCHED_NPIS,
  emails: MAX_EMAILS_PER_DAY,
};

/** One admin alert per cap per UTC day. */
async function capAlert(cap: WatchCap | 'signups', limit: number): Promise<void> {
  const n = await bump(`watch:cap-alert:${cap}:d:${utcDay()}`, 1, TWO_DAYS_MS);
  if (n === 1) await sendWatchCapAlert(cap, limit).catch(() => {});
}

const mailKey = (emailNorm: string, secret: string) => `watch:mailto:${addressKey(emailNorm, secret)}:d:${utcDay()}`;
const emailCapKey = () => `watch:mail:d:${utcDay()}`;
const newKey = () => `watch:new:d:${utcDay()}`;

export function mailGates(secret: string): MailGates {
  return {
    // Fails closed: with the counter unreadable, nothing is sent.
    async mailOnce(emailNorm) {
      return (await bump(mailKey(emailNorm, secret), 1, TWO_DAYS_MS)) === 1;
    },
    async refundMail(emailNorm) {
      await bump(mailKey(emailNorm, secret), -1, TWO_DAYS_MS);
    },
    async reserveEmail() {
      const n = await bump(emailCapKey(), 1, TWO_DAYS_MS);
      if (n === null) return false;
      if (n <= MAX_EMAILS_PER_DAY) return true;
      await capAlert('emails', MAX_EMAILS_PER_DAY);
      return false;
    },
    async refundEmail() {
      await bump(emailCapKey(), -1, TWO_DAYS_MS);
    },
  };
}

export function watchCapAlert(cap: WatchCap): Promise<void> {
  return capAlert(cap, CAP_LIMIT[cap]);
}

/** The sources the last run read, for the page and the confirmation email; every source before any run. */
export async function currentSources(): Promise<WatchSourceKey[]> {
  const last = await loadLastRun().catch(() => null);
  return watchedSources(last ? last.read : null);
}

/** Null when the removal table cannot be read: the route then answers 503. */
export async function subscribeDeps(secret: string): Promise<SubscribeDeps | null> {
  const { orgSet, dbRows } = await getSuppressionState();
  if (dbRows === null) return null;
  const ceiling = WATCH_DAILY_CEILING();
  return {
    db: prismaWatchDb(),
    send: sendWatchEmail,
    removed: orgSet,
    ...mailGates(secret),
    async peekNew() {
      const n = await peekBucket(newKey());
      return n === null || n < ceiling;
    },
    async peekEmail() {
      const n = await peekBucket(emailCapKey());
      return n === null || n < MAX_EMAILS_PER_DAY;
    },
    async reserveNew() {
      const n = await bump(newKey(), 1, TWO_DAYS_MS);
      if (n === null || n <= ceiling) return true;
      await capAlert('signups', ceiling);
      return false;
    },
    async refundNew() {
      await bump(newKey(), -1, TWO_DAYS_MS);
    },
    capAlert: watchCapAlert,
    secret,
    sources: await currentSources(),
  };
}

/** Null when the removal table cannot be read: the route then answers 503. */
export async function confirmDeps(): Promise<ConfirmDeps | null> {
  const { orgSet, dbRows } = await getSuppressionState();
  if (dbRows === null) return null;
  return { db: prismaWatchDb(), removed: orgSet, capAlert: watchCapAlert };
}

export function checkDeps(secret: string): CheckDeps {
  const shard = createShardReader({ env: process.env, fetch });
  return {
    db: prismaWatchDb(),
    suppression: getSuppressionState,
    exclusions: lookupExclusions,
    shard,
    nppes: fetchNppes,
    // Scrubbed exactly as the profile scrubs it, with the removal lists as they are now.
    digest: async (npi) => {
      const d = await lookupDigest(npi);
      if (!d.checked) return d;
      const { set, orgSet, dbRows } = await getSuppressionState();
      return scrubDigest(d, set, dbRows === null ? null : orgSet);
    },
    releases: DIGEST_RELEASES,
    send: sendWatchEmail,
    capAlert: watchCapAlert,
    async adminAlert(key, text, ttlMs) {
      const n = await bump(`watch:alert:${key}`, 1, ttlMs);
      if (n === 1) await sendWatchAdminAlert(text).catch(() => {});
    },
    secret,
    ...mailGates(secret),
    throttleMs: 550,
  };
}
