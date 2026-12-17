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
