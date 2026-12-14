"""share_usage: flag rules, offline."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from share_usage import flags_for, month_files_warning, parse_rows  # noqa: E402


def row(**kw):
    base = dict(recipient="r", auth="DATABRICKS", org="-", queries=10, active_days=5,
                gb=1.0, files=100, filtered_queries=10, last_seen="2026-12-13")
    base.update(kw)
    return base


def test_light_filtered_reader_has_no_flags():
    assert flags_for(row(), 7) == []


def test_heavy_unfiltered_reader_gets_all_three_flags():
    # The measured month: ~2 TB a week, ~145 queries a day, never filtered.
    f = flags_for(row(queries=1457, active_days=10, gb=8937.8, filtered_queries=0), 30)
    assert len(f) == 3
    assert any("GB/week" in x for x in f)
    assert any("queries per active day" in x for x in f)
    assert any("never filters" in x for x in f)


def test_gb_is_scaled_to_a_week():
    # 1,000 GB over 30 days is ~233 GB a week: under the 500 limit.
    assert not any("GB/week" in x for x in flags_for(row(gb=1000), 30))
    assert any("GB/week" in x for x in flags_for(row(gb=1000), 7))


def test_unfiltered_flag_needs_enough_queries():
    assert flags_for(row(queries=10, filtered_queries=0), 7) == []


def test_month_files_warning_scales_window():
    assert month_files_warning([row(files=100_000)], 30) is None
    assert month_files_warning([row(files=200_000)], 7) is not None


def test_parse_rows_coerces_strings():
    rows = parse_rows([["r", "TOKEN", "-", "3", "1", "11.5", "40", "0", "2026-12-14"]])
    assert rows[0]["queries"] == 3 and rows[0]["gb"] == 11.5 and rows[0]["files"] == 40
    assert parse_rows(None) == []
