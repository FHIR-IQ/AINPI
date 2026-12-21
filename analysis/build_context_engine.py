"""Build and check the provider-directory context engine package (databricks/context-engine/).

WHAT THIS IS FOR

The package holds metric definitions, Unity Catalog metric view templates and
benchmark questions shaped after Databricks' published description of a Genie
Context Engine. It is an independent AINPI package, not a Databricks product.
This script writes the benchmark CSV from the YAML and checks that every
benchmark answer still equals the published file it was copied from.

    python3 analysis/build_context_engine.py            # write questions.csv
    python3 analysis/build_context_engine.py --check    # fail if the CSV or any answer is stale

No network, no warehouse. Everything it reads is committed in the repo.

SELECTORS

A benchmark source key is a dot-separated path into a JSON file. A segment
`name[k=v,k2=v2]` picks the single list item under `name` whose fields equal
the given values (compared as strings; `null` matches JSON null). Zero
matches resolves to MISSING; more than one match is an error, so a re-run
that adds a second live row cannot be read silently.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import pathlib
import re
import sys

import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
PACKAGE = REPO_ROOT / "databricks" / "context-engine"
QUESTIONS_YAML = PACKAGE / "benchmarks" / "questions.yaml"
QUESTIONS_CSV = PACKAGE / "benchmarks" / "questions.csv"
METRICS_DIR = PACKAGE / "metrics"
VIEWS_DIR = PACKAGE / "metric_views"

CSV_COLUMNS = [
    "id", "audience", "topic", "kind", "release", "question", "expected_answer",
    "answerable_from", "source_file", "source_key", "match", "source_value",
]
AUDIENCES = {"payer_network", "state_medicaid", "researcher"}
KINDS = {"answer", "refusal"}
MATCHES = {"equals", "contains", "absent", "keys"}
ANSWERABLE_FROM = {"archive_tables", "directory_readings", "measures",
                   "published_finding", "none"}


class _Missing:
    def __repr__(self) -> str:
        return "MISSING"


MISSING = _Missing()
_SEGMENT = re.compile(r"^([^\[\]]+)(?:\[([^\]]*)\])?$")


def _split(key: str) -> list[str]:
    """Split on dots that are not inside brackets."""
    parts, depth, cur = [], 0, ""
    for ch in key:
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
        if ch == "." and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return parts


def _matches(item, conds: dict[str, str]) -> bool:
    if not isinstance(item, dict):
        return False
    for k, v in conds.items():
        got = item.get(k, MISSING)
        if got is MISSING:
            return False
        if v == "null":
            if got is not None:
                return False
        elif got is None or str(got) != v:
            return False
    return True


def resolve(doc, key: str):
    """Value at `key` in `doc`, or MISSING. Raises on an ambiguous selector."""
    cur = doc
    for seg in _split(key):
        m = _SEGMENT.match(seg)
        if not m:
            raise ValueError(f"bad selector segment {seg!r} in {key!r}")
        name, sel = m.group(1), m.group(2)
        if not isinstance(cur, dict) or name not in cur:
            return MISSING
        cur = cur[name]
        if sel is not None:
            conds = dict(c.split("=", 1) for c in sel.split(",") if c)
            if not isinstance(cur, list):
                raise ValueError(f"{name!r} is not a list in {key!r}")
            hits = [it for it in cur if _matches(it, conds)]
            if len(hits) > 1:
                raise ValueError(f"selector {seg!r} matches {len(hits)} items in {key!r}")
            if not hits:
                return MISSING
            cur = hits[0]
    return cur


_DOCS: dict[str, object] = {}


def load_json(rel: str):
    if rel not in _DOCS:
        _DOCS[rel] = json.loads((REPO_ROOT / rel).read_text())
    return _DOCS[rel]


def load_questions() -> list[dict]:
    return yaml.safe_load(QUESTIONS_YAML.read_text())["questions"]


def check_question(q: dict) -> list[str]:
    """Problems with one question; empty when its source still holds the answer."""
    problems = []
    qid = q.get("id", "?")
    for field in ("id", "audience", "topic", "kind", "release", "question",
                  "expected_answer", "answerable_from", "source"):
        if field not in q:
            problems.append(f"{qid}: missing {field}")
    if problems:
        return problems
    if q["audience"] not in AUDIENCES:
        problems.append(f"{qid}: audience {q['audience']!r}")
    if q["kind"] not in KINDS:
        problems.append(f"{qid}: kind {q['kind']!r}")
    if q["answerable_from"] not in ANSWERABLE_FROM:
        problems.append(f"{qid}: answerable_from {q['answerable_from']!r}")
    if (q["kind"] == "refusal") != (q["answerable_from"] == "none"):
        problems.append(f"{qid}: a refusal, and only a refusal, is answerable_from none")
    src = q["source"]
    if not src.get("file", "").startswith("frontend/public/api/v1/"):
        problems.append(f"{qid}: source file must be under frontend/public/api/v1/")
        return problems
    if not (REPO_ROOT / src["file"]).exists():
        return problems + [f"{qid}: {src['file']} does not exist"]
    match = src.get("match")
    if match not in MATCHES:
        return problems + [f"{qid}: match {match!r}"]
    doc = load_json(src["file"])
    try:
        got = resolve(doc, src["key"])
    except ValueError as e:
        return problems + [f"{qid}: {e}"]
    if match == "absent":
        if got is not MISSING:
            problems.append(f"{qid}: expected nothing at {src['key']}, found a value")
    elif got is MISSING:
        problems.append(f"{qid}: {src['file']} has no {src['key']}")
    elif match == "equals":
        # Same value and same JSON type: 1 must not pass for true, nor "36" for 36.
        if not (got == src["value"] and type(got) is type(src["value"])):
            problems.append(f"{qid}: {src['key']} is {got!r}, expected {src['value']!r}")
    elif match == "contains":
        if not isinstance(got, str) or str(src["value"]) not in got:
            problems.append(f"{qid}: {src['key']} does not contain {src['value']!r}")
    elif match == "keys":
        if not isinstance(got, dict) or sorted(got) != sorted(src["value"]):
            problems.append(f"{qid}: keys of {src['key']} are not {src['value']!r}")
    if match == "equals" and got is not MISSING:
        # The prose must state the value it was copied from, so editing one
        # without the other fails.
        v = src["value"]
        shown = f"{v:,}" if isinstance(v, int) and not isinstance(v, bool) else str(v)
        if shown not in q["expected_answer"]:
            problems.append(f"{qid}: expected_answer does not state {shown!r}")
    if (q["answerable_from"] == "directory_readings" and src["file"].endswith("dq-results.json")
            and src["key"].endswith(".detail") and isinstance(got, str)):
        # The directory_readings table publishes only the detail tokens the
        # /readings page prints; the answer must survive that rule.
        from readings_parquet import published_detail
        if str(src["value"]) not in (published_detail(got) or ""):
            problems.append(f"{qid}: {src['value']!r} is dropped from the published detail, "
                            "so directory_readings cannot answer it")
    rk = src.get("release_key")
    if rk:
        rel = resolve(doc, rk)
        if rel != q["release"]:
            problems.append(f"{qid}: {src['file']} {rk} is {rel!r}, question is about "
                            f"{q['release']} (the file was regenerated for another release)")
    return problems


def csv_text(questions: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=CSV_COLUMNS, lineterminator="\n")
    w.writeheader()
    for q in questions:
        src = q["source"]
        value = src.get("value", "")
        w.writerow({
            "id": q["id"], "audience": q["audience"], "topic": q["topic"],
            "kind": q["kind"], "release": q["release"],
            "question": " ".join(q["question"].split()),
            "expected_answer": " ".join(q["expected_answer"].split()),
            "answerable_from": q["answerable_from"],
            "source_file": src["file"], "source_key": src["key"],
            "match": src["match"],
            "source_value": json.dumps(value) if isinstance(value, list) else value,
        })
    return buf.getvalue()


def metric_files() -> list[pathlib.Path]:
    return sorted(METRICS_DIR.glob("*.yaml"))


def view_files() -> list[pathlib.Path]:
    return sorted(VIEWS_DIR.glob("*.yaml"))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--check", action="store_true",
                    help="fail if questions.csv is stale or any answer no longer matches")
    a = ap.parse_args(argv)
    questions = load_questions()
    problems = [p for q in questions for p in check_question(q)]
    for p in problems:
        print(f"STALE {p}")
    text = csv_text(questions)
    if a.check:
        current = QUESTIONS_CSV.read_text() if QUESTIONS_CSV.exists() else ""
        if current != text:
            print(f"STALE {QUESTIONS_CSV.relative_to(REPO_ROOT)}: rerun without --check")
            return 1
        return 1 if problems else 0
    QUESTIONS_CSV.write_text(text)
    print(f"wrote {QUESTIONS_CSV.relative_to(REPO_ROOT)}: {len(questions)} questions, "
          f"{sum(q['kind'] == 'refusal' for q in questions)} refusals")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
