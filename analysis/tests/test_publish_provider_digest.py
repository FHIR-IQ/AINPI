"""Tests for analysis/publish_provider_digest.py. No BigQuery calls."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import publish_provider_digest as ppd  # noqa: E402


def test_load_command():
    cmd = ppd.load_command("2026-12-10", pathlib.Path("/x/2026-12-10.parquet"))
    assert cmd[0] == "bq"
    assert "cms_npd.provider_npi_digest$20261210" in cmd
    assert "--replace" in cmd
    assert "--source_format=PARQUET" in cmd
    assert "--time_partitioning_field=release_date" in cmd
    assert "--clustering_fields=npi" in cmd
    assert cmd[-1] == "/x/2026-12-10.parquet"


def test_load_command_rejects_bad_release():
    import pytest
    with pytest.raises(ValueError):
        ppd.load_command("2026-12-10; rm", pathlib.Path("/x"))


def test_search_sql():
    sql = ppd.search_index_sql(current_release="2026-12-10")
    assert "QUALIFY ROW_NUMBER() OVER (PARTITION BY npi ORDER BY release_date DESC) = 1" in sql
    assert "SOUNDEX(family_norm)" in sql
    assert "newest_release = DATE '2026-12-10' AS in_current_release" in sql
    assert "CLUSTER BY state, family_norm" in sql
    assert "CREATE OR REPLACE TABLE" in sql


def test_search_sql_rejects_bad_date():
    import pytest
    with pytest.raises(ValueError):
        ppd.search_index_sql(current_release="x' OR 1=1")


def test_name_filter_applies_after_newest_row_choice():
    sql = ppd.search_index_sql(current_release="2026-12-10")
    qualify = sql.index("QUALIFY ROW_NUMBER()")
    name_filter = sql.index("family_norm IS NOT NULL")
    assert name_filter > qualify
    # no filter inside the CTE that holds the QUALIFY
    newest = sql[sql.index("WITH newest AS"):sql.index("picked AS")]
    assert "family_norm IS NOT NULL" not in newest
