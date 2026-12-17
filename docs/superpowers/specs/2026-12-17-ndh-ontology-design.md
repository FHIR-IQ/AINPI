# NDH provider and endpoint ontology for archive recipients: design

Status: draft for review, 2026-12-17.

## Intent

People who receive the AINPI NDH release archive through Databricks Marketplace or open sharing get tables and a short comment on each one. They do not get the meaning of a column, how the tables join, which FHIR element a column came from, or the traps this project has measured (regenerated ids, first-entry-only columns, billing addresses read as practice addresses). Agents querying the archive guess, and the guesses are the silent-zero failures CLAUDE.md lists.

Databricks announced Unity Ontology on 2026-12-16: a governed context layer, served to agents over MCP, built from Pages (curated definitions) and Snippets (synced knowledge). The open-source prototype on the `ontology` branch of unitycatalog/unitycatalog adds typed pages (Class, Property, Relationship with a cardinality) and imports RDF/OWL.

This project builds an ontology of the provider and endpoint data, patterned on the HL7 NDH IG STU1, that reaches archive recipients.

## Audience

Recipients of the archive (Marketplace and open sharing). Gene chose this on 2026-12-17. Not the AINPI workspace's own Genie, not the ainpi.dev MCP server.

## Approaches considered

1. **An ontology file shipped with the archive.** OWL/Turtle generated from the NDH profiles, published on ainpi.dev and with the listing, with an import step for the recipient's own Unity Ontology. Works on and off Databricks. Typed import is proven only in the OSS prototype.
2. **Hosted Pages in the AINPI workspace.** Free and fast, but nothing found says Pages travel with a share, so recipients would not see them.
3. **One source, two outputs.** A single definition produces the Turtle file of approach 1 and the column comments on every shared table. Column comments are part of the Delta schema the share already serves, so every recipient gets them with no import step. Hosted Pages can be generated later from the same source.

**Chosen: 3** (Gene, 2026-12-17).

## Goals

- One source of truth in the repo for what each shared table and column means, which NDH element it comes from, and how the tables relate.
- Output A: `frontend/public/api/v1/ontology/ainpi-ndh.ttl`, an OWL ontology a recipient can import into Unity Ontology (OSS `uc-knowledge-import-rdf`; hosted import if and as it supports OWL) or any RDF tool.
- Output B: column comments on every column of every shared table, applied to the tables recipients actually read, and checked from the recipient side.
- An import section in the existing Marketplace notebook (`analysis/notebooks/ainpi_archive_quickstart.py`).
- The NDH IG's structure taken from the published STU1 package, not typed by hand.

## Non-goals

- Hosted Pages in the AINPI workspace (possible later from the same source).
- Changing any table's data, names or partitioning.
- HealthcareService and InsurancePlan tables: they are not in the archive. They appear as classes with no table mapping, so the model matches the IG and says what is missing.
- A new public API route. The Turtle file is a static file under the existing `/api/v1` contract.

## Anti-goals (a failure even if it works)

- A definition that disagrees with what the column holds. Example: describing `_family_name` as `name[0].family` after 2026-12-14, when it reads the first `official` name. Every column definition must match the extractor that fills it.
- A comment that reaches the workspace table but not the share. A recipient reads the share's copy (see the `verify_share_comments` history in `databricks_publish.py`).
- Implying CMS or HL7 produced, reviewed or endorsed the ontology.
- Any NPI, provider name or removal-list value in the ontology or the comments.
- Spend without Gene's approval.

## Constraints

- **NDH source:** HL7 NDH IG STU1 v1.0.0 (`hl7.fhir.us.ndh#1.0.0`, https://hl7.org/fhir/us/ndh/STU1/). Never the STU2 CI build.
- **Recipients read `ainpi_r2.ainpi`**, served from Cloudflare R2 through `ainpi-r2-location`, which normally carries the read-only credential. Writing comments needs the read-write credential swapped in and swapped back afterwards, as documented for `--clone` in CLAUDE.md. `workspace.ainpi` is the staging copy and gets the same comments so the next DEEP CLONE does not undo them; whether DEEP CLONE carries column comments is to be checked, not assumed.
- **Cost:** applying comments runs SQL on a warehouse. Estimate before running and ask Gene first ("no spend without authorization"). Generating the Turtle file and the comments is local and free.
- **Comment quoting:** several existing comments contain apostrophes; every write is state-checked, as `do_share` already does.
- **Column-level truth comes from the code.** `analysis/fast_ingest_ndh.py` and `analysis/backfill_flattened_columns.py` define what each `_*` column holds; the derived tables come from `analysis/org_endpoint_table.py` and `analysis/measures_parquet.py`.
- **Writing rules:** no em dashes, plain language, the anti-slop lint on the prose in the source.
- **License:** same as `ndh_quality/` (CC0-1.0), unless Gene says otherwise.

## Design

### The source

`analysis/ontology/ndh_ontology.yaml` holds what only this project knows:

- per shared table: the class it maps to (NDH profile canonical URL for the six resource tables, an AINPI class for `org_endpoint`, `org_endpoint_summary`, `measures`), a one-paragraph definition, and the table-level warnings now in `TABLE_COMMENTS`;
- per column: the FHIR path it is extracted from (for example `Practitioner.name` with the picking rule), its datatype, cardinality as stored (singular or pipe-joined), a short definition, and any rule (for example "first `official` name, else first not `old` or `maiden`, else first entry");
- per relationship: source column, target class, join expression (for example `pr._org_id = CONCAT('Organization/', o._id)`), and cross-release join guidance (Endpoint on `_address`, Location has no reliable key);
- AINPI concept pages that are not columns: release, regenerated ids, deterministic versus any-route endpoint reach, the FHI-84 address rule.

`analysis/build_ontology.py` reads the YAML plus the NDH STU1 package (downloaded once, pinned by version and checksum, cached under gitignored `analysis/data/`) and takes from the package what the IG states: profile names, descriptions, element cardinalities, reference target types.

`TABLE_COMMENTS` moves into the YAML, so table and column comments have one home. `databricks_publish.py` and `databricks_r2_migrate.py` read it from there.

### Output A: the Turtle file

- One `owl:Class` per NDH profile used (Practitioner, PractitionerRole, Organization, OrganizationAffiliation, Location, Endpoint, plus HealthcareService and InsurancePlan with no table) and per AINPI derived table.
- One `owl:DatatypeProperty` per column, one `owl:ObjectProperty` per relationship, with cardinality restrictions from the IG.
- Definitions as `rdfs:comment` / `skos:definition`; the NDH canonical as `rdfs:isDefinedBy`; the shared table and column names as annotations in the form `uc-knowledge-import-rdf` reads for a class-to-table and property-to-column mapping (to be confirmed by reading its importer on the `ontology` branch).
- Ontology IRI under `https://ainpi.dev/ontology/ndh`; versioned by the archive's newest release date and a semantic version.
- Listed in `manifest.json`.

### Output B: column comments

`analysis/build_ontology.py --comments` writes `analysis/ontology/column-comments.json` (table → column → text, each within the Unity Catalog comment limit). A new `--column-comments` step in `databricks_publish.py` applies it with `ALTER TABLE ... ALTER COLUMN ... COMMENT`, one statement per table where the warehouse allows it, state-checking each, to `workspace.ainpi` and then `ainpi_r2.ainpi` (credential swapped in and back). It then reads the schema back as an open-sharing recipient and fails if any column comment differs, the recipient-side equivalent of `verify_share_comments`.

### The notebook

A short section in `ainpi_archive_quickstart.py`: download `ainpi-ndh.ttl` from ainpi.dev, import it into Unity Ontology where available, and otherwise read the column comments with `DESCRIBE TABLE`. Republishing the listing goes through `marketplace_publish.py` and needs Gene's approval.

### Tests (pytest, offline)

- Every column of every shared table, as listed in the parquet schemas or the extractors, has exactly one entry in the YAML, and no entry names a column that does not exist.
- Every NDH element path named in the YAML exists in the STU1 package; every stored cardinality is consistent with the IG's (a pipe-joined column for a 0..* element, singular for 0..1).
- Every relationship's target is a defined class.
- The Turtle parses with rdflib, and a round trip keeps the class, property and restriction counts.
- No comment exceeds the length limit; none contains a 10-digit check-digit-valid number.
- `TABLE_COMMENTS` as read by the publish scripts equals the YAML's table comments.

## Calls made after the builder check (Claude, 2026-12-17)

- **Depth: the whole IG, not only the flattened columns.** Gene asked for the "full" ontology. Every element of the six NDH profiles (and HealthcareService, InsurancePlan) is generated from the STU1 package as a property mapped to its JSON path inside the `resource` column, including `qualification`, `telecom`, `Endpoint.connectionType`, `Organization.partOf` and the NDH extensions. Hand-written content is needed only for the flattened `_*` columns, the derived tables and the AINPI concept pages. The tests check every generated JSON path against the package.
- **Comments describe what the archive holds, release by release.** A column comment is one string for every `release_date`. Where partitions differ (for example `_family_name` and `_given_name` hold `name[0]` in partitions exported before 2026-12-14; organization `_state`, `_city` and `_address_line` hold `address[0]` in partitions exported before 2026-10-26), the comment states the current rule and names the releases that differ. The builder sets the per-partition facts from the export dates, not from memory. No reload.
- **Table names in the Turtle file are relative to the share** (`ainpi.practitioner`, the `shared_as` name). The notebook substitutes the recipient's catalog at import. Recipients who cannot import still get the column comments and can read the file as documentation.
- **CI checks against a committed schema snapshot** (`analysis/ontology/shared-schemas.json`), refreshed by a script that reads the parquet exports and the derived-table builders. A test fails if the YAML and the snapshot disagree.
- **Comments are re-applied automatically.** The load, `do_share` and `--clone` paths re-apply column comments the way `do_share` re-applies table comments, so a `CREATE OR REPLACE` or a reload cannot silently drop them. The recipient-side check runs after each.
- **Order of work: prove comments reach a recipient first.** Before Output B is built, one column comment is written on one shared table and read back as an open-sharing recipient. If it does not arrive, the fallback below applies.

## Left to the builder

- The exact annotation predicates the OSS importer reads for table and column mapping.
- Whether to use SHACL in addition to OWL cardinality restrictions.
- Column-comment length limit and whether one `ALTER TABLE` can set several column comments.
- Whether DEEP CLONE carries column comments from `workspace.ainpi` to `ainpi_r2.ainpi`.

## Decided by Gene (2026-12-17)

- **Approved:** warehouse runs to write column comments (about $0.10 to $0.50 a run: one test run, one full write, then one per release). Stop and ask if a run would pass $2.
- **Approved:** putting the read-write R2 credential (`ainpi-r2-credential`) on `ainpi-r2-location` for each write, then swapping back to `ainpi-r2-ro-credential` at once. The swap-back is part of the step and is checked by reading the location's credential name.
- **Approved:** republishing the Marketplace listing with the import section added to the quickstart notebook, through `marketplace_publish.py` with the consumer-side read-back.
- **Fallback if column comments do not reach recipients:** add a table `ainpi.column_dictionary` to the share, one row per (table, column) with the definition, the FHIR path, the cardinality and the releases a column differs in. It is generated from the same YAML as the comments, loaded whole like `measures` (one `CREATE OR REPLACE`), and shared under its own `shared_as` name. If comments do arrive, the table is not built.
