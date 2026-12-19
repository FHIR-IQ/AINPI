// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ prisma: {} as Record<string, unknown> }));
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }));

import { prismaWatchDb } from '@/lib/watch-store';

const A = '1234567893'; // synthetic, check-digit-valid

describe('watch-store against a stub Prisma (the real SQL is not run here)', () => {
  it('saveCheck writes the snapshot and the queue on one transaction client; a failed queue write fails the whole call', async () => {
    const order: string[] = [];
    const tx = {
      watchSnapshot: { updateMany: vi.fn(async () => { order.push('snapshot'); return { count: 1 }; }) },
      watchPending: { createMany: vi.fn(async () => { order.push('queue'); throw new Error('queue write failed'); }) },
    };
    const outside = { watchSnapshot: { updateMany: vi.fn() }, watchPending: { createMany: vi.fn() } };
    Object.assign(m.prisma, outside, { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) });
    const at = new Date('2026-12-18T06:37:00Z');
    await expect(
      prismaWatchDb().saveCheck(A, { v: 1 }, new Date('2026-12-17T06:37:00Z'), at, [{ watchId: 'w', npi: A, lines: ['x'], detectedAt: at }]),
    ).rejects.toThrow('queue write failed');
    expect(order).toEqual(['snapshot', 'queue']);
    expect(outside.watchSnapshot.updateMany).not.toHaveBeenCalled();
    expect(outside.watchPending.createMany).not.toHaveBeenCalled();
  });

  it('cleanup deletes only confirmed subscriptions left with no watch', async () => {
    const sql: string[] = [];
    Object.assign(m.prisma, {
      watchSubscription: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => { sql.push(strings.join('?')); return 0; }),
    });
    await prismaWatchDb().cleanup(new Date());
    const empties = sql.find((q) => /DELETE FROM watch_subscriptions/.test(q));
    expect(empties).toMatch(/confirmed_at IS NOT NULL/);
    expect(empties).toMatch(/NOT EXISTS \(SELECT 1 FROM watch_npis/);
  });

  it('deliverable leaves out queued lines of held NPIs in the query itself', async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    Object.assign(m.prisma, {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => { calls.push({ sql: strings.join('?'), values }); return []; }),
    });
    expect(await prismaWatchDb().deliverable(300, [A])).toEqual([]);
    expect(calls[0].sql).toMatch(/NOT \(p\.npi = ANY\(\?::text\[\]\)\)/);
    expect(calls[0].values).toEqual([[A], 300]);
  });
});
