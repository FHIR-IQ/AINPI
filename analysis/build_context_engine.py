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

VOLATILE ANSWERS

weekly-refresh.yml rewrites some cited files and pushes straight to main
without running pytest. A question citing one of them carries
`volatile: true` (REFRESH_WRITTEN lists the files and the step that writes
each). In pytest a changed value on a volatile question is skipped with a
message naming the question, file, old and new value and UPDATE_COMMAND, so
main does not go red after a Monday refresh; a changed value on any other
question fails. `--check` reports every stale answer, volatile or not, and
exits 1, so a person runs it after a refresh and updates questions.yaml.
`suppression.py --apply` runs inside weekly-refresh.yml and in
suppression-apply.yml (which also pushes to main). It rewrites sidecars such
as endpoint-org-linkage.json and role-gap-composition.json, but only drops
records carrying an individual's NPI and bumps `suppressed_rows`
(`_scrub_json`, `_bump_sidecar`); no question cites either, so those files
are not volatile.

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
import dataclasses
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
    "volatile",
]
AUDIENCES = {"payer_network", "state_medicaid", "researcher"}
KINDS = {"answer", "refusal"}
MATCHES = {"equals", "contains", "absent", "keys"}
ANSWERABLE_FROM = {"archive_tables", "directory_readings", "measures",
                   "published_finding", "none"}

WEEKLY_REFRESH = REPO_ROOT / ".github" / "workflows" / "weekly-refresh.yml"
# Cited files that a weekly-refresh.yml step rewrites, with that step's script.
# A question citing one of these must carry `volatile: true`, and only those may.
REFRESH_WRITTEN = {
    "frontend/public/api/v1/findings/oig-leie-exclusions.json": "h24_oig_exclusions.py",
    "frontend/public/api/v1/findings/sam-exclusions.json": "h25_sam_exclusions.py",
    "frontend/public/api/v1/findings/pii-exposure-ndh.json": "h27_pii_exposure.py",
    "frontend/public/api/v1/stats.json": "build_stats.py",
    "frontend/public/api/v1/measures.json": "measures.py",
}
# Every script weekly-refresh.yml runs. A script not listed here fails the
# test until someone checks whether it writes a file a question cites (and if
# so adds that file to REFRESH_WRITTEN).
REFRESH_SCRIPTS = {
    "h18_temporal.py", "h9_npi_luhn.py", "h10_h13_with_crosswalk.py",
    "h6_h8_integrity.py", "h14_h15_duplicates.py", "state_findings.py",
    "ingest_oig_leie.py", "h24_oig_exclusions.py", "ingest_sam_exclusions.py",
    "h25_sam_exclusions.py", "high_risk_cohort.py", "h26_mco_exposure_va.py",
    "h27_pii_exposure.py", "h49_ndh_payer_endpoints.py",
    "h43_practitioner_phone.py", "build_exclusions_index.py", "suppression.py",
    "build_stats.py", "measures.py", "build_manifest.py",
    "validate_contract.py",  # writes schemas/ only
}
UPDATE_COMMAND = (
    "update source.value and expected_answer in "
    "databricks/context-engine/benchmarks/questions.yaml, then run "
    "python3 analysis/build_context_engine.py && "
    "python3 analysis/build_context_engine.py --check"
)


def refresh_scripts() -> set[str]:
    """Scripts weekly-refresh.yml runs, read from its `python analysis/X.py` steps."""
    return set(re.findall(r"python3? analysis/([A-Za-z0-9_]+\.py)", WEEKLY_REFRESH.read_text()))


@dataclasses.dataclass
class Stale:
    """A cited value that no longer matches: the file changed, not the question."""
    qid: str
    file: str
    key: str
    old: object
    new: object
    why: str

    def __str__(self) -> str:
        new = self.new if isinstance(self.new, _Missing) else _short(self.new)
        return (f"{self.qid}: {self.file} {self.key}: {self.why} "
                f"(question has {_short(self.old)}, file now has {new})")


def _short(v) -> str:
    r = repr(v)
    return r if len(r) <= 120 else r[:117] + "..."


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


def check(q: dict) -> tuple[list[str], list[Stale]]:
    """(problems, stale) for one question.

    problems are faults in the question itself and always fail. stale are cited
    values that changed in the published file: they fail, except on a question
    marked volatile, where the test skips and --check reports them.
    """
    problems: list[str] = []
    stale: list[Stale] = []
    qid = q.get("id", "?")
    for field in ("id", "audience", "topic", "kind", "release", "question",
                  "expected_answer", "answerable_from", "source"):
        if field not in q:
            problems.append(f"{qid}: missing {field}")
    if problems:
        return problems, stale
    if q["audience"] not in AUDIENCES:
        problems.append(f"{qid}: audience {q['audience']!r}")
    if q["kind"] not in KINDS:
        problems.append(f"{qid}: kind {q['kind']!r}")
    if q["answerable_from"] not in ANSWERABLE_FROM:
        problems.append(f"{qid}: answerable_from {q['answerable_from']!r}")
    if (q["kind"] == "refusal") != (q["answerable_from"] == "none"):
        problems.append(f"{qid}: a refusal, and only a refusal, is answerable_from none")
    if not isinstance(q.get("volatile", False), bool):
        problems.append(f"{qid}: volatile must be true or false")
    src = q["source"]
    if not src.get("file", "").startswith("frontend/public/api/v1/"):
        problems.append(f"{qid}: source file must be under frontend/public/api/v1/")
        return problems, stale
    if bool(q.get("volatile")) != (src["file"] in REFRESH_WRITTEN):
        problems.append(f"{qid}: volatile must be true exactly when weekly-refresh.yml "
                        f"rewrites {src['file']} (see REFRESH_WRITTEN)")
    if not (REPO_ROOT / src["file"]).exists():
        return problems + [f"{qid}: {src['file']} does not exist"], stale
    match = src.get("match")
    if match not in MATCHES:
        return problems + [f"{qid}: match {match!r}"], stale
    doc = load_json(src["file"])

    def changed(key, old, new, why):
        stale.append(Stale(qid, src["file"], key, old, new, why))

    try:
        got = resolve(doc, src["key"])
    except ValueError as e:
        # A re-run that adds a second matching row is a change in the file.
        changed(src["key"], src.get("value"), MISSING, str(e))
        got = MISSING
    else:
        if match == "absent":
            if got is not MISSING:
                changed(src["key"], MISSING, got, "expected nothing, found a value")
        elif got is MISSING:
            changed(src["key"], src.get("value"), MISSING, "key is gone")
        elif match == "equals":
            # Same value and same JSON type: 1 must not pass for true, nor "36" for 36.
            if not (got == src["value"] and type(got) is type(src["value"])):
                changed(src["key"], src["value"], got, "value differs")
        elif match == "contains":
            if not isinstance(got, str) or str(src["value"]) not in got:
                changed(src["key"], src["value"], got, "text no longer contains the value")
        elif match == "keys":
            if not isinstance(got, dict) or sorted(got) != sorted(src["value"]):
                changed(src["key"], src["value"], sorted(got) if isinstance(got, dict) else got,
                        "keys differ")
    if match == "equals":
        # The prose must state the value it was copied from, so editing one
        # without the other fails. This is a fault in the question, never stale.
        v = src.get("value")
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
            changed(rk, q["release"], rel,
                    "the file was regenerated for another release")
    return problems, stale


def check_question(q: dict) -> list[str]:
    """Every problem and stale value for one question, as text; empty when sound."""
    problems, stale = check(q)
    return problems + [str(s) for s in stale]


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
            "volatile": "true" if q.get("volatile") else "false",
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
    failed = False
    n_stale = 0
    for q in questions:
        problems, stale = check(q)
        for p in problems:
            print(f"PROBLEM {p}")
        for st in stale:
            tag = "volatile, rewritten by weekly-refresh.yml" if q.get("volatile") else "not volatile"
            print(f"STALE ({tag}) {st}")
        failed = failed or bool(problems or stale)
        n_stale += len(stale)
    if n_stale:
        print(f"{n_stale} stale answer(s): {UPDATE_COMMAND}")
    text = csv_text(questions)
    if a.check:
        current = QUESTIONS_CSV.read_text() if QUESTIONS_CSV.exists() else ""
        if current != text:
            print(f"STALE {QUESTIONS_CSV.relative_to(REPO_ROOT)}: rerun without --check")
            return 1
        return 1 if failed else 0
    QUESTIONS_CSV.write_text(text)
    print(f"wrote {QUESTIONS_CSV.relative_to(REPO_ROOT)}: {len(questions)} questions, "
          f"{sum(q['kind'] == 'refusal' for q in questions)} refusals, "
          f"{sum(bool(q.get('volatile')) for q in questions)} volatile")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
