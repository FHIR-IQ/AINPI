import json

from ndh_quality import cli
from ndh_quality.registry import all_rules, run_release


def _tables(direct=True):
    eps = [{"_connection_type": "hl7-fhir-rest", "_managing_org_id": "Organization/o1"}]
    if direct:
        eps.append({"_connection_type": "direct-project", "_managing_org_id": None})
    return {
        "practitioner": [{"_id": "p1", "_npi": "1234567893"}],
        "organization": [{"_id": "o1", "_npi": "1234567893"}],
        "practitioner_role": [{"_practitioner_id": "Practitioner/p1", "_org_id": "Organization/o1"}],
        "endpoint": eps,
    }


def test_all_rules_sorted():
    ids = [r.rule_id for r in all_rules()]
    assert len(ids) == 12 and ids == sorted(ids)


def test_cli_exit_codes(release_dir, capsys):
    d = release_dir(_tables())
    assert cli.main(["run", "--release-dir", str(d)]) == 0
    assert "endpoint-types-present" in capsys.readouterr().out


def test_cli_fails_without_direct_rows(release_dir):
    d = release_dir(_tables(direct=False))
    assert cli.main(["run", "--release-dir", str(d)]) == 1


def test_cli_json(release_dir, capsys):
    d = release_dir(_tables())
    cli.main(["run", "--release-dir", str(d), "--json"])
    rows = json.loads(capsys.readouterr().out)
    assert len(rows) == 12


def test_rule_error_is_reported(release_dir):
    t = _tables()
    del t["organization"]
    d = release_dir(t)
    rows = {r["rule_id"]: r for r in run_release(d)}
    assert rows["npi-check-digit"]["status"] == "error"
    assert rows["endpoint-types-present"]["status"] == "pass"


def test_previous_dir_feeds_control(release_dir, tmp_path_factory):
    d = release_dir(_tables())
    rows = [r for r in run_release(d, previous_dir=d) if r["status"] != "error"]
    assert len(rows) >= 5
    assert all(r["control_previous"] is not None for r in rows)
    assert run_release(d)[0]["control_previous"] is None


def test_reset_runs_after_each_failing_rule():
    from ndh_quality.registry import run_rules

    class Boom:
        rule_id, rule_version, severity, measure_name = "boom", 1, "monitor", None
        hypotheses, threshold, relation = [], None, "implements"

        @classmethod
        def measure(cls, engine, settings, previous):
            raise RuntimeError("connection lost")

    class Fine(Boom):
        rule_id = "fine"
        calls = []

        @classmethod
        def measure(cls, engine, settings, previous):
            cls.calls.append(len(resets))
            return {"rule_id": "fine", "status": "recorded"}

    resets = []
    rows = run_rules(None, {}, rules=[Boom, Fine], reset=lambda: resets.append(1))
    assert [r["status"] for r in rows] == ["error", "recorded"]
    assert resets == [1]
    assert Fine.calls == [1]  # the reset happened before the next rule ran
