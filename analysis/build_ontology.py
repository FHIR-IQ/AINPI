"""Build the NDH ontology outputs from analysis/ontology/ndh_ontology.yaml.

Output A: frontend/public/api/v1/ontology/ainpi-ndh.ttl (OWL in Turtle).
Output B: analysis/ontology/column-comments.json (table -> column -> comment),
written to Databricks by a later step.

Run from the repo root: python3 analysis/build_ontology.py [--check]
--check writes nothing and returns 1 when a committed output differs from a
fresh build.

Importer predicates (the one decision, kept in GROUNDING below). The Unity
Catalog knowledge importer reads class-to-table and property-to-column mapping
from these predicates in the namespace https://unitycatalog.io/ns/knowledge#:
uc:mapsTo (class or property -> a table node carrying uc:fullName) and
uc:mapsToColumn (property -> column name). Source:
  repo   github.com/unitycatalog/unitycatalog, branch `ontology`
  file   ai/knowledge/src/unitycatalog/knowledge/connectors/rdf.py
  commit 48111787719919303858a2c13c78b37ec9ae658a (last commit touching the file)
  read   _uc_terms(): table_grounding = [uc:tableSemanticAssignment, uc:mapsTo,
         r2rml:logicalTable]; column_grounding = [uc:columnSemanticAssignment,
         uc:mapsToColumn, r2rml:column]; full_name = uc:fullName.
The importer reports owl:Restriction as "unsupported" (a reported problem, not
a failure), so the cardinality restrictions here are for OWL readers. Restrictions are named
IRIs (not blank nodes) so the Turtle is byte-stable; the importer therefore
reports each one twice (unsupported plus missing_class). Accepted for determinism.
Table names are share-relative (ainpi.<table>); a consumer that imports into a
metastore swaps in its own catalog.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
from urllib.parse import quote

import rdflib
from rdflib import Literal, Namespace, URIRef
from rdflib.namespace import DCTERMS, OWL, RDF, RDFS, SKOS, XSD

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from ontology import model  # noqa: E402
from ontology.fetch_ndh_package import load_elements  # noqa: E402

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
TURTLE_PATH = REPO_ROOT / "frontend" / "public" / "api" / "v1" / "ontology" / "ainpi-ndh.ttl"
COMMENTS_PATH = pathlib.Path(__file__).resolve().parent / "ontology" / "column-comments.json"

NDH = Namespace("https://ainpi.dev/ontology/ndh#")
UC = Namespace("https://unitycatalog.io/ns/knowledge#")

# The importer-predicate decision lives only here.
GROUNDING = {
    "table": UC.mapsTo,
    "column": UC.mapsToColumn,
    "full_name": UC.fullName,
    "table_type": UC.Table,
    "cardinality": UC.cardinality,
}
SHARE_SCHEMA = "ainpi"
LICENSE_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
NDH_PACKAGE = "hl7.fhir.us.ndh#1.0.0"

_IG_RANGE = {
    **{t: XSD.string for t in ("string", "code", "id", "markdown", "oid", "uuid")},
    **{t: XSD.anyURI for t in ("uri", "url", "canonical")},
    "boolean": XSD.boolean,
    **{t: XSD.integer for t in ("integer", "positiveInt", "unsignedInt")},
    "decimal": XSD.decimal,
    "date": XSD.date,
    "instant": XSD.dateTime,
    "dateTime": XSD.dateTime,
}


def _ig_range(types: list[str]):
    """xsd range for a single primitive IG type; rdfs:Literal for anything else."""
    return _IG_RANGE.get(types[0], RDFS.Literal) if len(types) == 1 else RDFS.Literal


_XSD_TYPES = {
    "string": XSD.string,
    "boolean": XSD.boolean,
    "double": XSD.double,
    "integer": XSD.integer,
    "array<string>": XSD.string,
}


def _iri_part(text: str) -> str:
    return quote(text, safe=".-_~")


def _json_path(element_id: str) -> str:
    """Path inside `resource` for an IG element id: root dropped, slice names
    dropped (`extension:foo` -> `extension`)."""
    segs = [s.split(":", 1)[0] for s in element_id.split(".")[1:]]
    return "$." + ".".join(segs)


def _covered(element_id: str, fhir_paths: set[str]) -> bool:
    """Exact matches only: a column's fhir_path plus its optional `covers` list.
    Nothing is inferred by prefix."""
    return element_id in fhir_paths


def _restriction(g, rel_iri, cls_iri, name, el) -> int:
    """Emit min/max cardinality restrictions where the IG element states them.
    A 0..* element states no limit, so it gets none. Returns restrictions added."""
    mn, mx = el.get("min"), el.get("max")
    parts = []
    if isinstance(mn, int) and mn > 0:
        parts.append((OWL.minCardinality, mn))
    if mx not in (None, "*"):
        parts.append((OWL.maxCardinality, int(mx)))
    for pred, val in parts:
        node = NDH[f"restriction.{_iri_part(name)}.{pred.split('#')[-1]}"]
        g.add((node, RDF.type, OWL.Restriction))
        g.add((node, OWL.onProperty, rel_iri))
        g.add((node, pred, Literal(val, datatype=XSD.nonNegativeInteger)))
        g.add((cls_iri, RDFS.subClassOf, node))
    return len(parts)


def build_graph(ont: dict, elements: dict) -> rdflib.Graph:
    g = rdflib.Graph()
    for prefix, ns in (("ndh", NDH), ("owl", OWL), ("rdfs", RDFS), ("skos", SKOS),
                       ("dcterms", DCTERMS), ("xsd", XSD), ("uc", UC)):
        g.bind(prefix, ns)
    meta = ont["ontology"]
    onto = URIRef(meta["iri"])
    g.add((onto, RDF.type, OWL.Ontology))
    g.add((onto, RDFS.label, Literal("AINPI view of the CMS National Provider Directory (NDH STU1)")))
    g.add((onto, OWL.versionInfo, Literal(str(meta["version"]))))
    g.add((onto, DCTERMS.license, URIRef(LICENSE_URL)))
    g.add((onto, RDFS.comment, Literal(
        f"Produced by AINPI from the published HL7 NDH IG STU1 ({NDH_PACKAGE}) and the AINPI "
        "release archive tables. Neither CMS nor HL7 reviewed or endorsed it.")))

    profiles = elements["profiles"]
    class_iri = {}
    table_node = {}

    def add_class(cls, definition):
        c = NDH[cls]
        class_iri[cls] = c
        g.add((c, RDF.type, OWL.Class))
        g.add((c, RDFS.label, Literal(cls)))
        g.add((c, SKOS.definition, Literal(definition)))
        if cls in profiles:
            g.add((c, RDFS.isDefinedBy, URIRef(profiles[cls]["url"])))
            g.add((c, NDH["package"], Literal(NDH_PACKAGE)))
        return c

    for t, spec in sorted(ont["tables"].items()):
        c = add_class(spec["class"], spec["definition"])
        n = NDH[f"table.{t}"]
        table_node[t] = n
        g.add((n, RDF.type, GROUNDING["table_type"]))
        g.add((n, GROUNDING["full_name"], Literal(f"{SHARE_SCHEMA}.{t}")))
        g.add((n, RDFS.label, Literal(f"{SHARE_SCHEMA}.{t}")))
        g.add((c, GROUNDING["table"], n))
    for cls in sorted(ont.get("classes_without_table") or []):
        add_class(cls, profiles[cls]["description"] if cls in profiles else cls)

    column_paths: dict[str, list[str]] = {}
    for t, spec in sorted(ont["tables"].items()):
        cls = class_iri[spec["class"]]
        for name, col in sorted((spec.get("columns") or {}).items()):
            p = NDH[f"{t}.{_iri_part(name)}"]
            g.add((p, RDF.type, OWL.DatatypeProperty))
            g.add((p, RDFS.label, Literal(f"{t}.{name}")))
            g.add((p, RDFS.domain, cls))
            g.add((p, RDFS.range, _XSD_TYPES[col["datatype"]]))
            g.add((p, SKOS.definition, Literal(col["definition"])))
            g.add((p, GROUNDING["table"], table_node[t]))
            g.add((p, GROUNDING["column"], Literal(name)))
            if col.get("fhir_path") and col.get("stored") != "json":
                column_paths.setdefault(spec["class"], set()).add(col["fhir_path"])
            column_paths.setdefault(spec["class"], set()).update(col.get("covers") or [])

    for rel in sorted(ont["relationships"], key=lambda r: r["name"]):
        t, col = rel["from"].split(".", 1)
        frm = class_iri[ont["tables"][t]["class"]]
        r = NDH[rel["name"]]
        g.add((r, RDF.type, OWL.ObjectProperty))
        g.add((r, RDFS.label, Literal(rel["name"])))
        g.add((r, RDFS.domain, frm))
        g.add((r, RDFS.range, class_iri[rel["to"]]))
        g.add((r, SKOS.definition, Literal(rel["definition"])))
        g.add((r, NDH["fromColumn"], Literal(rel["from"])))
        g.add((r, NDH["join"], Literal(rel["join"])))
        if rel.get("cardinality"):
            g.add((r, GROUNDING["cardinality"], Literal(rel["cardinality"])))
        if rel.get("cross_release"):
            g.add((r, NDH["crossRelease"], Literal(rel["cross_release"])))
        fp = ont["tables"][t]["columns"][col].get("fhir_path")
        el = profiles.get(fp.split(".")[0], {}).get("elements", {}).get(fp) if fp else None
        if el and "Reference" in el.get("types", []):
            _restriction(g, r, frm, rel["name"], el)

    scheme = NDH["concepts"]
    g.add((scheme, RDF.type, SKOS.ConceptScheme))
    for c in sorted(ont.get("concepts") or [], key=lambda c: c["name"]):
        n = NDH[f"concept.{_iri_part(c['name'])}"]
        g.add((n, RDF.type, SKOS.Concept))
        g.add((n, SKOS.prefLabel, Literal(c["name"])))
        g.add((n, SKOS.definition, Literal(c["definition"])))
        g.add((n, SKOS.inScheme, scheme))

    # IG elements with no flattened column: one property each, with its path in `resource`.
    for cls in sorted(class_iri):
        if cls not in profiles:
            continue
        paths = column_paths.get(cls, set())
        for eid, el in sorted(profiles[cls]["elements"].items()):
            if "." not in eid or _covered(eid, paths):
                continue
            p = NDH[_iri_part(eid)]
            g.add((p, RDF.type, OWL.DatatypeProperty))
            g.add((p, RDFS.label, Literal(eid)))
            g.add((p, RDFS.domain, class_iri[cls]))
            g.add((p, RDFS.range, _ig_range(el.get("types", []))))
            if el.get("short"):
                g.add((p, SKOS.definition, Literal(el["short"])))
            g.add((p, NDH["resourcePath"], Literal(_json_path(eid))))
            slices = [x.split(":", 1)[1] for x in eid.split(".")[1:] if ":" in x]
            if slices:
                g.add((p, NDH["slice"], Literal(".".join(slices))))
    return g


def render(ont=None, elements=None) -> tuple[str, str]:
    ont = ont if ont is not None else model.load_ontology()
    elements = elements if elements is not None else load_elements()
    ttl = build_graph(ont, elements).serialize(format="turtle")
    comments = json.dumps(model.column_comments(ont), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    return ttl, comments


def write_outputs(turtle_path=TURTLE_PATH, comments_path=COMMENTS_PATH) -> None:
    ttl, comments = render()
    pathlib.Path(turtle_path).parent.mkdir(parents=True, exist_ok=True)
    pathlib.Path(turtle_path).write_text(ttl, encoding="utf-8")
    pathlib.Path(comments_path).write_text(comments, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args(argv)
    if args.check:
        ttl, comments = render()
        stale = [p for p, new in ((TURTLE_PATH, ttl), (COMMENTS_PATH, comments))
                 if not p.exists() or p.read_text(encoding="utf-8") != new]
        for p in stale:
            print(f"stale: {p}", file=sys.stderr)
        return 1 if stale else 0
    write_outputs()
    print(f"Wrote {TURTLE_PATH} and {COMMENTS_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
