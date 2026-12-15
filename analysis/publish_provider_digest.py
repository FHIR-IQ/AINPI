"""Load one release's provider digest into BigQuery and rebuild the search index.

`provider_digest.py` writes `frontend/data/provider-digest/<release>.parquet`.
This script loads it as one partition of `cms_npd.provider_npi_digest`
(partitioned by release_date, clustered by npi) and derives
`cms_npd.practitioner_search`, one row per NPI from that NPI's newest digest
row.

Partition loads are BigQuery load jobs, which are free; `--replace` on the
partition decorator makes a re-run idempotent. The index build scans the
digest table once and runs under a 30 GB byte cap (`bq_job_config`).

Usage:
    python3 analysis/publish_provider_digest.py --release 2026-12-10
    python3 analysis/publish_provider_digest.py --release 2026-12-10 --skip-load   # index only
    python3 analysis/publish_provider_digest.py --release 2026-12-10 --dry-run
"""
from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DIGEST_DIR = REPO_ROOT / "frontend" / "data" / "provider-digest"
PROJECT = "thematic-fort-453901-t7"
DATASET = "cms_npd"
DIGEST_TABLE = f"{DATASET}.provider_npi_digest"
SEARCH_TABLE = f"{DATASET}.practitioner_search"
INDEX_BYTES_CAP = 30_000_000_000  # 30 GB

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _check_date(value: str) -> str:
    if not _DATE_RE.match(value):
        raise ValueError(f"release must be YYYY-MM-DD, got {value!r}")
    return value


def load_command(release: str, parquet: pathlib.Path) -> list[str]:
    _check_date(release)
    return [
        "bq", f"--project_id={PROJECT}", "load",
        "--replace",
        "--source_format=PARQUET",
        "--time_partitioning_type=DAY",
        "--time_partitioning_field=release_date",
        "--clustering_fields=npi",
        f"{DIGEST_TABLE}${release.replace('-', '')}",
        str(parquet),
    ]


def search_index_sql(current_release: str) -> str:
    _check_date(current_release)
    return f"""\
CREATE OR REPLACE TABLE `{PROJECT}.{SEARCH_TABLE}`
CLUSTER BY state, family_norm AS
WITH newest AS (
  SELECT * FROM `{PROJECT}.{DIGEST_TABLE}`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY npi ORDER BY release_date DESC) = 1
),
picked AS (
  -- Same preference as fast_ingest_ndh.picked_name: official, else not
  -- old/maiden, else the first entry.
  SELECT
    n.*,
    n.release_date AS newest_release,
    COALESCE(
      (SELECT x FROM UNNEST(JSON_QUERY_ARRAY(n.names_json)) x WITH OFFSET o
       WHERE JSON_VALUE(x, '$.use') = 'official' ORDER BY o LIMIT 1),
      (SELECT x FROM UNNEST(JSON_QUERY_ARRAY(n.names_json)) x WITH OFFSET o
       WHERE IFNULL(JSON_VALUE(x, '$.use'), '') NOT IN ('old', 'maiden') ORDER BY o LIMIT 1),
      JSON_QUERY_ARRAY(n.names_json)[SAFE_OFFSET(0)]
    ) AS nm
  FROM newest n
  -- Filter after the newest-row choice: an NPI whose newest row has no
  -- name must drop out, not fall back to an older row.
  WHERE n.family_norm IS NOT NULL
)
SELECT
  npi,
  kind,
  active,
  family_norm,
  given_norm,
  SOUNDEX(family_norm) AS family_soundex,
  TRIM(CONCAT(
    IFNULL(ARRAY_TO_STRING(ARRAY(SELECT JSON_VALUE(g) FROM UNNEST(JSON_QUERY_ARRAY(nm, '$.given')) g), ' '), ''),
    ' ', IFNULL(JSON_VALUE(nm, '$.family'), ''))) AS display_name,
  gender,
  credentials,
  taxonomy_codes,
  state,
  city,
  zip5,
  lat,
  lng,
  new_patients,
  newest_release,
  newest_release = DATE '{current_release}' AS in_current_release
FROM picked
"""


def run(cmd: list[str]) -> None:
    print("+", " ".join(cmd), flush=True)
    for attempt in range(3):
        if subprocess.run(cmd).returncode == 0:
            return
        print(f"attempt {attempt + 1} failed", file=sys.stderr)
    raise SystemExit(f"command failed after 3 attempts: {cmd[:5]}")


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", required=True, help="release to load and treat as current in the index")
    ap.add_argument("--parquet", type=pathlib.Path, help="digest file (default frontend/data/provider-digest/<release>.parquet)")
    ap.add_argument("--skip-load", action="store_true", help="rebuild the search index only")
    ap.add_argument("--skip-index", action="store_true", help="load the partition only")
    ap.add_argument("--dry-run", action="store_true", help="print the command and SQL, run nothing")
    args = ap.parse_args(argv)
    _check_date(args.release)
    parquet = args.parquet or DIGEST_DIR / f"{args.release}.parquet"

    if not args.skip_load:
        cmd = load_command(args.release, parquet)
        if args.dry_run:
            print(" ".join(cmd))
        else:
            if not parquet.exists():
                raise SystemExit(f"{parquet} does not exist; run provider_digest.py first")
            run(cmd)

    if args.skip_index:
        return
    sql = search_index_sql(args.release)
    if args.dry_run:
        print(sql)
        return

    from google.cloud import bigquery
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    from claims_sources._cohorts import bq_job_config

    client = bigquery.Client(project=PROJECT)
    job = client.query(sql, job_config=bq_job_config(INDEX_BYTES_CAP))
    job.result()
    print(f"search index built: bytes_billed={job.total_bytes_billed:,} "
          f"bytes_processed={job.total_bytes_processed:,}")
    for row in client.query(
        f"SELECT COUNT(*) n, COUNTIF(in_current_release) cur FROM `{PROJECT}.{SEARCH_TABLE}`",
        job_config=bq_job_config(),
    ).result():
        print(f"practitioner_search rows={row.n:,} in_current_release={row.cur:,}")


if __name__ == "__main__":
    main()
