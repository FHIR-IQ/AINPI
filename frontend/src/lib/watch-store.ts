/**
 * The Prisma side of watch alerts: implements WatchDb (src/lib/watch-run.ts)
 * over the five tables created by prisma/sql/watch.sql. Never db:push them.
 *
 * Typed structurally, so this file compiles before `prisma generate` has seen
 * the models. Every conditional write (confirm, snapshot, send claim) is one
 * updateMany keyed on the value this run read, so overlapping runs cannot both
 * win.
 */
import { randomUUID } from 'node:crypto';

import { prisma } from '@/lib/prisma';
import type { WatchSnapshot } from '@/lib/watch';
import type { DeliverableRow, ReadCounts, SubscriptionRow, WatchDb } from '@/lib/watch-run';

type Where = Record<string, unknown>;
type Count = Promise<{ count: number }>;

interface Model<Row> {
  findUnique(a: { where: Where; select?: Where }): Promise<Row | null>;
  findMany(a: Where): Promise<Row[]>;
  create(a: { data: Where }): Promise<unknown>;
  createMany(a: { data: Where[]; skipDuplicates?: boolean }): Count;
  updateMany(a: { where: Where; data: Where }): Count;
  deleteMany(a: { where: Where }): Count;
  count(a?: { where: Where }): Promise<number>;
}

interface Tx {
  watchSubscription: Model<SubscriptionRow & { watches?: { pending: { id: string; npi: string; lines: unknown }[] }[] }>;
  watchNpi: Model<{ id: string; npi: string; addedAt: Date }>;
  watchSnapshot: Model<{ npi: string; snapshot: unknown; checkedAt: Date }>;
  watchPending: Model<{ id: string }>;
  watchRun: Model<{ ranAt: Date; checked: number; read: unknown }>;
  $queryRaw<T>(q: TemplateStringsArray, ...v: unknown[]): Promise<T>;
  $executeRaw(q: TemplateStringsArray, ...v: unknown[]): Promise<number>;
}

interface Db extends Tx {
  $transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

const db = (): Db => prisma as unknown as Db;

const SUB_SELECT = {
  id: true, email: true, emailNorm: true, confirmedAt: true, confirmSentAt: true,
  pendingNpis: true, unsubscribeTokenHash: true,
};

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002';
}

/** Confirmed subscriptions left with no watch (every NPI was removed). */
async function deleteEmptySubscriptions(t: Tx): Promise<number> {
  return t.$executeRaw`
    DELETE FROM watch_subscriptions s
    WHERE s.confirmed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM watch_npis w WHERE w.subscription_id = s.id)`;
}

async function deleteOrphanSnapshots(t: Tx): Promise<number> {
  return t.$executeRaw`
    DELETE FROM watch_snapshots s
    WHERE NOT EXISTS (SELECT 1 FROM watch_npis w WHERE w.npi = s.npi)`;
}

export function prismaWatchDb(): WatchDb {
  return {
    findByEmailNorm: (emailNorm) => db().watchSubscription.findUnique({ where: { emailNorm }, select: SUB_SELECT }),
    findByConfirmHash: (hash) =>
      db().watchSubscription.findUnique({ where: { confirmTokenHash: hash }, select: SUB_SELECT }),
    findById: (id) => db().watchSubscription.findUnique({ where: { id }, select: SUB_SELECT }),

    async createSubscription(r) {
      await db().watchSubscription.create({ data: { ...r, pendingNpis: r.pendingNpis } });
    },

    async replacePending(id, d) {
      const { count } = await db().watchSubscription.updateMany({
        where: { id, confirmedAt: null },
        data: { email: d.email, confirmTokenHash: d.confirmTokenHash, pendingNpis: d.pendingNpis, confirmSentAt: d.confirmSentAt },
      });
      return count > 0;
    },

    async deleteSubscription(id) {
      await db().watchSubscription.deleteMany({ where: { id } });
    },

    activate(id, confirmTokenHash, npis, at) {
      return db().$transaction(async (tx) => {
        const { count } = await tx.watchSubscription.updateMany({
          where: { id, confirmTokenHash, confirmedAt: null },
          // The token hash stays, so a second click (or a link scanner's first) reads "already confirmed".
          data: { confirmedAt: at, pendingNpis: [] },
        });
        if (count === 0) return false;
        if (npis.length) {
          await tx.watchNpi.createMany({
            data: npis.map((npi) => ({ id: randomUUID(), subscriptionId: id, npi, addedAt: at })),
            skipDuplicates: true,
          });
        }
        return true;
      });
    },

    async counts() {
      const addresses = await db().watchSubscription.count({ where: { confirmedAt: { not: null } } });
      const rows = await db().$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT npi)::int AS n FROM watch_npis`;
      return { addresses, npis: Number(rows[0]?.n ?? 0) };
    },

    async watchedAmong(npis) {
      const rows = await db().watchNpi.findMany({ where: { npi: { in: npis } }, distinct: ['npi'], select: { npi: true } });
      return rows.length;
    },

    async unsubscribe(id) {
      await db().$transaction(async (tx) => {
        await tx.watchSubscription.deleteMany({ where: { id } }); // watches and queued changes cascade
        await deleteOrphanSnapshots(tx);
      });
    },

    async cleanup(before) {
      const { count } = await db().watchSubscription.deleteMany({
        where: { confirmedAt: null, confirmSentAt: { lt: before } },
      });
      await deleteEmptySubscriptions(db());
      const orphans = await deleteOrphanSnapshots(db());
      return { expired: count, orphans };
    },

    async watchedNpis() {
      const rows = await db().watchNpi.findMany({ distinct: ['npi'], select: { npi: true } });
      return rows.map((r) => r.npi);
    },

    async dropNpis(npis) {
      return db().$transaction(async (tx) => {
        const { count } = await tx.watchNpi.deleteMany({ where: { npi: { in: npis } } });
        await tx.watchSnapshot.deleteMany({ where: { npi: { in: npis } } });
        await deleteEmptySubscriptions(tx);
        return count;
      });
    },

    async npisToCheck(limit, exclude) {
      const rows = await db().$queryRaw<{ npi: string; snapshot: unknown; checked_at: Date | null }[]>`
        SELECT w.npi, s.snapshot, s.checked_at
        FROM (SELECT DISTINCT npi FROM watch_npis) w
        LEFT JOIN watch_snapshots s ON s.npi = w.npi
        WHERE NOT (w.npi = ANY(${exclude}::text[]))
        ORDER BY s.checked_at ASC NULLS FIRST, w.npi
        LIMIT ${limit}`;
      return rows.map((r) => ({
        npi: r.npi,
        snapshot: isSnapshot(r.snapshot) ? r.snapshot : null,
        checkedAt: r.checked_at,
      }));
    },

    async saveCheck(npi, snapshot, prevCheckedAt, at, queue) {
      try {
        return await db().$transaction(async (tx) => {
          if (prevCheckedAt === null) {
            // A concurrent first check fails the insert (P2002) and rolls back the whole write.
            await tx.watchSnapshot.create({ data: { npi, snapshot, takenAt: at, checkedAt: at } });
          } else {
            const { count } = await tx.watchSnapshot.updateMany({
              where: { npi, checkedAt: prevCheckedAt },
              data: { snapshot, checkedAt: at },
            });
            if (count === 0) return false;
          }
          if (queue.length) {
            await tx.watchPending.createMany({ data: queue.map((r) => ({ id: randomUUID(), ...r })) });
          }
          return true;
        });
      } catch (e) {
        if (isUniqueViolation(e)) return false;
        throw e;
      }
    },

    watchesOf: (npi) => db().watchNpi.findMany({ where: { npi }, select: { id: true, addedAt: true } }),

    async deliverable(limit, held) {
      const order = await db().$queryRaw<{ id: string }[]>`
        SELECT s.id
        FROM watch_subscriptions s
        JOIN watch_npis w ON w.subscription_id = s.id
        JOIN watch_pending p ON p.watch_id = w.id
        WHERE s.confirmed_at IS NOT NULL
          AND NOT (p.npi = ANY(${held}::text[]))
        GROUP BY s.id
        ORDER BY MIN(p.detected_at), s.id
        LIMIT ${limit}`;
      if (!order.length) return [];
      const ids = order.map((r) => r.id);
      const subs = await db().watchSubscription.findMany({
        where: { id: { in: ids } },
        select: { id: true, email: true, emailNorm: true, watches: { select: { pending: { select: { id: true, npi: true, lines: true } } } } },
      });
      const byId = new Map(subs.map((s) => [s.id, s]));
      const out: DeliverableRow[] = [];
      for (const id of ids) {
        const s = byId.get(id);
        if (!s) continue;
        out.push({ id: s.id, email: s.email, emailNorm: s.emailNorm, pending: (s.watches ?? []).flatMap((w) => w.pending) });
      }
      return out;
    },

    async claimSend(id, at, expiredBefore) {
      const { count } = await db().watchSubscription.updateMany({
        where: { id, confirmedAt: { not: null }, OR: [{ sendClaimedAt: null }, { sendClaimedAt: { lt: expiredBefore } }] },
        data: { sendClaimedAt: at },
      });
      return count === 1;
    },

    async finishSend(id, at, pendingIds) {
      await db().$transaction(async (tx) => {
        if (pendingIds.length) await tx.watchPending.deleteMany({ where: { id: { in: pendingIds } } });
        await tx.watchSubscription.updateMany({
          where: { id, sendClaimedAt: at },
          data: { lastSentAt: at, sendClaimedAt: null },
        });
      });
    },

    async releaseSend(id, at) {
      await db().watchSubscription.updateMany({ where: { id, sendClaimedAt: at }, data: { sendClaimedAt: null } });
    },

    async recordRun(at, checked, read) {
      await db().watchRun.create({ data: { id: randomUUID(), ranAt: at, checked, read } });
      await db().watchRun.deleteMany({ where: { ranAt: { lt: new Date(at.getTime() - 60 * 86_400_000) } } });
    },

    lastRun: () => loadLastRun(),
  };
}

function isSnapshot(v: unknown): v is WatchSnapshot {
  return typeof v === 'object' && v !== null && (v as { v?: unknown }).v === 1;
}

/** The newest recorded run, or null before any (or when it cannot be read). */
export async function loadLastRun(): Promise<{ at: Date; checked: number; read: Partial<ReadCounts> } | null> {
  const rows = await db().watchRun.findMany({ orderBy: { ranAt: 'desc' }, take: 1, select: { ranAt: true, checked: true, read: true } });
  const r = rows[0];
  if (!r) return null;
  const read = r.read && typeof r.read === 'object' && !Array.isArray(r.read) ? (r.read as Partial<ReadCounts>) : {};
  return { at: r.ranAt, checked: r.checked, read };
}

/** Counts for the weekly digest. Counts only. */
export async function loadWatchCounts(now = new Date()): Promise<{
  addresses: number; npis: number; alertedLast7: number;
  lastRun: { at: Date; checked: number; read: Partial<ReadCounts> } | null;
}> {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const d = db();
  const addresses = await d.watchSubscription.count({ where: { confirmedAt: { not: null } } });
  const alertedLast7 = await d.watchSubscription.count({ where: { lastSentAt: { gte: since } } });
  const rows = await d.$queryRaw<{ n: number }[]>`SELECT COUNT(DISTINCT npi)::int AS n FROM watch_npis`;
  const lastRun = await loadLastRun().catch(() => null);
  return { addresses, npis: Number(rows[0]?.n ?? 0), alertedLast7, lastRun };
}
