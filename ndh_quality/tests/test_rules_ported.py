"""Fixture tests for the rules ported from AINPI's H27, H43, H13, H49 and snapshot code, and H59."""
import json

import pytest

from ndh_quality.base import open_engine
from ndh_quality.rules.rule_organization_coded_type import OrganizationCodedType
from ndh_quality.rules.rule_payer_directory_endpoints import (PayerDirectoryEndpoints,
                                                             PayerDirectoryPathSignal)
from ndh_quality.rules.rule_practitioner_phone_reachability import PractitionerPhoneReachability
from ndh_quality.rules.rule_role_specialty_agreement import RoleSpecialtyAgreement
from ndh_quality.rules.rule_ssn_exposures import SsnExposures
from ndh_quality.rules.rule_unresolved_references import UnresolvedReferences

J = json.dumps  # spaced separators, as the archive stores resources
NUCC = "http://nucc.org/provider-taxonomy"
NDH_VS = "http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS"


def measure(rule, release_dir, tables, extra=None):
    d = release_dir(tables)
    return rule.measure(open_engine(), {"release_dir": str(d), **(extra or {})})


def counts(detail):
    return dict(kv.split("=", 1) for kv in detail.split() if "=" in kv)


# ---- ssn-exposures (H27) -------------------------------------------------------

def pract(**kw):
    r = {"resourceType": "Practitioner", "qualification": [{"code": {"text": "x"}}]}
    r.update(kw)
    return {"resource": J(r)}


def test_ssn_locations_and_phone_false_positive(release_dir):
    rows = [
        pract(identifier=[{"value": "123-45-6789"}]),                       # identifier
        pract(qualification=[{"identifier": [{"value": "000-12-3456"}]}]),  # qualification slot
        pract(name=[{"given": ["JO", "123-45-6789"], "family": "X"}]),      # given name
        pract(name=[{"family": "123-45-6789"}]),                            # family name
        pract(telecom=[{"value": "+39-123-45-6789"}], identifier=[{"value": "39-123-45-6789"}]),  # phone
        pract(),
    ]
    m = measure(SsnExposures, release_dir, {"practitioner": rows})
    c = counts(m["detail"])
    assert (m["numerator"], m["denominator"]) == (4, 6)
    assert c["in_identifier"] == "2" and c["in_given_name"] == "1" and c["in_family_name"] == "1"
    assert c["not_counted"] == "1" and c["flagged"] == "5"
    assert m["status"] == "recorded"


def test_ssn_international_fax_in_telecom_is_not_counted(release_dir):
    # The five 2026-05-08 resources version 1 counted: a fax number ending in
    # the shape, in telecom, with no dd-ddd-dd-dddd shape anywhere.
    rows = [
        pract(telecom=[{"system": "fax", "value": "011-12-3456-78-9012"}]),
        pract(telecom=[{"system": "phone", "value": "123-45-6789"}]),       # telecom is never read
        pract(identifier=[{"value": "000-12-3456-01"}]),                    # longer run
        pract(identifier=[{"value": "MD000-12-3456"}]),                     # license code
        pract(identifier=[{"value": "2012-01-1234"}]),                      # date-like
        pract(identifier=[{"value": "SSN 000-12-3456"}]),                   # stands alone inside text
    ]
    m = measure(SsnExposures, release_dir, {"practitioner": rows})
    c = counts(m["detail"])
    assert m["numerator"] == 1 and c["in_identifier"] == "1"
    assert m["rule_version"] == 2


def test_ssn_archive_marker_counts_as_removed_exposure(release_dir):
    # The release archive replaced each exposure with this marker; the count
    # must read the same on the archive as on CMS's original.
    rows = [
        pract(qualification=[{"identifier": [{"value": "[removed by AINPI]"}]}]),
        pract(qualification=[{"identifier": [{"value": "[removed by AINPI]"}]}],
              telecom=[{"system": "fax", "value": "011-12-3456-78-9012"}]),
        pract(),
    ]
    m = measure(SsnExposures, release_dir, {"practitioner": rows})
    c = counts(m["detail"])
    assert m["numerator"] == 2
    assert c["in_identifier"] == "2" and c["removed_by_ainpi"] == "2"
    assert c["flagged"] == "1" and c["not_counted"] == "0"


def test_ssn_zero_is_reported_only_with_control(release_dir):
    m = measure(SsnExposures, release_dir, {"practitioner": [pract(), pract()]})
    assert m["numerator"] == 0 and m["control_passed"] and m["control_count"] == 2
    no_qual = [{"resource": J({"resourceType": "Practitioner"})}]
    m = measure(SsnExposures, release_dir, {"practitioner": no_qual})
    assert m["status"] == "control_failed"


# ---- organization-coded-type ---------------------------------------------------

def org(t):
    return {"resource": J({"resourceType": "Organization", **({"type": t} if t is not None else {})})}


def test_coded_type(release_dir):
    rows = [org([{"coding": [{"code": "prov"}]}]), org([{"coding": [{"code": "pay"}]}]),
            org([{"text": "ein"}]), org(None)]
    m = measure(OrganizationCodedType, release_dir, {"organization": rows})
    assert (m["numerator"], m["denominator"]) == (2, 4)
    c = counts(m["detail"])
    assert c["text_only"] == "1" and c["no_type"] == "1" and c["pay"] == "1"


def test_coded_type_control_fails_when_path_reads_nothing(release_dir):
    m = measure(OrganizationCodedType, release_dir, {"organization": [org([{"text": "ein"}])]})
    assert m["status"] == "control_failed"


# ---- practitioner-phone-reachability (H43) ---------------------------------------

def tel(*systems):
    return [{"system": s, "value": "5555550100"} for s in systems]


def test_phone_three_paths(release_dir):
    prs = [
        {"_id": "p1", "_active": True, "resource": J({"telecom": tel("phone")})},   # direct
        {"_id": "p2", "_active": True, "resource": J({"telecom": tel("fax")})},     # via role
        {"_id": "p3", "_active": True, "resource": J({})},                          # via location
        {"_id": "p4", "_active": True, "resource": J({"telecom": tel("fax")})},     # none
        {"_id": "p5", "_active": False, "resource": J({"telecom": tel("phone")})},  # inactive
    ]
    roles = [
        {"_practitioner_id": "Practitioner/p2", "_active": True, "_location_ids": None,
         "resource": J({"telecom": tel("phone")})},
        {"_practitioner_id": "Practitioner/p3", "_active": True, "_location_ids": "Location/l1|",
         "resource": J({})},
        {"_practitioner_id": "Practitioner/p4", "_active": False, "_location_ids": "Location/l1",
         "resource": J({"telecom": tel("phone")})},  # inactive role does not count
    ]
    locs = [{"_id": "l1", "resource": J({"telecom": tel("phone")})}]
    m = measure(PractitionerPhoneReachability, release_dir,
                {"practitioner": prs, "practitioner_role": roles, "location": locs})
    assert (m["numerator"], m["denominator"]) == (3, 4)
    c = counts(m["detail"])
    assert c["direct_phone"] == "1" and c["via_role"] == "1" and c["via_location"] == "1"
    assert c["no_phone"] == "1" and m["control_count"] == 3


# ---- role-specialty-agreement (H13 definition 2) ---------------------------------

def qual(code, system=NUCC):
    return {"code": {"coding": [{"system": system, "code": code}]}}


def test_specialty_agreement_every_entry(release_dir):
    prs = [
        {"_id": "p1", "_npi": "1", "resource": J({"qualification": [qual("207R00000X"), qual("MD", "other")]})},
        {"_id": "p2", "_npi": "2", "resource": J({"qualification": [qual("208D00000X", NDH_VS)]})},
        {"_id": "p3", "_npi": None, "resource": J({"qualification": [qual("207R00000X")]})},  # no NPI
    ]
    roles = [
        {"_practitioner_id": "Practitioner/p1", "_specialty_codes": "207R00000X|208D00000X"},
        {"_practitioner_id": "Practitioner/p2", "_specialty_codes": "208D00000X"},
        {"_practitioner_id": "Practitioner/p3", "_specialty_codes": "207R00000X"},
        {"_practitioner_id": "Practitioner/p1", "_specialty_codes": None},
    ]
    m = measure(RoleSpecialtyAgreement, release_dir, {"practitioner": prs, "practitioner_role": roles})
    assert (m["numerator"], m["denominator"]) == (2, 3)
    assert m["control_count"] == 3 and m["status"] == "recorded"


def test_specialty_medicare_coded_release_fails_control(release_dir):
    prs = [{"_id": "p1", "_npi": "1", "resource": J({"qualification": [qual("207R00000X")]})}]
    roles = [{"_practitioner_id": "Practitioner/p1", "_specialty_codes": "14-50"}]
    m = measure(RoleSpecialtyAgreement, release_dir, {"practitioner": prs, "practitioner_role": roles})
    assert m["status"] == "control_failed" and m["numerator"] == 0 and m["denominator"] == 0
    assert counts(m["detail"])["excluded_non_nucc"] == "1"


def test_specialty_mixed_codes_divide_by_nucc_shaped_only(release_dir):
    prs = [{"_id": "p1", "_npi": "1", "resource": J({"qualification": [qual("207R00000X")]})},
           {"_id": "p2", "_npi": "2", "resource": J({"qualification": [qual("208D00000X")]})}]
    roles = [{"_practitioner_id": "Practitioner/p1", "_specialty_codes": "207R00000X|14-50"},
             {"_practitioner_id": "Practitioner/p2", "_specialty_codes": "14-08|11"},
             {"_practitioner_id": "Practitioner/p2", "_specialty_codes": "207Q00000X"}]
    m = measure(RoleSpecialtyAgreement, release_dir, {"practitioner": prs, "practitioner_role": roles})
    # NUCC-shaped pairs: p1 207R (agrees), p2 207Q (does not). Three Medicare codes excluded.
    assert (m["numerator"], m["denominator"]) == (1, 2)
    c = counts(m["detail"])
    assert c["excluded_non_nucc"] == "3" and c["nucc_shaped_role_codes"] == "2"
    assert c["distinct_practitioners"] == "2"
    assert m["control_count"] == 2 and m["status"] == "recorded" and m["rule_version"] == 2


# ---- payer-directory-endpoints (H49) ---------------------------------------------

EPS = [
    {"_connection_type": "hl7-fhir-rest", "_address": "https://x.example/providerdirectory/r4"},  # path
    {"_connection_type": "hl7-fhir-rest", "_address": "https://eapics.ibx.com/provider/v1/fhir"},  # curated
    {"_connection_type": "hl7-fhir-rest", "_address": "https://mpf.example.org/H1234/index.json"},  # contract
    {"_connection_type": "hl7-fhir-rest", "_address": "https://ehr.example.org/fhir/r4"},
    {"_connection_type": "direct-project", "_address": "a@direct.example.org"},
]


def test_payer_directory_requires_plans_when_addresses_carry_contract_ids(release_dir):
    with pytest.raises(LookupError):
        measure(PayerDirectoryEndpoints, release_dir, {"endpoint": EPS})


def test_payer_directory_measures_without_plans_when_no_contract_ids(release_dir):
    eps = [e for e in EPS if "H1234" not in e["_address"]]
    m = measure(PayerDirectoryEndpoints, release_dir, {"endpoint": eps})
    assert m["numerator"] == 2
    assert counts(m["detail"])["contract_basis"] == "no_contract_ids_in_addresses"


def test_payer_directory_with_contracts(release_dir):
    m = measure(PayerDirectoryEndpoints, release_dir, {"endpoint": EPS},
                {"payer_contracts": {"H1234": "o1"}, "payer_plans_present": True})
    assert (m["numerator"], m["denominator"]) == (3, 4)
    c = counts(m["detail"])
    assert c["path_only"] == "1" and c["host_only"] == "2" and c["contract"] == "1"


def test_payer_directory_without_plans_in_release(release_dir):
    m = measure(PayerDirectoryEndpoints, release_dir, {"endpoint": EPS},
                {"payer_contracts": {}, "payer_plans_present": False})
    assert m["numerator"] == 2


def test_payer_path_signal(release_dir):
    m = measure(PayerDirectoryPathSignal, release_dir, {"endpoint": EPS})
    assert (m["numerator"], m["denominator"]) == (1, 4)


# ---- unresolved-references (H59) -------------------------------------------------

NET = "http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-network-reference"


def org_json(ref, **kw):
    """Stored JSON whose organization.reference matches the flattened _org_id."""
    r = {"organization": {"reference": ref}} if ref else {}
    r.update(kw)
    return J(r)


def h59_tables(roles=None, affs=None, eps=None, orgs=None, locs=None):
    return {
        "organization": orgs or [{"_id": "o1"}, {"_id": "o2"}],
        "location": locs or [{"_id": "l1"}],
        "endpoint": eps or [{"_id": "e1", "_managing_org_id": "Organization/o1"}],
        "practitioner_role": roles or [
            {"_org_id": "Organization/o1", "_location_ids": "Location/l1",
             "resource": org_json("Organization/o1")}],
        "organization_affiliation": affs or [
            {"_org_id": "Organization/o1", "_participating_org_id": "Organization/o2",
             "resource": org_json("Organization/o1")}],
    }


def test_unresolved_references_presence_and_resolution(release_dir):
    tables = h59_tables(
        eps=[{"_id": "e1", "_managing_org_id": "Organization/o1"},
             {"_id": "e2", "_managing_org_id": "Organization/gone"},
             {"_id": "e3", "_managing_org_id": None}],
        roles=[
            {"_org_id": "Organization/o1", "_location_ids": "Location/l1|Location/l9",
             "resource": org_json("Organization/o1", endpoint=[{"reference": "Endpoint/e1"}])},
            {"_org_id": None, "_location_ids": None, "resource": J({})},
        ],
        affs=[
            {"_org_id": "Organization/o1", "_participating_org_id": "Organization/o2",
             "resource": org_json("Organization/o1", location=[{"reference": "Location/l1"}],
                                  endpoint=[{"reference": "Endpoint/e9"}])},
        ])
    m = measure(UnresolvedReferences, release_dir, tables)
    # role: org 1, loc 2 (l9 unresolved), ep 1 -> 3/4. affiliation: org, part, loc, ep (e9) -> 3/4.
    # endpoint: 2 present, 1 unresolved -> 1/2, the worst type.
    assert (m["numerator"], m["denominator"]) == (1, 2)
    assert "worst=endpoint" in m["detail"]
    assert "role=3/4 affiliation=3/4 endpoint=1/2" in m["detail"]
    assert "role.location=2/1/1" in m["detail"]
    assert "endpoint.managingOrganization=2/1/2" in m["detail"]
    assert "affiliation.endpoint=1/1/1" in m["detail"]
    c = counts(m["detail"])
    assert c["role.no_organization"] == "1" and c["role.no_organization_with_endpoint"] == "0"
    assert c["role_json_organization"] == "1" and c["affiliation_json_organization"] == "1"
    assert m["status"] == "fail" and m["control_count"] == 1 and m["rule_version"] == 2


def test_unresolved_references_one_type_fails_while_pooled_passes(release_dir):
    # 200 role references all resolve; the one affiliation has 1 of 2 unresolved.
    roles = [{"_org_id": "Organization/o1", "_location_ids": None, "resource": org_json("Organization/o1")}
             for _ in range(200)]
    affs = [{"_org_id": "Organization/o1", "_participating_org_id": "Organization/gone",
             "resource": org_json("Organization/o1")}]
    m = measure(UnresolvedReferences, release_dir, h59_tables(roles=roles, affs=affs))
    # Pooled would be 202/203 = 0.995, a pass. Per type, affiliation is 1/2.
    assert "worst=affiliation" in m["detail"]
    assert (m["numerator"], m["denominator"]) == (1, 2) and m["status"] == "fail"


def test_unresolved_references_all_types_pass(release_dir):
    m = measure(UnresolvedReferences, release_dir, h59_tables())
    assert m["status"] == "pass" and m["value"] == 1.0


def test_unresolved_references_wrong_type_does_not_resolve(release_dir):
    tables = h59_tables(
        orgs=[{"_id": "x1"}],
        eps=[{"_id": "e1", "_managing_org_id": "Location/l1"}],
        roles=[{"_org_id": "Organization/x1", "_location_ids": None, "resource": org_json("Organization/x1")}],
        affs=[{"_org_id": "Organization/x1", "_participating_org_id": None,
               "resource": org_json("Organization/x1")}])
    m = measure(UnresolvedReferences, release_dir, tables)
    # Location/l1 exists, but a managing organization must be an Organization.
    assert "endpoint.managingOrganization=1/1/1" in m["detail"]


def test_unresolved_references_affiliation_json_unread_fails_control(release_dir):
    # The affiliation JSON carries no organization.reference: the JSON fields
    # would read zero, so the row must not pass.
    affs = [{"_org_id": "Organization/o1", "_participating_org_id": "Organization/o2", "resource": J({})}]
    m = measure(UnresolvedReferences, release_dir, h59_tables(affs=affs))
    assert m["control_count"] == 0 and m["status"] == "control_failed"
    assert "affiliation_json_organization=0" in m["detail"]


def test_unresolved_references_role_json_unread_fails_control(release_dir):
    roles = [{"_org_id": "Organization/o1", "_location_ids": None, "resource": J({"x": 1})}]
    m = measure(UnresolvedReferences, release_dir, h59_tables(roles=roles))
    assert m["status"] == "control_failed"
    assert "role_json_organization=0" in m["detail"]


def test_unresolved_references_empty_string_is_absent(release_dir):
    roles = [{"_org_id": "Organization/o1", "_location_ids": None, "resource": org_json("Organization/o1")},
             {"_org_id": "", "_location_ids": None, "resource": J({})}]
    eps = [{"_id": "e1", "_managing_org_id": "Organization/o1"}, {"_id": "e2", "_managing_org_id": " "}]
    m = measure(UnresolvedReferences, release_dir, h59_tables(roles=roles, eps=eps))
    assert "role.organization=1/0/1" in m["detail"]
    assert "endpoint.managingOrganization=1/0/1" in m["detail"]
    assert counts(m["detail"])["role.no_organization"] == "1"
    assert m["status"] == "pass"


def test_unresolved_references_bare_ids_and_network(release_dir):
    # 2026-12-10 shape: bare `_id`s, references keep the type prefix; roles with
    # no organization carry a network extension, some list an endpoint.
    orgs = [{"_id": "1234567893"}, {"_id": "b3773b6d"}, {"_id": "net1"}]
    roles = [
        {"_org_id": "Organization/1234567893", "_location_ids": "Location/9f1c",
         "resource": org_json("Organization/1234567893")},
        {"_org_id": None, "_location_ids": None,
         "resource": J({"extension": [{"url": NET, "valueReference": {"reference": "Organization/net1"}}],
                        "endpoint": [{"reference": "Endpoint/ab12"}]})},
        {"_org_id": None, "_location_ids": None,
         "resource": J({"extension": [{"url": NET, "valueReference": {"reference": "Organization/gone"}},
                                      {"url": "http://x/other", "valueBoolean": True}]})},
    ]
    affs = [{"_org_id": "Organization/b3773b6d", "_participating_org_id": "Organization/1234567893",
             "resource": org_json("Organization/b3773b6d", network=[{"reference": "Organization/net1"}])}]
    m = measure(UnresolvedReferences, release_dir, h59_tables(
        orgs=orgs, locs=[{"_id": "9f1c"}], roles=roles, affs=affs,
        eps=[{"_id": "ab12", "_managing_org_id": "Organization/b3773b6d"}]))
    c = counts(m["detail"])
    assert c["role.network"] == "2/1/2" and c["role.network.targets"] == "2"
    assert c["affiliation.network"] == "1/0/1" and c["affiliation.network.targets"] == "1"
    assert c["role.no_organization"] == "2" and c["role.no_organization_with_endpoint"] == "1"
    # Network references are not scored: the unresolved one does not fail the row.
    assert m["status"] == "pass" and "role=3/3" in m["detail"]


def test_unresolved_references_endpoint_without_reference_is_not_an_endpoint(release_dir):
    # A role with no organization whose endpoint entries carry no reference
    # (or an empty one) does not list an endpoint.
    roles = [
        {"_org_id": "Organization/o1", "_location_ids": None, "resource": org_json("Organization/o1")},
        {"_org_id": None, "_location_ids": None, "resource": J({"endpoint": [{"display": "x"}]})},
        {"_org_id": None, "_location_ids": None, "resource": J({"endpoint": [{"reference": " "}]})},
        {"_org_id": None, "_location_ids": None,
         "resource": J({"endpoint": [{"display": "x"}, {"reference": "Endpoint/e1"}]})},
    ]
    m = measure(UnresolvedReferences, release_dir, h59_tables(roles=roles))
    c = counts(m["detail"])
    assert c["role.no_organization"] == "3" and c["role.no_organization_with_endpoint"] == "1"


def test_unresolved_references_affiliation_file_halving_keeps_control(tmp_path_factory, release_dir):
    # 2026-05-08 to 2026-08-20: affiliations fell by more than half. That is
    # data, not an unread field, so the control must still pass.
    from ndh_quality.registry import run_rules

    def affs(n):
        return [{"_org_id": "Organization/o1", "_participating_org_id": "Organization/o2",
                 "resource": org_json("Organization/o1")} for _ in range(n)]
    roles = [{"_org_id": "Organization/o1", "_location_ids": None, "resource": org_json("Organization/o1")}
             for _ in range(10)]
    prev = release_dir(h59_tables(roles=roles, affs=affs(10)))
    import shutil
    prev_copy = tmp_path_factory.mktemp("prev")
    for f in prev.glob("*.parquet"):
        shutil.copy(f, prev_copy / f.name)
    cur = release_dir(h59_tables(roles=roles, affs=affs(3)))
    rows = run_rules(open_engine(), {"release_dir": str(cur)}, {"release_dir": str(prev_copy)},
                     rules=[UnresolvedReferences])
    assert rows[0]["control_previous"] == 10 and rows[0]["control_count"] == 10
    assert rows[0]["status"] == "pass"
