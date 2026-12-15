"""Weekly index of OIG LEIE and SAM exclusions keyed by NPI.

Provider profile pages load this CSV in memory so they never query BigQuery
for exclusions. Filters match rosterSql() in frontend/src/lib/roster-sources.ts:
LEIE rows still excluded (REINDATE is the '00000000' sentinel, blank or NULL),
SAM rows with record_status 'Active', and a 10-digit NPI that is not all zeros.

SAM names are NOT cross-checked against NPPES here. SAM carries clerical NPI
errors (the H40 false positives); the profile page compares names live.

Run order: after analysis/ingest_oig_leie.py (H24) and ingest_sam_exclusions.py
(H25), before analysis/suppression.py --apply.

Writes:
    frontend/public/api/v1/exclusions-index.csv   npi,source,date,excl_type,sam_first,sam_last,sam_agency
    frontend/public/api/v1/exclusions-index.json  positive-control counts
"""
from __future__ import annotations

import csv
import json
import pathlib
import re
from datetime import datetime, timezone

PROJECT = "thematic-fort-453901-t7"
DATASET = "cms_npd"
LEIE_TABLE = f"{PROJECT}.{DATASET}.oig_leie"
SAM_TABLE = f"{PROJECT}.{DATASET}.sam_exclusions"

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "frontend" / "public" / "api" / "v1"
CSV_PATH = OUT_DIR / "exclusions-index.csv"
JSON_PATH = OUT_DIR / "exclusions-index.json"

FIELDS = ["npi", "source", "date", "excl_type", "sam_first", "sam_last", "sam_agency"]
MIN_LEIE_ROWS = 1000
MIN_SAM_ROWS = 100
# Two small table scans; far below the project-wide 100 GB default.
MAX_BYTES_BILLED = 100_000_000

_NPI = re.compile(r"^\d{10}$")


def _valid_npi(value) -> str | None:
    npi = str(value or "").strip()
    return npi if _NPI.match(npi) and npi != "0000000000" else None


def _iso_date(value) -> str:
    """LEIE writes YYYYMMDD; SAM gives YYYY-MM-DD. Anything else becomes ''."""
    s = str(value or "").strip()
    if re.fullmatch(r"\d{8}", s) and s != "00000000":
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return s
    return ""


def index_rows(leie: list[dict], sam: list[dict]) -> list[dict]:
    """One row per (npi, source); the earliest date wins when a source repeats."""
    best: dict[tuple[str, str], dict] = {}

    def keep(row: dict) -> None:
        key = (row["npi"], row["source"])
        old = best.get(key)
        if old is None or (row["date"] and (not old["date"] or row["date"] < old["date"])):
            best[key] = row

    for r in leie:
        npi = _valid_npi(r.get("NPI"))
        if not npi or str(r.get("REINDATE") or "").strip() not in ("", "00000000"):
            continue
        keep({"npi": npi, "source": "leie", "date": _iso_date(r.get("EXCLDATE")),
              "excl_type": str(r.get("EXCLTYPE") or "").strip(),
              "sam_first": "", "sam_last": "", "sam_agency": ""})
    for r in sam:
        npi = _valid_npi(r.get("npi"))
        if not npi or r.get("record_status") != "Active":
            continue
        keep({"npi": npi, "source": "sam", "date": _iso_date(r.get("active_date")),
              "excl_type": "",
              "sam_first": str(r.get("first_name") or "").strip(),
              "sam_last": str(r.get("last_name") or "").strip(),
              "sam_agency": str(r.get("excluding_agency") or "").strip()})
    return sorted(best.values(), key=lambda x: (x["npi"], x["source"]))


def check_controls(leie_source_rows: int, sam_source_rows: int, leie_rows: int, sam_rows: int) -> None:
    """An empty reference table is not 'nobody is excluded'; refuse to publish it."""
    if leie_source_rows == 0:
        raise ValueError("LEIE source table returned no rows; refusing to publish an empty exclusions index")
    if sam_source_rows == 0:
        raise ValueError("SAM source table returned no rows; refusing to publish an empty exclusions index")
    if leie_rows < MIN_LEIE_ROWS:
        raise ValueError(f"LEIE kept only {leie_rows} rows (minimum {MIN_LEIE_ROWS}); the reinstatement filter may be wrong")
    if sam_rows < MIN_SAM_ROWS:
        raise ValueError(f"SAM kept only {sam_rows} rows (minimum {MIN_SAM_ROWS}); the status filter may be wrong")


def _read(client, sql: str, config) -> tuple[list[dict], int]:
    job = client.query(sql, job_config=config)
    rows = [dict(r.items()) for r in job.result()]
    return rows, int(job.total_bytes_billed or 0)


def main() -> None:
    from google.cloud import bigquery

    from claims_sources._cohorts import bq_job_config

    client = bigquery.Client(project=PROJECT)
    cfg = bq_job_config(MAX_BYTES_BILLED)
    leie, b1 = _read(client, f"""
        SELECT NPI, EXCLDATE, EXCLTYPE, REINDATE FROM `{LEIE_TABLE}`
        WHERE REGEXP_CONTAINS(NPI, r'^[0-9]{{10}}$') AND NPI != '0000000000'""", cfg)
    sam, b2 = _read(client, f"""
        SELECT npi, CAST(active_date AS STRING) AS active_date, first_name, last_name,
               excluding_agency, record_status FROM `{SAM_TABLE}`
        WHERE REGEXP_CONTAINS(npi, r'^[0-9]{{10}}$') AND npi != '0000000000'""", cfg)
    rows = index_rows(leie, sam)
    leie_rows = sum(r["source"] == "leie" for r in rows)
    sam_rows = sum(r["source"] == "sam" for r in rows)
    check_controls(len(leie), len(sam), leie_rows, sam_rows)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with CSV_PATH.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    JSON_PATH.write_text(json.dumps({
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "leie_rows": leie_rows, "sam_rows": sam_rows,
        "leie_source_rows": len(leie), "sam_source_rows": len(sam),
    }, indent=2) + "\n")
    print(f"leie_rows={leie_rows} sam_rows={sam_rows} source=({len(leie)},{len(sam)}) "
          f"bytes_billed={b1 + b2} (leie {b1}, sam {b2})")


if __name__ == "__main__":
    main()
