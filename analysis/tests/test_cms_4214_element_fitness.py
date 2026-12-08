"""Pure-function tests for analysis/cms_4214_element_fitness.py."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import pytest  # noqa: E402

pytest.importorskip("payer_directory")

from cms_4214_element_fitness import (  # noqa: E402
    NUCC_FORMAT,
    codes_within,
    extensions,
    has_phone,
    pct,
    ref_id,
    references_within,
    taxonomy_codes,
)

NET = "http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-network-reference"
NEWPT = "http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-newpatients"


def test_ref_id_strips_type_prefix_and_tolerates_missing():
    assert ref_id({"reference": "Organization/Organization-1"}) == "Organization-1"
    assert ref_id({}) == ""
    assert ref_id(None) == ""
    assert ref_id("Organization/x") == ""


def test_has_phone_needs_phone_system_and_value():
    assert has_phone([{"system": "fax", "value": "1"}, {"system": "phone", "value": "2"}])
    assert not has_phone([{"system": "fax", "value": "1"}])
    assert not has_phone([{"system": "phone"}])
    assert not has_phone(None)
    assert not has_phone(["phone"])


def test_extensions_matches_url_fragment_at_top_level_only():
    r = {"extension": [{"url": NET, "valueReference": {"reference": "Organization/N1"}},
                       {"url": "other"}, "junk"],
         "telecom": [{"extension": [{"url": NET}]}]}
    assert len(extensions(r, "base-ext-network-reference")) == 1
    assert extensions({}, "x") == []


def test_codes_and_references_found_at_any_depth():
    ext = [{"url": NEWPT, "extension": [
        {"url": "acceptingPatients",
         "valueCodeableConcept": {"coding": [{"code": "newpt"}]}},
        {"url": "fromNetwork", "valueReference": {"reference": "Organization/N2"}}]}]
    assert codes_within(ext) == ["newpt"]
    assert references_within(ext) == ["N2"]
    assert codes_within([{"coding": [{"system": "s"}]}]) == []


def test_taxonomy_codes_accepts_both_system_urls_and_ignores_others():
    concepts = [
        {"coding": [{"system": "http://nucc.org/provider-taxonomy", "code": "207R00000X"}]},
        {"coding": [{"system": "http://hl7.org/fhir/us/ndh/ValueSet/HealthcareIndividualTaxonomyVS",
                     "code": "363LF0000X"}]},
        {"coding": [{"system": "urn:cms:specialty", "code": "14-50"}]},
        None,
    ]
    assert taxonomy_codes(concepts) == ["207R00000X", "363LF0000X"]


def test_nucc_format_pattern_matches_whole_codes_only():
    assert NUCC_FORMAT.search('{"code": "207R00000X"}')
    assert NUCC_FORMAT.search('"3336C0003X"')
    assert not NUCC_FORMAT.search('"207R00000"')
    assert not NUCC_FORMAT.search('"1207R00000X"')
    assert not NUCC_FORMAT.search('"207r00000x"')


def test_pct_handles_zero_denominator():
    assert pct(1, 4) == 25.0
    assert pct(1, 0) is None


def test_strip_type_prefix_and_carry():
    from cms_4214_element_fitness import carry, strip_type_prefix
    assert strip_type_prefix("Endpoint-abc", "Endpoint") == "abc"
    assert strip_type_prefix("abc", "Endpoint") == "abc"
    assert strip_type_prefix("Location-abc", "Endpoint") == "Location-abc"
    assert carry({"a", "b"}, {"b"}) == {"previous": 2, "carried_over": 1, "pct": 50.0}
