import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CURRENT_RELEASE } from '@/lib/release';
import {
  RELEASE_ROW_COUNTS,
  RESOURCE_TABLES,
  rowCountsFor,
} from '@/lib/release-row-counts';

const REPO_ROOT = join(__dirname, '..', '..', '..');

/**
 * /api/npd/validation compares the live warehouse with the counts recorded
 * for CURRENT_RELEASE. It carried a 2026-05-08 literal for two reloads, so it
 * kept comparing the warehouse against a release it no longer held. These
 * tests make a reload without recorded counts fail here, not on the live page.
 */
describe('recorded row counts', () => {
  it('has an entry for CURRENT_RELEASE', () => {
    const entry = RELEASE_ROW_COUNTS[CURRENT_RELEASE];
    expect(
      entry,
      `No row counts for ${CURRENT_RELEASE}. Run analysis/release_snapshot.py --release ` +
        `${CURRENT_RELEASE}, commit the JSON, and copy tables.<name>.rows into ` +
        'RELEASE_ROW_COUNTS in src/lib/release-row-counts.ts.',
    ).toBeDefined();
    for (const t of RESOURCE_TABLES) {
      expect(entry.rows[t], `${CURRENT_RELEASE} ${t}`).toBeGreaterThan(0);
    }
  });

  it('matches the committed snapshot for every release it lists', () => {
    for (const [release, entry] of Object.entries(RELEASE_ROW_COUNTS)) {
      expect(entry.snapshot).toBe(`analysis/release-snapshots/${release}.json`);
      const path = join(REPO_ROOT, entry.snapshot);
      expect(existsSync(path), `${entry.snapshot} is missing`).toBe(true);
      const snap = JSON.parse(readFileSync(path, 'utf8'));
      expect(snap.release).toBe(release);
      expect(entry.captured_at).toBe(snap.captured_at);
      for (const t of RESOURCE_TABLES) {
        expect(entry.rows[t], `${release} ${t}`).toBe(snap.tables[t].rows);
      }
    }
  });

  it('sums to the 2026-10-07 total of 24,761,939', () => {
    const total = Object.values(rowCountsFor('2026-10-07').rows).reduce((a, b) => a + b, 0);
    expect(total).toBe(24_761_939);
  });

  it('throws for a release with no recorded counts, naming the fix', () => {
    expect(() => rowCountsFor('1999-01-01')).toThrow(/release_snapshot\.py --release 1999-01-01/);
  });
});
