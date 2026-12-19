"""H58 check: is meta.lastUpdated a per-record edit date or an export stamp?

Pre-registered as H58 (frontend/src/data/findings.ts, `record-staleness`). A
staleness measure needs a date that says when a record last changed. This
check reads meta.lastUpdated for every record of the six resource types in
every archived release and reports, per release and resource: rows, rows with
a value, distinct values, distinct calendar days, the earliest and latest
value, the most common day and its share, and how many values fall more than
one day before the release date. Nothing here is a staleness measure.

Reads the release archive on Cloudflare R2 with the read-only key (see
ndh_quality/ndh_quality/r2.py). No warehouse, no BigQuery, $0. Load only:
    eval "$(grep -E '^R2_(ACCOUNT_ID|RO_[A-Z_]+|BUCKET)=' .env.production | sed 's/^/export /')"
    <python with ndh_quality installed> analysis/h58_lastupdated_check.py [--release ...]

Writes docs/methodology/runs/2026-12-18-h58-lastupdated.json (counts and
dates only). A release that reads zero rows for any resource stops the run.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import pathlib
import sys
import time

try:
    from analysis.atomic_io import atomic_write_text, locked
except ImportError:  # run as a script from analysis/
    from atomic_io import atomic_write_text, locked  # type: ignore[no-redef]

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "methodology" / "runs" / "2026-12-18-h58-lastupdated.json"


def summarize_days(release: str, days: list[tuple]) -> dict:
    """Per-day rows (day, n, distinct values, min value, max value) to one summary. Pure.

    `day` is None for records with no meta.lastUpdated.
    """
    rel = dt.date.fromisoformat(release)
    rows = sum(n for _, n, *_ in days)
    dated = [(d, n, dv, mn, mx) for d, n, dv, mn, mx in days if d is not None]
    with_value = sum(n for _, n, *_ in dated)
    modal = max(dated, key=lambda x: x[1]) if dated else None
    early = sum(n for d, n, *_ in dated if dt.date.fromisoformat(d) < rel - dt.timedelta(days=1))
    after = sum(n for d, n, *_ in dated if dt.date.fromisoformat(d) > rel)
    return {
        "rows": rows,
        "with_last_updated": with_value,
        "without_last_updated": rows - with_value,
        "distinct_values": sum(dv for _, _, dv, _, _ in dated),
        "distinct_days": len(dated),
        "min": min((mn for *_, mn, _ in dated), default=None),
        "max": max((mx for *_, mx in dated), default=None),
        "modal_day": modal[0] if modal else None,
        "modal_day_share": (modal[1] / with_value) if modal and with_value else None,
        "more_than_one_day_before_release": early,
        "after_release_date": after,
        "days": [{"day": d, "rows": n} for d, n, *_ in sorted(dated, key=lambda x: -x[1])[:10]],
    }


RETRIES, WAIT_S = 5, 60


def day_sql(src: str) -> str:
    return f"""
with t as (select json_extract_string(resource, '$.meta.lastUpdated') lu from {src})
select substr(lu, 1, 10) lu_day, count(*) n, count(distinct lu) dv, min(lu) mn, max(lu) mx
from t group by 1
"""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--release", action="append", default=None)
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args(argv)

    sys.path.insert(0, str(ROOT / "ndh_quality"))
    import sqlalchemy
    from ndh_quality import r2

    archive = r2.R2Archive(extra_setup=r2.spill_setup() + r2.network_setup())
    releases = args.release or archive.releases()
    counts = archive.require(releases)
    out = {"check": "H58", "question": "Does meta.lastUpdated vary inside a release, or is it "
           "stamped at export?", "source": "AINPI release archive on R2 (Delta, read-only)",
           "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "releases": {}}
    for rel in releases:
        out["releases"][rel] = {}
        for res in r2.RESOURCES:
            t0 = time.time()
            for attempt in range(1, RETRIES + 1):
                try:
                    with archive.engine.connect() as c:
                        days = [tuple(r) for r in c.execute(
                            sqlalchemy.text(day_sql(archive.source(res, rel)))).fetchall()]
                    break
                except Exception as exc:  # noqa: BLE001 - redacted and re-raised
                    msg = archive.redact(f"{res} {rel}: {type(exc).__name__}: {exc}")
                    archive.reset()
                    if attempt == RETRIES or not r2.is_network_error(msg):
                        raise SystemExit(msg)
                    print(f"{res} {rel}: network error, retry {attempt} in {WAIT_S}s", flush=True)
                    time.sleep(WAIT_S)
            s = summarize_days(rel, days)
            if s["rows"] != counts[rel][res]:
                raise SystemExit(f"{res} {rel}: read {s['rows']} rows, archive count is "
                                 f"{counts[rel][res]}")
            out["releases"][rel][res] = s
            print(f"{rel} {res:<26} rows={s['rows']:>10,} distinct_days={s['distinct_days']:>4} "
                  f"modal={s['modal_day']} share={s['modal_day_share']:.4f} "
                  f"early={s['more_than_one_day_before_release']:,} ({time.time() - t0:.0f}s)",
                  flush=True)
    with locked("h58-lastupdated"):
        atomic_write_text(args.out, json.dumps(out, indent=2) + "\n")
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
