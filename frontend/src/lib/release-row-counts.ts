/**
 * Warehouse row counts recorded for each NDH release when it was loaded.
 *
 * `/api/npd/validation` compares the live BigQuery tables with these numbers.
 * They are the per-table `row_count` that `analysis/release_snapshot.py` read
 * from BigQuery's `__TABLES__` metadata for the release, committed in
 * `analysis/release-snapshots/<release>.json`. They are not record counts
 * taken from CMS's files, so a comparison against them shows whether the
 * warehouse still holds what was loaded for the release, not whether the
 * load matched CMS's files.
 *
 * Keyed by release so a reload changes one place. `tests/lib/release-row-counts.test.ts`
 * fails when `CURRENT_RELEASE` has no entry, and when an entry differs from its
 * committed snapshot. After a reload, once all six tables are swapped, run
 * `python3 analysis/release_snapshot.py --release <new release>`, commit the
 * JSON, then copy its `tables.<name>.rows` here.
 */

export const RESOURCE_TABLES = [
  'practitioner',
  'organization',
  'location',
  'endpoint',
  'practitioner_role',
  'organization_affiliation',
] as const;

export type ResourceTable = (typeof RESOURCE_TABLES)[number];

export interface ReleaseRowCounts {
  /** When the counts were read from the warehouse (the snapshot's `captured_at`). */
  captured_at: string;
  /** Repo path of the committed snapshot the counts come from. */
  snapshot: string;
  rows: Record<ResourceTable, number>;
}

export const RELEASE_ROW_COUNTS: Readonly<Record<string, ReleaseRowCounts>> = {
  '2026-10-07': {
    captured_at: '2026-10-14T01:14:05+00:00',
    snapshot: 'analysis/release-snapshots/2026-10-07.json',
    rows: {
      practitioner: 7_481_907,
      organization: 2_058_500,
      location: 2_558_069,
      endpoint: 1_140_836,
      practitioner_role: 11_056_751,
      organization_affiliation: 465_876,
    },
  },
};

/** The recorded counts for `release`; throws when none are recorded. */
export function rowCountsFor(release: string): ReleaseRowCounts {
  const entry = RELEASE_ROW_COUNTS[release];
  if (!entry) {
    throw new Error(
      `No row counts recorded for release ${release}. Run ` +
        `analysis/release_snapshot.py --release ${release} and add its ` +
        'tables.<name>.rows to RELEASE_ROW_COUNTS in src/lib/release-row-counts.ts.',
    );
  }
  return entry;
}

export type CountStatus = 'complete' | 'near_complete' | 'partial' | 'empty';

export interface ResourceCountComparison {
  resource: ResourceTable;
  expected: number;
  actual: number;
  delta: number;
  completeness_pct: number;
  status: CountStatus;
}

export function countStatus(pct: number): CountStatus {
  return pct >= 99.9 ? 'complete' : pct >= 95 ? 'near_complete' : pct > 0 ? 'partial' : 'empty';
}

/**
 * One row per table: the recorded count (`expected`), the live count
 * (`actual`), their difference and the live count as a share of the recorded
 * one, capped at 100. A table missing from `actual` reads as 0.
 */
export function compareCounts(
  expected: Record<ResourceTable, number>,
  actual: Partial<Record<string, number>>,
): ResourceCountComparison[] {
  return RESOURCE_TABLES.map((resource) => {
    const exp = expected[resource];
    const act = actual[resource] ?? 0;
    const pct = exp > 0 ? (act / exp) * 100 : 0;
    return {
      resource,
      expected: exp,
      actual: act,
      delta: act - exp,
      completeness_pct: Math.min(pct, 100),
      status: countStatus(pct),
    };
  });
}
