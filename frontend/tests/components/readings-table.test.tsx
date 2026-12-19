import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import ReadingsTable from '@/components/readings/ReadingsTable';
import ReleaseReadings from '@/components/readings/ReleaseReadings';
import { buildDirectoryReadings, type DqRow } from '@/lib/directory-readings';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';

function row(overrides: Partial<DqRow>): DqRow {
  return {
    rule_id: 'npi-check-digit',
    rule_version: 1,
    hypotheses: ['H9'],
    relation: 'implements',
    measure: 'npi-validation-failures',
    severity: 'expect',
    threshold: { op: '>=', value: 0.999, source_text: 'NPI structural validity is at least 99.9%' },
    numerator: 98,
    denominator: 100,
    value: 0.98,
    status: 'fail',
    detail: 'invalid=2',
    release_date: '2026-08-20',
    git_sha: 'f499e8a',
    run_at: '2026-12-19T17:11:08Z',
    superseded_by: null,
    ...overrides,
  };
}

const NO_JUDGMENT_WORDS = /\b(scor(e|es|ed|ing)|grades?|ratings?)\b/i;

describe('ReadingsTable', () => {
  const data = buildDirectoryReadings({
    schema_version: 1,
    generated_at: '2026-12-19T17:22:48Z',
    rows: [
      row({ rule_id: 'ssn-exposures', measure: 'ssn-exposures', threshold: null, status: 'recorded', numerator: 0, value: 0, release_date: '2026-05-08' }),
      row({ rule_id: 'ssn-exposures', measure: 'ssn-exposures', threshold: null, status: 'recorded', numerator: 0, value: 0 }),
      row({}),
    ],
  });

  it('labels a missing cell Not measured, hatched, and never 0', () => {
    render(<ReadingsTable data={data} />);
    const cells = screen.getAllByTestId('not-measured');
    expect(cells).toHaveLength(1);
    expect(cells[0].textContent).toBe('Not measured');
    const td = cells[0].closest('td')!;
    expect(td.textContent).not.toMatch(/\d/);
    expect(td.getAttribute('style')).toMatch(/repeating-linear-gradient/);
    // The row it sits in is npi-check-digit, in the 2026-05-08 column.
    const tr = td.closest('tr')!;
    expect(within(tr).getByRole('rowheader').textContent).toContain('npi-check-digit');
  });

  it('states the threshold in the row label and the status in words', () => {
    render(<ReadingsTable data={data} />);
    expect(screen.getByText(/Expected: at least 99\.9%\./)).toBeTruthy();
    expect(screen.getByText('Fail')).toBeTruthy();
    // A measured zero is printed as a count, distinct from not measured.
    expect(screen.getAllByText('0').length).toBeGreaterThan(0);
  });
});

describe('rendered copy on the committed readings', () => {
  const dr = loadDirectoryReadings()!;

  it('never calls a reading a score, grade or rating', () => {
    const { container } = render(<ReadingsTable data={dr} />);
    expect(container.textContent).not.toMatch(NO_JUDGMENT_WORDS);
    for (const r of dr.releases) {
      const { container: c } = render(<ReleaseReadings data={dr} release={r.release} />);
      expect(c.textContent, r.release).not.toMatch(NO_JUDGMENT_WORDS);
      expect(c.textContent).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
