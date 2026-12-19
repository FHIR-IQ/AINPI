// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  bump: vi.fn(),
  peekBucket: vi.fn(),
  getSuppressionState: vi.fn(),
  loadLastRun: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({ bump: m.bump, peekBucket: m.peekBucket }));
vi.mock('@/lib/suppression', () => ({ getSuppressionState: m.getSuppressionState }));
vi.mock('@/lib/watch-store', () => ({ loadLastRun: m.loadLastRun, prismaWatchDb: () => ({}) }));
vi.mock('@/lib/admin-email', () => ({
  sendWatchAdminAlert: vi.fn(async () => {}),
  sendWatchCapAlert: vi.fn(async () => {}),
  sendWatchEmail: vi.fn(async () => true),
}));
vi.mock('@/lib/exclusions-index', () => ({ lookupExclusions: vi.fn() }));
vi.mock('@/lib/provider-digest', () => ({ DIGEST_RELEASES: ['2026-12-10'], lookupDigest: vi.fn() }));
vi.mock('@/lib/roster-sources', () => ({ fetchNppes: vi.fn() }));

import { confirmDeps, currentSources, mailGates, subscribeDeps } from '@/lib/watch-deps';

const FULL = '1234567893'; // synthetic, check-digit-valid
const UNVERIFIED = '1234567802';

beforeEach(() => {
  vi.resetAllMocks();
  m.bump.mockResolvedValue(1);
  m.peekBucket.mockResolvedValue(0);
  m.loadLastRun.mockResolvedValue(null);
  m.getSuppressionState.mockResolvedValue({ set: new Set([FULL, UNVERIFIED]), orgSet: new Set([FULL]), dbRows: 2 });
});

describe('watch-deps wiring', () => {
  it('sign-up and confirm drop only full-force removals (orgSet); unverified ones are held, not dropped', async () => {
    const s = await subscribeDeps('secret');
    const c = await confirmDeps();
    for (const d of [s!, c!]) {
      expect(d.removed.has(FULL)).toBe(true);
      expect(d.removed.has(UNVERIFIED)).toBe(false);
    }
  });

  it('both return null when the removal table cannot be read', async () => {
    m.getSuppressionState.mockResolvedValue({ set: new Set(), orgSet: new Set(), dbRows: null });
    expect(await subscribeDeps('secret')).toBeNull();
    expect(await confirmDeps()).toBeNull();
  });

  it('no rate-limit bucket id carries the address', async () => {
    const g = mailGates('secret');
    await g.mailOnce('someone.private@example.org');
    await g.refundMail('someone.private@example.org');
    await g.reserveEmail();
    await g.refundEmail();
    const s = await subscribeDeps('secret');
    await s!.peekNew();
    await s!.peekEmail();
    await s!.reserveNew();
    await s!.refundNew();
    const ids = [...m.bump.mock.calls.map((c) => String(c[0])), ...m.peekBucket.mock.calls.map((c) => String(c[0]))];
    expect(ids.length).toBeGreaterThan(5);
    for (const id of ids) expect(id).not.toMatch(/someone|private|example|@/);
    expect(ids.some((id) => /^watch:mailto:[0-9a-f]{24}:d:\d{4}-\d{2}-\d{2}$/.test(id))).toBe(true);
    // reserveNew and refundNew move the same counter by one each way.
    const news = m.bump.mock.calls.filter((c) => String(c[0]).startsWith('watch:new:d:'));
    expect(news.map((c) => c[1])).toEqual([1, -1]);
  });

  it('peeks read without consuming: false at the ceiling, true below it or when the counter cannot be read', async () => {
    const s = await subscribeDeps('secret');
    m.peekBucket.mockResolvedValue(50); // default WATCH_DAILY_CEILING
    expect(await s!.peekNew()).toBe(false);
    m.peekBucket.mockResolvedValue(300); // MAX_EMAILS_PER_DAY
    expect(await s!.peekEmail()).toBe(false);
    m.peekBucket.mockResolvedValue(49);
    expect(await s!.peekNew()).toBe(true);
    // Unreadable: the peek lets the request through; mailOnce then fails closed and nothing is sent.
    m.peekBucket.mockResolvedValue(null);
    expect(await s!.peekNew()).toBe(true);
    expect(await s!.peekEmail()).toBe(true);
    expect(m.bump).not.toHaveBeenCalled();
  });

  it('currentSources: every source before any run or when the run table cannot be read; else what the last run read', async () => {
    expect(await currentSources()).toHaveLength(9);
    m.loadLastRun.mockRejectedValue(new Error('relation "watch_runs" does not exist'));
    expect(await currentSources()).toHaveLength(9);
    m.loadLastRun.mockResolvedValue({ at: new Date(), checked: 3, read: { leie: 3, sam: 3, nppes: 0 } });
    expect(await currentSources()).toEqual(['directory', 'leie', 'sam']);
  });
});
