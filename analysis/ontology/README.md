# NDH ontology

AINPI describes the tables it shares from the CMS National Provider Directory (NDH) release archive. These files are the description and the way AINPI builds it.

- `ndh_ontology.yaml` is the one source. Table comments, column comments and the OWL file all come from it.
- `ndh-stu1-elements.json` is an extract of the element definitions in the published HL7 NDH IG STU1 package (hl7.fhir.us.ndh#1.0.0), with the package checksum.
- `shared-schemas.json` is a snapshot of the shared tables' columns, used to check the YAML covers every column.
- `column-comments.json` holds the comment for every table column, built from the YAML. A later step writes it to Databricks.
- `../../frontend/public/api/v1/ontology/ainpi-ndh.ttl` is the OWL ontology in Turtle, served at https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl and listed in the API manifest.

The Turtle file maps classes to tables and properties to columns with the `uc:mapsTo` and `uc:mapsToColumn` predicates that the Unity Catalog knowledge importer reads. Table names are relative to the share (`ainpi.practitioner`). Each IG element with no column becomes a property that carries its path inside the stored `resource` JSON.
A consumer must replace the share-relative names (`ainpi.<table>`) with its own catalog before importing, because two-part names do not resolve.

AINPI releases all of it under CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/).

## Regenerate

From the repository root, in this order:

1. `python3 analysis/ontology/fetch_ndh_package.py` reads the IG package and rewrites the element extract.
2. `python3 analysis/ontology/shared_schemas.py` rewrites the schema snapshot.
3. `python3 analysis/build_ontology.py` rewrites the Turtle and comments files. Add `--check` to compare without writing.
4. `python3 analysis/build_manifest.py` refreshes the API manifest.

AINPI produced this ontology from the published HL7 NDH IG STU1. Neither CMS nor HL7 reviewed or endorsed it.
