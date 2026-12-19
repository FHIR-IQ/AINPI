"""Tests for the NDH data-quality runner (analysis/dq_run.py).

Only the pure functions and the pre-read refusals are tested here: the
ndh_quality package needs duckdb, which CI's analysis job does not install.
"""
import copy
import json
import os
import sys
import types

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from jsonschema import Draft202012Validator

from analysis import dq_run as D
from analysis.contract_schemas import SCHEMAS

FP = {"endpoint": {"rows": 10, "bytes": 100}, "export_sha": None}


def row(release, rule_id="r1", version=1, fp=None, **kw):
    base = {
        "release_date": release, "rule_id": rule_id, "rule_version": version,
        "hypotheses": ["H50"], "relation": "implements", "measure": None,
        "severity": "monitor", "threshold": None, "numerator": 1, "denominator": 2,
        "value": 0.5, "control_count": 2, "control_previous": None,
        "control_passed": True, "status": "recorded", "detail": "",
        "measure_value": None, "measure_agrees": "not_paired",
        "input_fingerprint": fp if fp is not None else FP,
        "engine": "duckdb 1.0", "git_sha": "abc", "run_at": "2026-11-03T00:00:00Z",
        "superseded_by": None,
    }
    base.update(kw)
    return base


def doc(rows):
    return {"schema_version": 1, "generated_at": "2026-11-03T00:00:00Z", "rows": rows}


def test_merge_keeps_unrun_releases():
    old = row("2026-05-08")
    before = json.dumps(old, sort_keys=True)
    out = D.merge_results(doc([old]), [row("2026-10-07", run_at="2026-11-04T00:00:00Z")])
    kept = [r for r in out["rows"] if r["release_date"] == "2026-05-08"]
    assert [json.dumps(r, sort_keys=True) for r in kept] == [before]
    assert len(out["rows"]) == 2


def test_merge_identical_rerun_keeps_existing_row():
    old = row("2026-10-07")
    new = row("2026-10-07", run_at="2026-11-04T00:00:00Z", git_sha="def")
    out = D.merge_results(doc([old]), [new])
    assert len(out["rows"]) == 1
    assert out["rows"][0]["run_at"] == "2026-11-03T00:00:00Z"
    assert out["rows"][0]["git_sha"] == "abc"
    assert out["rows"][0]["superseded_by"] is None


def test_merge_same_fingerprint_different_content_supersedes():
    old = row("2026-10-07", value=0.1)
    new = row("2026-10-07", value=0.2, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([old]), [new])
    assert len(out["rows"]) == 2
    sup = [r for r in out["rows"] if r["superseded_by"]]
    assert sup[0]["value"] == 0.1 and sup[0]["superseded_by"] == "1@2026-11-04T00:00:00Z"
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert live[0]["value"] == 0.2


def test_merge_error_never_replaces_good_row():
    good = row("2026-10-07")
    err = row("2026-10-07", status="error", numerator=None, denominator=None, value=None,
              detail="OSError: could not resolve hostname", run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([good]), [err])
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert len(live) == 1 and live[0]["status"] == "recorded" and live[0]["run_at"] == good["run_at"]
    stored = [r for r in out["rows"] if r["superseded_by"]]
    assert stored[0]["status"] == "error" and stored[0]["superseded_by"] == "1@2026-11-03T00:00:00Z"


def test_merge_error_with_changed_fingerprint_still_keeps_good_row():
    good = row("2026-10-07")
    err = row("2026-10-07", fp={"endpoint": {"rows": 99}}, status="error", numerator=None,
              run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([good]), [err])
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert [r["status"] for r in live] == ["recorded"]


def test_merge_good_row_replaces_error_and_keeps_it():
    err = row("2026-10-07", status="error", numerator=None, detail="x")
    good = row("2026-10-07", run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([err]), [good])
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert [r["status"] for r in live] == ["recorded"]
    assert [r["status"] for r in out["rows"] if r["superseded_by"]] == ["error"]


def test_merge_error_onto_error_is_live():
    e1 = row("2026-10-07", status="error", numerator=None, detail="a")
    e2 = row("2026-10-07", status="error", numerator=None, detail="b", run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([e1]), [e2])
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert len(live) == 1 and live[0]["detail"] == "b"


def test_merge_new_version_supersedes_old_version():
    v1 = row("2026-10-07", version=1)
    v2 = row("2026-10-07", version=2, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([v1]), [v2])
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert [r["rule_version"] for r in live] == [2]
    assert [r["superseded_by"] for r in out["rows"] if r["rule_version"] == 1] == ["2@2026-11-04T00:00:00Z"]


def test_merge_new_version_error_leaves_old_version_live():
    v1 = row("2026-10-07", version=1)
    v2 = row("2026-10-07", version=2, status="error", numerator=None, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([v1]), [v2])
    live = sorted(r["rule_version"] for r in out["rows"] if not r["superseded_by"])
    assert live == [1, 2]


def test_merge_changed_insurance_plan_supersedes_payer_row():
    base = D.r2_fingerprint({"endpoint": 5}, ["endpoint"], {"endpoint": 3}, "c0de")
    fp1 = dict(base, insurance_plan={"bytes": 10, "sha256": "aa"})
    fp2 = dict(base, insurance_plan={"bytes": 10, "sha256": "bb"})
    old = row("2026-12-10", "payer-directory-endpoints", fp=fp1)
    new = row("2026-12-10", "payer-directory-endpoints", fp=fp2, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([old]), [new])
    assert len(out["rows"]) == 2
    assert [r["input_fingerprint"]["insurance_plan"]["sha256"] for r in out["rows"]
            if not r["superseded_by"]] == ["bb"]


def test_merge_changed_delta_version_supersedes():
    fp1 = D.r2_fingerprint({"endpoint": 5}, ["endpoint"], {"endpoint": 3}, "c0de")
    fp2 = D.r2_fingerprint({"endpoint": 5}, ["endpoint"], {"endpoint": 4}, "c0de")
    out = D.merge_results(doc([row("2026-12-10", fp=fp1)]),
                          [row("2026-12-10", fp=fp2, run_at="2026-11-04T00:00:00Z")])
    assert len(out["rows"]) == 2 and sum(1 for r in out["rows"] if r["superseded_by"]) == 1


def test_merge_changed_rule_code_supersedes():
    fp1 = D.r2_fingerprint({"endpoint": 5}, ["endpoint"], {"endpoint": 3}, "c0de")
    fp2 = D.r2_fingerprint({"endpoint": 5}, ["endpoint"], {"endpoint": 3}, "beef")
    out = D.merge_results(doc([row("2026-12-10", fp=fp1)]),
                          [row("2026-12-10", fp=fp2, run_at="2026-11-04T00:00:00Z")])
    assert sum(1 for r in out["rows"] if r["superseded_by"]) == 1


def test_merge_supersedes_on_changed_fingerprint():
    old = row("2026-10-07")
    fp2 = {"endpoint": {"rows": 11, "bytes": 100}, "export_sha": None}
    new = row("2026-10-07", fp=fp2, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([old]), [new])
    assert len(out["rows"]) == 2
    olds = [r for r in out["rows"] if r["superseded_by"]]
    assert len(olds) == 1 and olds[0]["superseded_by"] == "1@2026-11-04T00:00:00Z"
    assert olds[0]["input_fingerprint"] == FP
    live = [r for r in out["rows"] if not r["superseded_by"]]
    assert live[0]["input_fingerprint"] == fp2


def test_merge_does_not_mutate_inputs():
    existing = doc([row("2026-10-07")])
    snap = copy.deepcopy(existing)
    D.merge_results(existing, [row("2026-10-07", fp={"x": 1}, run_at="2026-11-04T00:00:00Z")])
    assert existing == snap


def test_merge_sorted():
    out = D.merge_results(doc([row("2026-10-07", "b")]), [row("2026-05-08", "z"), row("2026-10-07", "a")])
    keys = [(r["release_date"], r["rule_id"]) for r in out["rows"]]
    assert keys == sorted(keys)


MEASURES = {"measures": [
    {"slug": "npi-validation-failures", "definition_version": 1,
     "definitions": [{"version": 1}],
     "series": [{"release": "2026-08-20", "value": 3.4e-07, "numerator": 4,
                 "denominator": 11607656, "definition_version": 1}],
     "omitted": [{"release": "2026-10-07", "reason": "x"}]},
    {"slug": "endpoint-org-linkage", "definition_version": 1,
     "definitions": [{"version": 1}],
     "series": [{"release": "2026-10-07", "value": 0.146, "numerator": 16247,
                 "denominator": 111259, "definition_version": 1}],
     "omitted": []},
]}


def test_pair_npi_disagrees_2026_08_20():
    r = row("2026-08-20", measure="npi-validation-failures",
            numerator=11607656, denominator=11607656)
    out = D.pair_measure(r, MEASURES)
    assert out["measure_agrees"] == "false"
    assert out["measure_value"] == 3.4e-07


def test_pair_npi_agrees_when_failing_count_matches():
    r = row("2026-08-20", measure="npi-validation-failures",
            numerator=11607652, denominator=11607656)
    assert D.pair_measure(r, MEASURES)["measure_agrees"] == "true"


def test_pair_npi_no_point_when_omitted():
    r = row("2026-10-07", measure="npi-validation-failures", numerator=1, denominator=1)
    out = D.pair_measure(r, MEASURES)
    assert out["measure_agrees"] == "no_point" and out["measure_value"] is None


def test_pair_linkage_agrees():
    r = row("2026-10-07", measure="endpoint-org-linkage", numerator=16247, denominator=111259)
    assert D.pair_measure(r, MEASURES)["measure_agrees"] == "true"


def test_pair_linkage_disagrees():
    r = row("2026-10-07", measure="endpoint-org-linkage", numerator=16248, denominator=111259)
    assert D.pair_measure(r, MEASURES)["measure_agrees"] == "false"


def test_pair_definition_mismatch():
    m = copy.deepcopy(MEASURES)
    m["measures"][1]["series"][0]["definition_version"] = 2
    r = row("2026-10-07", measure="endpoint-org-linkage", numerator=16247, denominator=111259)
    assert D.pair_measure(r, m)["measure_agrees"] == "definition_mismatch"


def test_unpaired_rule():
    assert D.pair_measure(row("2026-10-07", measure=None), MEASURES)["measure_agrees"] == "not_paired"
    other = row("2026-10-07", measure="fhir-rest-endpoint-share")
    assert D.pair_measure(other, MEASURES)["measure_agrees"] == "not_paired"


def test_schema_valid():
    d = D.merge_results(doc([]), [row("2026-10-07", measure_agrees="false", measure_value=0.1)])
    assert list(Draft202012Validator(SCHEMAS["dq_results"]).iter_errors(d)) == []
    bad = copy.deepcopy(d)
    bad["rows"][0]["measure_agrees"] = "maybe"
    assert list(Draft202012Validator(SCHEMAS["dq_results"]).iter_errors(bad))


def _dataless_stat(bad_name):
    real = os.stat

    def fake(path, *a, **k):
        st = real(path, *a, **k)
        if str(path).endswith(bad_name):
            return types.SimpleNamespace(st_flags=D.SF_DATALESS, st_size=st.st_size)
        return st
    return fake


def _tiny_release(root, release):
    d = root / release
    d.mkdir(parents=True)
    for res in D.RUNNER_RESOURCES:
        pq.write_table(pa.table({"a": [1, 2, 3]}), d / f"{res}.parquet")
    return d


def test_fingerprint_reads_footer_and_size(tmp_path):
    d = _tiny_release(tmp_path, "2026-10-07")
    (d / "_export.json").write_text(json.dumps({"export_sha": "deadbeef"}))
    fp = D.input_fingerprint(d, ["endpoint"])
    assert fp["endpoint"]["rows"] == 3
    assert fp["endpoint"]["bytes"] == (d / "endpoint.parquet").stat().st_size
    assert fp["export_sha"] == "deadbeef"
    assert D.input_fingerprint(d, ["endpoint"])["export_sha"] == "deadbeef"


def test_fingerprint_without_export_json(tmp_path):
    d = _tiny_release(tmp_path, "2026-10-07")
    assert D.input_fingerprint(d, ["endpoint"])["export_sha"] is None


def test_fingerprint_refuses_dataless_before_reading(tmp_path, monkeypatch):
    d = _tiny_release(tmp_path, "2026-10-07")
    monkeypatch.setattr(D.os, "stat", _dataless_stat("endpoint.parquet"))

    def boom(*a, **k):
        raise AssertionError("parquet was read")
    monkeypatch.setattr(D.pq, "ParquetFile", boom)
    with pytest.raises(RuntimeError, match="endpoint.parquet"):
        D.input_fingerprint(d, ["endpoint"])


def test_cli_stops_on_dataless_input_naming_the_file(tmp_path, monkeypatch, capsys):
    _tiny_release(tmp_path, "2026-10-07")
    monkeypatch.setattr(D, "PARQUET_ROOT", tmp_path)
    monkeypatch.setattr(D.os, "stat", _dataless_stat("organization.parquet"))

    def boom(*a, **k):
        raise AssertionError("parquet was read")
    monkeypatch.setattr(D.pq, "ParquetFile", boom)
    monkeypatch.setattr(D, "RESULTS", tmp_path / "dq-results.json")
    code = D.main(["--release", "2026-10-07"])
    assert code != 0
    assert "organization.parquet" in capsys.readouterr().err
    assert not (tmp_path / "dq-results.json").exists()


def test_previous_release_skips_retired_and_missing(tmp_path):
    for r in ("2026-05-08", "2026-08-20", "2026-10-07"):
        (tmp_path / r).mkdir()
    assert D.previous_release("2026-10-07", tmp_path) == "2026-08-20"
    assert D.previous_release("2026-05-08", tmp_path) is None
    (tmp_path / "2026-08-20").rmdir()
    assert D.previous_release("2026-10-07", tmp_path) == "2026-05-08"


def test_plan_uses_previous_by_default(tmp_path):
    for r in ("2026-05-08", "2026-08-20"):
        (tmp_path / r).mkdir()
    plan = D.plan_releases(["2026-08-20"], False, tmp_path)
    assert plan == [("2026-08-20", tmp_path / "2026-08-20", tmp_path / "2026-05-08")]


def test_plan_no_previous_ignores_earlier_release(tmp_path):
    for r in ("2026-05-08", "2026-08-20"):
        (tmp_path / r).mkdir()
    plan = D.plan_releases(["2026-08-20"], True, tmp_path)
    assert plan == [("2026-08-20", tmp_path / "2026-08-20", None)]


def test_cli_no_previous_does_not_check_previous_release(tmp_path, monkeypatch, capsys):
    _tiny_release(tmp_path, "2026-05-08")
    _tiny_release(tmp_path, "2026-08-20")
    monkeypatch.setattr(D, "PARQUET_ROOT", tmp_path)
    # Only the previous release's file is a placeholder.
    real = os.stat

    def stat(p, *a, **k):
        r = real(p, *a, **k)
        if "2026-05-08" in str(p) and str(p).endswith("organization.parquet"):
            return types.SimpleNamespace(st_flags=D.SF_DATALESS, st_size=r.st_size)
        return r
    monkeypatch.setattr(D.os, "stat", stat)
    monkeypatch.setattr(D, "RESULTS", tmp_path / "dq-results.json")
    monkeypatch.setitem(__import__("sys").modules, "duckdb", None)  # stop right after the pre-check
    with pytest.raises(ImportError):
        D.main(["--release", "2026-08-20", "--no-previous"])
    code = D.main(["--release", "2026-08-20"])
    assert code != 0
    assert "2026-05-08" in capsys.readouterr().err


def test_cli_refuses_missing_release_directory(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(D, "PARQUET_ROOT", tmp_path)
    monkeypatch.setattr(D, "RESULTS", tmp_path / "dq-results.json")
    code = D.main(["--release", "2026-10-07"])
    assert code == 1
    assert "2026-10-07" in capsys.readouterr().err
    assert not (tmp_path / "dq-results.json").exists()


def test_cli_refuses_missing_resource_file(tmp_path, monkeypatch, capsys):
    d = _tiny_release(tmp_path, "2026-10-07")
    (d / "practitioner_role.parquet").unlink()
    monkeypatch.setattr(D, "PARQUET_ROOT", tmp_path)
    monkeypatch.setattr(D, "RESULTS", tmp_path / "dq-results.json")
    monkeypatch.setitem(__import__("sys").modules, "duckdb", None)  # must stop before the import
    code = D.main(["--release", "2026-10-07"])
    assert code == 1
    assert "practitioner_role.parquet" in capsys.readouterr().err
    assert not (tmp_path / "dq-results.json").exists()


# ---- --source r2 (pure parts; no network) ------------------------------------

ARCHIVE = ["2026-05-08", "2026-08-20", "2026-10-07", "2026-11-03", "2026-12-10"]


def test_r2_plan_orders_and_pairs_previous():
    assert D.r2_plan(["2026-12-10", "2026-05-08"], ARCHIVE, False) == [
        ("2026-05-08", None), ("2026-12-10", "2026-11-03")]


def test_r2_plan_no_previous():
    assert D.r2_plan(["2026-10-07"], ARCHIVE, True) == [("2026-10-07", None)]


def test_r2_plan_refuses_release_not_in_archive():
    with pytest.raises(ValueError, match="2026-04-09"):
        D.r2_plan(["2026-04-09"], ARCHIVE, False)


def test_r2_fingerprint_has_counts_versions_code_and_no_paths():
    fp = D.r2_fingerprint({"endpoint": 5, "location": 7}, ["endpoint", "location", "practitioner"],
                          {"endpoint": 3, "location": 9}, "c0de")
    assert fp == {"source": "r2-delta",
                  "endpoint": {"rows": 5, "delta_version": 3},
                  "location": {"rows": 7, "delta_version": 9},
                  "practitioner": {"rows": None, "delta_version": None},
                  "rules_sha256": "c0de"}
    assert "s3://" not in json.dumps(fp)


def test_row_fingerprint_adds_plan_file_for_payer_rule_only(tmp_path):
    plan = tmp_path / "plan.zst"
    plan.write_bytes(b"abc")
    base = {"source": "r2-delta"}
    fp = D.row_fingerprint(base, "payer-directory-endpoints", "2026-12-10", {"2026-12-10": str(plan)})
    assert fp["insurance_plan"] == {"bytes": 3, "sha256":
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}
    assert "insurance_plan" not in D.row_fingerprint(base, "ssn-exposures", "2026-12-10",
                                                     {"2026-12-10": str(plan)})
    assert D.row_fingerprint(base, "payer-directory-endpoints", "2026-05-08", {})["insurance_plan"] \
        == "none_in_release"
    assert D.row_fingerprint(base, "payer-directory-endpoints", "2026-08-20", {})["insurance_plan"] is None
    assert "insurance_plan" not in base


def test_rules_code_sha256_changes_with_code(tmp_path):
    pkg = tmp_path / "pkg"
    (pkg / "rules").mkdir(parents=True)
    (pkg / "a.py").write_text("x = 1\n")
    (pkg / "rules" / "b.py").write_text("y = 2\n")
    h1 = D.rules_code_sha256(pkg)
    assert h1 == D.rules_code_sha256(pkg)
    (pkg / "rules" / "b.py").write_text("y = 3\n")
    assert D.rules_code_sha256(pkg) != h1


def test_payer_settings_three_states():
    read = lambda p: {"H1234": "o1"}  # noqa: E731
    assert D.payer_settings("2026-10-07", {"2026-10-07": "x.zst"}, read) == {
        "payer_contracts": {"H1234": "o1"}, "payer_plans_present": True}
    assert D.payer_settings("2026-05-08", {}, read) == {
        "payer_contracts": {}, "payer_plans_present": False}
    assert D.payer_settings("2026-12-10", {}, read) == {}


def test_parse_plan_files():
    assert D.parse_plan_files(["2026-10-07=/a/b.zst"]) == {"2026-10-07": "/a/b.zst"}
    with pytest.raises(ValueError):
        D.parse_plan_files(["2026-10-07"])


def test_previous_controls_skip_superseded_and_errors():
    rows = [row("2026-10-07", "a", control_count=5),
            row("2026-10-07", "b", control_count=None, status="error"),
            row("2026-10-07", "c", control_count=9, superseded_by="1@x")]
    assert D.previous_controls_from(rows) == {("2026-10-07", "a", 1): 5}


@pytest.mark.parametrize("slug,version", [
    ("ssn-exposures", 2), ("practitioner-phone-reachability", 1), ("organization-coded-type", 1),
    ("role-specialty-agreement", 2), ("payer-directory-endpoints", 1)])
def test_ported_measures_are_paired(slug, version):
    m = {"measures": [{"slug": slug, "series": [
        {"release": "2026-10-07", "numerator": 3, "denominator": 9, "value": 1 / 3,
         "definition_version": version}]}]}
    r = row("2026-10-07", measure=slug, numerator=3, denominator=9)
    assert D.pair_measure(r, m)["measure_agrees"] == "true"
    m["measures"][0]["series"][0]["definition_version"] = version + 1
    assert D.pair_measure(r, m)["measure_agrees"] == "definition_mismatch"


def test_network_failures_and_replace_rows():
    def is_network_error(text):
        return "resolve hostname" in (text or "")
    rows = [{"rule_id": "a", "status": "recorded", "detail": ""},
            {"rule_id": "b", "status": "error",
             "detail": "OperationalError: IO Error: Could not resolve hostname error for HTTP GET"},
            {"rule_id": "c", "status": "error", "detail": "BinderException: column x not found"}]
    assert D.network_failures(rows, is_network_error) == {"b"}
    again = [{"rule_id": "b", "status": "recorded", "detail": "ok"}]
    out = D.replace_rows(rows, again)
    assert [r["rule_id"] for r in out] == ["a", "b", "c"]
    assert out[1]["status"] == "recorded" and out[2]["status"] == "error"


# ---- RUNNER_RESOURCES comes from the rules -------------------------------------

def test_runner_resources_cover_every_rule_resource():
    assert D.RUNNER_RESOURCES == ("endpoint", "location", "organization",
                                  "organization_affiliation", "practitioner", "practitioner_role")


def test_runner_resources_match_the_registry():
    pytest.importorskip("inlaw")
    pytest.importorskip("duckdb")
    sys.path.insert(0, str(D.ROOT / "ndh_quality"))
    from ndh_quality.registry import all_rules
    assert set(D.RUNNER_RESOURCES) == {res for r in all_rules() for res in r.resources}


def test_rule_resources_reads_new_rule_and_refuses_non_literal(tmp_path):
    (tmp_path / "rule_a.py").write_text("class A:\n    resources = ['endpoint', 'location']\n")
    (tmp_path / "rule_b.py").write_text("class B:\n    resources = ['insurance_plan']\n")
    assert D.rule_resources(tmp_path) == ("endpoint", "insurance_plan", "location")
    (tmp_path / "rule_c.py").write_text("X = ['a']\nclass C:\n    resources = X\n")
    with pytest.raises(ValueError):
        D.rule_resources(tmp_path)


def test_missing_location_file_refuses_before_import(tmp_path):
    d = _tiny_release(tmp_path, "2026-10-07")
    (d / "location.parquet").unlink()
    missing = D.missing_inputs([("2026-10-07", d, None)])
    assert missing == [str(d / "location.parquet")]


# ---- supersede bookkeeping (review of PR #268) ---------------------------------

def dangling(rows):
    """superseded_by stamps that name no row of the same release and rule."""
    stamps = {(r["release_date"], r["rule_id"], D._stamp(r)) for r in rows}
    return [r for r in rows if r.get("superseded_by")
            and (r["release_date"], r["rule_id"], r["superseded_by"]) not in stamps]


def live(rows):
    return [r for r in rows if not r.get("superseded_by")]


def test_identical_rerun_leaves_no_dangling_stamp():
    a = row("2026-10-07", value=0.1)
    b = row("2026-10-07", value=0.2, run_at="2026-11-04T00:00:00Z")
    once = D.merge_results(doc([a]), [b])
    b_again = row("2026-10-07", value=0.2, run_at="2026-11-05T00:00:00Z", git_sha="def")
    out = D.merge_results(once, [b_again])
    assert dangling(out["rows"]) == []
    assert len(out["rows"]) == 2


def test_identical_rerun_of_good_row_keeps_error_stamp_valid():
    good = row("2026-10-07")
    err = row("2026-10-07", status="error", numerator=None, detail="x",
              run_at="2026-11-04T00:00:00Z")
    once = D.merge_results(doc([good]), [err])
    out = D.merge_results(once, [row("2026-10-07", run_at="2026-11-05T00:00:00Z")])
    assert dangling(out["rows"]) == []


def test_identical_rerun_twice_in_one_merge_leaves_no_dangling_stamp():
    a = row("2026-10-07", value=0.1)
    b1 = row("2026-10-07", value=0.2, run_at="2026-11-04T00:00:00Z")
    b2 = row("2026-10-07", value=0.2, run_at="2026-11-05T00:00:00Z")
    out = D.merge_results(doc([a]), [b1, b2])
    assert dangling(out["rows"]) == []
    assert [r["run_at"] for r in live(out["rows"])] == ["2026-11-04T00:00:00Z"]


def test_identical_rerun_does_not_change_the_document():
    existing = doc([row("2026-10-07")])
    out = D.merge_results(existing, [row("2026-10-07", run_at="2026-11-05T00:00:00Z")])
    assert out == existing


def test_lower_version_run_later_is_stored_superseded():
    v2 = row("2026-10-07", version=2)
    v1 = row("2026-10-07", version=1, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([v2]), [v1])
    assert [(r["rule_version"], r["run_at"]) for r in live(out["rows"])] == [
        (2, "2026-11-03T00:00:00Z")]
    stored = [r for r in out["rows"] if r["rule_version"] == 1]
    assert len(stored) == 1 and stored[0]["superseded_by"] == "2@2026-11-03T00:00:00Z"
    assert dangling(out["rows"]) == []


def test_lower_version_error_run_later_is_stored_superseded():
    v2 = row("2026-10-07", version=2)
    v1e = row("2026-10-07", version=1, status="error", numerator=None,
              run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([v2]), [v1e])
    assert [r["rule_version"] for r in live(out["rows"])] == [2]


def test_lower_version_points_at_highest_good_row():
    v3e = row("2026-10-07", version=3, status="error", numerator=None,
              run_at="2026-11-02T00:00:00Z")
    v2 = row("2026-10-07", version=2)
    v1 = row("2026-10-07", version=1, run_at="2026-11-04T00:00:00Z")
    out = D.merge_results(doc([v2, v3e]), [v1])
    stored = [r for r in out["rows"] if r["rule_version"] == 1]
    assert stored[0]["superseded_by"] == "2@2026-11-03T00:00:00Z"


def test_higher_version_error_does_not_block_lower_good_row():
    # v1 good and v2 error both live is a legal state: an error never demotes a
    # good measurement, so a v1 rerun with new content still replaces v1.
    v1 = row("2026-10-07", version=1, value=0.1)
    v2e = row("2026-10-07", version=2, status="error", numerator=None,
              run_at="2026-11-04T00:00:00Z")
    state = D.merge_results(doc([v1]), [v2e])
    v1b = row("2026-10-07", version=1, value=0.2, run_at="2026-11-05T00:00:00Z")
    out = D.merge_results(state, [v1b])
    assert sorted((r["rule_version"], r["value"]) for r in live(out["rows"])
                  if r["status"] != "error") == [(1, 0.2)]
    assert dangling(out["rows"]) == []


def test_committed_results_round_trip_byte_identical():
    text = D.RESULTS.read_text()
    out = D.merge_results(json.loads(text), [])
    assert json.dumps(out, indent=2, sort_keys=False) + "\n" == text
    assert dangling(out["rows"]) == []


def test_repeated_lower_version_rerun_adds_nothing():
    v2 = row("2026-10-07", version=2)
    v1 = row("2026-10-07", version=1, run_at="2026-11-04T00:00:00Z")
    once = D.merge_results(doc([v2]), [v1])
    again = row("2026-10-07", version=1, run_at="2026-11-05T00:00:00Z", git_sha="def")
    out, stored, dropped = D.merge_counted(once, [again])
    assert out == once and (stored, dropped) == (0, 1)


def test_repeated_error_behind_good_row_adds_nothing():
    good = row("2026-10-07")
    err = row("2026-10-07", status="error", numerator=None, detail="x",
              run_at="2026-11-04T00:00:00Z")
    once = D.merge_results(doc([good]), [err])
    err2 = row("2026-10-07", status="error", numerator=None, detail="x",
               run_at="2026-11-05T00:00:00Z")
    out, stored, dropped = D.merge_counted(once, [err2])
    assert out == once and (stored, dropped) == (0, 1)


def test_different_error_behind_good_row_is_still_stored():
    good = row("2026-10-07")
    e1 = row("2026-10-07", status="error", numerator=None, detail="x",
             run_at="2026-11-04T00:00:00Z")
    e2 = row("2026-10-07", status="error", numerator=None, detail="y",
             run_at="2026-11-05T00:00:00Z")
    out = D.merge_results(D.merge_results(doc([good]), [e1]), [e2])
    assert [r["detail"] for r in out["rows"] if r["status"] == "error"] == ["x", "y"]
    assert [r["status"] for r in live(out["rows"])] == ["recorded"]


def test_superseded_identical_row_does_not_block_a_live_reading():
    # A (0.1) superseded by B (0.2); a rerun reading 0.1 again becomes live,
    # because only a row that would be stored superseded is matched against
    # superseded rows.
    a = row("2026-10-07", value=0.1)
    b = row("2026-10-07", value=0.2, run_at="2026-11-04T00:00:00Z")
    a2 = row("2026-10-07", value=0.1, run_at="2026-11-05T00:00:00Z")
    out = D.merge_results(D.merge_results(doc([a]), [b]), [a2])
    assert [r["value"] for r in live(out["rows"])] == [0.1]
    assert dangling(out["rows"]) == []


def test_merge_counted_counts():
    out, stored, dropped = D.merge_counted(
        doc([row("2026-10-07")]),
        [row("2026-10-07", run_at="2026-11-04T00:00:00Z"), row("2026-05-08")])
    assert (stored, dropped) == (1, 1) and len(out["rows"]) == 2
