"""Tests for the pure summary in analysis/h58_lastupdated_check.py."""
from analysis import h58_lastupdated_check as H


def test_summarize_export_stamp():
    days = [("2026-10-07", 90, 1, "2026-10-07T00:22:59Z", "2026-10-07T00:22:59Z"),
            ("2026-10-06", 8, 2, "2026-10-06T23:00:00Z", "2026-10-06T23:10:00Z"),
            ("2025-01-02", 2, 2, "2025-01-02T00:00:00Z", "2025-01-02T05:00:00Z"),
            (None, 5, 0, None, None)]
    s = H.summarize_days("2026-10-07", days)
    assert s["rows"] == 105 and s["with_last_updated"] == 100 and s["without_last_updated"] == 5
    assert s["distinct_values"] == 5 and s["distinct_days"] == 3
    assert s["modal_day"] == "2026-10-07" and s["modal_day_share"] == 0.9
    assert s["more_than_one_day_before_release"] == 2
    assert s["after_release_date"] == 0
    assert s["min"] == "2025-01-02T00:00:00Z" and s["max"] == "2026-10-07T00:22:59Z"


def test_summarize_no_values():
    s = H.summarize_days("2026-10-07", [(None, 3, 0, None, None)])
    assert s["with_last_updated"] == 0 and s["modal_day"] is None and s["modal_day_share"] is None


def test_day_sql_parses():
    duckdb = __import__("pytest").importorskip("duckdb")
    c = duckdb.connect()
    c.execute("create table t as select '{\"meta\":{\"lastUpdated\":\"2026-12-01T00:00:00Z\"}}'::json resource")
    rows = c.execute(H.day_sql("t")).fetchall()
    assert rows == [("2026-12-01", 1, 1, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z")]
