"""Offline checks for the provider-directory context engine (databricks/context-engine/).

Every benchmark answer must still equal the published file and key it was
copied from, so the set cannot drift from frontend/public/api/v1/ silently.
A question marked volatile cites a file weekly-refresh.yml rewrites and pushes
to main without pytest; a changed value there is skipped with the fix named,
and build_context_engine.py --check is the step that reports it.
Every metric definition must name a rule id and version that Directory
Readings currently publishes, and every metric view template must parse as
spec 1.1, say it has not been run, and reference only archive tables and
columns that exist. No network, no warehouse.
"""
import json
import pathlib
import re
import sys

import pytest
import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import build_context_engine as ce  # noqa: E402

COLUMNS = json.loads((ce.REPO_ROOT / "analysis" / "ontology" / "column-comments.json").read_text())
DQ = json.loads((ce.REPO_ROOT / "frontend" / "public" / "api" / "v1" / "dq-results.json").read_text())
LIVE = [r for r in DQ["rows"] if r["superseded_by"] is None]
QUESTIONS = ce.load_questions()
METRICS = {p.stem: yaml.safe_load(p.read_text()) for p in ce.metric_files()}
VIEWS = ce.view_files()
# Rules that are controls rather than measures (a fixed 2-of-2 check).
CONTROL_RULES = {"endpoint-types-present"}


# ------------------------------------------------------------------ selectors

def test_resolve_picks_one_item_and_reports_missing():
    doc = {"rows": [{"a": "x", "b": None, "v": 1}, {"a": "y", "b": "z", "v": 2}]}
    assert ce.resolve(doc, "rows[a=x,b=null].v") == 1
    assert ce.resolve(doc, "rows[a=y].v") == 2
    assert ce.resolve(doc, "rows[a=q].v") is ce.MISSING
    assert ce.resolve(doc, "nothing.here") is ce.MISSING


def test_resolve_refuses_an_ambiguous_selector():
    doc = {"rows": [{"a": "x"}, {"a": "x"}]}
    with pytest.raises(ValueError):
        ce.resolve(doc, "rows[a=x]")


def test_equals_is_type_strict():
    q = {"id": "t", "audience": "researcher", "topic": "x", "kind": "answer",
         "release": "2026-10-07", "question": "q", "expected_answer": "a",
         "answerable_from": "measures",
         "source": {"file": "frontend/public/api/v1/stats.json",
                    "key": "counters.resources_processed", "match": "equals",
                    "value": "24761939"}}
    assert ce.check_question(q), "a string must not match a published integer"


# ------------------------------------------------------------------ benchmarks

def assert_answer_current(q):
    """Fail on any fault; on a volatile question, skip a value the refresh changed.

    weekly-refresh.yml rewrites the files volatile questions cite and pushes to
    main without running pytest, so failing here would turn main red quietly
    and break the next unrelated PR. `build_context_engine.py --check` still
    exits 1 on these, for the person updating the questions.
    """
    problems, stale = ce.check(q)
    assert problems == []
    if not stale:
        return
    if q.get("volatile"):
        pytest.skip("; ".join(
            f"{s.qid}: {s.file} {s.key} changed from {s.old!r} to {s.new!r}" for s in stale
        ) + f". To update: {ce.UPDATE_COMMAND}")
    raise AssertionError("; ".join(str(s) for s in stale))


@pytest.mark.parametrize("q", QUESTIONS, ids=[q["id"] for q in QUESTIONS])
def test_benchmark_answer_matches_published_source(q):
    assert_answer_current(q)


def _stale_question(volatile):
    q = next(q for q in QUESTIONS if bool(q.get("volatile")) is volatile
             and q["source"]["match"] == "equals")
    bad = json.loads(json.dumps(q))
    bad["source"]["value"] = -1
    bad["expected_answer"] = bad["expected_answer"] + " -1"
    return q, bad


def test_a_volatile_mismatch_skips_with_the_fix():
    q, bad = _stale_question(True)
    with pytest.raises(pytest.skip.Exception) as e:
        assert_answer_current(bad)
    msg = str(e.value)
    real = ce.resolve(ce.load_json(q["source"]["file"]), q["source"]["key"])
    for part in (q["id"], q["source"]["file"], "-1", repr(real),
                 "python3 analysis/build_context_engine.py --check"):
        assert part in msg, part
    # --check still reports it and exits 1.
    assert ce.check_question(bad)


def test_a_non_volatile_mismatch_fails():
    _, bad = _stale_question(False)
    with pytest.raises(AssertionError):
        assert_answer_current(bad)


def test_a_fault_in_a_volatile_question_still_fails():
    q, _ = _stale_question(True)
    bad = json.loads(json.dumps(q))
    bad["audience"] = "nobody"
    with pytest.raises(AssertionError):
        assert_answer_current(bad)


def test_volatile_files_are_the_ones_weekly_refresh_rewrites():
    scripts = ce.refresh_scripts()
    unknown = scripts - ce.REFRESH_SCRIPTS
    assert not unknown, (
        f"weekly-refresh.yml now runs {sorted(unknown)}: check whether it writes a file a "
        "benchmark question cites, add that file to REFRESH_WRITTEN, then add the script "
        "to REFRESH_SCRIPTS")
    for path, script in ce.REFRESH_WRITTEN.items():
        assert script in scripts, f"{script} (writes {path}) is no longer in weekly-refresh.yml"
    # Each question is volatile exactly when its file is rewritten (check() enforces it).
    for q in QUESTIONS:
        assert bool(q.get("volatile")) == (q["source"]["file"] in ce.REFRESH_WRITTEN), q["id"]


def test_benchmark_set_shape():
    ids = [q["id"] for q in QUESTIONS]
    assert len(ids) == len(set(ids)), "question ids must be unique"
    assert 30 <= len(QUESTIONS) <= 50
    refusals = [q for q in QUESTIONS if q["kind"] == "refusal"]
    assert len(refusals) >= 5
    topics = {q["topic"] for q in QUESTIONS}
    for needed in ("release_size", "directory_readings", "endpoint_linkage",
                   "role_coverage", "ssn_exposure", "exclusions", "id_stability"):
        assert needed in topics, needed
    assert {q["audience"] for q in QUESTIONS} == ce.AUDIENCES


def test_benchmark_csv_is_current():
    assert ce.QUESTIONS_CSV.read_text() == ce.csv_text(QUESTIONS), (
        "questions.csv is stale: run python3 analysis/build_context_engine.py")


# ------------------------------------------------------------ metric definitions

def test_every_measured_rule_has_a_definition():
    published = {r["rule_id"] for r in LIVE} - CONTROL_RULES
    assert published == set(METRICS), (
        f"missing {sorted(published - set(METRICS))}, unknown {sorted(set(METRICS) - published)}")


@pytest.mark.parametrize("name", sorted(METRICS))
def test_metric_definition(name):
    m = METRICS[name]
    for field in ("id", "name", "unit", "rule", "business_definition", "calculation",
                  "source", "release_grain", "published_readings", "template_basis",
                  "metric_view_template"):
        assert field in m, f"{name}: missing {field}"
    assert m["id"] == name
    for field in ("numerator", "denominator", "value", "control", "verdict"):
        assert field in m["calculation"], f"{name}: calculation.{field}"
    # The rule id and version must be the ones every live reading was made with.
    live = [r for r in LIVE if r["rule_id"] == m["rule"]["id"]]
    assert live, f"{name}: no live Directory Readings row"
    versions = {r["rule_version"] for r in live}
    assert versions == {m["rule"]["version"]}, f"{name}: live rule versions {versions}"
    assert (ce.REPO_ROOT / m["rule"]["file"]).exists()
    assert "CC0" in m["rule"]["package"]
    # Source tables and columns exist in the archive.
    for t in m["source"]["tables"]:
        catalog, schema, table = t["table"].split(".")
        assert (catalog, schema) == ("ainpi_r2", "ainpi"), t["table"]
        assert table in COLUMNS, t["table"]
        for col in t["columns"]:
            assert col in COLUMNS[table], f"{name}: {table}.{col}"
    # The template it names exists, and directory_readings-based ones say why.
    assert (ce.PACKAGE / m["metric_view_template"]).exists()
    assert m["template_basis"] in ("base_tables", "directory_readings")
    if m["template_basis"] == "directory_readings":
        assert m["metric_view_template"] == "metric_views/directory_readings.yaml"
        assert m.get("template_reason"), f"{name}: say why it is not over the base tables"


# ------------------------------------------------------------ metric view templates

def _identifiers(expr: str) -> set[str]:
    expr = re.sub(r"'[^']*'", "", expr)
    return {t for t in re.findall(r"\b_?[a-z][a-z0-9_]*\b", expr)}


SQL_WORDS = {"count", "count_if", "sum", "max", "min", "nullif", "is", "not", "null",
             "and", "or", "in", "true", "false"}


@pytest.mark.parametrize("path", VIEWS, ids=[p.stem for p in VIEWS])
def test_metric_view_template(path):
    text = path.read_text()
    assert "STATUS: template, not yet run against the warehouse." in text
    view = yaml.safe_load(text)
    assert str(view["version"]) == "1.1"
    assert "not yet run against the warehouse" in view["comment"]
    for section in ("dimensions", "measures"):
        assert view.get(section), f"{path.name}: no {section}"
        for entry in view[section]:
            assert entry.get("name") and entry.get("expr") and entry.get("comment"), entry
    tables = re.findall(r"ainpi_r2\.ainpi\.(\w+)", view["source"])
    assert tables, f"{path.name}: source must read ainpi_r2.ainpi"
    for t in tables:
        assert t in COLUMNS, t
    if re.fullmatch(r"ainpi_r2\.ainpi\.\w+", view["source"].strip()):
        allowed = set(COLUMNS[tables[0]])
        exprs = [e["expr"] for s in ("dimensions", "measures") for e in view[s]]
        exprs.append(view.get("filter", ""))
        for expr in exprs:
            unknown = _identifiers(expr) - allowed - SQL_WORDS
            assert not unknown, f"{path.name}: {expr!r} uses {unknown}"


def test_every_template_is_named_by_a_definition():
    named = {m["metric_view_template"] for m in METRICS.values()}
    assert named == {f"metric_views/{p.name}" for p in VIEWS}


# ------------------------------------------------------------------ hygiene

def _package_text():
    for p in sorted(ce.PACKAGE.rglob("*")):
        if p.is_file():
            yield p, p.read_text()


def test_no_em_dash_and_no_npi_shaped_number():
    for p, text in _package_text():
        assert "\u2014" not in text, f"{p.name}: em dash"
        # An individual's NPI must never appear; the package needs no NPI at all.
        assert not re.search(r"(?<!\d)[12]\d{9}(?!\d)", text), f"{p.name}: NPI-shaped number"


def test_expected_answer_must_state_the_value():
    q = {"id": "t", "audience": "researcher", "topic": "x", "kind": "answer",
         "release": "2026-10-07", "question": "q", "expected_answer": "About 25 million.",
         "answerable_from": "archive_tables",
         "source": {"file": "frontend/public/api/v1/stats.json",
                    "key": "counters.resources_processed", "match": "equals",
                    "value": 24761939}}
    assert any("does not state" in p for p in ce.check_question(q))


def test_a_detail_token_the_table_drops_cannot_be_a_readings_answer():
    row = next(r for r in LIVE if r["rule_id"] == "unresolved-references")
    q = {"id": "t", "audience": "researcher", "topic": "x", "kind": "answer",
         "release": row["release_date"], "question": "q", "expected_answer": "a",
         "answerable_from": "directory_readings",
         "source": {"file": "frontend/public/api/v1/dq-results.json",
                    "key": f"rows[rule_id=unresolved-references,release_date={row['release_date']},"
                           "superseded_by=null].detail",
                    "match": "contains", "value": "present/unresolved/records:"}}
    assert any("dropped from the published detail" in p for p in ce.check_question(q))
