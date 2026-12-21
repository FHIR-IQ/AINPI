"""Publish the NDH release archive to Databricks as Delta tables and share it.

WHAT THIS IS FOR

CMS serves only the latest NDH bulk export. Every prior release is gone the day
a new one lands, and this project has three of them. That archive is the single
most useful thing here that the source does not offer, it costs nothing to give
away, and it is the free tier.

The tables are shared over OPEN Delta Sharing, not Databricks-to-Databricks.
That distinction decides who can actually use it: Databricks Free Edition
cannot create or manage sharing recipients, so a free-edition user cannot
receive a Databricks-to-Databricks share at all. Open sharing needs only a
credential file and the `delta-sharing` Python package, with no Databricks
account on the consumer side. Verified end to end before this script existed.

COST

Two things cost money and neither is the storage.

  Compute. Converting parquet to Delta runs on a SQL warehouse. The serverless
  Small warehouse auto-stops after 10 minutes; this script does not create
  compute and does not change that setting.

  Egress. A recipient pulling the archive is S3 egress, roughly $0.09/GB
  against a 8.7 GB archive. There is no rate limiter in front of Delta Sharing
  the way there is in front of /api/npd/*. Partitioning by release_date is
  deliberate: a consumer who wants one release should be able to read one
  release rather than the whole thing.

Run:
    python analysis/databricks_publish.py --upload      # parquet -> volume
    python analysis/databricks_publish.py --load        # volume -> Delta
    python analysis/databricks_publish.py --share       # add tables to share
    python analysis/databricks_publish.py --status

    # One table only. --table scopes --upload, --load and --share; with --load
    # and no --release it runs CREATE OR REPLACE on that table alone.
    python analysis/databricks_publish.py --upload --load --share --table org_endpoint

    # The measure series. One file for every release, loaded whole with
    # CREATE OR REPLACE; --release is refused for it.
    python analysis/measures_parquet.py
    python analysis/databricks_publish.py --upload --load --share --table measures

    # Directory Readings (dq-results.json), whole-series the same way. --load
    # writes workspace.ainpi only and the share serves ainpi_r2, so DEEP CLONE
    # the table into ainpi_r2.ainpi inside with_rw_location() before --share.
    python analysis/readings_parquet.py
    python analysis/databricks_publish.py --upload --load --table directory_readings
    python analysis/databricks_publish.py --share --table directory_readings

Requires the `databricks` CLI authenticated (`databricks auth login`).
"""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import pathlib
import subprocess
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from release import KNOWN_RELEASES  # noqa: E402
from ontology.model import column_comments, table_comments  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
PARQUET_DIR = ROOT / "frontend" / "data" / "parquet-export"

CATALOG = "workspace"
# The share holds the R2 copy since 2026-12-13, so share objects and the
# comments recipients read live on this catalog, not on `workspace`.
SHARED_CATALOG = "ainpi_r2"
R2_LOCATION = "ainpi-r2-location"
RW_CREDENTIAL = "ainpi-r2-credential"
RO_CREDENTIAL = "ainpi-r2-ro-credential"
SCHEMA = "ainpi"
VOLUME = "staging"
SHARE = "ainpi-ndh-archive"
WAREHOUSE_ID = "b5bb83df437b78af"

# The six NDH resource types. HealthcareService and InsurancePlan arrived in
# the 2026-08-20 release and are not exported to parquet yet.
TABLES = [
    "practitioner",
    "practitioner_role",
    "organization",
    "organization_affiliation",
    "location",
    "endpoint",
]

# Curated tables derived from published findings rather than exported from the
# NDH. Built by analysis/org_endpoint_table.py into analysis/data/org-endpoint/
# <release>/, not into PARQUET_DIR. Their parquet already carries release_date,
# so the loaders below do not append it a second time.
#
# The per-organization summary is a second small table, not a view. A view
# cannot go through the parquet upload/load path, and a view shared to an open
# recipient is computed on this workspace's compute each time it is read, so
# every consumer query would bill here. A table costs one load per release.
DERIVED_DIR = ROOT / "analysis" / "data" / "org-endpoint"
DERIVED_TABLES = ["org_endpoint", "org_endpoint_summary", "measures", "directory_readings"]
ALL_TABLES = TABLES + DERIVED_TABLES

# Derived tables built from ONE file covering every release, rather than one
# parquet per release. `measures` is the measure series from
# frontend/public/api/v1/measures.json, exported by analysis/measures_parquet.py.
# A regeneration can restate an earlier point and recomputes
# comparable_to_previous across the whole series, so the table is a snapshot
# of the series and is only ever loaded whole: one CREATE OR REPLACE, never a
# per-release DELETE + INSERT. It keeps PARTITIONED BY (release_date) so a
# consumer filters it the same way as every other table in the share.
#
# `directory_readings` is Directory Readings, every row of
# frontend/public/api/v1/dq-results.json (the rows behind ainpi.dev/readings),
# exported by analysis/readings_parquet.py. dq_run.py can supersede an earlier
# release's row, so it is a whole-series table for the same reason.
SERIES_TABLES = {
    "measures": PARQUET_DIR / "measures" / "measures.parquet",
    "directory_readings": PARQUET_DIR / "directory_readings" / "directory_readings.parquet",
}
# The script that writes each whole-series file, named when the file is missing.
SERIES_BUILDERS = {
    "measures": "analysis/measures_parquet.py",
    "directory_readings": "analysis/readings_parquet.py",
}

# Table comments live in analysis/ontology/ndh_ontology.yaml, the one source
# for the comments recipients see and the ontology built from it. The ID
# stability measurements and the reasons for each warning are comments there.
TABLE_COMMENTS = table_comments()


def sh(args: list[str], check: bool = True) -> str:
    r = subprocess.run(args, capture_output=True, text=True)
    if check and r.returncode != 0:
        raise SystemExit(f"{' '.join(args[:3])}… failed:\n{r.stderr.strip()[:400]}")
    return r.stdout


def column_comment_statements(fq_table: str, comments: dict[str, str]) -> list[str]:
    """One ALTER TABLE per table, every column in the multi-column form.

    A live probe showed the multi-column form runs, and that a comment written
    on the R2 table reaches OpenSharing recipients.
    """
    if not comments:
        return []
    parts = []
    for col, text in comments.items():
        esc = text.replace("\\", "\\\\").replace("'", "\\'")
        parts.append(f"`{col}` COMMENT '{esc}'")
    return [f"ALTER TABLE {fq_table} ALTER COLUMN " + ", ".join(parts)]


def apply_column_comments(catalog: str, tables: list[str] | None = None) -> list[str]:
    """Write the ontology's column comments; return the tables that failed.

    Never raises: sql() calls sh(), which raises SystemExit on a CLI error, and
    a hook after a successful load must report a failure, not abort the run.
    A table with no statement to run counts as a failure (silent zero), and so
    does a run in which no statement was built at all.
    """
    want = column_comments()
    failures: list[str] = []
    built = 0
    for table in tables or ALL_TABLES:
        fq = f"{catalog}.{SCHEMA}.{table}"
        stmts = column_comment_statements(fq, want.get(table, {}))
        if not stmts:
            print(f"  {fq}: no column comments in the ontology")
            failures.append(fq)
            continue
        for stmt in stmts:
            built += 1
            try:
                r = sql(stmt)
            except (Exception, SystemExit) as e:
                print(f"  {fq}: column comments FAILED {str(e)[:200]}")
                failures.append(fq)
                continue
            if r.get("status", {}).get("state") != "SUCCEEDED":
                print(f"  {fq}: column comments FAILED {json.dumps(r.get('status'))[:200]}")
                failures.append(fq)
    if not built and not failures:
        failures.append(f"{catalog}.{SCHEMA}: no statements built")
    return failures


def _location_credential() -> str:
    out = sh(["databricks", "external-locations", "get", R2_LOCATION, "-o", "json"])
    return json.loads(out or "{}").get("credential_name", "")


def _set_location_credential(name: str) -> None:
    sh(["databricks", "external-locations", "update", R2_LOCATION, "--json",
        json.dumps({"credential_name": name, "skip_validation": True})])


@contextlib.contextmanager
def with_rw_location():
    """Put the read-write key on the R2 location, and always take it off.

    The share reads through the read-only key. Writing a comment on an R2
    table needs the read-write one, so keep this block as short as possible.
    """
    _set_location_credential(RW_CREDENTIAL)
    try:
        yield
    finally:
        fix = (f"databricks external-locations update {R2_LOCATION} --json "
               f"'{{\"credential_name\":\"{RO_CREDENTIAL}\",\"skip_validation\":true}}'")
        for attempt in (1, 2):
            try:
                _set_location_credential(RO_CREDENTIAL)
                break
            except (Exception, SystemExit):
                if attempt == 2:
                    raise SystemExit(
                        f"could not swap {R2_LOCATION} back to the read-only key; "
                        f"the read-write key may still be on the location. Run by hand: {fix}"
                    )
        now = _location_credential()
        if now != RO_CREDENTIAL:
            raise SystemExit(
                f"{R2_LOCATION} reads {now!r} after swapping back; set it to "
                f"{RO_CREDENTIAL} by hand before anything else"
            )


def verify_recipient_column_comments(tables: list[str] | None = None) -> bool:
    """Read every column comment as an open-sharing recipient would."""
    profile = os.environ.get("AINPI_SHARE_PROFILE")
    if not profile:
        print("  recipient check could not run: AINPI_SHARE_PROFILE is not set")
        return False
    import share_reader  # noqa: E402

    want = column_comments()
    ok = True
    n = 0
    for table in tables or ALL_TABLES:
        exp = want.get(table, {})
        if not exp:
            continue
        n += 1
        try:
            live = share_reader.table_field_comments(profile, table, SHARE, SCHEMA)
        except (RuntimeError, ValueError, OSError, KeyError) as e:
            print(f"  {table}: could not read as a recipient: {type(e).__name__}")
            ok = False
            continue
        for prob in share_reader.compare_comments(live, exp):
            print(f"  {table}: column {prob.split(':', 1)[0]} differs or is missing")
            ok = False
    if n == 0:
        print("  recipient check FAILED: no table had column comments to check")
        return False
    if ok:
        print(f"  recipient sees every column comment on {n} tables")
    return ok


# Terminal states per the SQL Statement Execution API. Anything else means the
# statement is still going and the result is not yet knowable.
TERMINAL = {"SUCCEEDED", "FAILED", "CANCELED", "CLOSED"}


def sql(statement: str, poll_seconds: int = 1800) -> dict:
    """Run a statement and block until it actually finishes.

    The API caps `wait_timeout` at 50s and then hands back a statement_id with
    state PENDING or RUNNING. Converting a 1.1 GB parquet file to Delta takes
    longer than that, so reading the first response as the outcome reports a
    healthy load as a failure. Poll instead.
    """
    payload = json.dumps(
        {"warehouse_id": WAREHOUSE_ID, "statement": statement, "wait_timeout": "50s"}
    )
    out = sh(["databricks", "api", "post", "/api/2.0/sql/statements", "--json", payload])
    r = json.loads(out)

    waited = 0
    while r.get("status", {}).get("state") not in TERMINAL:
        sid = r.get("statement_id")
        if not sid:
            return r
        if waited >= poll_seconds:
            return {"status": {"state": "TIMEOUT_LOCAL", "statement_id": sid}}
        time.sleep(5)
        waited += 5
        r = json.loads(sh(["databricks", "api", "get", f"/api/2.0/sql/statements/{sid}"]))
    return r


def local_parquet(release: str, table: str) -> pathlib.Path:
    """Where the parquet for one table and release sits on disk."""
    if table in SERIES_TABLES:
        return SERIES_TABLES[table]
    if table in DERIVED_TABLES:
        return DERIVED_DIR / release / f"{table}.parquet"
    return PARQUET_DIR / release / f"{table}.parquet"


# CMS's 2026-05-08 export carried social security numbers as the whole value
# of Practitioner.qualification[].identifier[].value: 36 records (H27). The
# archive must not republish them, so a JSON "value" that is exactly
# ###-##-#### is replaced on the way in, and redact_ssn() removes any already
# loaded. Nothing longer is touched: license numbers such as 2012-01-1234 and
# international fax numbers such as 011-##-####-##-#### (5 more records H27
# counted, measured 2026-12-19) are kept. One pattern for the load and the
# UPDATE; Java and Python read it the same.
SSN_VALUE_PATTERN = r'("value":\s*")\d{3}-\d{2}-\d{4}(")'
SSN_MATCH_PATTERN = r'"value":\s*"\d{3}-\d{2}-\d{4}"'
SSN_MARKER = "[removed by AINPI]"
SSN_TABLES = ("practitioner", "organization")


def ssn_redacted(column: str = "resource") -> str:
    """SQL expression for `column` with every SSN-form value replaced."""
    return f"regexp_replace({column}, r'{SSN_VALUE_PATTERN}', '$1{SSN_MARKER}$2')"


def select_from_parquet(release: str, table: str) -> str:
    """SELECT for one release, adding release_date only if the file lacks it.

    The six NDH exports carry no release column and get it from the literal.
    The derived tables carry it already, and appending a second one fails with
    DELTA_DUPLICATE_COLUMNS_FOUND. For the tables that can carry SSN-form
    values the columns are listed in file order, since INSERT is positional,
    and `resource` goes through ssn_redacted().
    """
    src = f"parquet.`{volume_path(release, table)}`"
    columns = _parquet_columns(local_parquet(release, table))
    add_release = "" if "release_date" in columns else f", '{release}' AS release_date"
    if table in SSN_TABLES and "resource" in columns:
        exprs = [f"{ssn_redacted()} AS resource" if c == "resource" else f"`{c}`"
                 for c in columns]
        return f"SELECT {', '.join(exprs)}{add_release} FROM {src}"
    return f"SELECT *{add_release} FROM {src}"


def _scalar(r: dict):
    if r.get("status", {}).get("state") != "SUCCEEDED":
        return None
    return (r.get("result", {}).get("data_array") or [[None]])[0][0]


# A synthetic value the warehouse must read exactly as the Python tests do. If
# Spark parsed the raw literal differently, the UPDATE would touch nothing and a
# recount with the same pattern would also read 0, so this is checked first.
SSN_CONTROL_IN = '{"value": "000-12-3456"}'
SSN_CONTROL_OUT = '{"value": "' + SSN_MARKER + '"}'


def ssn_control_sql() -> str:
    lit = SSN_CONTROL_IN.replace("'", "")
    return (f"SELECT '{lit}' RLIKE r'{SSN_MATCH_PATTERN}' "
            f"AND {ssn_redacted(repr(lit))} = '{SSN_CONTROL_OUT}'")


def redact_ssn(catalog: str, release: str | None = None,
               expect_rows: int | None = None) -> bool:
    """Replace SSN-form values already in the loaded tables, then purge them.

    UPDATE on a table with deletion vectors only marks the old rows deleted;
    the old parquet files still hold the values, so REORG ... APPLY (PURGE)
    rewrites them. The replaced files stay on storage until VACUUM, and stay
    readable to a recipient at older versions through history sharing; neither
    is done here.
    """
    if str(_scalar(sql(ssn_control_sql()))).lower() != "true":
        print("  SSN pattern control failed on the warehouse: nothing changed")
        return False
    ok = True
    where = f" AND release_date = '{release}'" if release else ""
    part = f" WHERE release_date = '{release}'" if release else ""
    for table in SSN_TABLES:
        fq = f"{catalog}.{SCHEMA}.{table}"
        before = _scalar(sql(f"SELECT count(*) FROM {fq} WHERE resource RLIKE r'{SSN_MATCH_PATTERN}'{where}"))
        print(f"  {fq}: {before} rows match before")
        if before is None:
            ok = False
            continue
        if int(before) == 0:
            continue
        if table == "practitioner" and expect_rows is not None and int(before) != expect_rows:
            print(f"  {fq}: expected {expect_rows} rows, found {before}; nothing changed")
            ok = False
            continue
        r = sql(f"UPDATE {fq} SET resource = {ssn_redacted()} "
                f"WHERE resource RLIKE r'{SSN_MATCH_PATTERN}'{where}")
        if r.get("status", {}).get("state") != "SUCCEEDED":
            print(f"  {fq}: UPDATE failed {json.dumps(r.get('status'))[:300]}")
            ok = False
            continue
        r = sql(f"REORG TABLE {fq}{part} APPLY (PURGE)")
        if r.get("status", {}).get("state") != "SUCCEEDED":
            print(f"  {fq}: REORG failed {json.dumps(r.get('status'))[:300]}")
            ok = False
            continue
        left = _scalar(sql(f"SELECT count(*) FROM {fq} WHERE resource RLIKE r'{SSN_MATCH_PATTERN}'"))
        marked = _scalar(sql(f"SELECT count(*) FROM {fq} WHERE contains(resource, '{SSN_MARKER}'){where}"))
        print(f"  {fq}: {left} rows still match, {marked} rows carry the marker")
        if str(left) != "0" or marked is None or int(marked) < int(before):
            ok = False
    return ok


def volume_path(release: str, table: str) -> str:
    return f"/Volumes/{CATALOG}/{SCHEMA}/{VOLUME}/release_date={release}/{table}.parquet"


def series_volume_path(table: str) -> str:
    """Volume path for a whole-series table. Not under release_date=<r>/,
    because the one file holds every release."""
    return f"/Volumes/{CATALOG}/{SCHEMA}/{VOLUME}/series/{table}.parquet"


def upload_series(table: str) -> None:
    src = SERIES_TABLES[table]
    if not src.exists():
        print(f"  {table}: no parquet at {src.relative_to(ROOT)}, skipped "
              f"(run {SERIES_BUILDERS[table]})")
        return
    dest_dir = f"dbfs:/Volumes/{CATALOG}/{SCHEMA}/{VOLUME}/series"
    sh(["databricks", "fs", "mkdir", dest_dir], check=False)
    dest = f"dbfs:{series_volume_path(table)}"
    local = src.stat().st_size
    if _remote_size(dest) == local:
        print(f"  series/{table}: already uploaded ({local:,} bytes)")
        return
    print(f"  series/{table}: {local:,} bytes …", flush=True)
    sh(["databricks", "fs", "cp", "--overwrite", str(src), dest])


def load_series(table: str) -> bool:
    """CREATE OR REPLACE a whole-series table from its one file.

    Never DELETE + INSERT per release: a regeneration can change earlier
    points, so the file is the unit of truth, not a release.
    """
    if not SERIES_TABLES[table].exists():
        print(f"  {table}: no parquet on disk, skipped")
        return False
    fq = f"{CATALOG}.{SCHEMA}.{table}"
    comment = TABLE_COMMENTS.get(table, "").replace("'", "\\'")
    print(f"  {fq} <- series/{table}.parquet (CREATE OR REPLACE)", flush=True)
    r = sql(
        f"CREATE OR REPLACE TABLE {fq} USING DELTA PARTITIONED BY (release_date) "
        f"COMMENT '{comment}' "
        f"AS SELECT * FROM parquet.`{series_volume_path(table)}`"
    )
    if r.get("status", {}).get("state") != "SUCCEEDED":
        print(f"    FAILED: {json.dumps(r.get('status'))[:300]}")
        return False
    return True


def available_releases() -> list[str]:
    found: set[str] = set()
    for base in (PARQUET_DIR, DERIVED_DIR):
        if base.exists():
            found |= {d.name for d in base.iterdir()
                      if d.is_dir() and d.name in KNOWN_RELEASES}
    return sorted(found)


def _remote_size(path: str) -> int | None:
    """Size of a file already in the volume, or None if it is not there."""
    out = subprocess.run(
        ["databricks", "fs", "ls", path, "--output", "json"],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        return None
    try:
        entries = json.loads(out.stdout or "[]")
    except json.JSONDecodeError:
        return None
    for e in entries if isinstance(entries, list) else []:
        n = e.get("file_size")
        if isinstance(n, int):
            return n
    return None


def do_upload(only_release: str | None = None, tables: list[str] | None = None) -> None:
    """Upload parquet to the staging volume, skipping what is already there.

    Byte-for-byte size match is the skip test. Re-uploading a release that has
    not changed costs nothing but time, and this loop used to re-push every
    release on disk every run: adding the third release meant re-sending the
    first two, 8.7 GB of them.
    """
    wanted = tables or ALL_TABLES
    for table in wanted:
        if table in SERIES_TABLES:
            upload_series(table)
    per_release = [t for t in wanted if t not in SERIES_TABLES]
    for release in available_releases() if per_release else []:
        if only_release and release != only_release:
            continue
        dest_dir = f"dbfs:/Volumes/{CATALOG}/{SCHEMA}/{VOLUME}/release_date={release}"
        sh(["databricks", "fs", "mkdir", dest_dir], check=False)
        for table in per_release:
            src = local_parquet(release, table)
            if not src.exists():
                print(f"  {release}/{table}: no parquet, skipped")
                continue
            dest = f"{dest_dir}/{table}.parquet"
            local = src.stat().st_size
            if _remote_size(dest) == local:
                print(f"  {release}/{table}: already uploaded ({local/1e6:,.0f} MB)")
                continue
            print(f"  {release}/{table}: {local/1e6:,.0f} MB …", flush=True)
            sh(["databricks", "fs", "cp", "--overwrite", str(src), dest])
    print("upload complete")


def _table_columns(fq: str) -> list[str] | None:
    r = sql(f"SELECT * FROM {fq} LIMIT 0")
    if r.get("status", {}).get("state") != "SUCCEEDED":
        return None
    schema = r.get("manifest", {}).get("schema", {}).get("columns") or []
    return [c["name"] for c in schema]


def _parquet_columns(path: pathlib.Path) -> list[str]:
    import pyarrow.parquet as pq  # local: only the load path needs pyarrow
    return list(pq.ParquetFile(path).schema_arrow.names)


def load_one_release(release: str, tables: list[str] | None = None) -> bool:
    """Add or replace a single release without disturbing the others.

    DELETE the matching partition then INSERT, which is idempotent: re-running
    cannot double-count, and the other releases stay readable throughout.

    The schema is checked BEFORE the DELETE. That ordering is load-bearing.
    An earlier version deleted first and then discovered the INSERT could not
    run, which is harmless the first time (nothing to delete) and destroys the
    partition on any re-run. The parquet schema does drift between releases:
    the flattened columns _address_line, _phone, _telecom and the location
    coordinates were added to the extractors after the April and May exports
    were written, so those files carry fewer columns than the tables now have.

    Returns True only if every table with parquet on disk loaded.
    """
    ok = True
    loaded: list[str] = []
    for table in tables or ALL_TABLES:
        if table in SERIES_TABLES:
            # A whole-series table has no per-release load. main() refuses an
            # explicit `--release X --table measures`; here it is only skipped.
            print(f"  {table}: whole-series table, not loaded per release "
                  f"(run --load --table {table} with no --release)")
            continue
        src = local_parquet(release, table)
        if not src.exists():
            print(f"  {release}/{table}: no parquet, skipped")
            continue
        fq = f"{CATALOG}.{SCHEMA}.{table}"

        target = _table_columns(fq)
        if target is None:
            print(f"  {fq}: could not read target schema, skipped")
            ok = False
            continue
        source = _parquet_columns(src)
        if "release_date" not in source:
            source = source + ["release_date"]
        if source != target:
            missing = [c for c in target if c not in source]
            extra = [c for c in source if c not in target]
            print(f"  {fq}: SCHEMA MISMATCH, nothing deleted or written")
            if extra:
                print(f"      parquet has, table lacks: {extra}")
            if missing:
                print(f"      table has, parquet lacks: {missing}")
            ok = False
            continue

        r = sql(f"DELETE FROM {fq} WHERE release_date = '{release}'")
        if r.get("status", {}).get("state") != "SUCCEEDED":
            print(f"  {fq}: DELETE failed {json.dumps(r.get('status'))[:200]}")
            ok = False
            continue
        print(f"  {fq} += {release}", flush=True)
        r = sql(f"INSERT INTO {fq} {select_from_parquet(release, table)}")
        if r.get("status", {}).get("state") != "SUCCEEDED":
            print(f"    FAILED {json.dumps(r.get('status'))[:300]}")
            ok = False
            continue
        loaded.append(table)
    if loaded and apply_column_comments(CATALOG, loaded):
        ok = False
    print(f"{release}: {'loaded' if ok else 'INCOMPLETE'}")
    return ok


def do_load(only: list[str] | None = None, tables: list[str] | None = None) -> bool:
    """Rebuild the tables from parquet.

    `only` restricts and orders the releases. Without it every release found on
    disk is included, which is wrong once a release has been retired from the
    archive but its derived parquet is still sitting in the export directory.
    """
    ok = True
    loaded: list[str] = []
    releases = [r for r in available_releases() if not only or r in only]
    if only:
        releases = [r for r in only if r in releases]
    for table in tables or ALL_TABLES:
        if table in SERIES_TABLES:
            # Releases do not scope this table: the file is the whole series.
            if not load_series(table):
                ok = False
            else:
                loaded.append(table)
            continue
        present = [r for r in releases if local_parquet(r, table).exists()]
        if not present:
            continue
        fq = f"{CATALOG}.{SCHEMA}.{table}"

        # One table per resource type, partitioned by release, rather than a
        # table per release. A consumer comparing two releases should write a
        # WHERE clause, not a UNION across differently-named tables.
        first, rest = present[0], present[1:]
        comment = TABLE_COMMENTS.get(table, "").replace("'", "\\'")
        print(f"  {fq} <- {first}", flush=True)
        r = sql(
            f"CREATE OR REPLACE TABLE {fq} USING DELTA PARTITIONED BY (release_date) "
            f"COMMENT '{comment} Partitioned by NDH release; CMS serves only the latest.' "
            f"AS {select_from_parquet(first, table)}"
        )
        state = r.get("status", {}).get("state")
        if state != "SUCCEEDED":
            print(f"    FAILED: {json.dumps(r.get('status'))[:300]}")
            continue

        for rel in rest:
            print(f"  {fq} += {rel}", flush=True)
            r = sql(f"INSERT INTO {fq} {select_from_parquet(rel, table)}")
            if r.get("status", {}).get("state") != "SUCCEEDED":
                print(f"    FAILED: {json.dumps(r.get('status'))[:300]}")
        loaded.append(table)
    if loaded and apply_column_comments(CATALOG, loaded):
        ok = False
    print("load complete" if ok else "load FAILED")
    return ok


def do_share(tables: list[str] | None = None) -> bool:
    tables = tables or ALL_TABLES
    good = True
    shared_now = shared_object_names()
    # Table and column comments are written on the R2 copy, which is what the
    # share serves. That needs the read-write key, so both go in one short
    # block; the share update below needs no key.
    with with_rw_location():
        for table in tables:
            fq = f"{SHARED_CATALOG}.{SCHEMA}.{table}"
            # Re-apply the comment every run, state-checked: an unchecked
            # COMMENT is a silent no-op if the text ever breaks the quoting
            # (several comments contain apostrophes).
            c = TABLE_COMMENTS.get(table, "").replace("'", "\\'")
            rc = sql(f"COMMENT ON TABLE {fq} IS '{c}'")
            if rc.get("status", {}).get("state") != "SUCCEEDED":
                print(f"  {fq}: COMMENT FAILED {json.dumps(rc.get('status'))[:200]}")
                good = False
        if apply_column_comments(SHARED_CATALOG, tables):
            good = False
    for table in tables:
        fq = f"{SHARED_CATALOG}.{SCHEMA}.{table}"
        # The share object carries its OWN copy of the comment, snapshotted when
        # the table was added, and COMMENT ON TABLE does not propagate to it.
        # A recipient reads the share's copy, so an ADD-only loop leaves every
        # consumer reading whatever the text said the day the table was first
        # shared.
        #
        # UPDATE refreshes it, but it re-validates the whole object, so
        # history_data_sharing_status has to be restated or the call fails with
        # DS_UNSUPPORTED_DELTA_TABLE_FEATURES on deletion vectors.
        action = "UPDATE" if fq in shared_now else "ADD"
        data_object = {
            "name": fq,
            "data_object_type": "TABLE",
            "comment": TABLE_COMMENTS.get(table, ""),
        }
        # shared_as is restated on ADD too: the share names these objects
        # ainpi.<table>, not ainpi_r2.ainpi.<table>.
        data_object["shared_as"] = f"{SCHEMA}.{table}"
        if action == "UPDATE":
            data_object["history_data_sharing_status"] = "ENABLED"
        payload = json.dumps({"updates": [{"action": action, "data_object": data_object}]})
        r = subprocess.run(
            ["databricks", "shares", "update", SHARE, "--json", payload],
            capture_output=True, text=True,
        )
        ok = r.returncode == 0
        print(f"  {fq}: {action.lower()}d" if ok else f"  {fq}: {action} FAILED")
        if not ok:
            print(f"    {r.stderr.strip()[:240]}")
            good = False
    if not verify_share_comments(tables):
        good = False
    print("share updated" if good else "share update FAILED")
    return good


def shared_object_names() -> set[str]:
    r = subprocess.run(["databricks", "shares", "get", SHARE, "--include-shared-data",
                        "-o", "json"], capture_output=True, text=True)
    if r.returncode != 0:
        return set()
    try:
        return {o["name"] for o in json.loads(r.stdout or "{}").get("objects", [])}
    except (json.JSONDecodeError, KeyError):
        return set()


def verify_share_comments(tables: list[str] | None = None) -> bool:
    """Read the share back and confirm each object carries the current comment.

    Writing the comment and checking the table is not enough: the share keeps a
    separate copy and that is the one a recipient sees.
    """
    r = subprocess.run(["databricks", "shares", "get", SHARE, "--include-shared-data",
                        "-o", "json"], capture_output=True, text=True)
    if r.returncode != 0:
        print("  VERIFY FAILED: cannot read the share back")
        return False
    live = {o["name"]: o.get("comment", "")
            for o in json.loads(r.stdout or "{}").get("objects", [])}
    tables = tables or ALL_TABLES
    ok = True
    for table in tables:
        fq = f"{SHARED_CATALOG}.{SCHEMA}.{table}"
        want = TABLE_COMMENTS.get(table, "")
        if live.get(fq) != want:
            print(f"  STALE share comment on {fq}: recipients are reading old text")
            ok = False
    if ok:
        print("  share comments match TABLE_COMMENTS on all "
              f"{len(tables)} objects")
    return ok


def do_status() -> None:
    print(f"parquet releases on disk: {', '.join(available_releases()) or 'none'}")
    out = sh(["databricks", "tables", "list", CATALOG, SCHEMA], check=False)
    print("\ntables:")
    print(out.strip() or "  none")
    r = sql(
        f"SELECT release_date, COUNT(*) AS rows FROM {CATALOG}.{SCHEMA}.practitioner "
        f"GROUP BY release_date ORDER BY release_date"
    )
    if r.get("status", {}).get("state") == "SUCCEEDED":
        print("\npractitioner rows by release:")
        for row in r.get("result", {}).get("data_array", []) or []:
            print(f"  {row[0]}  {int(row[1]):,}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--release", help="limit --upload/--load to one release, or a comma-separated list for --load")
    ap.add_argument("--load", action="store_true")
    ap.add_argument("--share", action="store_true")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--column-comments", action="store_true",
                    help="write the ontology's column comments on workspace and "
                         "on the shared R2 copy, then read them as a recipient "
                         "(needs AINPI_SHARE_PROFILE)")
    ap.add_argument("--redact-ssn", action="store_true",
                    help="replace SSN-form values already loaded, on workspace "
                         "and on the shared R2 copy (--release limits it), then "
                         "REORG PURGE. History sharing and VACUUM stay manual.")
    ap.add_argument("--expect-rows", type=int,
                    help="with --redact-ssn: the practitioner match count an "
                         "independent read found; stop if the warehouse differs")
    ap.add_argument("--table", choices=ALL_TABLES,
                    help="limit --upload/--load/--share to one table. Without it "
                         "every table is touched, and --load with no --release "
                         "runs CREATE OR REPLACE on all of them.")
    a = ap.parse_args()
    if not (a.upload or a.load or a.share or a.status or a.column_comments
            or a.redact_ssn):
        ap.print_help()
        return
    tables = [a.table] if a.table else None
    if a.table in SERIES_TABLES and a.release:
        sys.exit(f"--table {a.table} is one file covering every release and is "
                 f"only loaded whole; drop --release.")
    # Upload and load scope. A whole-series table is one file covering every
    # release, so a release-scoped run must not upload or load it. --share is
    # not release-scoped and keeps `tables`.
    load_tables = tables
    if a.release and a.table is None and (a.upload or a.load):
        load_tables = [t for t in ALL_TABLES if t not in SERIES_TABLES]
        for t in SERIES_TABLES:
            print(f"{t} skipped: whole-series table, run with --table {t} and no --release")
    if a.redact_ssn:
        ok = redact_ssn(CATALOG, a.release, a.expect_rows)
        with with_rw_location():
            ok = redact_ssn(SHARED_CATALOG, a.release, a.expect_rows) and ok
        if not ok:
            sys.exit(1)
    if a.upload:
        do_upload(a.release, load_tables)
    if a.load:
        wanted = [x.strip() for x in a.release.split(",")] if a.release else None
        if wanted and len(wanted) > 1:
            if not do_load(wanted, load_tables):
                sys.exit(1)
        elif a.release:
            # Exit non-zero on a partial load. The previous version printed
            # FAILED for four of six tables and still exited 0, which is
            # indistinguishable from success to anything reading the code.
            if not load_one_release(a.release, load_tables):
                sys.exit(1)
        else:
            # Exit non-zero when a whole-series load fails, for the same reason.
            if not do_load(tables=load_tables):
                sys.exit(1)
    if a.share:
        if not do_share(tables):
            sys.exit(1)
    if a.column_comments:
        failed = apply_column_comments(CATALOG, tables)
        with with_rw_location():
            failed += apply_column_comments(SHARED_CATALOG, tables)
        if not verify_recipient_column_comments(tables) or failed:
            sys.exit(1)
    if a.status:
        do_status()


if __name__ == "__main__":
    main()
