"""Build the two small reference files the provider search reads.

  frontend/src/data/zip3-states.json     {"152": ["PA"], ...}
      The states a three-digit ZIP prefix belongs to, as listed in the CMS
      file itself. `practitioner_search` is clustered by state, so a ZIP query
      also filters on these states; without that it reads about 842 MB.
  frontend/src/data/taxonomy-names.json  {"207Q00000X": "Family Medicine", ...}
      Specialty names from PractitionerRole.specialty in the CMS file.

Run by hand once per release, after practitioner_search is rebuilt:

    python3 analysis/build_search_reference.py                     # two capped queries, about 185 MB
    python3 analysis/build_search_reference.py --zip3-csv a.csv --names-csv b.csv   # no query

The CSV columns are the queries' columns: z3,state,n and code,display,n.
"""
from __future__ import annotations

import argparse
import collections
import csv
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from claims_sources._cohorts import VALID_US_JURISDICTIONS, bq_job_config  # noqa: E402

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "frontend" / "src" / "data"
PROJECT = "thematic-fort-453901-t7"
BYTES_CAP = 1_000_000_000

MIN_PREFIX_ROWS = 5
MIN_STATE_SHARE = 0.01
NUCC_RE = re.compile(r"^[0-9]{3}[A-Z0-9]{6}X$")

ZIP3_SQL = f"""
SELECT SUBSTR(zip5, 1, 3) AS z3, state, COUNT(*) AS n
FROM `{PROJECT}.cms_npd.practitioner_search`
WHERE zip5 IS NOT NULL AND state IS NOT NULL
GROUP BY 1, 2
"""
# The first specialty of each role carries its own display text; that is enough
# to name a code, and `_specialty_codes` (every code) carries no text.
NAMES_SQL = f"""
SELECT _specialty_code AS code, _specialty_display AS display, COUNT(*) AS n
FROM `{PROJECT}.cms_npd.practitioner_role`
WHERE _specialty_code IS NOT NULL AND _specialty_display IS NOT NULL
GROUP BY 1, 2
"""


def zip3_states(rows) -> dict[str, list[str]]:
    """States holding at least 1% of a prefix's rows, most common first.

    The file's state field also holds city names, military codes and foreign
    codes. Those rows are removed before the total is taken, so both the
    minimum and the share are counted over usable rows only.
    """
    counts: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for z3, state, n in rows:
        if re.fullmatch(r"\d{3}", z3 or "") and state in VALID_US_JURISDICTIONS:
            counts[z3][state] += int(n)
    out = {}
    for z3 in sorted(counts):
        total = sum(counts[z3].values())
        if total < MIN_PREFIX_ROWS:
            continue
        out[z3] = [s for s, n in sorted(counts[z3].items(), key=lambda kv: (-kv[1], kv[0]))
                   if n / total >= MIN_STATE_SHARE]
    return out


_UPPER = {"MRI", "ESRD", "FQHC", "CORF", "LEA", "PACE", "EEG", "VA", "OMM", "NMT", "MS", "RN",
          "M.D.", "U.S."}
_FIXED = {"PHD": "PhD", "PH.D.": "Ph.D.", "PHC": "PhC"}
_SMALL = {"AND", "OR", "OF", "THE", "WITH", "WITHIN", "FOR", "IN", "ON", "AN", "A", "AND/OR"}
_WORD_RE = re.compile(r"[A-Z][A-Z.'/]*")


def title_case(text: str) -> str:
    """Title case for an upper-case NUCC display name, keeping abbreviations."""
    src = " ".join(text.upper().split())

    def fix(m: re.Match) -> str:
        w = m.group(0)
        if w in _UPPER:
            return w
        if w in _FIXED:
            return _FIXED[w]
        if w in _SMALL and m.start() > 0 and src[m.start() - 1] == " ":
            return w.lower()
        return "/".join(p[:1] + p[1:].lower() for p in w.split("/"))

    return _WORD_RE.sub(fix, src).replace("in Vitro", "In Vitro")


def taxonomy_names(rows) -> dict[str, str]:
    """Most common name per code, with the profession put before a specialization.

    The CMS text for 1041C0700X is only "CLINICAL"; its base code 104100000X
    (first four characters, then 00000X) is "SOCIAL WORKER". A code whose base
    has no name in the file keeps its own text.
    """
    best: dict[str, tuple[int, str]] = {}
    for code, display, n in rows:
        if not NUCC_RE.match(code or "") or not (display or "").strip():
            continue
        cand = (int(n), display.strip())
        if code not in best or cand > best[code]:
            best[code] = cand

    def full_name(code: str) -> str:
        own = best[code][1]
        base = best.get(code[:4] + "00000X", (0, ""))[1]
        return own if not base or base.upper() in own.upper() else f"{base}, {own}"

    return {c: title_case(full_name(c)) for c in sorted(best)}


def write_json(path: pathlib.Path, data: dict, minimum: int) -> None:
    """A short result means the source changed or the query read nothing."""
    if len(data) < minimum:
        raise SystemExit(f"{path.name}: {len(data)} entries, expected at least {minimum}; not written")
    path.write_text(json.dumps(data, indent=0, ensure_ascii=False, separators=(",", ": ")) + "\n")
    print(f"wrote {path} ({len(data)} entries)")


def _csv_rows(path: pathlib.Path, cols):
    with path.open(newline="", encoding="utf-8") as fh:
        return [tuple(r[c] for c in cols) for r in csv.DictReader(fh)]


def _query_rows(sql: str, cols):
    from google.cloud import bigquery

    client = bigquery.Client(project=PROJECT)
    return [tuple(r[c] for c in cols) for r in client.query(sql, job_config=bq_job_config(BYTES_CAP)).result()]


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--zip3-csv", type=pathlib.Path, help="read z3,state,n from this file instead of BigQuery")
    ap.add_argument("--names-csv", type=pathlib.Path, help="read code,display,n from this file instead of BigQuery")
    ap.add_argument("--out-dir", type=pathlib.Path, default=OUT_DIR)
    args = ap.parse_args(argv)
    zcols, ncols = ("z3", "state", "n"), ("code", "display", "n")
    zrows = _csv_rows(args.zip3_csv, zcols) if args.zip3_csv else _query_rows(ZIP3_SQL, zcols)
    nrows = _csv_rows(args.names_csv, ncols) if args.names_csv else _query_rows(NAMES_SQL, ncols)
    write_json(args.out_dir / "zip3-states.json", zip3_states(zrows), minimum=800)
    write_json(args.out_dir / "taxonomy-names.json", taxonomy_names(nrows), minimum=500)


if __name__ == "__main__":
    main()
