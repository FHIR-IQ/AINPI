from analysis.ontology.shared_schemas import derive_schemas, load_schemas
from analysis.databricks_publish import ALL_TABLES


def test_snapshot_is_current():
    assert load_schemas() == derive_schemas()


def test_snapshot_covers_every_shared_table():
    assert set(load_schemas()) == set(ALL_TABLES)


def test_ndh_tables_have_resource_and_release_date():
    s = load_schemas()
    for t in ["practitioner", "practitioner_role", "organization",
              "organization_affiliation", "location", "endpoint"]:
        names = [c["name"] for c in s[t]]
        assert names[0] == "resource" and names[-1] == "release_date"


def test_active_is_boolean():
    assert {"name": "_active", "type": "bool"} in load_schemas()["practitioner"]
