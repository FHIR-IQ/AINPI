import json
import pathlib

from analysis.ontology import model
from analysis.ontology.fetch_ndh_package import load_elements
from analysis.ontology.shared_schemas import load_schemas

FIX = pathlib.Path(__file__).parent / "fixtures" / "table_comments_2026-12-17.json"


def test_table_comments_move_is_byte_identical():
    # The fixture is the 2026-12-17 move; tables added since are not in it.
    fix = json.loads(FIX.read_text())
    tc = model.table_comments()
    assert {t: tc[t] for t in fix} == fix
    assert set(tc) - set(fix) == {"directory_readings"}


def test_publish_reads_from_yaml():
    import analysis.databricks_publish as d
    assert d.TABLE_COMMENTS == model.table_comments()


def test_validator_catches_unknown_column_and_bad_path():
    ont = model.load_ontology()
    ont["tables"]["practitioner"]["columns"] = {"_nope": {"fhir_path": "Practitioner.nope",
        "stored": "singular", "datatype": "string", "definition": "x"}}
    problems = model.validate(ont, load_elements(), load_schemas())
    assert any("_nope" in p for p in problems)
    assert any("Practitioner.nope" in p for p in problems)


def test_validator_catches_cardinality_mismatch():
    ont = model.load_ontology()
    ont["tables"]["practitioner_role"]["columns"] = {"_specialty_codes": {
        "fhir_path": "PractitionerRole.specialty", "stored": "singular",
        "datatype": "string", "definition": "x"}}
    # singular storage of a 0..* element is allowed only with a `rule`
    assert any("_specialty_codes" in p for p in model.validate(ont, load_elements(), load_schemas()))


def test_contains_npi():
    assert model.contains_npi("see 1234567893 here")
    assert not model.contains_npi("see 1234567890 here")


def test_yaml_is_valid_and_complete_at_table_level():
    ont = model.load_ontology()
    assert model.validate(ont, load_elements(), load_schemas()) == []
    assert set(ont["tables"]) == set(load_schemas())


def test_column_comment_composition_and_other_rules():
    ont = model.load_ontology()
    ont["tables"]["practitioner_role"]["columns"] = {"_specialty_codes": {
        "fhir_path": "PractitionerRole.specialty", "stored": "pipe-joined",
        "datatype": "string", "definition": "Defn.", "rule": "Rule.",
        "release_notes": "Notes."}}
    assert model.column_comments(ont)["practitioner_role"]["_specialty_codes"] == \
        "Defn. Rule. FHIR: PractitionerRole.specialty. Notes."
    assert model.validate(ont, load_elements(), load_schemas()) == []
    col = ont["tables"]["practitioner_role"]["columns"]["_specialty_codes"]
    col["definition"] = "x" * (model.COLUMN_COMMENT_MAX + 1)
    assert any("too long" in p for p in model.validate(ont, load_elements(), load_schemas()))
    col["definition"] = "id 1234567893"
    assert any("NPI" in p for p in model.validate(ont, load_elements(), load_schemas()))
    col["definition"] = "x"
    col["stored"] = "pipe-joined"
    ont["tables"]["practitioner"]["columns"] = {"_active": {
        "fhir_path": "Practitioner.active", "stored": "pipe-joined",
        "datatype": "string", "definition": "x"}}
    assert any("_active" in p for p in model.validate(ont, load_elements(), load_schemas()))


def test_validator_relationship_targets():
    ont = model.load_ontology()
    ont["relationships"] = [{"name": "r", "from": "practitioner_role._practitioner_id",
                             "to": "Nonsense", "cardinality": "MANY_TO_ONE", "join": "x"}]
    assert any("Nonsense" in p for p in model.validate(ont, load_elements(), load_schemas()))


def test_derived_column_without_fhir_path():
    ont = model.load_ontology()
    ont["tables"]["practitioner"]["columns"] = {"release_date": {
        "stored": "derived", "datatype": "date", "definition": "Release."}}
    assert model.validate(ont, load_elements(), load_schemas()) == []
    assert model.column_comments(ont)["practitioner"]["release_date"] == "Release."
    assert "FHIR:" not in model.column_comments(ont)["practitioner"]["release_date"]


def test_non_derived_column_without_fhir_path_is_a_problem():
    ont = model.load_ontology()
    ont["tables"]["practitioner"]["columns"] = {"_active": {
        "stored": "singular", "datatype": "boolean", "definition": "x"}}
    assert any("_active" in p and "fhir_path" in p
               for p in model.validate(ont, load_elements(), load_schemas()))


def test_bounded_max_above_one_counts_as_repeating():
    # Address.line is 0..4 under a 0..1 Location.address: it repeats, so a
    # pipe-joined column read from it is valid without a repeating ancestor.
    ont = model.load_ontology()
    ont["tables"]["location"]["columns"] = {"_address_line": {
        "fhir_path": "Location.address.line", "stored": "pipe-joined",
        "datatype": "string", "definition": "x"}}
    assert model.validate(ont, load_elements(), load_schemas()) == []
