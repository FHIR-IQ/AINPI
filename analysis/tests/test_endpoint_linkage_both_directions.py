"""Tests for analysis/endpoint_linkage_both_directions.py on a tiny release."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import endpoint_linkage_both_directions as eb  # noqa: E402

REST = {"system": "http://terminology.hl7.org/CodeSystem/endpoint-connection-type",
        "code": "hl7-fhir-rest"}
DIRECT = {"code": "direct-project"}


def test_ref_id_and_norm():
    assert eb.ref_id({"reference": "Organization/abc"}, "Organization") == "abc"
    assert eb.ref_id({"reference": "Organization/Organization-abc"}, "Organization") == "abc"
    assert eb.ref_id({"reference": "https://x/fhir/Endpoint/e1"}, "Endpoint") == "e1"
    assert eb.ref_id({"reference": "Location/abc"}, "Organization") is None
    assert eb.ref_id({"display": "no reference"}, "Organization") is None
    assert eb.ref_id(None, "Organization") is None
    assert eb.norm("Endpoint-e1", "Endpoint") == "e1"
    assert eb.norm("e1", "Endpoint") == "e1"


def _write(d: Path, name: str, rows: list[dict]) -> None:
    raw = d / f"{name}.ndjson"
    raw.write_text("".join(json.dumps(r) + "\n" for r in rows))
    subprocess.run(["zstd", "-q", "--rm", str(raw)], check=True)


@pytest.fixture()
def release(tmp_path: Path) -> Path:
    if shutil.which("zstd") is None:
        pytest.skip("zstd not installed")
    d = tmp_path / "cms-npd-2026-12-09"
    d.mkdir()
    (d / "manifest.json").write_text(json.dumps({"generated_at": "2026-12-09T05:00:00Z"}))
    _write(d, "01-Organization", [
        {"resourceType": "Organization", "id": "o1", "endpoint": [{"reference": "Endpoint/e2"}]},
        {"resourceType": "Organization", "id": "o2"},
    ])
    _write(d, "03-Endpoint", [
        # e1: backward link resolves
        {"id": "e1", "connectionType": REST, "managingOrganization": {"reference": "Organization/o2"}},
        # e2: listed by Organization o1
        {"id": "e2", "connectionType": REST},
        # e3: listed by a role whose organization exists
        {"id": "e3", "connectionType": REST},
        # e4: listed by a role whose organization is missing
        {"id": "e4", "connectionType": REST},
        # e5: managingOrganization dangles, nothing lists it
        {"id": "e5", "connectionType": REST, "managingOrganization": {"reference": "Organization/gone"}},
        # e6: nothing at all
        {"id": "e6", "connectionType": REST},
        # d1: Direct address, out of the denominator
        {"id": "d1", "connectionType": DIRECT},
    ])
    for stem in ("02-Location", "04-HealthcareService", "08-OrganizationAffiliation"):
        _write(d, stem, [])
    _write(d, "07-PractitionerRole", [
        {"id": "r1", "organization": {"reference": "Organization/o1"},
         "endpoint": [{"reference": "Endpoint/e3"}, {"reference": "Endpoint/missing"}]},
        {"id": "r2", "organization": {"reference": "Organization/gone"},
         "endpoint": [{"reference": "Endpoint/e4"}, {"reference": "Endpoint/d1"}]},
    ])
    return d


def test_compute(release: Path):
    out = eb.compute(release)
    assert out["release_date"] == "2026-12-09"
    assert out["fhir_rest_endpoints"] == 6
    assert out["managing_org_present"] == 2
    assert out["managing_org_resolves"] == 1
    assert out["referenced_by"]["Organization"] == 1
    assert out["referenced_by"]["PractitionerRole"] == 2
    assert out["referenced_by_resource_leading_to_existing_org"]["PractitionerRole"] == 1
    assert out["linked_to_existing_org_either_direction"] == 3  # e1, e2, e3
    assert out["linked_any_way"] == 5  # e1..e5
    assert out["practitioner_role_to_org_not_on_an_organization"] == 1  # e3
    assert out["forward_refs_to_missing_endpoints"] == {"PractitionerRole": 1}
    mo = out["managing_org"]
    assert mo["resolves"] == 1 and mo["distinct_targets"] == 1
    # e1's managingOrganization o2 does not list e1
    assert mo["target_is_an_organization_listing_the_endpoint"] == 0


def _exp(release_date: str = "2026-12-09") -> dict:
    r = {"release_date": release_date, "fhir_rest_endpoints": 100, "managing_org_resolves": 10,
         "pct_managing_org_resolves": 10.0, "linked_any_way": 30, "pct_linked_any_way": 30.0,
         "linked_to_existing_org_either_direction": 12,
         "pct_linked_to_existing_org_either_direction": 12.0,
         "referenced_by": {"Organization": 12, "Location": 0, "PractitionerRole": 25},
         "referenced_by_resource_leading_to_existing_org": {"Organization": 12, "PractitionerRole": 8},
         "practitioner_role_to_org_not_on_an_organization": 0,
         "referenced_by_any": 30, "pct_referenced_by_any": 30.0,
         "managing_org": {"resolves": 10, "distinct_targets": 10, "max_endpoints_per_target": 1,
                          "targets_with_more_than_10_endpoints": 0,
                          "target_is_an_organization_listing_the_endpoint": 10}}
    return eb.build_payload([r], "abc1234", "2026-12-10T00:00:00+00:00")


def test_payload_shape():
    p = _exp()
    assert p["status"] == "exploratory" and p["not_preregistered"]
    assert (p["numerator"], p["denominator"], p["release_date"]) == (30, 100, "2026-12-09")
    assert "names the practice, not a hosting vendor" in p["headline"]


def test_apply_h50_update_is_idempotent_and_keeps_counts():
    doc = {"release_date": "2026-10-07", "headline": "Base headline.", "notes": "Base notes.",
           "numerator": 1, "denominator": 2, "detail": {"x": 1}}
    once = eb.apply_h50_update(json.loads(json.dumps(doc)), _exp())
    twice = eb.apply_h50_update(json.loads(json.dumps(once)), _exp())
    assert once == twice
    assert once["headline"].startswith("Base headline. On the 2026-12-09 release, counting the records")
    assert once["notes"].startswith("Base notes.\n\nBoth directions (")
    assert (once["numerator"], once["denominator"], once["release_date"]) == (1, 2, "2026-10-07")
    assert once["detail"]["x"] == 1 and once["detail"]["both_directions"]["release_date"] == "2026-12-09"
    assert "stay on 2026-10-07" in once["notes"]
    assert "every one of them is also listed by an Organization" in once["notes"]
    assert "Location list none" in once["notes"]


def test_release_sentence_dropped_when_finding_catches_up():
    doc = {"release_date": "2026-12-09", "headline": "H.", "notes": "N."}
    out = eb.apply_h50_update(doc, _exp())
    assert "stay on" not in out["notes"]


def test_old_headline_sentence_is_replaced():
    doc = {"release_date": "2026-10-07", "notes": "N.",
           "headline": "Base. Counting references in both directions on the 2026-12-09 release, x."}
    out = eb.apply_h50_update(doc, _exp())
    assert out["headline"].startswith("Base. On the 2026-12-09 release")
    assert "Counting references" not in out["headline"]


def test_mo_sentence_falls_back_when_vendor_like():
    cur = {"managing_org": {"resolves": 100, "distinct_targets": 2, "max_endpoints_per_target": 90,
                            "targets_with_more_than_10_endpoints": 1,
                            "target_is_an_organization_listing_the_endpoint": 5}}
    assert "hosting vendor" not in eb.mo_sentence(cur)
