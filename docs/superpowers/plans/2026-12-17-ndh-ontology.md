# NDH Ontology for Archive Recipients Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One YAML source, patterned on HL7 NDH STU1, that produces an OWL/Turtle ontology file and a comment on every column of every shared archive table, checked from the recipient side.

**Architecture:** `analysis/ontology/ndh_ontology.yaml` holds what only AINPI knows (column meanings, extraction rules, joins, release differences, table comments). A committed extract of the STU1 package supplies what the IG states. `analysis/build_ontology.py` validates both against a committed schema snapshot and writes the Turtle file and `column-comments.json`. `databricks_publish.py` applies the comments to `workspace.ainpi` and `ainpi_r2.ainpi` and re-reads them through the open-sharing protocol.

**Tech Stack:** Python 3, PyYAML, rdflib (new, test dependency), pyarrow, Databricks CLI and SQL Statement API, Delta Sharing REST protocol.

**Spec:** `docs/superpowers/specs/2026-12-17-ndh-ontology-design.md`

## Global Constraints

- NDH source is STU1 only: `hl7.fhir.us.ndh#1.0.0`, https://hl7.org/fhir/us/ndh/STU1/. Never the STU2 CI build.
- Every column definition must match the extractor that fills it (`analysis/fast_ingest_ndh.py`, `analysis/backfill_flattened_columns.py`, `analysis/org_endpoint_table.py`, `analysis/measures_parquet.py`).
- No NPI, provider name or removal-list value in the YAML, the Turtle file, the column comments or any test. Synthetic NPIs only in tests (for example `1234567893`).
- No wording that implies CMS or HL7 produced, reviewed or endorsed the ontology.
- No em dashes; plain language; run `python3 ~/.claude/skills/anti-slop-writing/scripts/slop_lint.py` on the YAML's prose before the content task is committed.
- License of the ontology and YAML: CC0-1.0, same as `ndh_quality/`.
- Ontology IRI: `https://ainpi.dev/ontology/ndh`. Output A path: `frontend/public/api/v1/ontology/ainpi-ndh.ttl`. Output B path: `analysis/ontology/column-comments.json`.
- Every SQL comment write is state-checked; apostrophes are escaped the way `do_share` escapes them.
- Live cloud steps (Tasks 6, 7 or 7-alt, 8): approved by Gene on 2026-12-17 at about $0.10 to $0.50 a warehouse run. Stop and ask if a run would pass $2. Only the controller runs them, never a subagent.
- The read-write R2 credential `ainpi-r2-credential` goes on `ainpi-r2-location` only for the duration of a write and is swapped back to `ainpi-r2-ro-credential` in a `finally`, then confirmed by reading the location.
- The recipient credential is `.private/databricks/ainpi-public.share` in the main checkout (`/Users/eugenevestel/Documents/GitHub/AINPI`). Pass its path through `AINPI_SHARE_PROFILE`. Never print or log the bearer token.
- Always `--project_id=thematic-fort-453901-t7` on any `bq` call (none expected).
- Work in the scratch clone `/private/tmp/claude-501/s/352067409172/scratchpad/ainpi` on branch `ndh-ontology-design`; the main checkout stalls on iCloud.

## Review Focus

1. **Comment text that breaks SQL quoting** (an apostrophe, a backslash, a newline) must not silently no-op. Expected: escaped, the statement state-checked, and a failure reported per column. Test in Task 7.
2. **A failure mid-write while the read-write key is on the live location.** Expected: the key is swapped back anyway and the run exits non-zero. Test in Task 7.
3. **A live table carrying a column the snapshot lacks** (an older export's leftover, or a new extractor key not yet in the YAML). Expected: the recipient check reports it as uncommented and fails, not passes. Test in Task 6.
4. **The share answers in Delta response format** (every shared table has deletion vectors, so current clients negotiate `responseformat=delta`). Expected: the reader parses field comments from both the parquet and the delta metadata shapes. Test in Task 6.
5. **A sample query in a comment names a real NPI.** The existing `org_endpoint` table comment does (an organization NPI). Expected: the NPI-pattern test covers table comments, column comments and the Turtle file, and the sample is rewritten without one. Test in Task 3, rewrite in Task 4.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `analysis/ontology/fetch_ndh_package.py` | Download the pinned STU1 package once, verify sha256, write the committed element extract |
| `analysis/ontology/ndh-stu1-elements.json` | Committed extract: profiles, element paths, cardinality, short text, types, reference targets |
| `analysis/ontology/shared_schemas.py` | Derive every shared table's column list from the code; write the committed snapshot |
| `analysis/ontology/shared-schemas.json` | Committed snapshot of shared table schemas |
| `analysis/ontology/model.py` | Load and validate the YAML; compose table and column comments |
| `analysis/ontology/ndh_ontology.yaml` | The source of truth |
| `analysis/build_ontology.py` | Write the Turtle file and `column-comments.json` |
| `analysis/share_reader.py` | Read table schemas and field comments as an open-sharing recipient |
| `analysis/databricks_publish.py` | Apply comments, swap credentials, re-apply on load, clone and share |
| `analysis/databricks_r2_migrate.py` | Re-apply column comments after `--clone` |
| `analysis/ontology/README.md` | What the files are, license, how to regenerate, no-endorsement line |
| `analysis/tests/test_ontology_*.py`, `test_share_reader.py`, `test_column_comments_apply.py` | Offline tests |

---

### Task 1: STU1 element extract

**Files:**
- Create: `analysis/ontology/__init__.py`, `analysis/ontology/fetch_ndh_package.py`, `analysis/ontology/ndh-stu1-elements.json`
- Test: `analysis/tests/test_ontology_ndh_elements.py`

**Interfaces:**
- Produces: `load_elements(path: pathlib.Path = ELEMENTS_PATH) -> dict` returning `{"package": {"id", "version", "sha256", "source_url"}, "profiles": {<Type>: {"url", "name", "title", "description", "elements": {<path>: {"min": int, "max": str, "short": str, "types": [str], "target_profiles": [str]}}}}}`, keyed by base resource type (`Practitioner`, `PractitionerRole`, `Organization`, `OrganizationAffiliation`, `Location`, `Endpoint`, `HealthcareService`, `InsurancePlan`). Element keys are snapshot `ElementDefinition.id` values (so slices and extensions keep their own key, for example `Practitioner.extension:endpoint`).

- [ ] **Step 1: Write the failing tests**

```python
from analysis.ontology.fetch_ndh_package import load_elements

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
```

- [ ] **Step 2: Run them and see them fail**

Run: `python3 -m pytest analysis/tests/test_ontology_ndh_elements.py -q`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `fetch_ndh_package.py`**

`main()` downloads `https://packages.fhir.org/hl7.fhir.us.ndh/1.0.0` with curl (not urllib) into `analysis/data/ndh-stu1/` (gitignored), checks it against `PACKAGE_SHA256` (record the value from the first download and pin it as a constant; a mismatch raises), reads `package/.index.json` to find the eight profiles by `type` and `kind == "resource"` with a `url` under `http://hl7.org/fhir/us/ndh/StructureDefinition/`, takes `snapshot.element`, and writes the extract sorted by key with `indent=1`. If the package carries more than one profile per base type, pick the one whose `name` is `NdhPractitioner`-style (the base NDH profile, not a restricted variant) and record the choice in a module comment. `load_elements()` only reads the committed JSON, so tests run offline. `ELEMENTS_PATH` is exported.

- [ ] **Step 4: Run the fetcher once, then the tests**

Run: `python3 analysis/ontology/fetch_ndh_package.py && python3 -m pytest analysis/tests/test_ontology_ndh_elements.py -q`
Expected: the extract is written, 4 passed.

- [ ] **Step 5: Commit**

```bash
git add analysis/ontology/__init__.py analysis/ontology/fetch_ndh_package.py analysis/ontology/ndh-stu1-elements.json analysis/tests/test_ontology_ndh_elements.py
git commit -m "Ontology: committed extract of the NDH STU1 profiles"
```

---

### Task 2: Shared table schema snapshot

**Files:**
- Create: `analysis/ontology/shared_schemas.py`, `analysis/ontology/shared-schemas.json`
- Modify: `analysis/org_endpoint_table.py:258-269` (lift the two inline schemas into module functions)
- Test: `analysis/tests/test_ontology_shared_schemas.py`

**Interfaces:**
- Consumes: `export_parquet.schema_for(extractor)`, `fast_ingest_ndh.RESOURCES`, `measures_parquet.schema()`.
- Produces: `org_endpoint_table.table_schema() -> pa.Schema`, `org_endpoint_table.summary_schema() -> pa.Schema`; `derive_schemas() -> dict[str, list[dict]]` (table name → `[{"name": str, "type": str}]` in table column order, `type` from `str(pa_type)`); `load_schemas(path=SCHEMAS_PATH) -> dict[str, list[dict]]`. The six NDH tables end with `{"name": "release_date", "type": "string"}`, matching `select_from_parquet`.

- [ ] **Step 1: Write the failing tests**

```python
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
```

- [ ] **Step 2: Run and see them fail**

Run: `python3 -m pytest analysis/tests/test_ontology_shared_schemas.py -q`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

Lift the two `pa.schema([...])` literals in `org_endpoint_table.py` into `table_schema()` and `summary_schema()` with no change in fields, and call them where the literals were. `derive_schemas()` maps each `RESOURCES` entry to its table name the way `export_parquet.py` does. `main()` writes `shared-schemas.json` with `indent=1`.

- [ ] **Step 4: Generate and test**

Run: `python3 analysis/ontology/shared_schemas.py && python3 -m pytest analysis/tests/test_ontology_shared_schemas.py analysis/tests/test_org_endpoint_table.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add analysis/ontology/shared_schemas.py analysis/ontology/shared-schemas.json analysis/org_endpoint_table.py analysis/tests/test_ontology_shared_schemas.py
git commit -m "Ontology: committed snapshot of shared table schemas"
```

---

### Task 3: YAML model, validator, and the table comments moved

**Files:**
- Create: `analysis/ontology/model.py`, `analysis/ontology/ndh_ontology.yaml` (tables and table comments only in this task)
- Modify: `analysis/databricks_publish.py:103-211` (`ID_NOTE_*`, `_UNSTABLE_ID` and the `TABLE_COMMENTS` literal are replaced by `TABLE_COMMENTS = table_comments()`; the explanatory comments move into the YAML as `#` comments)
- Test: `analysis/tests/test_ontology_model.py`, fixture `analysis/tests/fixtures/table_comments_2026-12-17.json`

**Interfaces:**
- Consumes: `load_elements()`, `load_schemas()`.
- Produces:
  - `load_ontology(path: pathlib.Path = YAML_PATH) -> dict` (parsed YAML).
  - `table_comments(ont: dict | None = None) -> dict[str, str]`.
  - `column_comments(ont: dict | None = None) -> dict[str, dict[str, str]]` (table → column → comment).
  - `validate(ont, elements, schemas) -> list[str]` returning human-readable problems; empty means valid.
  - `COLUMN_COMMENT_MAX = 1000`.
  - `contains_npi(text: str) -> bool` (any 10-digit run passing the NPI check digit, built on `npi_check_digit_ok()` from `analysis/suppression.py`).

YAML shape (keys are fixed; the implementer fills values):

```yaml
ontology: {iri: https://ainpi.dev/ontology/ndh, version: 0.1.0, license: CC0-1.0, ndh_package: hl7.fhir.us.ndh#1.0.0}
tables:
  practitioner:
    class: Practitioner            # NDH base type, or an AINPI class name for derived tables
    definition: "..."
    table_comment: "..."           # exactly the text recipients see on the table
    columns:
      _family_name:
        fhir_path: Practitioner.name.family
        stored: singular           # singular | pipe-joined | json | derived
        datatype: string
        definition: "..."
        rule: "..."                # optional: how one value is picked from many
        release_notes: "..."       # optional: which archive releases hold a different rule
relationships:
  - {name: role_practitioner, from: practitioner_role._practitioner_id, to: Practitioner, cardinality: MANY_TO_ONE, join: "pr._practitioner_id = CONCAT('Practitioner/', p._id)", cross_release: "..."}
concepts:
  - {name: release_date, definition: "..."}
classes_without_table: [HealthcareService, InsurancePlan]
```

- [ ] **Step 1: Capture today's table comments as a fixture**

Run: `cd analysis && python3 -c "import json,databricks_publish as d; print(json.dumps(d.TABLE_COMMENTS, indent=1))" > tests/fixtures/table_comments_2026-12-17.json`
Expected: a file with nine keys.

- [ ] **Step 2: Write the failing tests**

```python
import json, pathlib
from analysis.ontology import model
from analysis.ontology.fetch_ndh_package import load_elements
from analysis.ontology.shared_schemas import load_schemas
FIX = pathlib.Path(__file__).parent / "fixtures" / "table_comments_2026-12-17.json"

def test_table_comments_move_is_byte_identical():
    assert model.table_comments() == json.loads(FIX.read_text())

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
```

Validator rules, all asserted by later tests: a column in the YAML must exist in the snapshot; a `fhir_path` must be an element path (or a prefix of one) in the extract; `stored: pipe-joined` needs an element with `max == "*"`; `stored: singular` on a `max == "*"` element needs a `rule`; a relationship's `to` must be a class in `tables` or `classes_without_table`; no comment over `COLUMN_COMMENT_MAX`; `contains_npi` false for every column comment.

- [ ] **Step 3: Run and see them fail**

Run: `python3 -m pytest analysis/tests/test_ontology_model.py -q`
Expected: FAIL, module not found.

- [ ] **Step 4: Implement `model.py`, the YAML tables with `class`, `definition`, `table_comment` copied verbatim, and the `databricks_publish.py` change**

Column composition, fixed: `definition`, then `rule` if any, then `"FHIR: <fhir_path>."`, then `release_notes` if any, joined by single spaces. `databricks_r2_migrate.py` keeps importing `TABLE_COMMENTS` from `databricks_publish` and needs no change.

- [ ] **Step 5: Run the tests and the existing publish tests**

Run: `python3 -m pytest analysis/tests/test_ontology_model.py analysis/tests/test_databricks_publish_measures.py analysis/tests/test_marketplace_listings.py -q`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add analysis/ontology/model.py analysis/ontology/ndh_ontology.yaml analysis/databricks_publish.py analysis/tests/test_ontology_model.py analysis/tests/fixtures/table_comments_2026-12-17.json
git commit -m "Ontology: YAML source and validator; table comments move into it unchanged"
```

---

### Task 4: Ontology content, every column

**Files:**
- Modify: `analysis/ontology/ndh_ontology.yaml`
- Test: `analysis/tests/test_ontology_content.py`

**Interfaces:**
- Consumes: Task 3's `validate`, `column_comments`, `contains_npi`, `load_schemas`.

Facts the content must carry (read each extractor to confirm the rest):

- `_family_name`, `_given_name`: first `official` name, else first not `old` or `maiden`, else first entry (`picked_name()`). Release notes: every archive partition (2026-05-08, 2026-08-20, 2026-10-07, 2026-11-03, 2026-12-10) holds the `name[0]` value; Task 6 confirms.
- Organization `_state`, `_city`, `_address_line`: first address typed `physical` or `both`, else first `use = work`, else first (`physical_address()`). Release notes: 2026-05-08, 2026-08-20, 2026-10-07 hold `address[0]`; 2026-11-03 and 2026-12-10 provisionally the physical rule; Task 6 confirms.
- Practitioner address columns read `address[0]`, often the billing address.
- `_phone`: first telecom whose system is `phone`. `_telecom`: `system:value` pairs, pipe-joined, source order. `_address_line`: address lines pipe-joined.
- `_specialty_code`/`_specialty_display`: first entry only; `_specialty_codes`: all, pipe-joined. `_location_ids`: pipe-joined references.
- `_npi`: the four-way match in `analysis/fhir_identifiers.py` / `extract_npi`.
- `_active`: true only when the record says `active: true`; a missing `active` reads false.
- Reference columns (`_practitioner_id`, `_org_id`, `_managing_org_id`, `_participating_org_id`) hold full reference strings such as `Organization/Organization-<id>`; joins rebuild them with `CONCAT`.
- `resource`: the full FHIR JSON; every element not flattened is read from it.
- Relationships: PractitionerRole to Practitioner and Organization and Location; Location and Endpoint to Organization (`_managing_org_id`); OrganizationAffiliation both sides; `org_endpoint` to Organization by `org_npi` and to Endpoint by `base_url` against normalized `_address`. Cross-release: Practitioner and NPI-keyed Organization join on `_id`; Endpoint on `_address`; Location has no reliable key.
- Concepts: release_date, regenerated ids, deterministic versus any-route endpoint reach, the FHI-84 address rule, `ein` tax records in Organization.
- Replace the sample NPI in the `org_endpoint` table comment with a query that names none (for example a filter on `host`). This is the one intended change to a table comment; update the Task 3 fixture in the same commit.

- [ ] **Step 1: Write the failing tests**

```python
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
```

- [ ] **Step 2: Run and see them fail**

Run: `python3 -m pytest analysis/tests/test_ontology_content.py -q`
Expected: FAIL on the first test.

- [ ] **Step 3: Write the YAML content**

- [ ] **Step 4: Lint the prose and run the tests**

Run: `python3 -c "import yaml,pathlib;o=yaml.safe_load(open('analysis/ontology/ndh_ontology.yaml'));import itertools;print('\n'.join(str(v) for t in o['tables'].values() for c in t['columns'].values() for k,v in c.items() if k in('definition','rule','release_notes')))" > /private/tmp/claude-501/s/352067409172/scratchpad/ontology-prose.txt && python3 ~/.claude/skills/anti-slop-writing/scripts/slop_lint.py /private/tmp/claude-501/s/352067409172/scratchpad/ontology-prose.txt && python3 -m pytest analysis/tests/test_ontology_content.py analysis/tests/test_ontology_model.py -q`
Expected: lint score under 1.0 (read flagged spans; legitimate passives may stay), all tests pass.

- [ ] **Step 5: Commit**

```bash
git add analysis/ontology/ndh_ontology.yaml analysis/tests/test_ontology_content.py analysis/tests/fixtures/table_comments_2026-12-17.json
git commit -m "Ontology: definitions for every shared column, joins and concepts"
```

---

### Task 5: Turtle file, comments file, manifest entry

**Files:**
- Create: `analysis/build_ontology.py`, `frontend/public/api/v1/ontology/ainpi-ndh.ttl`, `analysis/ontology/column-comments.json`, `analysis/ontology/README.md`
- Modify: `analysis/requirements-test.txt` (add `rdflib>=7,<8`), `analysis/build_manifest.py` (add `"ontology": {"turtle_url": "https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl", "version": <ontology.version>, "ndh_package": "hl7.fhir.us.ndh#1.0.0"}`), `frontend/public/api/v1/manifest.json` (regenerated)
- Test: `analysis/tests/test_build_ontology.py`

**Interfaces:**
- Consumes: Tasks 1 to 4.
- Produces: `build_graph(ont: dict, elements: dict) -> rdflib.Graph`; `write_outputs(turtle_path, comments_path) -> None`; `TURTLE_PATH`, `COMMENTS_PATH`; `main(argv: list[str] | None = None) -> int`, where `--check` returns 1 if either committed output differs from a fresh build and writes nothing.

Graph content: one `owl:Class` per table class and per `classes_without_table` entry, `rdfs:isDefinedBy` the NDH profile URL for NDH classes; one `owl:DatatypeProperty` per column (domain its class); one `owl:ObjectProperty` per relationship with an `owl:Restriction` from the IG cardinality; `skos:definition` for definitions; one `owl:DatatypeProperty` per IG element not flattened into a column, annotated with its JSON path inside `resource`. Table and column mapping annotations: first read the importer on the `ontology` branch of `unitycatalog/unitycatalog` (`uc-knowledge-import-rdf`) and use the predicates it reads; record the source file and commit in a module comment. If it reads none, use `ainpi:sharedTable` / `ainpi:sharedColumn` under `https://ainpi.dev/ontology/ndh#`. Table names are share-relative (`ainpi.practitioner`). The ontology header carries `owl:versionInfo`, `dcterms:license` CC0, and an `rdfs:comment` saying AINPI produced it from the published STU1 and that neither CMS nor HL7 reviewed it.

- [ ] **Step 1: Write the failing tests**

```python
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
```

- [ ] **Step 2: Run and see them fail**

Run: `pip install 'rdflib>=7,<8' && python3 -m pytest analysis/tests/test_build_ontology.py -q`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement, generate, and write the README** (what each file is, CC0, how to regenerate in order: fetch, schemas, build; the no-endorsement sentence).

- [ ] **Step 4: Run the whole analysis suite and the contract validator**

Run: `python3 analysis/build_ontology.py && python3 analysis/build_manifest.py && python3 -m pytest analysis/tests -q && python3 analysis/validate_contract.py`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add analysis/build_ontology.py analysis/ontology/README.md analysis/ontology/column-comments.json frontend/public/api/v1/ontology/ainpi-ndh.ttl analysis/requirements-test.txt analysis/build_manifest.py frontend/public/api/v1/manifest.json analysis/tests/test_build_ontology.py
git commit -m "Ontology: Turtle file and column comments generated from the YAML"
```

---

### Task 6: Recipient reader, then the live probe (controller only)

**Files:**
- Create: `analysis/share_reader.py`, fixtures `analysis/tests/fixtures/share_metadata_parquet.ndjson`, `share_metadata_delta.ndjson` (synthetic, two columns each, one with a comment)
- Create: `docs/methodology/runs/2026-12-17-ndh-ontology-probe.md`
- Test: `analysis/tests/test_share_reader.py`

**Interfaces:**
- Produces:
  - `parse_field_comments(ndjson_text: str) -> dict[str, str | None]` (column → comment, `None` when absent), accepting a `metaData.schemaString` line and a `metaData.deltaMetadata.schemaString` line.
  - `table_field_comments(profile_path: str, table: str, share: str = "ainpi-ndh-archive", schema: str = "ainpi") -> dict[str, str | None]`: GET `{endpoint}/shares/{share}/schemas/{schema}/tables/{table}/metadata` with the bearer token from the profile, via curl, header `delta-sharing-capabilities: responseformat=delta`.
  - `compare_comments(live: dict[str, str | None], want: dict[str, str]) -> list[str]`: problems for a missing column, an extra uncommented column, or differing text.

- [ ] **Step 1: Write the failing tests**

```python
from analysis import share_reader as r
from pathlib import Path
F = Path(__file__).parent / "fixtures"

def test_parses_parquet_shape():
    assert r.parse_field_comments((F / "share_metadata_parquet.ndjson").read_text()) == {"a": "first", "b": None}

def test_parses_delta_shape():
    assert r.parse_field_comments((F / "share_metadata_delta.ndjson").read_text()) == {"a": "first", "b": None}

def test_extra_live_column_is_a_problem():
    probs = r.compare_comments({"a": "x", "old": None}, {"a": "x"})
    assert any("old" in p for p in probs)

def test_differing_text_is_a_problem():
    assert r.compare_comments({"a": "x"}, {"a": "y"})
```

- [ ] **Step 2: Run, implement, run** (`python3 -m pytest analysis/tests/test_share_reader.py -q`: fail, then pass).

- [ ] **Step 3: Commit**

```bash
git add analysis/share_reader.py analysis/tests/test_share_reader.py analysis/tests/fixtures/share_metadata_*.ndjson
git commit -m "Read shared-table column comments as an open-sharing recipient"
```

- [ ] **Step 4 (live, approved): the probe, one warehouse wake.** In order, by hand with the existing `sql()` helper:
  1. Read `practitioner` and `organization` field comments as a recipient (`AINPI_SHARE_PROFILE=/Users/eugenevestel/Documents/GitHub/AINPI/.private/databricks/ainpi-public.share`); record that `_npi` has no comment today.
  2. On `workspace.ainpi.measures`, test `ALTER TABLE ... ALTER COLUMN slug COMMENT '...'` and the multi-column form `ALTER TABLE ... ALTER COLUMN slug COMMENT 'a', question COMMENT 'b'`; record which works.
  3. Swap `ainpi-r2-location` to `ainpi-r2-credential` (`databricks external-locations update ainpi-r2-location --json '{"credential_name":"ainpi-r2-credential","skip_validation":true}'`), write the Task 5 comment on `ainpi_r2.ainpi.practitioner._npi`, swap back to `ainpi-r2-ro-credential`, and confirm with `databricks external-locations get ainpi-r2-location`.
  4. Read `_npi` again as a recipient. **If the comment arrived, Task 7 follows. If not, Task 7-alt follows.**
  5. Release rules: for 2026-11-03 and 2026-12-10, check against the local parquet export if present (`frontend/data/parquet-export/<release>/organization.parquet` and `practitioner.parquet`): sample records with two or more addresses or names and report which rule the stored columns match. For a release with no local file, one `SELECT` on `workspace.ainpi.organization` limited to that `release_date` and 2,000 multi-address rows, in the same wake. If any release differs from Task 4's release notes, fix the YAML and regenerate (Task 5 command), with the test suite passing.
  6. Write the run doc: each result, the statement used, and the billed cost read from `system.billing.usage` for the day.

- [ ] **Step 5: Commit**

```bash
git add docs/methodology/runs/2026-12-17-ndh-ontology-probe.md analysis/ontology/ndh_ontology.yaml analysis/ontology/column-comments.json frontend/public/api/v1/ontology/ainpi-ndh.ttl
git commit -m "Ontology probe: column comments on the share, measured"
```

---

### Task 7: Apply comments everywhere, and keep them applied

Runs only if the probe's comment reached the recipient.

**Files:**
- Modify: `analysis/databricks_publish.py`, `analysis/databricks_r2_migrate.py`
- Test: `analysis/tests/test_column_comments_apply.py`

**Interfaces:**
- Consumes: `model.column_comments()`, `share_reader.table_field_comments`, `share_reader.compare_comments`.
- Produces in `databricks_publish.py`:
  - `SHARED_CATALOG = "ainpi_r2"`; `do_share()` and `verify_share_comments()` use `f"{SHARED_CATALOG}.{SCHEMA}.{table}"` for share object names. Today they use `workspace.ainpi`, while the share holds `ainpi_r2.ainpi` objects since 2026-12-13, so `--share` would try to ADD a duplicate `shared_as` and fail.
  - `column_comment_statements(fq_table: str, comments: dict[str, str]) -> list[str]`, one or many statements per the probe's finding, apostrophes escaped.
  - `apply_column_comments(catalog: str, tables: list[str] | None = None) -> list[str]` (failures; each statement state-checked).
  - `_location_credential() -> str` (reads `databricks external-locations get ainpi-r2-location`) and `_set_location_credential(name: str) -> None` (the documented update with `skip_validation`), the two seams the tests patch.
  - `with_rw_location()`: a context manager that swaps in `ainpi-r2-credential`, yields, and swaps back to `ainpi-r2-ro-credential` in `finally`, then reads the location and raises if the read-only credential is not on it.
  - `verify_recipient_column_comments(tables=None) -> bool` using `AINPI_SHARE_PROFILE`; without it, prints that the check could not run and returns False.
  - CLI `--column-comments` applies to `workspace`, then to `ainpi_r2` inside `with_rw_location()`, then verifies as a recipient; exits 1 on any failure.
  - Hooks: `do_load` and `load_one_release` call `apply_column_comments("workspace", tables)` after a successful load; `do_share` applies to `ainpi_r2` inside `with_rw_location()` before the share update; `databricks_r2_migrate.do_clone` calls `apply_column_comments(R2_CATALOG, ...)` after each clone (the clone already runs with the read-write key on).

- [ ] **Step 1: Write the failing tests** (no network; monkeypatch `sql`, `sh` and `subprocess.run`)

```python
import pytest
from analysis import databricks_publish as d

def test_apostrophe_is_escaped():
    [s] = d.column_comment_statements("c.s.t", {"a": "it's"})
    assert "it\\'s" in s

def test_failed_statement_is_reported(monkeypatch):
    monkeypatch.setattr(d, "sql", lambda q, **k: {"status": {"state": "FAILED"}})
    assert d.apply_column_comments("workspace", ["measures"])

def test_key_swapped_back_when_write_raises(monkeypatch):
    calls = []
    monkeypatch.setattr(d, "_set_location_credential", lambda name: calls.append(name))
    monkeypatch.setattr(d, "_location_credential", lambda: "ainpi-r2-ro-credential")
    with pytest.raises(RuntimeError):
        with d.with_rw_location():
            raise RuntimeError("boom")
    assert calls == ["ainpi-r2-credential", "ainpi-r2-ro-credential"]

def test_swap_back_is_verified(monkeypatch):
    monkeypatch.setattr(d, "_set_location_credential", lambda name: None)
    monkeypatch.setattr(d, "_location_credential", lambda: "ainpi-r2-credential")
    with pytest.raises(SystemExit):
        with d.with_rw_location():
            pass

def test_share_targets_r2_objects():
    assert d.SHARED_CATALOG == "ainpi_r2"
```

- [ ] **Step 2: Run, implement, run** (`python3 -m pytest analysis/tests/test_column_comments_apply.py analysis/tests/test_databricks_publish_measures.py -q`: fail, then pass).

- [ ] **Step 3: Commit**

```bash
git add analysis/databricks_publish.py analysis/databricks_r2_migrate.py analysis/tests/test_column_comments_apply.py
git commit -m "Apply column comments to staging and the shared copy, and re-apply on load, clone and share"
```

- [ ] **Step 4 (live, approved): the full write.** Run `AINPI_SHARE_PROFILE=... python3 analysis/databricks_publish.py --column-comments`. Expected: no failures, "recipient sees every column comment", and the location back on `ainpi-r2-ro-credential`. Then `python3 analysis/databricks_publish.py --share` to confirm the share path works against the R2 objects. Add both results and the day's billed cost to the run doc and commit it.

---

### Task 7-alt: `column_dictionary` table

Runs only if the probe's comment did not reach the recipient. Skip Task 7.

**Files:**
- Modify: `analysis/build_ontology.py` (write `frontend/data/parquet-export/column_dictionary/column_dictionary.parquet`), `analysis/databricks_publish.py` (`column_dictionary` in `DERIVED_TABLES` and `SERIES_TABLES`), `analysis/databricks_r2_migrate.py` (`TABLES`), `analysis/ontology/ndh_ontology.yaml` (table comment and columns for the new table), `analysis/ontology/shared-schemas.json` (regenerated)
- Test: `analysis/tests/test_column_dictionary.py`

**Interfaces:**
- Produces: `column_dictionary_rows(ont) -> list[dict]` with columns `table_name, column_name, definition, rule, fhir_path, stored, datatype, release_notes, ontology_version, release_date`, one row per (table, column) for each archive release (so the table filters by `release_date` like every other shared table), loaded whole with one `CREATE OR REPLACE` like `measures`.

- [ ] **Step 1: Tests:** one row per shared column per release; `table_name` values equal `ALL_TABLES` minus `column_dictionary` itself plus itself; no NPI in any field; `--table column_dictionary --release X` is refused like `measures`.
- [ ] **Step 2: Run, implement, run.**
- [ ] **Step 3: Commit.**
- [ ] **Step 4 (live, approved):** `--upload --load --table column_dictionary`, then `databricks_r2_migrate.py --clone` with the key swapped as CLAUDE.md documents, `--verify`, swap back, `--share --table column_dictionary`, then read it as a recipient with `delta-sharing`. Record in the run doc.

---

### Task 8: Notebook, listing, docs (republish is live, approved)

**Files:**
- Modify: `analysis/notebooks/ainpi_archive_quickstart.py` (one markdown cell and one code cell before the last section), `docs/marketplace-listings.md` (one sentence saying column comments and the ontology file come with the archive), `CLAUDE.md` (a short "Ontology" paragraph under the release archive section: the files, the regenerate order, that comments are re-applied on load, clone and share, the R2 swap, and the `do_share` catalog fix)
- Test: extend `analysis/tests/test_marketplace_listings.py`

- [ ] **Step 1: Failing test**

```python
def test_notebook_points_at_ontology():
    src = (REPO / "analysis/notebooks/ainpi_archive_quickstart.py").read_text()
    assert "https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl" in src
    assert "DESCRIBE TABLE" in src
```

- [ ] **Step 2: Implement.** The code cell runs `DESCRIBE TABLE <catalog>.ainpi.practitioner` with the catalog taken from the notebook's existing widget or variable, and shows the comment column. The markdown cell says where the Turtle file is, that `uc-knowledge-import-rdf --file ainpi-ndh.ttl --dry-run` imports it into an open-source Unity Catalog with the ontology feature, and that Databricks' hosted import is not confirmed for OWL. Lint the new prose with `slop_lint.py`.
- [ ] **Step 3: Run** `python3 -m pytest analysis/tests -q`. Expected: all pass.
- [ ] **Step 4: Commit.**
- [ ] **Step 5 (live, approved):** after the branch is merged and deployed and `https://ainpi.dev/api/v1/ontology/ainpi-ndh.ttl` answers 200, run `python3 analysis/marketplace_publish.py --check` then `--publish`, and confirm from the consumer side that the listing shows exactly one notebook. Note the result in the run doc.

---

## Execution notes

- Tasks 1 to 5 are offline and can go to subagents. Task 6 Step 4, Task 7 Step 4 (or 7-alt Step 4) and Task 8 Step 5 touch live cloud state and run in the controller session only.
- Branch: `ndh-ontology-design` in the scratch clone. The PR goes up after Task 6 Step 5, so Task 7's live write runs from reviewed code; the republish waits for the merge and deploy.
