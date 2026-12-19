import json

from ndh_quality import cli
from ndh_quality.registry import all_rules, run_release

J = json.dumps
NUCC = "http://nucc.org/provider-taxonomy"


def _tables(direct=True):
    """One small release with all six resources and every column a rule reads."""
    eps = [{"_id": "e1", "_connection_type": "hl7-fhir-rest", "_managing_org_id": "Organization/o1",
            "_address": "https://ehr.example.org/fhir/r4"}]
    if direct:
        eps.append({"_id": "e2", "_connection_type": "direct-project", "_managing_org_id": None,
                    "_address": "a@direct.example.org"})
    pract = {"resourceType": "Practitioner",
             "qualification": [{"code": {"coding": [{"system": NUCC, "code": "207R00000X"}]}}],
             "telecom": [{"system": "phone", "value": "2155550100"}]}
    org = {"resourceType": "Organization",
           "type": [{"coding": [{"system": "http://hl7.org/fhir/us/ndh/CodeSystem/OrgTypeCS", "code": "prov"}]}]}
    return {
        "practitioner": [{"_id": "p1", "_npi": "1234567893", "_active": True, "_phone": "2155550100",
                          "_telecom": "phone:2155550100", "resource": J(pract)}],
        "organization": [{"_id": "o1", "_npi": "1234567893", "_active": True, "resource": J(org)}],
        "location": [{"_id": "l1", "_phone": "2155550100", "_telecom": "phone:2155550100",
                      "resource": J({"telecom": [{"system": "phone", "value": "2155550100"}]})}],
        "practitioner_role": [{"_practitioner_id": "Practitioner/p1", "_org_id": "Organization/o1",
                               "_location_ids": "Location/l1", "_specialty_codes": "207R00000X",
                               "_phone": "2155550100", "_telecom": "phone:2155550100", "_active": True,
                               "resource": J({"organization": {"reference": "Organization/o1"},
                                              "endpoint": [{"reference": "Endpoint/e1"}]})}],
        "organization_affiliation": [{"_org_id": "Organization/o1", "_participating_org_id": "Organization/o1",
                                      "_active": True,
                                      "resource": J({"organization": {"reference": "Organization/o1"}})}],
        "endpoint": eps,
    }


PLAN_ARGS = ["--no-insurance-plan"]


def test_all_rules_sorted():
    ids = [r.rule_id for r in all_rules()]
    assert len(ids) == 12 and ids == sorted(ids)


def test_cli_exit_codes(release_dir, capsys):
    d = release_dir(_tables())
    assert cli.main(["run", "--release-dir", str(d), *PLAN_ARGS]) == 0
    out = capsys.readouterr().out
    assert "endpoint-types-present" in out
    assert not any(line.startswith("error") for line in out.splitlines()), out


def test_cli_fails_without_direct_rows(release_dir):
    d = release_dir(_tables(direct=False))
    assert cli.main(["run", "--release-dir", str(d), *PLAN_ARGS]) == 1


def test_cli_json(release_dir, capsys):
    d = release_dir(_tables())
    cli.main(["run", "--release-dir", str(d), "--json", *PLAN_ARGS])
    rows = json.loads(capsys.readouterr().out)
    assert len(rows) == 12
    assert [r["rule_id"] for r in rows if r["status"] == "error"] == []


def test_rule_error_is_reported(release_dir):
    t = _tables()
    del t["organization"]
    d = release_dir(t)
    rows = {r["rule_id"]: r for r in run_release(d)}
    assert rows["npi-check-digit"]["status"] == "error"
    assert rows["endpoint-types-present"]["status"] == "pass"


def test_previous_dir_feeds_control(release_dir, tmp_path_factory):
    d = release_dir(_tables())
    plans = {"payer_contracts": {}, "payer_plans_present": False}
    rows = run_release(d, previous_dir=d, extra=plans, previous_extra=plans)
    assert len(rows) == 12
    assert [r["rule_id"] for r in rows if r["status"] == "error"] == []
    assert all(r["control_previous"] is not None for r in rows)
    assert run_release(d, extra=plans)[0]["control_previous"] is None


def test_previous_release_gets_its_own_plan_settings(release_dir, monkeypatch):
    seen = []
    from ndh_quality import registry

    def spy(engine, settings, previous_settings=None, **kw):
        seen.append((settings.get("payer_plans_present"), (previous_settings or {}).get("payer_plans_present")))
        return []
    monkeypatch.setattr(registry, "run_rules", spy)
    d = release_dir(_tables())
    registry.run_release(d, previous_dir=d, extra={"payer_contracts": {"H1": 1}, "payer_plans_present": True})
    assert seen == [(True, None)]  # the current release's plans never reach the previous one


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
