"""The `directory_readings` table in databricks_publish.py, checked without Databricks.

Same load shape as `measures`: one CREATE OR REPLACE from the whole-series
file, never a per-release DELETE + INSERT.
"""
import pytest

from analysis import databricks_publish as dp
from analysis import databricks_r2_migrate as r2

T = "directory_readings"


def test_registered_as_a_whole_series_table():
    assert T in dp.DERIVED_TABLES and T in dp.ALL_TABLES
    assert dp.local_parquet("2026-10-07", T) == dp.SERIES_TABLES[T]
    assert dp.SERIES_TABLES[T].parts[-2:] == (T, f"{T}.parquet")
    assert set(dp.SERIES_BUILDERS) == set(dp.SERIES_TABLES)


def test_cloned_and_shared_from_r2():
    assert T in r2.TABLES


def test_comment_states_not_measured_and_no_score():
    c = dp.TABLE_COMMENTS[T]
    assert "'" not in c.replace("'endpoint-org-linkage'", "")
    assert "—" not in c
    assert "not measured" in c and "not a zero" in c
    assert "live = true" in c
    assert "never a score, grade, rating or ranking" in c
    assert "https://ainpi.dev/api/v1/dq-results.json" in c


def test_missing_file_names_the_right_builder(monkeypatch, capsys):
    monkeypatch.setitem(dp.SERIES_TABLES, T, dp.ROOT / "does-not-exist" / f"{T}.parquet")
    dp.upload_series(T)
    assert "run analysis/readings_parquet.py" in capsys.readouterr().out


def test_load_is_one_create_or_replace(monkeypatch, tmp_path):
    f = tmp_path / f"{T}.parquet"
    f.write_bytes(b"x")
    monkeypatch.setitem(dp.SERIES_TABLES, T, f)
    ran = []
    monkeypatch.setattr(dp, "sql", lambda s, **k: ran.append(s) or {"status": {"state": "SUCCEEDED"}})
    assert dp.do_load(tables=[T]) is True
    assert [r for r in ran if not r.startswith("ALTER TABLE")] == ran[:1]
    assert ran[0].startswith(f"CREATE OR REPLACE TABLE workspace.ainpi.{T}")
    assert "PARTITIONED BY (release_date)" in ran[0]
    assert f"/series/{T}.parquet" in ran[0]


def test_release_flag_is_refused(monkeypatch):
    monkeypatch.setattr("sys.argv", ["x", "--load", "--release", "2026-10-07", "--table", T])
    with pytest.raises(SystemExit) as e:
        dp.main()
    assert "drop --release" in str(e.value)
