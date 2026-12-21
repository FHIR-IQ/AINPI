"""Export Directory Readings (dq-results.json) to one long-format parquet file.

One row per row of frontend/public/api/v1/dq-results.json, for the
`directory_readings` Delta table in the Databricks share
(analysis/databricks_publish.py --table directory_readings). These are the
rows behind https://ainpi.dev/readings.

Nothing is recomputed and nothing is added: a (rule, release) with no row in
the JSON has no row here. A missing reading is "not measured", never a zero.
Superseded rows are kept, with live = false, so the table carries the same
history the JSON does.

The same publication rule as the /readings page
(frontend/src/lib/directory-readings.ts) is applied before anything is written:

  * A row that is not trusted (status error or control_failed, or a value,
    numerator or denominator that is not a finite number) gets no value,
    numerator, denominator or detail. An error message can quote an input
    value.
  * For a trusted row, detail keeps only what the page would print: key=value
    tokens whose value is numeric, or one of the allow-listed words in
    ENUM_VALUES for that key, plus the section headings the page knows,
    written in the page's plain words. Everything from the first "(" on is
    dropped, because the registry appends exception text there.

The page formats numbers with thousands separators and renames `worst` to
"lowest type" for display. This export does neither: the detail column is data,
so it keeps the raw key=value tokens. Sections are joined with " | ", and a
section the page labels starts with its plain-word heading and a colon. A
detail with nothing left is null.

threshold is the threshold value and threshold_op its comparison operator
(>=, ==, ...), both null for a monitor rule.

release_date is a STRING, as on every other table in the share, and is the
partition column. The file covers every release at once, because dq_run.py can
supersede an earlier release's row; it is loaded with one CREATE OR REPLACE,
never one release at a time.

Usage:
    python analysis/readings_parquet.py
    python analysis/readings_parquet.py --src frontend/public/api/v1/dq-results.json --out /tmp/r.parquet

Output (gitignored, as is all of frontend/data/):
    frontend/data/parquet-export/directory_readings/directory_readings.parquet
"""
from __future__ import annotations

import argparse
import json
import math
import pathlib
import re
from typing import Optional

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC_PATH = REPO_ROOT / "frontend" / "public" / "api" / "v1" / "dq-results.json"
OUT_PATH = (REPO_ROOT / "frontend" / "data" / "parquet-export" / "directory_readings"
            / "directory_readings.parquet")

SCHEMA_VERSION = 1

# Column order is the table schema. Keep it stable: databricks_publish.py
# compares parquet columns to the table before any write.
COLUMNS = [
    "rule_id",
    "rule_version",
    "hypotheses",
    "relation",
    "measure",
    "severity",
    "threshold",
    "threshold_op",
    "numerator",
    "denominator",
    "value",
    "control_count",
    "control_previous",
    "control_passed",
    "status",
    "detail",
    "release_date",
    "live",
    "superseded_by",
    "measure_value",
    "measure_agrees",
    "input_rows",
    "rules_sha256",
    "engine",
    "git_sha",
    "run_at",
    "generated_at",
]

# ---------------------------------------------------------------------------
# The publication rule, mirrored from frontend/src/lib/directory-readings.ts.
# Change both together; tests/test_readings_parquet.py pins the Python side
# against the cases in frontend/tests/lib/directory-readings.test.ts.
# ---------------------------------------------------------------------------

UNTRUSTED_STATUSES = frozenset({"error", "control_failed"})

# HEADING_WORDS in the TypeScript. Only these headings are written, in these
# words; any other heading is dropped.
HEADING_WORDS = {
    "not scored": "reported, not tested",
    "resolved/present by type": "resolved / present, by referring type",
    "present/unresolved/records": "present / unresolved / records carrying one",
    "controls": "controls",
}

# ENUM_VALUES in the TypeScript: keys whose value is a word, and the words each
# may take.
ENUM_VALUES = {
    "worst": frozenset({"role", "affiliation", "endpoint"}),
    "contract_basis": frozenset({"insurance_plan", "no_plans_in_release",
                                 "no_contract_ids_in_addresses"}),
}

# ASCII classes on purpose: Python's \d and \s match more than JavaScript's.
KEY_RE = re.compile(r"[a-z][a-z0-9_.]*")
NUMERIC_RE = re.compile(r"[0-9]+(?:\.[0-9]+)?%?(?:/[0-9]+(?:\.[0-9]+)?%?)*")
_SECTION_SPLIT = re.compile(r"\s+\|\s+")
_WS = re.compile(r"\s+")


def detail_item(tok: str) -> Optional[tuple[str, str]]:
    """(key, value) for an allow-listed key=value token, else None."""
    eq = tok.find("=")
    if eq <= 0:
        return None
    key, value = tok[:eq], tok[eq + 1:]
    if not KEY_RE.fullmatch(key):
        return None
    allowed = ENUM_VALUES.get(key)
    if allowed is not None:
        return (key, value) if value in allowed else None
    if not NUMERIC_RE.fullmatch(value):
        return None
    return key, value


def parse_detail(detail: Optional[str]) -> list[dict]:
    """The sections parseDetail() would print, with raw keys and values.

    Each section is {"heading": plain words or None, "items": [(key, value)]}.
    Same splitting as the TypeScript: drop from the first "(", split sections
    on " | ", tokens on whitespace; a run of non key=value tokens before a
    section's items is its heading, kept only when HEADING_WORDS knows it.
    """
    if not detail or not detail.strip():
        return []
    paren = detail.find("(")
    body = detail[:paren] if paren >= 0 else detail
    sections: list[dict] = []
    for part in _SECTION_SPLIT.split(body):
        items: list[tuple[str, str]] = []
        heading_words: list[str] = []

        def flush() -> None:
            if items:
                raw = re.sub(r":$", "", " ".join(heading_words)).strip()
                sections.append({"heading": HEADING_WORDS.get(raw) if raw else None,
                                 "items": list(items)})

        for tok in (t for t in _WS.split(part) if t):
            if tok.find("=") > 0:
                item = detail_item(tok)
                if item:
                    items.append(item)
            else:
                if items:
                    flush()
                    items = []
                    heading_words = []
                heading_words.append(tok)
        flush()
    return sections


def published_detail(detail: Optional[str]) -> Optional[str]:
    """The detail string as the table publishes it, or None when nothing is left."""
    out = []
    for s in parse_detail(detail):
        tokens = " ".join(f"{k}={v}" for k, v in s["items"])
        out.append(f"{s['heading']}: {tokens}" if s["heading"] else tokens)
    return " | ".join(out) or None


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_trusted(row: dict) -> bool:
    """toReading()'s `trusted`: a good status and a finite value, numerator and denominator."""
    return (row.get("status") not in UNTRUSTED_STATUSES
            and _finite(row.get("value"))
            and _finite(row.get("numerator"))
            and _finite(row.get("denominator")))


# ---------------------------------------------------------------------------


def _float(v) -> Optional[float]:
    return None if v is None else float(v)


def _int(v) -> Optional[int]:
    return None if v is None else int(v)


def input_rows(fingerprint: Optional[dict]) -> Optional[str]:
    """Per-table row counts of the fingerprint as JSON text, sorted keys.

    Only the entries that are a table with a row count; the rules hash, the
    source label and any export hash are left out.
    """
    counts = {k: v["rows"] for k, v in (fingerprint or {}).items()
              if isinstance(v, dict) and "rows" in v}
    return json.dumps(counts, sort_keys=True) if counts else None


def build_rows(doc: dict) -> list[dict]:
    """Flatten a dq-results.json document into one dict per row."""
    if doc.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"dq-results.json schema_version {doc.get('schema_version')!r}; "
                         f"this exporter reads {SCHEMA_VERSION}")
    generated_at = doc["generated_at"]
    rows: list[dict] = []
    seen: set = set()
    for i, r in enumerate(doc["rows"]):
        if not r.get("release_date"):
            raise ValueError(f"row {i} ({r.get('rule_id')}) has no release_date")
        key = (r["rule_id"], r["rule_version"], r["release_date"], r["run_at"])
        if key in seen:
            raise ValueError(f"two rows for {key}")
        seen.add(key)
        trusted = is_trusted(r)
        threshold = r.get("threshold") or None
        fp = r.get("input_fingerprint") or {}
        rows.append({
            "rule_id": r["rule_id"],
            "rule_version": int(r["rule_version"]),
            "hypotheses": ",".join(r.get("hypotheses") or []) or None,
            "relation": r.get("relation"),
            "measure": r.get("measure"),
            "severity": r.get("severity"),
            "threshold": None if threshold is None else float(threshold["value"]),
            "threshold_op": None if threshold is None else threshold.get("op"),
            "numerator": _float(r.get("numerator")) if trusted else None,
            "denominator": _float(r.get("denominator")) if trusted else None,
            "value": _float(r.get("value")) if trusted else None,
            "control_count": _int(r.get("control_count")),
            "control_previous": _int(r.get("control_previous")),
            "control_passed": r.get("control_passed"),
            "status": r["status"],
            "detail": published_detail(r.get("detail")) if trusted else None,
            "release_date": r["release_date"],
            "live": r.get("superseded_by") is None,
            "superseded_by": r.get("superseded_by"),
            "measure_value": _float(r.get("measure_value")),
            "measure_agrees": r.get("measure_agrees"),
            "input_rows": input_rows(fp),
            "rules_sha256": fp.get("rules_sha256"),
            "engine": r.get("engine"),
            "git_sha": r.get("git_sha"),
            "run_at": r["run_at"],
            "generated_at": generated_at,
        })
    return rows


def schema():
    import pyarrow as pa
    s, f, i, b = pa.string(), pa.float64(), pa.int64(), pa.bool_()
    types = {
        "rule_version": i, "threshold": f, "numerator": f, "denominator": f,
        "value": f, "control_count": i, "control_previous": i,
        "control_passed": b, "live": b, "measure_value": f,
    }
    return pa.schema([(c, types.get(c, s)) for c in COLUMNS])


def write_parquet(rows: list[dict], out: pathlib.Path) -> int:
    import pyarrow as pa
    import pyarrow.parquet as pq
    if not rows:
        raise SystemExit("directory readings export has 0 rows; refusing to write an empty table")
    table = pa.Table.from_pylist(rows, schema=schema())
    out.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, out)
    return table.num_rows


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--src", default=str(SRC_PATH))
    ap.add_argument("--out", default=str(OUT_PATH))
    a = ap.parse_args(argv)
    doc = json.loads(pathlib.Path(a.src).read_text())
    rows = build_rows(doc)
    n = write_parquet(rows, pathlib.Path(a.out))
    live = sum(r["live"] for r in rows)
    print(f"wrote {n} rows ({live} live) to {a.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
