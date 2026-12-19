"""Tests for analysis/publish_provider_digest.py. No BigQuery calls."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import publish_provider_digest as ppd  # noqa: E402


def test_bucket_count_is_within_the_partition_limit():
    assert ppd.NPI_BUCKETS == 3900
    assert ppd.NPI_BUCKETS <= 4000  # BigQuery: at most 4,000 partitions per job


def test_load_command_loads_staging_with_list_inference():
    cmd = ppd.load_command("2026-12-10", pathlib.Path("/x/2026-12-10.parquet"))
    assert cmd[0] == "bq"
    assert "cms_npd.provider_npi_digest_staging" in cmd
    assert not any("$" in c for c in cmd)  # no partition decorator on staging
    assert "--replace" in cmd
    assert "--source_format=PARQUET" in cmd
    assert "--parquet_enable_list_inference" in cmd
    assert not any(c.startswith("--time_partitioning") for c in cmd)
    assert cmd[-1] == "/x/2026-12-10.parquet"


def test_create_table_sql_layout():
    sql = ppd.create_table_sql()
    assert "CREATE TABLE IF NOT EXISTS `thematic-fort-453901-t7.cms_npd.provider_npi_digest`" in sql
    assert "npi_bucket INT64" in sql
    assert "PARTITION BY RANGE_BUCKET(npi_bucket, GENERATE_ARRAY(0, 3900, 1))" in sql
    assert "CLUSTER BY npi" in sql
    assert "taxonomy_codes ARRAY<STRING>" in sql
    assert "credentials ARRAY<STRING>" in sql


def test_publish_sql_is_one_transaction_with_bucket_formula():
    sql = ppd.publish_sql("2026-12-10", existing=False, staging_rows=7)
    assert "BEGIN TRANSACTION" in sql and "COMMIT TRANSACTION" in sql
    assert "INSERT INTO `thematic-fort-453901-t7.cms_npd.provider_npi_digest`" in sql
    assert "MOD(SAFE_CAST(npi AS INT64), 3900)" in sql
    assert "provider_npi_digest_staging" in sql
    assert "DELETE" not in sql


def test_publish_sql_deletes_an_existing_release_in_the_same_transaction():
    sql = ppd.publish_sql("2026-12-10", existing=True, staging_rows=7)
    assert "DELETE FROM `thematic-fort-453901-t7.cms_npd.provider_npi_digest` WHERE release_date = DATE '2026-12-10'" in sql
    assert sql.index("BEGIN TRANSACTION") < sql.index("DELETE") < sql.index("INSERT INTO") < sql.index("COMMIT TRANSACTION")


def test_publish_sql_rejects_bad_release():
    import pytest
    with pytest.raises(ValueError):
        ppd.publish_sql("x'; DROP", existing=False, staging_rows=7)


def _field(name, type_="STRING", mode="NULLABLE", fields=None):
    f = {"name": name, "type": type_, "mode": mode}
    if fields:
        f["fields"] = fields
    return f


def test_staging_schema_accepts_list_inferred_columns():
    ppd.check_staging_schema([_field("taxonomy_codes", mode="REPEATED"), _field("credentials", mode="REPEATED"),
                              _field("npi")])


def test_staging_schema_fails_loudly_on_record_list_shape():
    import pytest
    bad = _field("taxonomy_codes", "RECORD", fields=[_field("list", "RECORD", "REPEATED")])
    with pytest.raises(SystemExit, match="taxonomy_codes"):
        ppd.check_staging_schema([bad, _field("credentials", mode="REPEATED")])


def test_staging_schema_fails_when_a_list_column_is_missing():
    import pytest
    with pytest.raises(SystemExit, match="credentials"):
        ppd.check_staging_schema([_field("taxonomy_codes", mode="REPEATED")])


def test_migration_sql_converts_both_record_lists():
    sql = ppd.migrate_sql()
    assert "provider_npi_digest_new" in sql
    assert "UNNEST(taxonomy_codes.list)" in sql and "UNNEST(credentials.list)" in sql
    assert "MOD(SAFE_CAST(npi AS INT64), 3900) AS npi_bucket" in sql
    assert "PARTITION BY RANGE_BUCKET(npi_bucket, GENERATE_ARRAY(0, 3900, 1))" in sql
    assert "CLUSTER BY npi" in sql


def test_search_sql_reads_plain_arrays():
    sql = ppd.search_index_sql(current_release="2026-12-10")
    assert ".list" not in sql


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


def test_digest_columns_match_the_parquet_schema():
    import provider_digest as pd
    assert [n for n, _ in ppd.DIGEST_COLUMNS] == pd.SCHEMA.names


def test_publish_sql_asserts_the_row_count_before_commit():
    sql = ppd.publish_sql("2026-12-10", existing=True, staging_rows=7)
    assert "ASSERT (SELECT COUNT(*) FROM `thematic-fort-453901-t7.cms_npd.provider_npi_digest` WHERE release_date = DATE '2026-12-10') = 7" in sql
    assert sql.index("INSERT INTO") < sql.index("ASSERT") < sql.index("COMMIT TRANSACTION")


def test_publish_sql_rejects_non_positive_staging_rows():
    import pytest
    for n in (0, -1, "7; DROP"):
        with pytest.raises(ValueError):
            ppd.publish_sql("2026-12-10", existing=False, staging_rows=n)


def test_table_names_are_parameters():
    assert "cms_npd.provider_npi_digest__e2e`" in ppd.create_table_sql(digest_table="cms_npd.provider_npi_digest__e2e")
    cmd = ppd.load_command("2026-12-10", pathlib.Path("/x"), staging_table="cms_npd.s__e2e")
    assert "cms_npd.s__e2e" in cmd
    sql = ppd.publish_sql("2026-12-10", False, 3, digest_table="cms_npd.d__e2e", staging_table="cms_npd.s__e2e")
    assert "`thematic-fort-453901-t7.cms_npd.d__e2e`" in sql and "`thematic-fort-453901-t7.cms_npd.s__e2e`" in sql


def test_staging_counts_refuse_empty_and_other_releases():
    import pytest
    ppd.check_staging_counts("2026-12-10", total=5, matching=5)
    with pytest.raises(SystemExit, match="no rows"):
        ppd.check_staging_counts("2026-12-10", total=0, matching=0)
    with pytest.raises(SystemExit, match="no rows"):
        ppd.check_staging_counts("2026-12-10", total=5, matching=0)
    with pytest.raises(SystemExit, match="other release"):
        ppd.check_staging_counts("2026-12-10", total=5, matching=3)


def test_publish_cap_covers_the_table_scan_of_a_replace():
    # A replace DELETEs on release_date, not the partition key, and bills the
    # whole table: 32,935,772,160 bytes on 2026-12-19, refused under 20 GB.
    assert ppd.publish_cap(existing=True) >= 32_935_772_160
    assert ppd.publish_cap(existing=False) == ppd.INSERT_BYTES_CAP
