from analysis.ontology.fetch_ndh_package import ELEMENTS_PATH, load_elements

EIGHT = {"Practitioner", "PractitionerRole", "Organization", "OrganizationAffiliation",
         "Location", "Endpoint", "HealthcareService", "InsurancePlan"}


def test_extract_is_stu1_and_has_eight_profiles():
    e = load_elements()
    assert e["package"]["id"] == "hl7.fhir.us.ndh" and e["package"]["version"] == "1.0.0"
    assert len(e["package"]["sha256"]) == 64
    assert set(e["profiles"]) == EIGHT
    for p in e["profiles"].values():
        assert p["url"].startswith("http://hl7.org/fhir/us/ndh/StructureDefinition/")


def test_known_cardinalities():
    pr = load_elements()["profiles"]
    assert pr["Practitioner"]["elements"]["Practitioner.name"]["max"] == "*"
    assert pr["Location"]["elements"]["Location.address"]["max"] == "1"
    assert pr["PractitionerRole"]["elements"]["PractitionerRole.specialty"]["max"] == "*"


def test_reference_targets_present():
    el = load_elements()["profiles"]["Endpoint"]["elements"]["Endpoint.managingOrganization"]
    assert any("Organization" in t for t in el["target_profiles"])


def test_no_ci_build_urls():
    assert "build.fhir.org" not in ELEMENTS_PATH.read_text()
