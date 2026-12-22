// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: { partnerApplication: { findMany: m.findMany } } }));
import { listPublicPartners } from '@/lib/partner-list';
beforeEach(() => vi.resetAllMocks());

it('reads only approved, opted-in rows, only name and type, once each', async () => {
  m.findMany.mockResolvedValue([
    { organization: 'Acme', orgType: 'payer' }, { organization: 'acme ', orgType: 'payer' }, { organization: 'B', orgType: 'app' },
  ]);
  expect(await listPublicPartners()).toEqual([{ organization: 'Acme', orgType: 'payer' }, { organization: 'B', orgType: 'app' }]);
  expect(m.findMany).toHaveBeenCalledWith({
    where: { status: 'approved', listPublicly: true },
    select: { organization: true, orgType: true },
    orderBy: { reviewedAt: 'asc' },
  });
});
it('is empty when the table cannot be read', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  m.findMany.mockRejectedValue(new Error('missing'));
  expect(await listPublicPartners()).toEqual([]);
  spy.mockRestore();
});
