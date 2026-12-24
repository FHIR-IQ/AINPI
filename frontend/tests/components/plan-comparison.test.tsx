import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PlanComparison from '@/components/PlanComparison';
import { parsePlanComparison } from '@/lib/plan-comparison';

const data = parsePlanComparison({
  release_date: '2026-12-10', generated_at: '2026-12-24T15:00:00Z', commit_sha: 'abc1234',
  plans: [{
    slug: 'example', name: 'Example Plan', contracts: ['H0001', 'H0002'], index: 'https://example.org/{contract}/index.json',
    files_dated_from: '2026-12-01', files_dated_to: '2026-12-02', clinicians: 1000, in_cms: 998, not_in_cms: 2,
    with_cms_org_role: 600, zip: { in_common: 300, none_in_common: 100, not_comparable: 600 },
    phone: { in_common: 0, none_in_common: 0, not_comparable: 1000 },
  }],
});

describe('PlanComparison', () => {
  const { container } = render(<PlanComparison data={data} />);
  const text = container.textContent ?? '';

  it('names the plan with its file dates and contracts', () => {
    for (const s of ['Example Plan', '2026-12-01', '2026-12-02', 'H0001', 'H0002', '2026-12-10']) expect(text).toContain(s);
  });
  it('shows all three outcomes beside the percentage and its denominator', () => {
    for (const s of ['300', '100', '600', '75.0%', '25.0%', '400']) expect(text).toContain(s);
  });
  it('prints no percentage when nothing is comparable', () => {
    expect(text).toContain('No clinician could be compared');
    expect(text).not.toMatch(/NaN|Infinity/);
  });
  it('says neither side is shown to be wrong, and how to send a correction', () => {
    expect(text).toContain('does not show which side is wrong');
    // Rendered again: cleanup empties the shared container after the first test.
    const { container: c } = render(<PlanComparison data={data} />);
    expect(c.querySelector('a[href*="issues/new"]')).not.toBeNull();
    expect(c.querySelector('a[href^="mailto:"]')).not.toBeNull();
  });
  it('uses no judgment words, compliance claims or long dashes', () => {
    expect(text).not.toMatch(/\b(score|scores|scored|grade|grades|rating|rank|ranks|ranked|ranking|accuracy|accurate|noncompliant|violation|error rate)\b/i);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
