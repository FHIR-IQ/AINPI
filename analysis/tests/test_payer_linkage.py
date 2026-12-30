"""Tests for the H49 payer-to-endpoint linkage counts and address redaction."""
import pytest

from analysis.payer_linkage import (
    is_website_home,
    link_sentences,
    linkage_counts,
    local_detail,
    redact_address,
)

ORGS = [
    {"id": "A", "endpoint": [{"reference": "Endpoint/e1"}, {"reference": "Endpoint/e3"}]},
    {"id": "B", "endpoint": [{"reference": "Endpoint/e3"}]},
    {"id": "C", "endpoint": []},
    {"id": "D"},
]
PLANS = [
    {"id": "p1", "endpoint": [{"reference": "Endpoint/e1"}]},
    {"id": "p2", "endpoint": [{"reference": "Endpoint/e3"}]},
    {"id": "p3"},
]
REST = {"e1", "e2", "e3"}


def row(eid, contracts=(), managing=""):
    return {"id": eid, "contracts": list(contracts), "managing_org": managing}


def test_linkage_counts_separate_any_endpoint_from_a_directory():
    out = linkage_counts(ORGS, PLANS, [row("e1", ["H1"]), row("e2")], REST, {"H1": "A"})
    assert out["payer_orgs_with_endpoint"] == 2
    assert out["payer_orgs_with_directory"] == 1
    assert out["plans_with_endpoint"] == 2
    assert out["plans_with_directory"] == 1
    assert out["endpoints_listed_by_payer_orgs"] == 2
    assert out["endpoints_listed_by_payer_orgs_resolved"] == 2
    assert out["listed_endpoints_not_classified_as_directory"] == 1


def test_unresolved_reference_is_counted_as_listed_but_not_resolved():
    out = linkage_counts([{"id": "A", "endpoint": [{"reference": "Endpoint/gone"}]}],
                         [], [], REST, {})
    assert out["endpoints_listed_by_payer_orgs"] == 1
    assert out["endpoints_listed_by_payer_orgs_resolved"] == 0


def test_contract_owner_check_catches_a_link_to_the_wrong_payer():
    rows = [row("e1", ["H1"]), row("e3", ["H9"])]
    out = linkage_counts(ORGS, PLANS, rows, REST, {"H1": "A", "H9": "C"})
    assert out["contract_addresses_listed"] == 2
    assert out["contract_addresses_listed_by_contract_owner"] == 1


def test_sentences_with_no_links_say_so():
    out = linkage_counts([{"id": "A"}], [{"id": "p"}], [row("e1")], REST, {})
    text = link_sentences(out, payer_orgs=1, plans=1, directories=1, managed=0)
    assert "no payer directory can be found from the payer organization record" in text


def test_sentences_with_links_do_not_claim_they_are_missing():
    out = linkage_counts(ORGS, PLANS, [row("e1")], REST, {})
    text = link_sentences(out, payer_orgs=4, plans=3, directories=1, managed=0)
    assert "no payer directory can be found" not in text
    assert "2 of the 4 payer organizations list an endpoint" in text
    assert "2 of the 3 health plans list an endpoint, and 1 list a provider directory" in text
    assert "None of the directory endpoints names a managing organization" in text


@pytest.mark.parametrize("address,expected", [
    ("https://x.test/docs?apikey=AB-12&v=1", "https://x.test/docs?apikey=REDACTED&v=1"),
    ("https://x.test/f.json?sv=1&sig=a%2Fb", "https://x.test/f.json?sv=1&sig=REDACTED"),
    ("https://x.test/a?api_key=1", "https://x.test/a?api_key=REDACTED"),
    ("https://x.test/a?subscription-key=1#frag", "https://x.test/a?subscription-key=REDACTED#frag"),
    ("https://user:pw@x.test/a", "https://REDACTED@x.test/a"),
    ("https://x.test/a?ContractID=H1&ContractYear=2027", "https://x.test/a?ContractID=H1&ContractYear=2027"),
    ("", ""),
])
def test_redact_address(address, expected):
    assert redact_address(address) == expected


@pytest.mark.parametrize("address,expected", [
    ("https://www.payer.test/", True),
    ("https://www.payer.test", True),
    ("https://www.payer.test/mpf/index.json", False),
    ("https://fhir.payer.test/", False),
])
def test_is_website_home(address, expected):
    assert is_website_home(address) is expected


def test_local_detail_matches_the_published_shape():
    rest = [
        {"address": "https://A.payer.test/r4", "status": "active", "managing_ref": None},
        {"address": "https://a.payer.test/x?apikey=1", "status": "active", "managing_ref": "Organization/1"},
        {"address": "https://ehr.test/r4", "status": "active", "managing_ref": "Organization/2"},
    ]
    detail, rows = local_detail(rest, {("prov", "P"): 2, ("pay", "Payer"): 1}, payer_orgs=1,
                                payer_host_re="payer", kinds={"unlabelled": 3},
                                breakdown={"total": 0}, controls=[], release="2026-12-10")
    assert detail["distinct_endpoint_hosts"] == 2
    assert detail["payer_operated_hosts"] == 1
    assert detail["payer_endpoint_rows"] == 2
    assert detail["payer_endpoints_with_managing_org"] == 1
    assert detail["payer_endpoint_status"] == {"active": 2}
    assert detail["organization_type_codings"][0] == {"code": "prov", "display": "P", "count": 2}
    assert detail["detail_release_date"] == "2026-12-10"
    assert rows[1]["address"].endswith("apikey=REDACTED")
    # No control probe answered: publish no control fields rather than a zero.
    assert "live_but_absent_from_ndh" not in detail


def test_local_detail_refuses_when_no_host_was_read():
    from analysis.finding_detail import RefreshRefused
    with pytest.raises(RefreshRefused):
        local_detail([], {("prov", "P"): 1}, payer_orgs=0, payer_host_re="payer",
                     kinds={}, breakdown={}, controls=[], release="r")
