"""Tests for the Directory Readings export behind the `directory_readings` table.

The table must publish no more than https://ainpi.dev/readings does. The
sanitizer cases below are the parseDetail() cases in
frontend/tests/lib/directory-readings.test.ts, with the output the TypeScript
gives, less the display formatting (thousands separators, the "lowest type"
rename) that the export deliberately leaves out.
"""
import copy
import json

import pytest

from analysis.readings_parquet import (
    COLUMNS,
    SRC_PATH,
    build_rows,
    parse_detail,
    published_detail,
    write_parquet,
)


def _row(**over) -> dict:
    r = {
        "rule_id": "endpoint-org-linkage", "rule_version": 1, "hypotheses": ["H50"],
        "relation": "implements", "measure": "endpoint-org-linkage", "severity": "monitor",
        "threshold": None, "numerator": 10, "denominator": 100, "value": 0.1,
        "control_count": 100, "control_previous": None, "control_passed": True,
        "status": "recorded", "detail": "with_reference=12", "release_date": "2026-05-08",
        "input_fingerprint": {"source": "r2-delta", "endpoint": {"rows": 100, "delta_version": 4},
                              "practitioner": {"rows": 7, "delta_version": 5},
                              "rules_sha256": "abc"},
        "engine": "duckdb 2.0.0", "git_sha": "f499e8a2e49437883a2f799752e10cca68308679",
        "run_at": "2026-12-19T17:06:02Z", "superseded_by": None,
        "measure_value": 0.1, "measure_agrees": "true",
    }
    r.update(over)
    return r


def _doc(rows) -> dict:
    return {"schema_version": 1, "generated_at": "2026-12-20T02:24:25Z", "rows": rows}


# ---- the sanitizer, pinned to the TypeScript cases ------------------------

def test_headings_in_plain_words_like_the_page():
    s = parse_detail("worst=endpoint resolved/present by type: role=35926917/35926917 | "
                     "not scored: role.network=12847286/0/12847286 | controls: a=1")
    assert [x["heading"] for x in s] == [
        None, "resolved / present, by referring type", "reported, not tested", "controls"]
    assert s[0]["items"] == [("worst", "endpoint")]
    assert s[1]["items"][0] == ("role", "35926917/35926917")
    out = published_detail("worst=endpoint resolved/present by type: role=35926917/35926917 | "
                           "not scored: role.network=12847286/0/12847286 | controls: a=1")
    assert out == ("worst=endpoint | resolved / present, by referring type: role=35926917/35926917"
                   " | reported, not tested: role.network=12847286/0/12847286 | controls: a=1")
    assert "scor" not in out.lower()


def test_free_text_and_non_numeric_values_never_come_through():
    out = json.dumps(parse_detail("note: name=000-12-3456 who=Smith worst=somewhere n=5"))
    for leak in ("000-12-3456", "Smith", "somewhere", "note"):
        assert leak not in out
    assert parse_detail("note: name=000-12-3456 n=5") == [{"heading": None, "items": [("n", "5")]}]
    assert published_detail("note: name=000-12-3456 n=5") == "n=5"


def test_everything_from_the_first_paren_is_dropped():
    d = ("with_reference=19334 (previous release not measured: invalid input "
         "npi=123456789 near 000-12-3456)")
    assert parse_detail(d) == [{"heading": None, "items": [("with_reference", "19334")]}]
    assert published_detail(d) == "with_reference=19334"


def test_allow_listed_words_percentages_and_ratios():
    assert parse_detail("contract_basis=insurance_plan share=12.5% r=3/4/5")[0]["items"] == [
        ("contract_basis", "insurance_plan"), ("share", "12.5%"), ("r", "3/4/5")]


def test_keys_outside_the_key_pattern_are_dropped_as_on_the_page():
    # KEY_RE is lower-case only, so the page drops camel-case keys.
    d = ("present/unresolved/records: role.organization=5/0/5 "
         "affiliation.participatingOrganization=1/2/3 endpoint.managingOrganization=4/0/4")
    assert published_detail(d) == "present / unresolved / records carrying one: role.organization=5/0/5"


def test_non_ascii_digits_are_not_numeric():
    assert published_detail("n=\u0665 m=2") == "m=2"


def test_empty_detail_is_null():
    assert published_detail(None) is None
    assert published_detail("   ") is None
    assert published_detail("OperationalError: bad thing happened") is None


# ---- rows -----------------------------------------------------------------

def test_untrusted_rows_carry_no_value_or_detail():
    leaky = "OperationalError: bad value npi=123456789 near 000-12-3456 x=123456789"
    rows = build_rows(_doc([
        _row(status="error", value=None, numerator=None, denominator=None, detail=leaky),
        _row(status="control_failed", detail="x=5", run_at="2026-12-19T18:00:00Z"),
        _row(value=None, detail="x=5", run_at="2026-12-19T19:00:00Z"),
    ]))
    for r in rows:
        assert r["value"] is None and r["numerator"] is None and r["denominator"] is None
        assert r["detail"] is None
    assert "123456789" not in json.dumps(rows)


def test_trusted_row_flattening():
    r = build_rows(_doc([_row(threshold={"op": ">=", "value": 0.99, "source_text": "x"},
                              hypotheses=["H6", "H8"])]))[0]
    assert r["threshold"] == 0.99 and r["threshold_op"] == ">="
    assert r["hypotheses"] == "H6,H8"
    assert r["numerator"] == 10.0 and r["value"] == 0.1
    assert r["detail"] == "with_reference=12"
    assert r["live"] is True
    assert json.loads(r["input_rows"]) == {"endpoint": 100, "practitioner": 7}
    assert r["input_rows"] == '{"endpoint": 100, "practitioner": 7}'
    assert r["rules_sha256"] == "abc"
    assert r["generated_at"] == "2026-12-20T02:24:25Z"
    assert list(r) == COLUMNS


def test_fingerprint_without_rules_hash():
    fp = {"endpoint": {"rows": 3, "bytes": 9}, "organization": {"rows": 4, "bytes": 1},
          "export_sha": None}
    r = build_rows(_doc([_row(input_fingerprint=fp)]))[0]
    assert r["input_rows"] == '{"endpoint": 3, "organization": 4}'
    assert r["rules_sha256"] is None


def test_superseded_row_is_kept_and_not_live():
    rows = build_rows(_doc([_row(superseded_by="1@2026-12-19T17:11:08Z"),
                            _row(run_at="2026-12-19T17:11:08Z")]))
    assert [r["live"] for r in rows] == [False, True]
    assert rows[0]["superseded_by"] == "1@2026-12-19T17:11:08Z"


def test_unknown_schema_version_raises():
    doc = _doc([_row()])
    doc["schema_version"] = 2
    with pytest.raises(ValueError, match="schema_version"):
        build_rows(doc)


def test_duplicate_row_raises():
    with pytest.raises(ValueError, match="two rows"):
        build_rows(_doc([_row(), _row(numerator=11)]))


def test_missing_release_date_raises():
    with pytest.raises(ValueError, match="release_date"):
        build_rows(_doc([_row(release_date=None)]))
    bad = _row()
    del bad["release_date"]
    with pytest.raises(ValueError, match="release_date"):
        build_rows(_doc([bad]))


def test_empty_export_refuses_to_write(tmp_path):
    pytest.importorskip("pyarrow")
    with pytest.raises(SystemExit):
        write_parquet([], tmp_path / "r.parquet")


def test_parquet_round_trip_keeps_schema(tmp_path):
    pytest.importorskip("pyarrow")
    import pyarrow.parquet as pq
    out = tmp_path / "directory_readings" / "directory_readings.parquet"
    rows = build_rows(_doc([_row(), _row(status="error", run_at="2026-12-19T18:00:00Z")]))
    assert write_parquet(rows, out) == 2
    t = pq.read_table(out)
    assert t.schema.names == COLUMNS
    assert str(t.schema.field("release_date").type) == "string"
    assert str(t.schema.field("live").type) == "bool"
    assert str(t.schema.field("rule_version").type) == "int64"
    assert t.column("value").to_pylist() == [0.1, None]


# ---- the committed file ---------------------------------------------------

def _real() -> dict:
    return json.loads(SRC_PATH.read_text())


def test_real_file_every_row_exactly_once():
    doc = _real()
    rows = build_rows(doc)
    assert len(rows) == len(doc["rows"])
    assert sum(r["live"] for r in rows) == sum(1 for r in doc["rows"] if r["superseded_by"] is None)
    got = [(r["rule_id"], r["rule_version"], r["release_date"], r["run_at"]) for r in rows]
    want = [(r["rule_id"], r["rule_version"], r["release_date"], r["run_at"]) for r in doc["rows"]]
    assert got == want
    assert all(list(r) == COLUMNS for r in rows)


def test_real_error_rows_publish_nothing_of_the_message():
    doc = _real()
    src = {(r["rule_id"], r["rule_version"], r["release_date"], r["run_at"]): r for r in doc["rows"]}
    errors = [r for r in build_rows(doc) if r["status"] in ("error", "control_failed")]
    assert errors, "no error row in dq-results.json; the test is not checking anything"
    for r in errors:
        assert r["detail"] is None and r["value"] is None
        assert r["numerator"] is None and r["denominator"] is None
        original = src[(r["rule_id"], r["rule_version"], r["release_date"], r["run_at"])]["detail"]
        assert original and original[:20] not in json.dumps(r)


def test_real_details_hold_only_allowed_tokens():
    for r in build_rows(_real()):
        if r["detail"] is None:
            continue
        assert "(" not in r["detail"]
        assert "scor" not in r["detail"].lower()


def test_input_is_not_modified():
    doc = _real()
    before = copy.deepcopy(doc)
    build_rows(doc)
    assert doc == before
