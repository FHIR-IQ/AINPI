import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import ReadingsTable from '@/components/readings/ReadingsTable';
import ReleaseReadings from '@/components/readings/ReleaseReadings';
import { buildDirectoryReadings, type DqRow } from '@/lib/directory-readings';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';
import ReadingsPage from '@/app/readings/page';
import ReleaseReadingsPage from '@/app/readings/[release]/page';

// The pages' chrome is not under test here; their prose is.
vi.mock('@/components/Navbar', () => ({ default: () => null }));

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

describe('ReleaseReadings', () => {
  const build = (rows: DqRow[]) =>
    buildDirectoryReadings({ schema_version: 1, generated_at: '2026-12-19T17:22:48Z', rows });

  it('shows no detail for an error row, whatever its message quotes', () => {
    // Synthetic values: a 9-digit token and an SSN-shaped token.
    const data = build([
      row({
        status: 'error',
        value: null,
        numerator: null,
        denominator: null,
        detail: 'ValueError: could not parse npi=123456789 given=000-12-3456 count=123456789',
      }),
    ]);
    const { container } = render(<ReleaseReadings data={data} release="2026-08-20" />);
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/123456789|123,456,789|000-12-3456|ValueError/);
    expect(container.querySelector('details')).toBeNull();
    expect(text).toContain('Could not run');
  });

  it('drops the registry note from a good row, and the values it quotes', () => {
    const data = build([
      row({ detail: 'invalid=2 (previous release not measured: bad literal npi=123456789 at 000-12-3456)' }),
    ]);
    const { container } = render(<ReleaseReadings data={data} release="2026-08-20" />);
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/123456789|123,456,789|000-12-3456|previous release not measured/);
    expect(text).toContain('invalid');
  });

  it('withholds numerator and denominator with the value when the control failed', () => {
    const data = build([row({ status: 'control_failed', numerator: 98, denominator: 100, value: null })]);
    render(<ReleaseReadings data={data} release="2026-08-20" />);
    expect(screen.getByText('Control failed, value withheld')).toBeTruthy();
    expect(screen.getAllByText('withheld')).toHaveLength(2);
    expect(screen.queryByText('98')).toBeNull();
    expect(screen.queryByText('100')).toBeNull();
  });

  it("states the shown reading's own threshold, not the newest one", () => {
    const data = build([
      row({
        release_date: '2026-05-08',
        threshold: { op: '>=', value: 0.99, source_text: 'old expectation' },
        status: 'fail',
      }),
      row({ release_date: '2026-08-20' }),
    ]);
    const { container } = render(<ReleaseReadings data={data} release="2026-05-08" />);
    const text = container.textContent ?? '';
    expect(text).toContain('at least 99.0%');
    expect(text).toContain('Registered as: old expectation');
    expect(text).not.toContain('at least 99.9%');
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

  it('keeps the page prose free of judgment words and dashes', async () => {
    const pages = [
      render(<ReadingsPage />).container,
      ...(await Promise.all(
        dr.releases.map(async (r) => render(await ReleaseReadingsPage({ params: Promise.resolve({ release: r.release }) })).container),
      )),
    ];
    for (const c of pages) {
      const text = c.textContent ?? '';
      expect(text).toContain('passes no judgment');
      expect(text).not.toMatch(NO_JUDGMENT_WORDS);
      expect(text).not.toMatch(/\b(rank|ranks|ranked|ranking|certif(y|ies|ied))\b/i);
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
