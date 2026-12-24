import { describe, expect, it } from 'vitest';
import { outcomeShares, parsePlanComparison } from '@/lib/plan-comparison';

const plan = (over: Record<string, unknown> = {}) => ({
  slug: 'example', name: 'Example Plan', contracts: ['H0001'], index: 'https://example.org/{contract}/index.json',
  files_dated_from: '2026-12-01', files_dated_to: '2026-12-02',
  clinicians: 100, in_cms: 98, not_in_cms: 2, with_cms_org_role: 60,
  zip: { in_common: 30, none_in_common: 10, not_comparable: 60 },
  phone: { in_common: 20, none_in_common: 20, not_comparable: 60 },
  ...over,
});
const file = (plans: unknown) => ({ release_date: '2026-12-10', generated_at: '2026-12-24T15:00:00Z', commit_sha: 'abc1234', plans });

describe('parsePlanComparison', () => {
  it('lists plans alphabetically whatever order the file has', () => {
    const r = parsePlanComparison(file([plan({ slug: 'z', name: 'Zed' }), plan({ slug: 'a', name: 'alpha' })]));
    expect(r.plans.map((p) => p.name)).toEqual(['alpha', 'Zed']);
  });
  it('throws when no plan was read, so the page is never published empty', () => {
    expect(() => parsePlanComparison(file([]))).toThrow(/no plans/);
    expect(() => parsePlanComparison({})).toThrow(/no plans/);
  });
  it('throws when the outcomes do not add up to the clinicians', () => {
    expect(() => parsePlanComparison(file([plan({ zip: { in_common: 1, none_in_common: 1, not_comparable: 1 } })]))).toThrow(/zip/);
    expect(() => parsePlanComparison(file([plan({ not_in_cms: 5 })]))).toThrow(/not_in_cms/);
  });
  it('throws on a count that is missing or not a whole number', () => {
    expect(() => parsePlanComparison(file([plan({ with_cms_org_role: undefined })]))).toThrow(/with_cms_org_role/);
    expect(() => parsePlanComparison(file([plan({ clinicians: 1.5 })]))).toThrow(/clinicians/);
  });
  it('throws when a plan record carries a key this page does not know, such as an NPI list', () => {
    expect(() => parsePlanComparison(file([plan({ npis: ['1234567893'] })]))).toThrow(/npis/);
  });
});

describe('outcomeShares', () => {
  it('divides by the comparable clinicians only', () => {
    expect(outcomeShares({ in_common: 30, none_in_common: 10, not_comparable: 60 })).toEqual({
      comparable: 40, inCommon: '75.0%', none: '25.0%',
    });
  });
  it('gives no percentage when nothing is comparable', () => {
    expect(outcomeShares({ in_common: 0, none_in_common: 0, not_comparable: 5 })).toEqual({ comparable: 0, inCommon: null, none: null });
  });
});
