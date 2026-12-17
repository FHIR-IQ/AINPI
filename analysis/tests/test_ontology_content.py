from analysis.ontology import model
from analysis.ontology.fetch_ndh_package import load_elements
from analysis.ontology.shared_schemas import load_schemas


def test_every_column_has_exactly_one_entry():
    ont, s = model.load_ontology(), load_schemas()
    for t, cols in s.items():
        assert [c["name"] for c in cols] == list(ont["tables"][t]["columns"]), t


def test_ontology_is_valid():
    assert model.validate(model.load_ontology(), load_elements(), load_schemas()) == []


def test_no_npi_anywhere():
    for t in model.table_comments().values():
        assert not model.contains_npi(t)
    for cols in model.column_comments().values():
        for c in cols.values():
            assert not model.contains_npi(c)


def test_name_rule_is_stated():
    c = model.column_comments()["practitioner"]["_family_name"]
    assert "official" in c and "name[0]" in c


def test_org_address_rule_is_stated():
    c = model.column_comments()["organization"]["_state"]
    assert "physical" in c and "address[0]" in c


def test_no_npi_in_the_whole_yaml():
    # Covers relationships, concepts and YAML comments, which column_comments skips.
    assert not model.contains_npi(model.YAML_PATH.read_text(encoding="utf-8"))
