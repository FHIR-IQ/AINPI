// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { loadWatchDigest, renderWatchHtml, renderWatchText } from '@/lib/watch-digest';

vi.mock('@/components/Navbar', () => ({ default: () => null }));
vi.mock('@/lib/watch-deps', () => ({ currentSources: async () => ['directory', 'leie'] }));

describe('watch digest section', () => {
  it('is empty while watch is off and never loads', async () => {
    const load = vi.fn();
    const c = await loadWatchDigest(false, load);
    expect(load).not.toHaveBeenCalled();
    expect(renderWatchText(c)).toBe('');
    expect(renderWatchHtml(c)).toBe('');
  });
  it('shows counts, and "unavailable" when the table cannot be read', async () => {
    const ok = await loadWatchDigest(true, async () => ({ addresses: 4, npis: 9, alertedLast7: 2, lastRun: null }));
    expect(renderWatchText(ok)).toMatch(/Confirmed addresses:\s+4/);
    expect(renderWatchText(ok)).toMatch(/Last run:\s+none recorded/);
    const run = await loadWatchDigest(true, async () => ({
      addresses: 4, npis: 9, alertedLast7: 2,
      lastRun: { at: new Date('2026-12-18T06:37:00Z'), checked: 9, read: { directory: 0, leie: 9, sam: 9, nppes: 8 } },
    }));
    expect(renderWatchText(run)).toMatch(/2026-12-18 06:37 UTC, 9 NPIs checked/);
    expect(renderWatchText(run)).toMatch(/directory 0, nppes 8, leie 9, sam 9, or 0, ar 0/);
    expect(renderWatchHtml(run)).toContain('Last run, read from ar (0 = not compared)');
    const bad = await loadWatchDigest(true, async () => { throw new Error('relation does not exist'); });
    expect(renderWatchText(bad)).toMatch(/unavailable: Error/);
  });
});

describe('/watch page', () => {
  it('is not found unless WATCH_ENABLED=1, and is noindex', async () => {
    const { default: WatchPage, metadata } = await import('@/app/watch/page');
    expect(metadata.robots).toEqual({ index: false, follow: false });
    const before = process.env.WATCH_ENABLED;
    delete process.env.WATCH_ENABLED;
    await expect(WatchPage({ searchParams: Promise.resolve({}) })).rejects.toThrow();
    process.env.WATCH_ENABLED = '1';
    await expect(WatchPage({ searchParams: Promise.resolve({ npi: '1234567893' }) })).resolves.toBeTruthy();
    if (before === undefined) delete process.env.WATCH_ENABLED; else process.env.WATCH_ENABLED = before;
  });
});
