import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/' }));
vi.mock('@/lib/load-api-v1', () => ({ loadLandscape: () => null, loadConnectivityHeadline: () => null }));
vi.mock('@/lib/hub-feed', () => ({ loadHubFeed: () => ({ lead: { href: '/findings/x', title: 't', summary: 's' } }) }));
vi.mock('@/app/landscape/landscape-explorer', () => ({ default: () => null }));

describe('home page', () => {
  it('stays force-static', async () => {
    const mod = await import('@/app/page');
    expect(mod.dynamic).toBe('force-static');
  });
});
