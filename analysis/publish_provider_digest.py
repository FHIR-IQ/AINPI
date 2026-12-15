"""Load one release's provider digest into BigQuery and rebuild the search index.

`provider_digest.py` writes `frontend/data/provider-digest/<release>.parquet`.
This script loads it into `cms_npd.provider_npi_digest` and derives
`cms_npd.practitioner_search`, one row per NPI from that NPI's newest digest
row.

Layout of the digest table: `npi_bucket INT64 = MOD(SAFE_CAST(npi AS INT64),
NPI_BUCKETS)`, PARTITION BY RANGE_BUCKET(npi_bucket, GENERATE_ARRAY(0,
NPI_BUCKETS, 1)), CLUSTER BY npi. It was partitioned by release_date, and a
lookup `WHERE npi = @npi` then billed about 300 MB because clustering alone
does not prune a 32 GB table; bucketing makes a one-NPI lookup read one
bucket. The frontend (`frontend/src/lib/provider-digest.ts`) computes the same
bucket: NPI_BUCKETS must change in both places together, and a test pins them.

A release loads in three steps. (1) `bq load --replace` of the parquet into a
staging table with list inference (a free load job), so `taxonomy_codes` and
`credentials` arrive as ARRAY<STRING>; the staging schema is checked and any
other shape fails loudly. (2) One transaction: DELETE the release if it is
already present, INSERT from staging with the bucket computed. A re-run
replaces the release and never leaves it missing. (3) Staging is dropped. The
INSERT and the index build run under byte caps (`bq_job_config`); the index
build scans the digest table once.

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
STAGING_TABLE = f"{DATASET}.provider_npi_digest_staging"
# Bucket count of the digest table. Must equal NPI_BUCKETS in
# frontend/src/lib/provider-digest.ts. BigQuery allows at most 4,000
# partitions per job, hence 3900.
NPI_BUCKETS = 3900
BUCKET_EXPR = f"MOD(SAFE_CAST(npi AS INT64), {NPI_BUCKETS})"
PARTITION_CLAUSE = f"PARTITION BY RANGE_BUCKET(npi_bucket, GENERATE_ARRAY(0, {NPI_BUCKETS}, 1))\nCLUSTER BY npi"
LIST_COLUMNS = ("taxonomy_codes", "credentials")
# Column order of provider_digest.SCHEMA; a test keeps the two equal.
DIGEST_COLUMNS = [
    ("npi", "STRING"), ("release_date", "DATE"), ("kind", "STRING"), ("active", "BOOL"),
    ("names_json", "STRING"), ("addresses_json", "STRING"), ("taxonomy_codes", "ARRAY<STRING>"),
    ("role_orgs_json", "STRING"), ("new_patients", "BOOL"), ("identity_verified", "BOOL"),
    ("medicare_enrolled", "BOOL"), ("medicare_groups_json", "STRING"),
    ("medicare_accepts_assignment", "STRING"), ("telehealth", "BOOL"), ("gender", "STRING"),
    ("credentials", "ARRAY<STRING>"), ("family_norm", "STRING"), ("given_norm", "STRING"),
    ("state", "STRING"), ("city", "STRING"), ("zip5", "STRING"), ("lat", "FLOAT64"), ("lng", "FLOAT64"),
]
SEARCH_TABLE = f"{DATASET}.practitioner_search"
INDEX_BYTES_CAP = 30_000_000_000  # 30 GB
INSERT_BYTES_CAP = 20_000_000_000  # one release is about 6.5 GB
MIGRATE_BYTES_CAP = 40_000_000_000  # one-off: the table is 32.6 GB

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _check_date(value: str) -> str:
    if not _DATE_RE.match(value):
        raise ValueError(f"release must be YYYY-MM-DD, got {value!r}")
    return value


def load_command(release: str, parquet: pathlib.Path) -> list[str]:
    """Free load job into the staging table, with list inference so the list
    columns arrive as ARRAY<STRING> (without it parquet lists load as
    RECORD{list: REPEATED RECORD{element}})."""
    _check_date(release)
    return [
        "bq", f"--project_id={PROJECT}", "load",
        "--replace",
        "--source_format=PARQUET",
        "--parquet_enable_list_inference",
        STAGING_TABLE,
        str(parquet),
    ]


def check_staging_schema(fields: list[dict]) -> None:
    """Fail loudly unless both list columns are REPEATED STRING."""
    by_name = {f["name"]: f for f in fields}
    for name in LIST_COLUMNS:
        f = by_name.get(name)
        if f is None:
            raise SystemExit(f"staging table has no {name} column")
        if f.get("mode") != "REPEATED" or f.get("type") != "STRING":
            raise SystemExit(
                f"staging column {name} is {f.get('type')}/{f.get('mode')}, expected REPEATED STRING; "
                "was the load run without --parquet_enable_list_inference?")


def create_table_sql() -> str:
    cols = ",\n  ".join(f"{n} {t}" for n, t in DIGEST_COLUMNS)
    return (f"CREATE TABLE IF NOT EXISTS `{PROJECT}.{DIGEST_TABLE}` (\n  {cols},\n  npi_bucket INT64\n)\n"
            f"{PARTITION_CLAUSE}\n")


def publish_sql(release: str, existing: bool) -> str:
    """DELETE (when the release is already loaded) and INSERT in one transaction."""
    _check_date(release)
    names = ", ".join(n for n, _ in DIGEST_COLUMNS)
    delete = (f"DELETE FROM `{PROJECT}.{DIGEST_TABLE}` WHERE release_date = DATE '{release}';\n"
              if existing else "")
    return (f"BEGIN TRANSACTION;\n{delete}"
            f"INSERT INTO `{PROJECT}.{DIGEST_TABLE}` ({names}, npi_bucket)\n"
            f"SELECT {names}, {BUCKET_EXPR} FROM `{PROJECT}.{STAGING_TABLE}` "
            f"WHERE release_date = DATE '{release}';\n"
            "COMMIT TRANSACTION;\n")


def migrate_sql() -> str:
    """One-off: rebuild the release_date-partitioned table (list columns as
    RECORD{list: REPEATED RECORD{element}}) in the bucketed layout."""
    select = []
    for n, _ in DIGEST_COLUMNS:
        if n in LIST_COLUMNS:
            select.append(f"ARRAY(SELECT x.element FROM UNNEST({n}.list) x) AS {n}")
        else:
            select.append(n)
    return (f"CREATE TABLE `{PROJECT}.{DIGEST_TABLE}_new`\n{PARTITION_CLAUSE} AS\n"
            f"SELECT {', '.join(select)}, {BUCKET_EXPR} AS npi_bucket\n"
            f"FROM `{PROJECT}.{DIGEST_TABLE}`\n")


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


def load_release(release: str, load_cmd: list[str]) -> None:
    """Stage, check the schema, then replace the release in one transaction."""
    import json
    from google.cloud import bigquery
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    from claims_sources._cohorts import bq_job_config

    run(load_cmd)
    shown = subprocess.run(["bq", f"--project_id={PROJECT}", "show", "--format=json", STAGING_TABLE],
                           capture_output=True, text=True, check=True)
    check_staging_schema(json.loads(shown.stdout)["schema"]["fields"])

    client = bigquery.Client(project=PROJECT)
    client.query(create_table_sql(), job_config=bq_job_config()).result()
    existing = next(iter(client.query(
        f"SELECT COUNT(*) AS n FROM `{PROJECT}.{DIGEST_TABLE}` WHERE release_date = DATE '{release}'",
        job_config=bq_job_config()).result())).n > 0
    job = client.query(publish_sql(release, existing), job_config=bq_job_config(INSERT_BYTES_CAP))
    job.result()
    print(f"release {release} loaded (replaced={existing}): bytes_billed={job.total_bytes_billed:,}")
    client.delete_table(f"{PROJECT}.{STAGING_TABLE}", not_found_ok=True)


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
            print(create_table_sql())
            print(publish_sql(args.release, existing=True))
        else:
            if not parquet.exists():
                raise SystemExit(f"{parquet} does not exist; run provider_digest.py first")
            load_release(args.release, cmd)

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
