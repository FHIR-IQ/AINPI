// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { loadWatchDigest, renderWatchHtml, renderWatchText } from '@/lib/watch-digest';

vi.mock('@/components/Navbar', () => ({ default: () => null }));

describe('watch digest section', () => {
  it('is empty while watch is off and never loads', async () => {
    const load = vi.fn();
    const c = await loadWatchDigest(false, load);
    expect(load).not.toHaveBeenCalled();
    expect(renderWatchText(c)).toBe('');
    expect(renderWatchHtml(c)).toBe('');
  });
  it('shows counts, and "unavailable" when the table cannot be read', async () => {
    const ok = await loadWatchDigest(true, async () => ({ addresses: 4, npis: 9, alertedLast7: 2 }));
    expect(renderWatchText(ok)).toMatch(/Confirmed addresses:\s+4/);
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
    expect(() => WatchPage({ searchParams: {} })).toThrow();
    process.env.WATCH_ENABLED = '1';
    expect(() => WatchPage({ searchParams: { npi: '1234567893' } })).not.toThrow();
    if (before === undefined) delete process.env.WATCH_ENABLED; else process.env.WATCH_ENABLED = before;
  });
});
