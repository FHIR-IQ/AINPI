"""Unit tests for analysis/suppression.py. Synthetic NPIs only (valid
check digits, obviously fake): 1234567893, 1111111112, 2222222228."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import suppression as sp  # noqa: E402

A, B, C = "1234567893", "1111111112", "2222222228"


def test_parse_ignores_blanks_and_separators():
    assert sp.parse_npis(f" {A}, ,{B}\n{C} ") == {A, B, C}
    assert sp.parse_npis("") == set()
    assert sp.parse_npis(None) == set()


def test_parse_raises_on_malformed_without_echoing_it():
    with pytest.raises(sp.SuppressionError) as e:
        sp.parse_npis(f"{A},12345")
    assert "12345" not in str(e.value)


def test_load_merges_env_only_when_no_db(tmp_path):
    assert sp.load_suppressed({"SUPPRESSED_NPIS": A}, public_root=tmp_path) == {A}
    assert sp.load_suppressed({}, public_root=tmp_path) == set()


def _committed(tmp_path, n):
    root = tmp_path / f"pub{n}"
    root.mkdir()
    (root / "x.json").write_text(json.dumps({"numerator": 5, "suppressed_rows": n}, indent=2))
    return root


def test_positive_control_refuses_an_empty_list(tmp_path):
    root = _committed(tmp_path, 1)
    with pytest.raises(sp.SuppressionError):
        sp.load_suppressed({}, public_root=root)
    assert sp.load_suppressed({"SUPPRESSED_NPIS": A}, public_root=root) == {A}
    # Nothing committed yet: an empty list is fine.
    assert sp.load_suppressed({}, public_root=_committed(tmp_path, 0)) == set()


def test_positive_control_refuses_an_empty_table(tmp_path, monkeypatch):
    root = _committed(tmp_path, 2)
    monkeypatch.setattr(sp, "load_from_db", lambda url: set())
    env = {"SUPPRESSION_READER_URL": "postgresql://x", "SUPPRESSED_NPIS": A}
    with pytest.raises(sp.SuppressionError):
        sp.load_suppressed(env, public_root=root)
    monkeypatch.setattr(sp, "load_from_db", lambda url: {B})
    assert sp.load_suppressed(env, public_root=root) == {A, B}


def test_filter_rows_counts_and_keeps_order():
    rows = [{"npi": B}, {"npi": A}, {"npi": C}]
    kept, n = sp.filter_rows(rows, "npi", {A})
    assert kept == [{"npi": B}, {"npi": C}] and n == 1
    kept, n = sp.filter_rows(rows, ("npi", "org_npi"), set())
    assert kept == rows and n == 0


def test_csv_scrub_removes_only_the_matching_line_bytes():
    text = (
        "npi,name,state\r\n"
        f'{B},"DOE, JANE",PA\r\n'
        f'{A},"ROE, RICHARD",\r\n'
        f'{C},"MULTI\r\nLINE",VA\r\n'
    )
    out, n = sp.scrub_csv_text(text, {A})
    assert n == 1
    assert out == text.replace(f'{A},"ROE, RICHARD",\r\n', "")


def test_parse_rejects_a_bad_check_digit():
    with pytest.raises(sp.SuppressionError, match="check digit"):
        sp.parse_npis("1234567890")


def test_csv_scrub_matches_npi_columns_by_exact_value_only():
    # A phone column holding the digits is not an NPI field.
    text = f"npi,phone\n{B},{A}\n"
    assert sp.scrub_csv_text(text, {A}) == (text, 0)
    # Any NPI-valued column counts, organization ones included.
    text = f"url,org_name,org_npi,npis_on_url\nhttps://x,Dr Somebody,{A},1\nhttps://y,Clinic,{B},3\n"
    out, n = sp.scrub_csv_text(text, {A})
    assert n == 1 and "Somebody" not in out and B in out
    # A longer number containing the digits is not a match.
    text = f"npi,pac_id\n{B},{A}12\n"
    assert sp.scrub_csv_text(text, {A}) == (text, 0)


def _tree(tmp_path, monkeypatch):
    public = tmp_path / "frontend" / "public" / "api" / "v1"
    (public / "findings").mkdir(parents=True)
    monkeypatch.setattr(sp, "PUBLIC_ROOT", public)
    monkeypatch.setattr(sp, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(sp, "MIRROR_ROOT", tmp_path / "mirror")
    monkeypatch.setattr(sp, "WARN_ROOTS", ())
    return public


def test_npi_in_cohort_and_vendor_file_is_fully_scrubbed(tmp_path, monkeypatch):
    public = _tree(tmp_path, monkeypatch)
    f = public / "findings"
    (f / "high-risk-cohort-export.csv").write_text(f'npi,name\n{A},"ROE, R"\n{B},"DOE, J"\n')
    (f / "high-risk-cohort.json").write_text(json.dumps({"numerator": 2}, indent=2) + "\n")
    (f / "vendor-endpoint-attribution.csv").write_text(
        f"url,org_name,org_npi,vendor,in_ndh,ndh_has_owner,npis_on_url\n"
        f"https://a,R Roe MD,{A},v,1,0,1\nhttps://b,Clinic,{B},v,1,0,4\n"
    )
    (f / "vendor-endpoint-attribution.json").write_text(json.dumps({"numerator": 9}, indent=2) + "\n")
    removed = sp.apply([public], {A})
    assert sum(removed.values()) == 2
    vendor = (f / "vendor-endpoint-attribution.csv").read_text()
    assert A not in vendor and "R Roe MD" not in vendor
    # Aggregates unchanged; each payload reconciles its CSV.
    assert json.loads((f / "vendor-endpoint-attribution.json").read_text()) == {"numerator": 9, "suppressed_rows": 1}
    assert json.loads((f / "high-risk-cohort.json").read_text()) == {"numerator": 2, "suppressed_rows": 1}
    assert sp.check([public], {A}) == ({}, {})
    monkeypatch.setenv("SUPPRESSED_NPIS", A)
    monkeypatch.delenv("SUPPRESSION_READER_URL", raising=False)
    monkeypatch.delenv("SUPPRESSION_APPLY_URL", raising=False)
    assert sp.main(["--check"]) == 0


def test_a_longer_number_never_trips_check(tmp_path, monkeypatch):
    public = _tree(tmp_path, monkeypatch)
    (public / "findings" / "x.csv").write_text(f"npi,phone,pac_id\n{B},1{A}9,{A}12\n")
    (public / "findings" / "y.json").write_text(json.dumps({"rows": [{"npi": B, "pac": f"{A}12"}]}))
    assert sp.check([public], {A}) == ({}, {})


def test_check_counts_flags_a_drop_below_head(tmp_path, monkeypatch):
    import subprocess
    public = _tree(tmp_path, monkeypatch)
    payload = public / "findings" / "p.json"
    payload.write_text(json.dumps({"suppressed_rows": 2}, indent=2) + "\n")
    def run(*a):
        subprocess.run(a, cwd=tmp_path, check=True, capture_output=True)
    run("git", "init", "-q")
    run("git", "add", "-A")
    run("git", "-c", "user.email=t@example.org", "-c", "user.name=t", "commit", "-qm", "x")
    assert sp.check_counts() == []
    payload.write_text(json.dumps({"suppressed_rows": 1}, indent=2) + "\n")
    assert len(sp.check_counts()) == 1
    # Informational only: a lower count after regeneration is normal.
    assert sp.main(["--check-counts"]) == 0

def test_json_scrub_drops_records_and_counts():
    doc = {
        "headline": "x",
        "rows": [{"npi": A, "name": "R"}, {"npi": B, "name": "J"}],
        "featured": {"npi": A, "name": "R"},
        "single": {"npi": A},
        "owner": {"org_npi": B, "name": "Org"},
        "listed_as_org": {"org_npi": A, "name": "R as an org"},
        "ids": [A, B],
        "by_npi": {A: 1, B: 2},
    }
    text = json.dumps(doc, indent=2) + "\n"
    out, n = sp.scrub_json_text(text, {A})
    got = json.loads(out)
    assert n == 6
    assert got["rows"] == [{"npi": B, "name": "J"}]
    # Matching records held under a key are removed, not blanked, whichever
    # NPI-valued key holds the value.
    assert "featured" not in got and "single" not in got and "listed_as_org" not in got
    assert got["owner"] == {"org_npi": B, "name": "Org"}
    assert got["ids"] == [B]
    assert got["by_npi"] == {B: 2}
    assert got["suppressed_rows"] == 6
    assert out.endswith("\n") and out.split("\n")[1].startswith("  ")


def test_scrub_file_keeps_mirror_and_bumps_sidecar(tmp_path, monkeypatch):
    public = tmp_path / "public"
    (public / "findings").mkdir(parents=True)
    monkeypatch.setattr(sp, "PUBLIC_ROOT", public)
    monkeypatch.setattr(sp, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(sp, "MIRROR_ROOT", tmp_path / "mirror")
    csv_path = public / "findings" / "high-risk-cohort-export.csv"
    original = f"npi,name\n{A},R\n{B},J\n"
    csv_path.write_text(original)
    sidecar = public / "findings" / "high-risk-cohort.json"
    sidecar.write_text(json.dumps({"numerator": 2}, indent=2) + "\n")

    assert sp.scrub_file(csv_path, {A}) == 1
    assert csv_path.read_text() == f"npi,name\n{B},J\n"
    assert json.loads(sidecar.read_text()) == {"numerator": 2, "suppressed_rows": 1}
    # Downstream inputs read the unfiltered copy while it matches.
    assert sp.input_path(csv_path).read_text() == original
    # Idempotent: a second pass removes nothing and leaves the count alone.
    assert sp.scrub_file(csv_path, {A}) == 0
    assert json.loads(sidecar.read_text())["suppressed_rows"] == 1
    # A changed public file invalidates the mirror.
    csv_path.write_text(f"npi,name\n{C},X\n")
    assert sp.input_path(csv_path) == csv_path


def test_check_reports_files_not_values(tmp_path, capsys):
    (tmp_path / "a.json").write_text(json.dumps({"npi": A}))
    (tmp_path / "b.csv").write_text(f"npi\n{B}\n")
    fails, warns = sp.check([tmp_path], {A})
    assert list(fails.values()) == [1] and list(fails)[0].endswith("a.json")
    (tmp_path / "c.md").write_text(f"see {A}.")
    fails, warns = sp.check([tmp_path], {A})
    assert list(warns) == [str(sp._rel(tmp_path / "c.md"))]
    assert sp.check([tmp_path], set()) == ({}, {})


def test_main_check_passes_with_no_list(monkeypatch, tmp_path):
    for v in ("SUPPRESSED_NPIS", "SUPPRESSION_READER_URL", "SUPPRESSION_APPLY_URL"):
        monkeypatch.delenv(v, raising=False)
    assert sp.main(["--check", str(tmp_path)]) == 0


def test_main_check_fails_only_on_published_files(monkeypatch, tmp_path):
    public = tmp_path / "public"
    docs = tmp_path / "docs"
    public.mkdir()
    docs.mkdir()
    monkeypatch.setattr(sp, "PUBLIC_ROOT", public)
    monkeypatch.setattr(sp, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(sp, "WARN_ROOTS", (docs,))
    monkeypatch.setenv("SUPPRESSED_NPIS", A)
    monkeypatch.delenv("SUPPRESSION_READER_URL", raising=False)
    monkeypatch.delenv("SUPPRESSION_APPLY_URL", raising=False)
    (docs / "note.md").write_text(f"mentions {A}")
    report = tmp_path / "r.md"
    assert sp.main(["--check", "--report-file", str(report)]) == 0
    assert "docs/note.md" in report.read_text() and A not in report.read_text()
    (public / "x.json").write_text(json.dumps({"npi": A}))
    assert sp.main(["--check"]) == 1


def test_unverified_npi_never_touches_org_data_until_confirmed(tmp_path, monkeypatch):
    """RLS hides basis='unverified' rows from the workflow roles, so the file
    scrub's list (load_suppressed) does not contain them: an organization row
    carrying the NPI stays. Once the cron reclassifies it as NPPES NPI-1, the
    row becomes visible and the scrub removes it fully."""
    public = _tree(tmp_path, monkeypatch)
    xwalk = public / "findings" / "endpoint-org-crosswalk.csv"
    original = f"endpoint_id,base_url,host,status,org_id,org_npi,org_name,org_state\ne1,https://a,a,active,o1,{A},Some Org,PA\n"
    xwalk.write_text(original)
    env = {"SUPPRESSION_READER_URL": "postgresql://x"}

    # Unverified: the table holds A, but the reader role does not see it.
    monkeypatch.setattr(sp, "load_from_db", lambda url: {B})
    listed = sp.load_suppressed(env, public_root=public)
    sp.apply([public], listed)
    assert xwalk.read_text() == original

    # Reclassified to NPI-1 (basis 'nppes'): now visible, now scrubbed.
    monkeypatch.setattr(sp, "load_from_db", lambda url: {A, B})
    listed = sp.load_suppressed(env, public_root=public)
    sp.apply([public], listed)
    assert A not in xwalk.read_text() and "Some Org" not in xwalk.read_text()
    assert sp.check([public], listed) == ({}, {})


def test_mark_applied_skips_rows_that_became_due_mid_run(monkeypatch):
    seen = {}

    class Cur:
        rowcount = 0
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def execute(self, sql, params):
            seen["sql"], seen["params"] = sql, params

    class Conn:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def cursor(self): return Cur()
        def commit(self): pass

    class FakePsycopg:
        @staticmethod
        def connect(url, connect_timeout=20): return Conn()

    monkeypatch.setattr(sp, "_psycopg", lambda: FakePsycopg)
    sp.mark_applied("postgresql://x", "2026-10-24T12:00:00")
    assert "coalesce(not_before, requested_at) <= %s::timestamp" in seen["sql"]
    assert "requested_at <= %s::timestamp" in seen["sql"]
    assert seen["params"] == ("2026-10-24T12:00:00", "2026-10-24T12:00:00")


def test_exclusions_index_csv_reconciles_in_its_json(tmp_path):
    (tmp_path / "exclusions-index.json").write_text("{}")
    got = sp.sidecar_for("exclusions-index.csv", public_root=tmp_path)
    assert got == tmp_path / "exclusions-index.json"
