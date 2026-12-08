"""Offline checks for the metric view YAML in databricks/metric_views/.

Every view must parse, declare spec version 1.1, comment every dimension and
measure (the comment names the definition source), and reference only columns
that exist in the workspace.ainpi tables as read on 2026-12-08
(fixtures/ainpi_table_columns.json). No network.
"""
import json
import pathlib
import re
import sys

import pytest
import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import databricks_metric_views as mv  # noqa: E402

FIXTURE = pathlib.Path(__file__).parent / "fixtures" / "ainpi_table_columns.json"
TABLES = json.loads(FIXTURE.read_text())["tables"]

SQL_WORDS = {
    "select", "from", "where", "and", "or", "not", "is", "null", "as", "on",
    "join", "left", "inner", "distinct", "case", "when", "then", "else", "end",
    "true", "false", "count", "count_if", "sum", "max", "min", "avg", "nullif",
    "concat", "in", "like", "group", "by",
}
FILES = mv.view_files()


def _identifiers(expr: str) -> set[str]:
    expr = re.sub(r"'[^']*'", "", expr)          # drop string literals
    expr = re.sub(r"\b\w+\.(?=\w)", "", expr)     # drop alias / catalog prefixes
    return {t for t in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", expr)
            if t.lower() not in SQL_WORDS and not t.isdigit()}


def _source_columns(source: str) -> set[str]:
    """Columns a view's fields and measures may use."""
    if re.fullmatch(r"workspace\.ainpi\.\w+", source.strip()):
        return set(TABLES[source.strip().split(".")[-1]])
    select = re.search(r"select(.*?)from", source, re.S | re.I).group(1)
    cols = set()
    for item in select.split(","):
        alias = re.search(r"\bAS\s+(\w+)\s*$", item.strip(), re.I)
        cols.add(alias.group(1) if alias else item.strip().split(".")[-1])
    return cols


def _tables_in(source: str) -> list[str]:
    return re.findall(r"workspace\.ainpi\.(\w+)", source)


def test_there_are_views():
    assert {p.stem for p in FILES} >= {"measure_series", "practitioner_role_coverage", "endpoint_coverage"}


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_view_parses_and_is_versioned(path):
    spec = mv.load(path)
    assert str(spec["version"]) == "1.1"
    assert spec["source"]
    assert "AINPI" in spec["comment"] and "not a CMS file" in spec["comment"]
    assert spec["dimensions"] and spec["measures"]


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_every_entry_has_name_expr_comment(path):
    spec = mv.load(path)
    allowed = {"name", "expr", "comment", "display_name", "format", "synonyms", "window"}
    for section in ("dimensions", "measures"):
        names = [e["name"] for e in spec[section]]
        assert len(names) == len(set(names)), f"duplicate names in {section}"
        for e in spec[section]:
            assert set(e) <= allowed, f"{e['name']}: unknown keys {set(e) - allowed}"
            assert e.get("expr") and e.get("comment"), e["name"]


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_expressions_use_existing_columns(path):
    spec = mv.load(path)
    cols = _source_columns(spec["source"])
    for section in ("dimensions", "measures"):
        for e in spec[section]:
            unknown = _identifiers(e["expr"]) - cols
            assert not unknown, f"{path.stem}.{e['name']}: unknown {unknown}"


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_sql_source_reads_existing_columns(path):
    source = mv.load(path)["source"]
    tables = _tables_in(source)
    assert tables and all(t in TABLES for t in tables)
    if len(tables) == 1 and re.fullmatch(r"workspace\.ainpi\.\w+", source.strip()):
        return
    aliases = set(re.findall(r"\bAS\s+(\w+)", source, re.I))
    known = set().union(*(TABLES[t] for t in tables)) | aliases
    for col in re.findall(r"\b\w+\.(_?\w+)", re.sub(r"workspace\.ainpi\.\w+", "", source)):
        assert col in known, f"{path.stem}: source column {col} not in {tables}"


def test_role_coverage_joins_on_rebuilt_reference_and_release():
    source = mv.load(mv.VIEW_DIR / "practitioner_role_coverage.yaml")["source"]
    assert "CONCAT('Practitioner/', p._id)" in source
    assert "r.release_date = p.release_date" in source


def test_endpoint_view_never_counts_ids():
    spec = mv.load(mv.VIEW_DIR / "endpoint_coverage.yaml")
    assert all("_id" not in e["expr"].replace("_managing_org_id", "") for e in spec["measures"])


def test_create_sql_wraps_yaml_without_header_comment():
    path = mv.VIEW_DIR / "measure_series.yaml"
    sql = mv.create_sql(path)
    assert sql.startswith("CREATE OR REPLACE VIEW workspace.ainpi.measure_series\nWITH METRICS\nLANGUAGE YAML\nAS $$\nversion: 1.1")
    assert sql.endswith("$$")
    assert yaml.safe_load(mv.body(path)) == mv.load(path)


def test_compare_flags_dropped_measure():
    sent = {"version": 1.1, "dimensions": [{"name": "A"}], "measures": [{"name": "M"}, {"name": "N"}]}
    stored = {"version": 1.1, "fields": [{"name": "A"}], "measures": [{"name": "M"}]}
    assert mv.compare(sent, stored) == ["measures dropped: ['N']"]
    assert mv.compare(sent, None)
