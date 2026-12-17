import json, rdflib
from rdflib.namespace import OWL, RDF
from analysis import build_ontology as b
from analysis.ontology import model
from analysis.ontology.fetch_ndh_package import load_elements

def test_round_trip_keeps_counts():
    g = b.build_graph(model.load_ontology(), load_elements())
    g2 = rdflib.Graph().parse(data=g.serialize(format="turtle"), format="turtle")
    for t in (OWL.Class, OWL.DatatypeProperty, OWL.ObjectProperty, OWL.Restriction):
        assert len(set(g.subjects(RDF.type, t))) == len(set(g2.subjects(RDF.type, t)))

def test_classes_include_tableless_ones():
    g = b.build_graph(model.load_ontology(), load_elements())
    names = {str(s).rsplit("#", 1)[-1] for s in g.subjects(RDF.type, OWL.Class)}
    assert {"HealthcareService", "InsurancePlan", "Practitioner"} <= names

def test_committed_outputs_are_current():
    assert b.main(["--check"]) == 0

def test_turtle_has_no_npi():
    assert not model.contains_npi(b.TURTLE_PATH.read_text())

def test_comments_file_matches_model():
    assert json.loads(b.COMMENTS_PATH.read_text()) == model.column_comments()


def _graph():
    return b.build_graph(model.load_ontology(), load_elements())


def test_manifest_is_stdlib_only(monkeypatch):
    import importlib, sys
    monkeypatch.setitem(sys.modules, "yaml", None)
    from analysis import build_manifest as bm
    bm = importlib.reload(bm)
    assert bm._ontology_version() == model.load_ontology()["ontology"]["version"]
    monkeypatch.undo()
    importlib.reload(bm)


def test_restrictions_only_on_reference_backed_relationships():
    g = _graph()
    names = set()
    for r in g.subjects(RDF.type, OWL.Restriction):
        names.add(str(r).split("restriction.")[1].rsplit(".", 1)[0])
    assert not any(n.endswith("_across_releases") for n in names)
    assert names == {"role_practitioner", "role_organization", "location_managing_organization",
                     "endpoint_managing_organization", "affiliation_organization",
                     "affiliation_participating_organization"}
    assert len(set(g.subjects(RDF.type, OWL.Restriction))) == 6
    assert all(int(o) == 1 for _, _, o in g.triples((None, OWL.maxCardinality, None)))


def test_uncovered_elements_under_column_path_still_emitted():
    g = _graph()
    iris = {str(s) for s in g.subjects(RDF.type, OWL.DatatypeProperty)}
    assert "https://ainpi.dev/ontology/ndh#Organization.identifier.period" in iris


def test_every_datatype_property_has_range():
    g = _graph()
    for s in g.subjects(RDF.type, OWL.DatatypeProperty):
        assert (s, rdflib.RDFS.range, None) in g, s
