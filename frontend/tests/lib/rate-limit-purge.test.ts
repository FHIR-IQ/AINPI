// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ executeRaw: vi.fn() }));
vi.mock('@/lib/prisma', () => {
  const client = { $executeRaw: m.executeRaw };
  return { default: client, prisma: client };
});

import { PURGE_BATCH, purgeExpiredBuckets } from '@/lib/rate-limit';

beforeEach(() => m.executeRaw.mockReset());

describe('purgeExpiredBuckets', () => {
  it('deletes in batches through a LIMITed subquery until a batch comes back short', async () => {
    m.executeRaw.mockResolvedValueOnce(PURGE_BATCH).mockResolvedValueOnce(PURGE_BATCH).mockResolvedValueOnce(7);
    expect(await purgeExpiredBuckets(new Date('2026-12-18T00:00:00Z'))).toBe(2 * PURGE_BATCH + 7);
    expect(m.executeRaw).toHaveBeenCalledTimes(3);
    const sql = (m.executeRaw.mock.calls[0][0] as TemplateStringsArray).join('?');
    expect(sql).toMatch(/DELETE FROM rate_limit_buckets\s+WHERE id IN \(SELECT id FROM rate_limit_buckets WHERE expires_at < \? LIMIT \?\)/);
    expect(m.executeRaw.mock.calls[0][2]).toBe(PURGE_BATCH);
  });

  it('stops at the deadline and leaves the rest for the next run', async () => {
    m.executeRaw.mockResolvedValue(PURGE_BATCH);
    let t = 0;
    const n = await purgeExpiredBuckets(new Date(), { deadlineMs: 50, clock: () => (t += 60) });
    expect(n).toBe(PURGE_BATCH);
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
  });

  it('returns null on a database error', async () => {
    m.executeRaw.mockResolvedValueOnce(PURGE_BATCH).mockRejectedValueOnce(new Error('down'));
    expect(await purgeExpiredBuckets()).toBeNull();
  });
});
