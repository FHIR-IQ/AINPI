"""Export NDH releases to parquet — the open-tables distribution.

Converts the local NDJSON.zst release files into flattened parquet, one file
per resource per release, matching the BigQuery flexible FHIR-as-JSON schema
(full `resource` JSON string + extracted `_*` columns). The extraction logic
is IMPORTED from analysis/fast_ingest_ndh.py, so the parquet columns agree
with the BQ tables by construction.

Why parquet + why local: the raw CMS files are 2-5 GB zst NDJSON per release
and directory.cms.gov serves only the LATEST release. Publishing flattened
parquet per release (e.g. on HuggingFace, where DuckDB can query hf:// paths
directly) gives the community two things CMS does not: a release archive and
a 30-second query path with no download-and-ingest step. Everything here runs
locally: zero BigQuery, zero cloud egress.

Usage:
    python analysis/export_parquet.py --release 2026-05-08
    python analysis/export_parquet.py --release 2026-04-09
    python analysis/export_parquet.py --release 2026-05-08 --resource Practitioner
    python analysis/export_parquet.py --cohort   # exclusions cohort only

Output:
    frontend/data/parquet-export/<release>/<table>.parquet
    frontend/data/parquet-export/exclusions/high_risk_cohort.parquet

(frontend/data/ is gitignored and vercelignored; nothing here ships in git.)
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import pathlib
import re
import subprocess
import sys
import time

import pyarrow as pa
import pyarrow.parquet as pq

# Reuse the exact extraction logic the BQ ingest uses.
from fast_ingest_ndh import RESOURCES, download_if_missing  # (name, table, extractor)
from ndh_manifest import expected_compressed_size, fetch_manifest, parse_release_date, resolve_file_url

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_ROOT = REPO_ROOT / "frontend" / "data" / "parquet-export"

# Local release dirs. Only the exceptions are listed: the April dir predates
# the dated-naming convention, so it cannot be derived. Everything else follows
# `cms-npd-<release>`, which is what fast_ingest_ndh.py writes.
#
# This used to be an exhaustive map, and `--release` took its choices from it,
# so a new release was rejected by the argument parser until someone remembered
# to add a line. Deriving by convention means the next release needs no edit.
RELEASE_DIRS = {
    "2026-04-09": REPO_ROOT / "frontend" / "data" / "cms-npd",
}


def release_date_arg(value: str) -> str:
    """argparse type: any real YYYY-MM-DD date. Not limited to KNOWN_RELEASES,
    so a new release can be exported before the warehouse is bumped."""
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError(f"release must be a YYYY-MM-DD date, got {value!r}")
    return value


def release_dir(release: str) -> pathlib.Path:
    """Local source directory holding the .ndjson.zst files for a release."""
    return RELEASE_DIRS.get(release, REPO_ROOT / "frontend" / "data" / f"cms-npd-{release}")


def download_release(release: str, src_dir: pathlib.Path, targets) -> None:
    """Fetch any missing .ndjson.zst for `release`, size-checked against the manifest.

    Only works for the release CMS is currently serving. directory.cms.gov
    publishes the latest export and nothing else, so asking it for an older
    release would silently download the current one under the wrong name. The
    manifest's own date is checked against the request rather than trusted.
    """
    manifest = fetch_manifest()
    served = parse_release_date(manifest)
    if served != release:
        raise SystemExit(
            f"CMS is currently serving release {served!r}, not {release!r}. "
            f"Only the current release can be downloaded; earlier ones exist "
            f"only in this archive."
        )
    for name, _table, _extractor in targets:
        url, basename = resolve_file_url(manifest, name)
        download_if_missing(url, basename, src_dir, expected_compressed_size(manifest, name))

BATCH_ROWS = 100_000


def schema_for(extractor) -> pa.Schema:
    """Derive the parquet schema from the extractor's key set.

    Every extractor is total on `{}` (uses .get throughout), so calling it on
    an empty resource yields the full column list. `_active` is the only
    boolean; everything else is a nullable string, matching the BQ pattern.
    """
    keys = list(extractor({}).keys())
    fields = [pa.field("resource", pa.string())]
    for k in keys:
        fields.append(pa.field(k, pa.bool_() if k == "_active" else pa.string()))
    return pa.schema(fields)


def find_source_file(src_dir: pathlib.Path, name: str) -> pathlib.Path | None:
    """Locate the .ndjson.zst for a resource, whatever CMS called it this time.

    Three filename forms have shipped and the exporter has to read all of them:

        Practitioner.ndjson.zst                 2026-04-09 and 2026-05-08
        Practitioner_2026-05-07_2128.ndjson.zst dated form
        06-Practitioner.ndjson.zst              2026-08-20 onward

    This used to be `src_dir / f"{name}.ndjson.zst"`. Against the August
    release that matched nothing, every resource was skipped, and the run
    printed SKIP six times and exited 0 with an empty output directory.

    The boundary after the resource name is load-bearing for the same reason
    it is in ndh_manifest: without it "Organization" also matches
    "08-OrganizationAffiliation.ndjson.zst" and the affiliation file is
    exported as the organization table.
    """
    pattern = re.compile(rf"^(?:\d+-)?{re.escape(name)}(?:_[^/]*)?\.ndjson\.zst$")
    matches = sorted(f for f in src_dir.glob("*.ndjson.zst") if pattern.match(f.name))
    return matches[-1] if matches else None


def export_resource(name: str, table: str, extractor, src_dir: pathlib.Path, out_dir: pathlib.Path) -> int:
    zst = find_source_file(src_dir, name)
    if zst is None:
        print(f"  {name}: SKIP (no {name}*.ndjson.zst in {src_dir})")
        return 0
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{table}.parquet"

    schema = schema_for(extractor)
    cols = [f.name for f in schema]

    proc = subprocess.Popen(["zstdcat", str(zst)], stdout=subprocess.PIPE)
    writer = pq.ParquetWriter(out_path, schema, compression="zstd")

    batch: dict[str, list] = {c: [] for c in cols}
    n = 0
    errors = 0
    t0 = time.time()

    def flush() -> None:
        if not batch["resource"]:
            return
        writer.write_batch(pa.record_batch([batch[c] for c in cols], schema=schema))
        for c in cols:
            batch[c].clear()

    assert proc.stdout is not None
    for line_bytes in proc.stdout:
        try:
            line = line_bytes.decode("utf-8").strip()
            if not line:
                continue
            resource = json.loads(line)
            row = extractor(resource)
            batch["resource"].append(line)
            for k, v in row.items():
                if k == "_active":
                    batch[k].append(bool(v))
                else:
                    batch[k].append(v if v is None else str(v))
            n += 1
            if n % BATCH_ROWS == 0:
                flush()
                rate = n / (time.time() - t0)
                print(f"    {name}: {n:,} rows ({rate:,.0f}/s)", flush=True)
        except (json.JSONDecodeError, UnicodeDecodeError):
            errors += 1
    flush()
    writer.close()
    proc.wait()

    # A failed decompress used to leave a 0-row parquet and a 0 exit code. On
    # 2026-12-13 iCloud evicted four source files mid-export ("dataless"),
    # zstdcat printed "error 37 : Read error", and four empty tables would
    # have been uploaded as a release. Refuse both cases here.
    if proc.returncode != 0 or n == 0:
        out_path.unlink(missing_ok=True)
        raise SystemExit(
            f"{name}: zstdcat exit {proc.returncode}, {n:,} rows from {zst}. "
            "If the file shows 'dataless' in `ls -lO`, iCloud evicted it: "
            "re-download it outside ~/Documents and export from there."
        )

    mb = out_path.stat().st_size / 1e6
    print(f"  {name}: {n:,} rows -> {out_path.name} ({mb:,.0f} MB, {errors} errors, {time.time() - t0:,.0f}s)")
    return n


def export_cohort() -> None:
    """High-risk cohort CSV -> parquet (the pre-joined exclusions table)."""
    src = REPO_ROOT / "frontend" / "public" / "api" / "v1" / "findings" / "high-risk-cohort-export.csv"
    out_dir = OUT_ROOT / "exclusions"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "high_risk_cohort.parquet"

    with open(src, newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    cols = list(rows[0].keys())
    data = {c: [r[c] for r in rows] for c in cols}
    table = pa.table(data)
    pq.write_table(table, out_path, compression="zstd")
    print(f"  cohort: {len(rows):,} rows -> {out_path} ({out_path.stat().st_size/1e3:,.0f} KB)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=release_date_arg, help="NDH release to export (YYYY-MM-DD)")
    parser.add_argument(
        "--download",
        action="store_true",
        help="fetch any missing source files first (current CMS release only)",
    )
    parser.add_argument("--resource", help="single resource name (e.g. Practitioner); default all six")
    parser.add_argument("--cohort", action="store_true", help="export the exclusions cohort parquet only")
    args = parser.parse_args()

    if args.cohort:
        export_cohort()
        return
    if not args.release:
        parser.error("--release is required unless --cohort")

    src_dir = release_dir(args.release)
    out_dir = OUT_ROOT / args.release
    targets = [r for r in RESOURCES if not args.resource or r[0].lower() == args.resource.lower()]
    if not targets:
        print(f"unknown resource: {args.resource}", file=sys.stderr)
        sys.exit(2)

    if args.download:
        download_release(args.release, src_dir, targets)
    if not src_dir.exists():
        raise SystemExit(
            f"{src_dir} does not exist. Pass --download to fetch it, which works "
            f"only while CMS is still serving {args.release}."
        )

    print(f"Exporting {args.release} from {src_dir} -> {out_dir}")
    total = 0
    t0 = time.time()
    for name, table, extractor in targets:
        total += export_resource(name, table, extractor, src_dir, out_dir)
    print(f"Done: {total:,} rows in {time.time() - t0:,.0f}s")

    # Refuse to call an empty export a success. The previous version printed
    # SKIP for every resource and exited 0, which is indistinguishable from a
    # good run to anything reading the exit code.
    if total == 0:
        raise SystemExit(
            f"exported 0 rows from {src_dir}. Nothing matched "
            f"{[t[0] for t in targets]}; found "
            f"{sorted(f.name for f in src_dir.glob('*.ndjson.zst')) or 'no .ndjson.zst files at all'}."
        )


if __name__ == "__main__":
    main()
