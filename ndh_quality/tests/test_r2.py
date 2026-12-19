"""Offline tests for the R2 Delta source: no network, no credentials."""
import pytest

from ndh_quality import r2
from ndh_quality.base import source


def _archive_columns():
    common = ["resource", "_id", "release_date"]
    return {
        "s3://b/t/aaa": common + ["_npi", "_family_name", "_given_name", "_state", "_gender", "_active"],
        "s3://b/t/bbb": common + ["_npi", "_name", "_state", "_org_type", "_active"],
        "s3://b/t/ccc": common + ["_practitioner_id", "_org_id", "_specialty_code", "_specialty_codes",
                                  "_location_ids", "_active"],
        "s3://b/t/ddd": common + ["_org_id", "_participating_org_id", "_active"],
        "s3://b/t/eee": common + ["_name", "_managing_org_id", "_position_lat", "_position_lng", "_status"],
        "s3://b/t/fff": common + ["_connection_type", "_status", "_address", "_name", "_managing_org_id"],
        # Derived tables in the same bucket: no resource column, never matched.
        "s3://b/t/ggg": ["slug", "release_date", "numerator", "denominator"],
        "s3://b/t/hhh": ["base_url", "org_npi", "vendor", "release_date"],
    }


def test_map_tables_by_signature():
    m = r2.map_tables(_archive_columns())
    assert m == {"practitioner": "s3://b/t/aaa", "organization": "s3://b/t/bbb",
                 "practitioner_role": "s3://b/t/ccc", "organization_affiliation": "s3://b/t/ddd",
                 "location": "s3://b/t/eee", "endpoint": "s3://b/t/fff"}


def test_map_tables_zero_match_raises_and_names_resource():
    cols = _archive_columns()
    del cols["s3://b/t/fff"]
    with pytest.raises(r2.ArchiveError, match="endpoint matches 0 tables") as e:
        r2.map_tables(cols)
    assert "s3://" not in str(e.value)


def test_map_tables_two_matches_raise():
    cols = _archive_columns()
    cols["s3://b/t/zzz"] = list(cols["s3://b/t/aaa"])
    with pytest.raises(r2.ArchiveError, match="practitioner matches 2 tables"):
        r2.map_tables(cols)


def test_map_tables_requires_resource_column():
    cols = _archive_columns()
    cols["s3://b/t/aaa"] = [c for c in cols["s3://b/t/aaa"] if c != "resource"]
    with pytest.raises(r2.ArchiveError, match="practitioner matches 0"):
        r2.map_tables(cols)


def test_delta_source_sql():
    assert (r2.delta_source("s3://b/t/aaa", "2026-10-07")
            == "(SELECT * FROM delta_scan('s3://b/t/aaa') WHERE release_date = '2026-10-07')")


def test_delta_source_quotes_path():
    assert "delta_scan('s3://b/o''k')" in r2.delta_source("s3://b/o'k", "2026-10-07")


@pytest.mark.parametrize("bad", ["2026-1-07", "2026-10-07' OR '1'='1", "", None])
def test_delta_source_rejects_bad_release(bad):
    with pytest.raises(ValueError):
        r2.delta_source("s3://b/t/aaa", bad)


def test_table_root():
    assert r2.table_root("s3://b/x/tables/u1/_delta_log/00000000000000000000.json") == "s3://b/x/tables/u1"
    with pytest.raises(ValueError):
        r2.table_root("s3://b/x/part-0.parquet")


ENV = {"R2_ACCOUNT_ID": "acct1234", "R2_BUCKET": "bucket-name",
       "R2_RO_ACCESS_KEY_ID": "keyid5678", "R2_RO_SECRET_ACCESS_KEY": "secretabcd"}


def test_redact_removes_every_value():
    msg = ("IOException: s3://bucket-name/__unitystorage/catalogs/c1/tables/t1/x.parquet "
           "at acct1234.r2.cloudflarestorage.com key keyid5678 secret secretabcd")
    out = r2.redact(msg, ENV)
    for v in ENV.values():
        assert v not in out
    assert "__unitystorage" not in out
    assert "<R2_BUCKET>" in out


def test_setup_sql_requires_env():
    with pytest.raises(r2.ArchiveError, match="R2_BUCKET"):
        r2.setup_sql({k: v for k, v in ENV.items() if k != "R2_BUCKET"})


def test_setup_sql_builds_secret():
    stmts = r2.setup_sql(ENV)
    assert stmts[:4] == ["INSTALL httpfs", "LOAD httpfs", "INSTALL delta", "LOAD delta"]
    assert "ENDPOINT 'acct1234.r2.cloudflarestorage.com'" in stmts[-1]
    assert "URL_STYLE 'path'" in stmts[-1]


def test_rules_read_sources_map():
    s = {"sources": {"endpoint": "(SELECT 1)"}}
    assert source(s, "endpoint") == "(SELECT 1)"
    with pytest.raises(KeyError):
        source(s, "practitioner")
    assert source({"release_dir": "/a"}, "endpoint") == "read_parquet('/a/endpoint.parquet')"


class _FakeArchive(r2.R2Archive):
    """R2Archive with the network replaced by a dict of counts."""

    def __init__(self, counts):
        self._env = dict(ENV)
        self.tables = {r: f"s3://b/{r}" for r in r2.RESOURCES}
        self._counts = dict(counts)
        self.versions = {r: 3 for r in r2.RESOURCES}


def test_require_raises_on_zero_rows():
    a = _FakeArchive({("endpoint", "2026-12-10"): 5, ("practitioner", "2026-12-10"): 0})
    with pytest.raises(r2.ReleaseMissing, match="practitioner 2026-12-10"):
        a.require(["2026-12-10"], ["endpoint", "practitioner"])


def test_require_returns_counts():
    a = _FakeArchive({("endpoint", "2026-12-10"): 5})
    assert a.require(["2026-12-10"], ["endpoint"]) == {"2026-12-10": {"endpoint": 5}}


def test_network_setup_statements():
    from ndh_quality.r2 import network_setup
    assert network_setup() == ["SET http_timeout = 120", "SET http_retries = 8",
                               "SET http_retry_wait_ms = 2000"]


def test_is_network_error():
    from ndh_quality.r2 import is_network_error
    assert is_network_error("IO Error: Could not resolve hostname error for HTTP GET")
    assert is_network_error("DeltaKernel ObjectStoreError (8): Error performing GET")
    assert not is_network_error("BinderException: column _npi not found")
    assert not is_network_error(None)


def test_error_text_redacted_before_truncation():
    """A secret straddling the 200-character cut must not leave a fragment."""
    from ndh_quality.r2 import redact
    from ndh_quality.registry import MSG_LIMIT, _msg
    acct = "0123456789abcdef0123456789abcdef"
    env = {"R2_ACCOUNT_ID": acct, "R2_BUCKET": "bucket-name",
           "R2_RO_ACCESS_KEY_ID": "AKIDEXAMPLE1", "R2_RO_SECRET_ACCESS_KEY": "s3cr3tvalue"}
    for offset in range(150, 215):
        prefix = "IO Error: DeltaKernel ObjectStoreError (8): " + "x" * offset
        exc = OSError(f"{prefix} https://{acct}.r2.cloudflarestorage.com/bucket-name/t")
        out = _msg(exc, lambda t: redact(t, env))
        assert len(out) <= MSG_LIMIT
        for i in range(len(acct) - 5):
            assert acct[i:i + 6] not in out, (offset, out[-40:])
        assert "bucket-name" not in out


def test_redact_masks_unknown_r2_host_and_bucket():
    from ndh_quality.r2 import redact
    text = "GET https://deadbeef99.r2.cloudflarestorage.com/other-bucket/x and s3://other-bucket/y"
    out = redact(text, {})
    assert "deadbeef99" not in out and "other-bucket" not in out


def test_table_versions_newest_commit_and_no_version_zero():
    logs = [
        "s3://b/t/a/_delta_log/00000000000000000000.json",
        "s3://b/t/a/_delta_log/00000000000000000007.json",
        "s3://b/t/a/_delta_log/00000000000000000005.checkpoint.parquet",
        "s3://b/t/b/_delta_log/00000000000000000012.json",   # version 0 cleaned up
        "s3://b/t/b/_delta_log/_last_checkpoint",
        "s3://b/t/c/_delta_log/00000000000000000003.checkpoint.parquet",
    ]
    assert r2.table_versions(logs) == {"s3://b/t/a": 7, "s3://b/t/b": 12, "s3://b/t/c": -1}
