import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RULE_TITLES,
  TITLES_NOT_FROM_DOCSTRING,
  buildDirectoryReadings,
  changeFromPrevious,
  citationLine,
  formatChange,
  formatPercent,
  formatReadingValue,
  getReading,
  parseDetail,
  readingDetail,
  releaseHref,
  commitHref,
  type DqResults,
  type DqRow,
} from '@/lib/directory-readings';
import { loadDirectoryReadings } from '@/lib/load-directory-readings';

function row(overrides: Partial<DqRow>): DqRow {
  return {
    rule_id: 'endpoint-org-linkage',
    rule_version: 1,
    hypotheses: ['H50'],
    relation: 'implements',
    measure: 'endpoint-org-linkage',
    severity: 'monitor',
    threshold: null,
    numerator: 10,
    denominator: 100,
    value: 0.1,
    status: 'recorded',
    detail: 'with_reference=12',
    release_date: '2026-05-08',
    git_sha: 'f499e8a2e49437883a2f799752e10cca68308679',
    run_at: '2026-12-19T17:06:02Z',
    superseded_by: null,
    ...overrides,
  };
}

function results(rows: DqRow[]): DqResults {
  return { schema_version: 1, generated_at: '2026-12-19T17:22:48Z', rows };
}

describe('buildDirectoryReadings', () => {
  it('excludes superseded rows', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ release_date: '2026-05-08', numerator: 99, value: 0.99, superseded_by: '1@2026-12-19T17:11:08Z' }),
        row({ release_date: '2026-05-08', numerator: 10, value: 0.1 }),
        // A release that has only a superseded row is not a release here.
        row({ release_date: '2026-04-09', superseded_by: '1@x' }),
      ]),
    );
    expect(dr.releases.map((r) => r.release)).toEqual(['2026-05-08']);
    expect(getReading(dr, 'endpoint-org-linkage', '2026-05-08')?.numerator).toBe(10);
  });

  it('reads a missing rule and release as not measured (null), never 0', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ rule_id: 'a-rule', release_date: '2026-05-08' }),
        row({ rule_id: 'a-rule', release_date: '2026-08-20' }),
        row({ rule_id: 'b-rule', release_date: '2026-08-20' }),
      ]),
    );
    expect(getReading(dr, 'b-rule', '2026-05-08')).toBeNull();
    expect(dr.cells['b-rule']['2026-05-08']).toBeNull();
    expect(changeFromPrevious(dr, 'b-rule', '2026-05-08')).toEqual({ kind: 'not_measured' });
    expect(changeFromPrevious(dr, 'b-rule', '2026-08-20')).toEqual({
      kind: 'previous_not_measured',
      previous: '2026-05-08',
    });
  });

  it('sorts releases in date order whatever the file order', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ release_date: '2026-12-10' }),
        row({ release_date: '2026-05-08' }),
        row({ release_date: '2026-10-07' }),
        row({ release_date: '2026-08-20' }),
        row({ release_date: '2026-11-03' }),
      ]),
    );
    expect(dr.releases.map((r) => r.release)).toEqual([
      '2026-05-08',
      '2026-08-20',
      '2026-10-07',
      '2026-11-03',
      '2026-12-10',
    ]);
  });

  it('collects every run time and commit for a release', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ rule_id: 'a', run_at: '2026-12-19T17:06:02Z', git_sha: 'aaaaaaa' }),
        row({ rule_id: 'b', run_at: '2026-12-20T01:00:00Z', git_sha: 'bbbbbbb' }),
      ]),
    );
    expect(dr.releases[0].runAts).toEqual(['2026-12-19T17:06:02Z', '2026-12-20T01:00:00Z']);
    expect(dr.releases[0].readOn).toBe('2026-12-20');
    expect(dr.releases[0].gitShas).toEqual(['aaaaaaa', 'bbbbbbb']);
  });
});

describe('two live rows for one cell', () => {
  it('prefers a trusted row, then the higher rule version, then the later run', () => {
    // dq_run keeps a v1 good row beside a v2 error row when a version is added.
    const good = row({ rule_version: 1, numerator: 10, run_at: '2026-12-19T17:00:00Z' });
    const err = row({
      rule_version: 2,
      status: 'error',
      value: null,
      numerator: null,
      denominator: null,
      run_at: '2026-12-19T18:00:00Z',
    });
    for (const order of [[good, err], [err, good]]) {
      const dr = buildDirectoryReadings(results(order));
      const r = getReading(dr, 'endpoint-org-linkage', '2026-05-08')!;
      expect(r.trusted).toBe(true);
      expect(r.ruleVersion).toBe(1);
    }

    // Both trusted: the higher version wins even when it ran earlier.
    const v1late = row({ rule_version: 1, numerator: 11, run_at: '2026-12-19T19:00:00Z' });
    const v2early = row({ rule_version: 2, numerator: 22, run_at: '2026-12-19T17:00:00Z' });
    for (const order of [[v1late, v2early], [v2early, v1late]]) {
      expect(getReading(buildDirectoryReadings(results(order)), 'endpoint-org-linkage', '2026-05-08')!.numerator).toBe(22);
    }

    // Same trust and version: the later run wins.
    const early = row({ numerator: 1, run_at: '2026-12-19T17:00:00Z' });
    const late = row({ numerator: 2, run_at: '2026-12-19T18:00:00Z' });
    for (const order of [[early, late], [late, early]]) {
      expect(getReading(buildDirectoryReadings(results(order)), 'endpoint-org-linkage', '2026-05-08')!.numerator).toBe(2);
    }
  });
});

describe('changeFromPrevious', () => {
  it('computes the change between same-version readings', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ release_date: '2026-05-08', numerator: 10, denominator: 100, value: 0.1 }),
        row({ release_date: '2026-08-20', numerator: 15, denominator: 100, value: 0.15 }),
      ]),
    );
    const c = changeFromPrevious(dr, 'endpoint-org-linkage', '2026-08-20');
    expect(c.kind).toBe('change');
    if (c.kind !== 'change') return;
    expect(c.numeratorDelta).toBe(5);
    expect(formatChange(dr.rules[0], c)).toBe('+5.00 percentage points');
    expect(changeFromPrevious(dr, 'endpoint-org-linkage', '2026-05-08')).toEqual({ kind: 'first' });
  });

  it('withholds the change across a rule-version change', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ release_date: '2026-05-08', rule_version: 1 }),
        row({ release_date: '2026-08-20', rule_version: 2, numerator: 50, value: 0.5 }),
      ]),
    );
    const c = changeFromPrevious(dr, 'endpoint-org-linkage', '2026-08-20');
    expect(c.kind).toBe('not_comparable');
    if (c.kind === 'not_comparable') expect(c.reason).toMatch(/version 1 to version 2/);
  });

  it('withholds the change when one side left records out of its denominator and the other did not', () => {
    const base = { rule_id: 'role-specialty-agreement', measure: 'role-specialty-agreement', rule_version: 2 };
    const dr = buildDirectoryReadings(
      results([
        row({ ...base, release_date: '2026-05-08', detail: 'nucc_shaped_role_codes=2137157 excluded_non_nucc=3209233' }),
        row({ ...base, release_date: '2026-08-20', detail: 'nucc_shaped_role_codes=5759162 excluded_non_nucc=0' }),
        row({ ...base, release_date: '2026-10-07', detail: 'nucc_shaped_role_codes=3228638 excluded_non_nucc=0' }),
      ]),
    );
    const c = changeFromPrevious(dr, 'role-specialty-agreement', '2026-08-20');
    expect(c.kind).toBe('not_comparable');
    if (c.kind === 'not_comparable') expect(c.reason).toContain('3,209,233');
    expect(changeFromPrevious(dr, 'role-specialty-agreement', '2026-10-07').kind).toBe('change');
  });

  it('withholds the change when the lowest part of a worst-of value changes', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ rule_id: 'unresolved-references', release_date: '2026-05-08', detail: 'worst=affiliation x=1' }),
        row({ rule_id: 'unresolved-references', release_date: '2026-08-20', detail: 'worst=endpoint x=1' }),
      ]),
    );
    const c = changeFromPrevious(dr, 'unresolved-references', '2026-08-20');
    expect(c.kind).toBe('not_comparable');
  });

  it('withholds the change when the payer contract signal ran on one side only', () => {
    const payer = (release: string, basis: string, ids: number) =>
      row({
        rule_id: 'payer-directory-endpoints',
        measure: 'payer-directory-endpoints',
        release_date: release,
        detail: `path_only=1 host_only=0 contract_ids=${ids} contract_basis=${basis}`,
      });
    const dr = buildDirectoryReadings(
      results([
        payer('2026-05-08', 'no_plans_in_release', 0),
        payer('2026-08-20', 'no_contract_ids_in_addresses', 0),
        payer('2026-10-07', 'insurance_plan', 962),
        payer('2026-11-03', 'insurance_plan', 962),
      ]),
    );
    const c = changeFromPrevious(dr, 'payer-directory-endpoints', '2026-10-07');
    expect(c.kind).toBe('not_comparable');
    if (c.kind === 'not_comparable') {
      expect(c.reason).toContain('The 2026-08-20 reading read none, because no address carried one');
      expect(c.reason).toContain('the 2026-10-07 reading matched 962');
    }
    // Neither side had contract IDs: the contract signal was empty on both.
    expect(changeFromPrevious(dr, 'payer-directory-endpoints', '2026-08-20').kind).toBe('change');
    expect(changeFromPrevious(dr, 'payer-directory-endpoints', '2026-11-03').kind).toBe('change');
  });

  it('never uses an untrusted reading on either side, and never skips back', () => {
    const dr = buildDirectoryReadings(
      results([
        row({ release_date: '2026-05-08' }),
        row({ release_date: '2026-08-20', status: 'error', value: null, numerator: null, denominator: null }),
        row({ release_date: '2026-10-07' }),
      ]),
    );
    expect(changeFromPrevious(dr, 'endpoint-org-linkage', '2026-08-20').kind).toBe('not_trusted');
    expect(changeFromPrevious(dr, 'endpoint-org-linkage', '2026-10-07')).toEqual({
      kind: 'previous_not_trusted',
      previous: '2026-08-20',
    });
    const rule = dr.rules[0];
    expect(formatReadingValue(rule, getReading(dr, rule.ruleId, '2026-08-20')!)).toBe('not trusted');
  });
});

describe('formatting', () => {
  it('never prints 0% for a nonzero numerator or 100% short of the denominator', () => {
    expect(formatPercent(10853453, 10853455)).not.toBe('100%');
    expect(formatPercent(10853453, 10853455)).toMatch(/^99\.9+\d*%$/);
    expect(formatPercent(41, 7441211)).not.toMatch(/^0(\.0+)?%$/);
    expect(formatPercent(1, 114071)).not.toMatch(/^0(\.0+)?%$/);
    expect(formatPercent(0, 7441211)).toBe('0%');
    expect(formatPercent(9650027, 9650027)).toBe('100%');
    expect(formatPercent(19334, 114071)).toBe('16.9%');
  });

  it('labels the detail in plain words and formats counts', () => {
    const sections = parseDetail(
      'worst=endpoint resolved/present by type: role=35926917/35926917 | not scored: role.network=12847286/0/12847286 | controls: a=1',
    );
    expect(sections.map((s) => s.heading)).toEqual([
      null,
      'resolved / present, by referring type',
      'reported, not tested',
      'controls',
    ]);
    expect(sections[0].items).toEqual([{ key: 'lowest type', value: 'endpoint' }]);
    expect(sections[1].items[0].value).toBe('35,926,917/35,926,917');
    expect(JSON.stringify(sections)).not.toMatch(/scor|grade|rating/i);
  });

  it('publishes only numeric and allow-listed detail tokens, and no detail for an untrusted row', () => {
    // Synthetic values: a 9-digit token and an SSN-shaped token.
    const leaky =
      'OperationalError: bad value npi=123456789 near 000-12-3456 in given name ssn=000-12-3456 x=123456789';
    const errRow = row({ status: 'error', value: null, numerator: null, denominator: null, detail: leaky });
    const dr = buildDirectoryReadings(results([errRow]));
    const r = getReading(dr, 'endpoint-org-linkage', '2026-05-08')!;
    expect(r.trusted).toBe(false);
    expect(readingDetail(r)).toEqual([]);

    // Even parsed directly, free text and non-numeric values never come through.
    const parsed = JSON.stringify(parseDetail('note: name=000-12-3456 who=Smith worst=somewhere n=5'));
    expect(parsed).not.toContain('000-12-3456');
    expect(parsed).not.toContain('Smith');
    expect(parsed).not.toContain('somewhere');
    expect(parsed).not.toContain('note');
    expect(parseDetail('note: name=000-12-3456 n=5')).toEqual([{ heading: null, items: [{ key: 'n', value: '5' }] }]);

    // A good row carrying the registry's note: the note and anything in it is dropped.
    const noted = parseDetail(
      'with_reference=19334 (previous release not measured: invalid input npi=123456789 near 000-12-3456)',
    );
    expect(noted).toEqual([{ heading: null, items: [{ key: 'with_reference', value: '19,334' }] }]);
    expect(JSON.stringify(noted)).not.toMatch(/123456789|123,456,789|000-12-3456/);

    // Allow-listed words pass; percentages and ratios are numeric.
    expect(parseDetail('contract_basis=insurance_plan share=12.5% r=3/4/5')[0].items).toEqual([
      { key: 'contract_basis', value: 'insurance_plan' },
      { key: 'share', value: '12.5%' },
      { key: 'r', value: '3/4/5' },
    ]);
  });

  it('builds the citation line and safe hrefs', () => {
    expect(citationLine('2026-12-10', '2026-12-19')).toBe(
      'Directory Readings, AINPI, CMS National Provider Directory release 2026-12-10, read 2026-12-19. https://ainpi.dev/readings/2026-12-10',
    );
    expect(releaseHref('javascript:alert(1)')).toBe('/readings');
    expect(commitHref('not a sha')).toBeNull();
  });
});

describe('rule titles', () => {
  const RULES_DIR = resolve(__dirname, '../../../ndh_quality/ndh_quality/rules');

  it('match the first docstring line of each rule module', () => {
    let checked = 0;
    for (const f of readdirSync(RULES_DIR).filter((n) => n.startsWith('rule_') && n.endsWith('.py'))) {
      const src = readFileSync(resolve(RULES_DIR, f), 'utf8');
      const first = src.match(/^"""(.*)$/m)?.[1] ?? '';
      const title = first.replace(/"""$/, '').replace(/\s*CC0 1\.0\.\s*$/, '').replace(/\.$/, '');
      const ids = Array.from(src.matchAll(/rule_id = "([^"]+)"/g)).map((m) => m[1]);
      for (const id of ids) {
        if (TITLES_NOT_FROM_DOCSTRING.has(id)) continue;
        expect(RULE_TITLES[id], `${id} in ${f}`).toBe(title);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(11);
  });
});

describe('the committed dq-results.json', () => {
  const dr = loadDirectoryReadings();

  it('loads the archived releases in date order, every rule titled and measured', () => {
    // Written to survive the next release: it checks what is known today is
    // there, not that nothing else is.
    expect(dr).not.toBeNull();
    const releases = dr!.releases.map((r) => r.release);
    expect(releases).toEqual([...releases].sort());
    for (const r of ['2026-05-08', '2026-08-20', '2026-10-07', '2026-11-03', '2026-12-10']) {
      expect(releases).toContain(r);
    }
    expect(dr!.rules.length).toBeGreaterThanOrEqual(12);
    for (const rule of dr!.rules) {
      expect(RULE_TITLES[rule.ruleId], rule.ruleId).toBeTruthy();
    }
    // The twelve rules of the 2026-12-19 run were read on every release then.
    const FIRST_RUN = Object.keys(RULE_TITLES);
    expect(FIRST_RUN).toHaveLength(12);
    for (const id of FIRST_RUN) {
      for (const r of ['2026-05-08', '2026-08-20', '2026-10-07', '2026-11-03', '2026-12-10']) {
        expect(getReading(dr!, id, r), `${id} ${r}`).not.toBeNull();
      }
    }
  });

  it('marks the three known breaks as not comparable and differences the rest', () => {
    expect(changeFromPrevious(dr!, 'role-specialty-agreement', '2026-08-20').kind).toBe('not_comparable');
    expect(changeFromPrevious(dr!, 'unresolved-references', '2026-08-20').kind).toBe('not_comparable');
    expect(changeFromPrevious(dr!, 'endpoint-org-linkage', '2026-08-20').kind).toBe('change');
    expect(changeFromPrevious(dr!, 'unresolved-references', '2026-10-07').kind).toBe('change');
    expect(changeFromPrevious(dr!, 'payer-directory-endpoints', '2026-10-07').kind).toBe('not_comparable');
    expect(changeFromPrevious(dr!, 'payer-directory-endpoints', '2026-11-03').kind).toBe('change');
  });

  it('prints counts for count rules and keeps controls last', () => {
    const ssn = dr!.rules.find((r) => r.ruleId === 'ssn-exposures')!;
    expect(formatReadingValue(ssn, getReading(dr!, 'ssn-exposures', '2026-05-08')!)).toBe('36');
    expect(dr!.rules[dr!.rules.length - 1].ruleId).toBe('endpoint-types-present');
  });
});
