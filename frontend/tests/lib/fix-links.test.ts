import { describe, expect, it } from 'vitest';
import { FIX_LINKS, type FixTarget } from '@/lib/fix-links';

const TARGETS: FixTarget[] = ['nppes', 'pecos', 'cms_npd', 'state_board', 'oig', 'sam', 'organization', 'practice'];

describe('FIX_LINKS', () => {
  it('fix links are https or null and have a checked_on date', () => {
    for (const t of TARGETS) {
      const l = FIX_LINKS[t];
      expect(l, t).toBeDefined();
      expect(l.label.length).toBeGreaterThan(0);
      expect(l.checked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (l.url !== null) expect(l.url).toMatch(/^https:\/\//);
    }
  });

  it('has no entry beyond the declared targets', () => {
    expect(Object.keys(FIX_LINKS).sort()).toEqual([...TARGETS].sort());
  });
});
