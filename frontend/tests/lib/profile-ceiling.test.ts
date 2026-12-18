import { describe, expect, it, vi } from 'vitest';
import { createProfileCeiling } from '@/lib/profile-ceiling';

function make(ceiling: number, bump: (id: string, u: number, t: number) => Promise<number | null>) {
  const alert = vi.fn(async () => {});
  const allow = createProfileCeiling({ bump, ceiling, now: () => new Date('2026-12-18T23:59:00Z'), alert });
  return { allow, alert };
}

describe('profile query ceiling', () => {
  it('allows up to the ceiling and refuses the next one', async () => {
    let n = 0;
    const { allow } = make(3, async () => ++n);
    expect([await allow(), await allow(), await allow(), await allow()]).toEqual([true, true, true, false]);
  });

  it('alerts exactly once across ceiling+1 .. ceiling+5', async () => {
    let n = 0;
    const { allow, alert } = make(3, async () => ++n);
    for (let i = 0; i < 8; i++) await allow();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(3);
  });

  it('allows when the counter cannot be read', async () => {
    const { allow, alert } = make(3, async () => null);
    expect(await allow()).toBe(true);
    expect(alert).not.toHaveBeenCalled();
  });

  it('counts per UTC day for 26 hours', async () => {
    const bump = vi.fn(async () => 1);
    const { allow } = make(3, bump);
    await allow();
    expect(bump).toHaveBeenCalledWith('profile-bq:d:2026-12-18', 1, 26 * 3600 * 1000);
  });

  it('a failing alert does not change the answer', async () => {
    const allow = createProfileCeiling({
      bump: async () => 4, ceiling: 3, now: () => new Date(), alert: async () => { throw new Error('x'); },
    });
    expect(await allow()).toBe(false);
  });
});
