/**
 * Production wiring for watch alerts: the shared counter, Resend, the
 * removal list and the cheap sources, handed to the flows in watch-run.ts.
 * The routes and the cron build their deps here; tests build their own.
 */
import { sendWatchCapAlert, sendWatchEmail } from '@/lib/admin-email';
import { lookupExclusions } from '@/lib/exclusions-index';
import { DIGEST_RELEASES, lookupDigest } from '@/lib/provider-digest';
import { bump } from '@/lib/rate-limit';
import { fetchNppes } from '@/lib/roster-sources';
import { getSuppressionState } from '@/lib/suppression';
import {
  MAX_ACTIVE_ADDRESSES,
  MAX_EMAILS_PER_DAY,
  MAX_WATCHED_NPIS,
  type WatchCap,
} from '@/lib/watch';
import type { CheckDeps, ConfirmDeps, MailGates, SubscribeDeps } from '@/lib/watch-run';
import { createShardReader, scrubDigest } from '@/lib/watch-sources';
import { prismaWatchDb } from '@/lib/watch-store';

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

export function mailGates(): MailGates {
  return {
    // Fails closed: with the counter unreadable, nothing is sent.
    async mailOnce(emailNorm) {
      const n = await bump(`watch:mailto:${emailNorm}:d:${utcDay()}`, 1, TWO_DAYS_MS);
      return n === 1;
    },
    async refundMail(emailNorm) {
      await bump(`watch:mailto:${emailNorm}:d:${utcDay()}`, -1, TWO_DAYS_MS);
    },
    async reserveEmail() {
      const n = await bump(`watch:mail:d:${utcDay()}`, 1, TWO_DAYS_MS);
      if (n === null) return false;
      if (n <= MAX_EMAILS_PER_DAY) return true;
      await capAlert('emails', MAX_EMAILS_PER_DAY);
      return false;
    },
  };
}

export function watchCapAlert(cap: WatchCap): Promise<void> {
  return capAlert(cap, CAP_LIMIT[cap]);
}

export async function subscribeDeps(secret: string): Promise<SubscribeDeps> {
  const { set } = await getSuppressionState();
  const ceiling = WATCH_DAILY_CEILING();
  return {
    db: prismaWatchDb(),
    send: sendWatchEmail,
    suppressed: set,
    ...mailGates(),
    async reserveNew() {
      const n = await bump(`watch:new:d:${utcDay()}`, 1, TWO_DAYS_MS);
      if (n === null || n <= ceiling) return true;
      await capAlert('signups', ceiling);
      return false;
    },
    capAlert: watchCapAlert,
    secret,
  };
}

export async function confirmDeps(): Promise<ConfirmDeps> {
  const { set } = await getSuppressionState();
  return { db: prismaWatchDb(), suppressed: set, capAlert: watchCapAlert };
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
    secret,
    ...mailGates(),
    throttleMs: 550,
  };
}
