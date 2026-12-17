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


# Fix round 1

class _Done:
    returncode = 0
    stderr = ""
    stdout = ""


def _mock_share(monkeypatch, shared, sql_state="SUCCEEDED", verify=True):
    payloads = []
    monkeypatch.setattr(d, "shared_object_names", lambda: set(shared))
    monkeypatch.setattr(d, "_set_location_credential", lambda n: None)
    monkeypatch.setattr(d, "_location_credential", lambda: RO)
    monkeypatch.setattr(d, "sql", lambda q, **k: {"status": {"state": sql_state}})
    monkeypatch.setattr(d, "verify_share_comments", lambda t=None: verify)

    def run(argv, **k):
        import json
        payloads.append(json.loads(argv[argv.index("--json") + 1]))
        return _Done()

    monkeypatch.setattr(d.subprocess, "run", run)
    return payloads


def test_share_payload_update_and_add(monkeypatch):
    payloads = _mock_share(monkeypatch, {"ainpi_r2.ainpi.measures"})
    assert d.do_share(["measures", "org_endpoint"]) is True
    upd, add = (p["updates"][0] for p in payloads)
    assert upd["action"] == "UPDATE"
    o = upd["data_object"]
    assert o["name"] == "ainpi_r2.ainpi.measures" and o["shared_as"] == "ainpi.measures"
    assert o["history_data_sharing_status"] == "ENABLED"
    assert add["action"] == "ADD"
    assert add["data_object"]["name"] == "ainpi_r2.ainpi.org_endpoint"
    assert add["data_object"]["shared_as"] == "ainpi.org_endpoint"


def test_share_false_on_failed_write(monkeypatch):
    _mock_share(monkeypatch, set(), sql_state="FAILED")
    assert d.do_share(["measures"]) is False


def test_share_false_when_verify_fails(monkeypatch):
    _mock_share(monkeypatch, set(), verify=False)
    assert d.do_share(["measures"]) is False


def test_main_share_exits_1_on_false(monkeypatch):
    monkeypatch.setattr(d, "do_share", lambda t=None: False)
    monkeypatch.setattr("sys.argv", ["x", "--share"])
    with pytest.raises(SystemExit) as e:
        d.main()
    assert e.value.code == 1


def test_apply_contains_systemexit(monkeypatch):
    def die(q, **k):
        raise SystemExit("cli failed")

    monkeypatch.setattr(d, "sql", die)
    assert d.apply_column_comments("workspace", ["measures"])


def test_apply_zero_statements_is_failure(monkeypatch):
    monkeypatch.setattr(d, "column_comments", lambda: {})
    monkeypatch.setattr(d, "sql", lambda q, **k: {"status": {"state": "SUCCEEDED"}})
    assert d.apply_column_comments("workspace", ["measures"])


def test_verify_recipient_fails_when_nothing_checked(monkeypatch):
    monkeypatch.setenv("AINPI_SHARE_PROFILE", "p")
    monkeypatch.setattr(d, "column_comments", lambda: {})
    assert d.verify_recipient_column_comments(["measures"]) is False


def test_swap_back_failure_names_the_manual_command(monkeypatch):
    attempts = []

    def flaky(name):
        if name == RO:
            attempts.append(name)
            raise SystemExit("databricks external-locations update failed")

    monkeypatch.setattr(d, "_set_location_credential", flaky)
    monkeypatch.setattr(d, "_location_credential", lambda: RW)
    with pytest.raises(SystemExit) as exc:
        with d.with_rw_location():
            pass
    msg = str(exc.value)
    assert len(attempts) == 2
    assert "databricks external-locations update ainpi-r2-location" in msg
    assert "ainpi-r2-ro-credential" in msg and "read-write key may still be" in msg


def test_swap_back_retry_succeeds(monkeypatch):
    seen = []

    def once_flaky(name):
        seen.append(name)
        if name == RO and seen.count(RO) == 1:
            raise OSError("blip")

    monkeypatch.setattr(d, "_set_location_credential", once_flaky)
    monkeypatch.setattr(d, "_location_credential", lambda: RO)
    with d.with_rw_location():
        pass
    assert seen == [RW, RO, RO]


@pytest.mark.parametrize("exc", [ValueError("x"), OSError("x"), KeyError("x")])
def test_verify_recipient_reports_failure_not_traceback(monkeypatch, exc, capsys):
    import share_reader
    monkeypatch.setenv("AINPI_SHARE_PROFILE", "p")
    monkeypatch.setattr(d, "column_comments", lambda: {"measures": {"a": "b"}})

    def boom(*a, **k):
        raise exc

    monkeypatch.setattr(share_reader, "table_field_comments", boom)
    assert d.verify_recipient_column_comments(["measures"]) is False
    assert "could not read as a recipient" in capsys.readouterr().out
