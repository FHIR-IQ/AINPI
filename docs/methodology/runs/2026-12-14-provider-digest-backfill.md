# Provider digest backfill, 2026-12-14

Loads five releases of the per-NPI provider digest into BigQuery and builds the search index from them. Code: `analysis/provider_digest.py` (builder), `analysis/publish_provider_digest.py` (load and index), `.github/workflows/provider-digest-refresh.yml` (per-release dispatch). Nothing here changes `CURRENT_RELEASE`; the warehouse and every published number stay on 2026-10-07.

## Tables

`cms_npd.provider_npi_digest` is partitioned by `npi_bucket` (range, 3,900 buckets of `MOD(SAFE_CAST(npi AS INT64), 3900)`) and clustered by `npi`: 47,339,102 rows across five releases. It was partitioned by `release_date` until the 2026-12-15 restructure below. `cms_npd.practitioner_search` is one row per NPI from that NPI's newest digest row, clustered by `state, family_norm`: 9,929,529 rows (9,578,510 with `in_current_release`, taking 2026-12-10 as current for the index), after the rebuild described below.

## Per release

| Release | Source | Digest rows | Individuals | With Medicare groups | Digest build | Peak memory | Release wall time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-05-08 | local parquet | 9,440,285 | 7,441,211 | 1,413,335 | 591 s | 4.97 GB | 1,479 s |
| 2026-08-20 | local parquet | 9,334,145 | 7,373,232 | 1,419,212 | 688 s | 4.19 GB | 1,840 s |
| 2026-10-07 | local parquet | 9,456,802 | 7,481,907 | 1,420,559 | 565 s | 5.03 GB | 1,436 s |
| 2026-11-03 | local parquet | 9,528,491 | 7,538,602 | 1,420,554 | 631 s | 3.76 GB | 2,039 s |
| 2026-12-10 | Databricks raw archive, exported here | 9,579,379 | 7,578,182 | 1,420,530 | 705 s | 4.11 GB | about 50 min including download and export |

Wall time covers copying the evicted parquet out of iCloud, the digest build and the partition load. Every partition load job finished with exit 0 (`bq load --replace` on the partition decorator, so a re-run replaces the partition; since 2026-12-15 a release loads through a staging table and one transaction, see below). Rows that are not individuals are organizations.

Source-side counts seen by the builder: 2026-08-20 carried 241,115 duplicate practitioner NPIs and 168,247 practitioner rows with no NPI; 2026-10-07 and later carry about 1,800 duplicates and 14,000 to 17,000 without an NPI. The 2026-12-10 PractitionerRole file exported to 23,678,156 rows against 11,056,751 at 2026-10-07, which was not investigated here.

## Search index cost

One build, under the 30 GB cap: 9,982,443,520 bytes billed (9.98 GB, about $0.06 at $6.25 per TB), 9,982,015,578 processed, matching the dry run. Partition loads are free load jobs.

## Databricks egress

Only 2026-12-10 had no local export. Four files came from `/Volumes/workspace/ainpi/staging/raw/release_date=2026-12-10/` with `databricks fs cp`: Organization, Location, Practitioner and PractitionerRole, 2,836,665,019 bytes (2.84 GB). At $0.09 per GB that is about $0.26. The next-day `system.billing.usage` reading was not taken, because it needs a warehouse wake that was not approved, so the figure is an estimate, not a measurement.

## Problem found and fixed

The first 2026-05-08 run failed its own guard: `provider_digest.py` compared individual rows with the count of active practitioners, but the digest holds every practitioner, active or not (about 3.3% inactive in May). The guard now compares with the count of distinct practitioner NPIs. The failed run wrote nothing, because output is written to a temporary file and replaced only after the guards pass.

## Other changes

`export_parquet.py --release` now accepts any `YYYY-MM-DD` date instead of the `KNOWN_RELEASES` choices, so a release can be exported before the warehouse is bumped. `ndh_release_check.py` adds a checklist line to the new-release issue to dispatch the refresh workflow.

## Limits

The workflow downloads from CMS, so it works only while CMS still serves the release; earlier releases need a local copy or the Databricks raw archive, as here. The index is built from the newest digest row per NPI, so an NPI that left the directory keeps its last row with `in_current_release` false. An NPI whose newest digest row has no normalized family name is left out of the index; it is not indexed from an older row.

## Index rebuild after review

The first index build dropped rows with no family name before choosing the newest row per NPI, so an NPI whose newest row had no name was indexed from an older row and reported the wrong `newest_release` and `in_current_release`. The filter now runs after the newest-row choice. One rebuild with the fixed SQL billed 9,982,443,520 bytes (processed 9,982,015,578). Rows went from 9,941,743 to 9,929,529 (12,214 fewer, the NPIs whose newest row has no name). `in_current_release` stayed at 9,578,510: none of the removed NPIs had a 2026-12-10 row with a name, so every removed NPI was a stale older-row entry.

## Restructure to an NPI-bucketed layout, 2026-12-15

Why. A single-NPI lookup (`WHERE npi = @npi`) on the release_date-partitioned table billed about 300 MB: dry-run upper bounds 300,783,995 and 313,978,577 bytes, billed 300,941,312 and 314,572,800. Clustering by npi does not prune a 32.6 GB table at that scale. The profile page needs about 16 MB or less per uncached lookup. The same check found that the parquet load, run without list inference, had stored `taxonomy_codes` and `credentials` as `RECORD{list: REPEATED RECORD{element}}`, so a reader treating them as string arrays would have seen an empty list for every row.

New layout: `npi_bucket INT64 = MOD(SAFE_CAST(npi AS INT64), 3900)`, `PARTITION BY RANGE_BUCKET(npi_bucket, GENERATE_ARRAY(0, 3900, 1))`, `CLUSTER BY npi`, both list columns `ARRAY<STRING>`. 3,900 because BigQuery allows at most 4,000 partitions per job. The constant lives in `publish_provider_digest.py` (`NPI_BUCKETS`) and `frontend/src/lib/provider-digest.ts`; a vitest reads the Python file and asserts they are equal.

Per-release load: `bq load --replace` of the parquet into `cms_npd.provider_npi_digest_staging` with `--parquet_enable_list_inference` (free), a schema check that both list columns are REPEATED STRING (any other shape exits with an error), then one transaction that deletes the release if present and inserts from staging with the bucket computed, then the staging table is dropped. The INSERT runs under a 20 GB cap.

Migration, with no reload from parquet: one CTAS from the old table into `provider_npi_digest_new` converting both list columns, billed 32,557,236,224 bytes (32.56 GB, cap 40 GB, about $0.20). Verification before touching the old table, 1,779,433,472 bytes billed in total: rows per release_date equal in both tables (9,440,285; 9,334,145; 9,456,802; 9,528,491; 9,579,379; total 47,339,102), no NULL `npi_bucket`, rows with a non-empty taxonomy list equal per release (7,128,265; 7,368,038; 7,429,021; 7,498,271; 7,538,692, above zero), and rows with credentials equal. Then the old table was deleted, `_new` copied to the original name (47,339,102 rows, range partitioning on `npi_bucket` 0 to 3900, clustering on `npi`, both list columns REPEATED STRING), and `_new` deleted.

Search index rebuilt once on the new table: 9,982,443,520 bytes billed; 9,929,529 rows (unchanged), 9,578,510 `in_current_release`; 7,563,100 of 7,834,466 individual rows (96.5%) carry taxonomy codes. A check query billed 250,609,664 bytes.

Lookup cost after the change, two synthetic NPIs that are in no release: dry-run upper bounds 8,416,570 and 8,427,677 bytes; real runs billed 10,485,760 (the 10 MB per-table minimum) and 0. `ROUTE_COST['provider/profile']` is 1.
