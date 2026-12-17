"""Column comment writes, the key swap and the share targets, with no network."""
import pytest

from analysis import databricks_publish as d

RO = "ainpi-r2-ro-credential"
RW = "ainpi-r2-credential"


def test_apostrophe_is_escaped():
    [s] = d.column_comment_statements("c.s.t", {"a": "it's"})
    assert "it\\'s" in s
    assert "`a` COMMENT" in s


def test_many_columns_one_statement():
    [s] = d.column_comment_statements("c.s.t", {"a": "x", "b": "y"})
    assert s.count("COMMENT") == 2 and s.startswith("ALTER TABLE c.s.t ALTER COLUMN")


def test_failed_statement_is_reported(monkeypatch):
    monkeypatch.setattr(d, "sql", lambda q, **k: {"status": {"state": "FAILED"}})
    assert d.apply_column_comments("workspace", ["measures"])


def test_key_swapped_back_when_write_raises(monkeypatch):
    calls = []
    monkeypatch.setattr(d, "_set_location_credential", lambda name: calls.append(name))
    monkeypatch.setattr(d, "_location_credential", lambda: RO)
    with pytest.raises(RuntimeError):
        with d.with_rw_location():
            raise RuntimeError("boom")
    assert calls == [RW, RO]


def test_swap_back_is_verified(monkeypatch):
    monkeypatch.setattr(d, "_set_location_credential", lambda name: None)
    monkeypatch.setattr(d, "_location_credential", lambda: RW)
    with pytest.raises(SystemExit):
        with d.with_rw_location():
            pass


def test_share_targets_r2_objects():
    assert d.SHARED_CATALOG == "ainpi_r2"


def test_share_never_leaves_rw_key_when_comment_raises(monkeypatch):
    calls = []
    monkeypatch.setattr(d, "shared_object_names", lambda: set())
    monkeypatch.setattr(d, "_set_location_credential", lambda name: calls.append(name))
    monkeypatch.setattr(d, "_location_credential", lambda: RO)

    def boom(q, **k):
        raise RuntimeError("COMMENT blew up")

    monkeypatch.setattr(d, "sql", boom)
    with pytest.raises(RuntimeError):
        d.do_share(["measures"])
    assert calls == [RW, RO]
