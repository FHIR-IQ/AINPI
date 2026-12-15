"""Weekly index of OIG LEIE and SAM exclusions keyed by NPI.

Provider profile pages load this CSV in memory so they never query BigQuery
for exclusions. Filters match rosterSql() in frontend/src/lib/roster-sources.ts:
LEIE rows still excluded (REINDATE is the '00000000' sentinel, blank or NULL),
SAM rows with record_status 'Active', and a 10-digit NPI that is not all zeros.

LEIE keeps one row per NPI. SAM keeps one row per NPI and name: 75 NPIs carried
more than one name in the 2026-04-30 extract, and only one of them may be the
NPI's real holder. SAM names are NOT cross-checked against NPPES here. SAM
carries clerical NPI errors (the H40 false positives); the profile page compares
names live, so it needs every name, and `sam_name` for a firm.

Each source carries its own date in the sidecar, because the two tables are
loaded at different times (SAM by hand). `leie_as_of` is the day the LEIE table
was last loaded; `sam_as_of` is the newest `creation_date` among all SAM rows,
never later than the day that table was loaded. The site decides at read time
whether a copy is recent enough to count (exclusions-index.ts). `generated_at`
is when this file was built and is never the date of a source.

Run order: after analysis/ingest_oig_leie.py (H24) and ingest_sam_exclusions.py
(H25), before analysis/suppression.py --apply.

Writes:
    frontend/public/api/v1/exclusions-index.csv   npi,source,date,excl_type,sam_first,sam_last,sam_agency,sam_name
    frontend/public/api/v1/exclusions-index.json  date of each source, positive-control counts
"""
from __future__ import annotations

import csv
import io
import json
import pathlib
import re
from datetime import date, datetime, timezone

PROJECT = "thematic-fort-453901-t7"
DATASET = "cms_npd"
LEIE_TABLE = f"{PROJECT}.{DATASET}.oig_leie"
SAM_TABLE = f"{PROJECT}.{DATASET}.sam_exclusions"

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "frontend" / "public" / "api" / "v1"
CSV_PATH = OUT_DIR / "exclusions-index.csv"
JSON_PATH = OUT_DIR / "exclusions-index.json"

FIELDS = ["npi", "source", "date", "excl_type", "sam_first", "sam_last", "sam_agency", "sam_name"]
MIN_LEIE_ROWS = 1000
MIN_SAM_ROWS = 100
# Per query. Three small table scans; far below the project-wide 100 GB default.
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


def _norm(value) -> str:
    """Letters and digits only, so that 'Doe.' and 'DOE' are one name."""
    return " ".join(re.sub(r"[^A-Z0-9]+", " ", str(value or "").upper()).split())


def index_rows(leie: list[dict], sam: list[dict]) -> list[dict]:
    """One LEIE row per NPI and one SAM row per NPI and name; the earliest date wins."""
    best: dict[tuple[str, ...], dict] = {}

    def keep(key: tuple[str, ...], row: dict) -> None:
        # Earliest date first; a row with no date only when there is no other.
        # The names settle a tie, so the output does not depend on table order.
        rank = (not row["date"], *(row[f] for f in FIELDS[2:]))
        old = best.get(key)
        if old is None or rank < (not old["date"], *(old[f] for f in FIELDS[2:])):
            best[key] = row

    for r in leie:
        npi = _valid_npi(r.get("NPI"))
        if not npi or str(r.get("REINDATE") or "").strip() not in ("", "00000000"):
            continue
        keep((npi, "leie"), {
            "npi": npi, "source": "leie", "date": _iso_date(r.get("EXCLDATE")),
            "excl_type": str(r.get("EXCLTYPE") or "").strip(),
            "sam_first": "", "sam_last": "", "sam_agency": "", "sam_name": ""})
    for r in sam:
        npi = _valid_npi(r.get("npi"))
        if not npi or r.get("record_status") != "Active":
            continue
        first, last, name = (str(r.get(f) or "").strip() for f in ("first_name", "last_name", "name"))
        keep((npi, "sam", _norm(first), _norm(last), _norm(name)), {
            "npi": npi, "source": "sam", "date": _iso_date(r.get("active_date")), "excl_type": "",
            "sam_first": first, "sam_last": last,
            "sam_agency": str(r.get("excluding_agency") or "").strip(), "sam_name": name})
    return sorted(best.values(), key=lambda x: (x["npi"], x["source"], x["sam_last"], x["sam_first"],
                                                x["sam_name"], x["date"]))


def source_dates(leie_modified: datetime | None, sam_modified: datetime | None,
                 sam_newest: str | None) -> tuple[str, str]:
    """(leie_as_of, sam_as_of). Raises when either cannot be told: a list with
    no date must not be published as if it were today's."""
    if leie_modified is None:
        raise ValueError("LEIE table has no last-modified date; refusing to publish an undated list")
    if sam_modified is None:
        raise ValueError("SAM table has no last-modified date; refusing to publish an undated list")
    try:
        newest = date.fromisoformat(_iso_date(sam_newest))
    except ValueError:
        raise ValueError("SAM rows carry no readable creation_date; refusing to publish an undated list") from None
    return leie_modified.date().isoformat(), min(newest, sam_modified.date()).isoformat()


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


def build(client, cfg) -> tuple[list[dict], dict, dict[str, int]]:
    """(index rows, sidecar, bytes billed per query)."""
    leie, b1 = _read(client, f"""
        SELECT NPI, EXCLDATE, EXCLTYPE, REINDATE FROM `{LEIE_TABLE}`
        WHERE REGEXP_CONTAINS(NPI, r'^[0-9]{{10}}$') AND NPI != '0000000000'""", cfg)
    sam, b2 = _read(client, f"""
        SELECT npi, CAST(active_date AS STRING) AS active_date, name, first_name, last_name,
               excluding_agency, record_status FROM `{SAM_TABLE}`
        WHERE REGEXP_CONTAINS(npi, r'^[0-9]{{10}}$') AND npi != '0000000000'""", cfg)
    # Over every row, not only the 4% that carry an NPI: this dates the extract.
    newest, b3 = _read(client, f"""
        SELECT MAX(IF(REGEXP_CONTAINS(CAST(creation_date AS STRING), r'^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$'),
                      CAST(creation_date AS STRING), NULL)) AS newest
        FROM `{SAM_TABLE}`""", cfg)
    leie_as_of, sam_as_of = source_dates(
        client.get_table(LEIE_TABLE).modified, client.get_table(SAM_TABLE).modified,
        newest[0]["newest"] if newest else None)
    rows = index_rows(leie, sam)
    leie_rows = sum(r["source"] == "leie" for r in rows)
    sam_rows = sum(r["source"] == "sam" for r in rows)
    check_controls(len(leie), len(sam), leie_rows, sam_rows)
    return rows, {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "leie_as_of": leie_as_of, "sam_as_of": sam_as_of,
        "leie_rows": leie_rows, "sam_rows": sam_rows,
        "leie_source_rows": len(leie), "sam_source_rows": len(sam),
    }, {"leie": b1, "sam": b2, "sam_date": b3}


def to_csv(rows: list[dict]) -> str:
    out = io.StringIO(newline="")
    w = csv.DictWriter(out, fieldnames=FIELDS, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    return out.getvalue()


def main() -> None:
    from google.cloud import bigquery

    from claims_sources._cohorts import bq_job_config

    rows, side, billed = build(bigquery.Client(project=PROJECT), bq_job_config(MAX_BYTES_BILLED))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    CSV_PATH.write_text(to_csv(rows), encoding="utf-8", newline="")
    JSON_PATH.write_text(json.dumps(side, indent=2) + "\n")
    print(" ".join(f"{k}={v}" for k, v in side.items()), f"bytes_billed={sum(billed.values())} {billed}")


if __name__ == "__main__":
    main()
