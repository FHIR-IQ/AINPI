# Provider directory context engine (draft)

This folder packages AINPI's work on the CMS National Provider Directory (NDH)
in the shape Databricks describes for a Genie Context Engine. That shape has
four parts: a reference ontology with metric definitions, a mapping of those
metrics onto a customer's tables, benchmark questions with expected answers,
and the skills and data connections an agent needs.

It is an independent AINPI package, shaped after Databricks' published
description in its 10 December 2026 post on Genie for Financial Services
(<https://www.databricks.com/blog/genie-for-financial-services>). It is not a
Databricks product, and nothing here is produced, reviewed or endorsed by
Databricks, CMS or the NPD team. **Nothing in it has been tested inside Genie,
and none of the metric view templates has been run against a warehouse.**

It lives under `databricks/` because the parts it reuses are already there
(the nine agent skills in `databricks/skills/` and the metric views in
`databricks/metric_views/`), and because everything in it targets Unity
Catalog. Its templates are kept out of `databricks/metric_views/` on purpose:
`analysis/databricks_metric_views.py --create` creates every file in that
folder, and these have not been run.

## The four parts, mapped

| Context Engine part (Databricks' description) | What AINPI has | Status |
| --- | --- | --- |
| 1. Industry definitions and metrics, each with its calculation and business definition | The NDH ontology, `analysis/ontology/ndh_ontology.yaml`, built by `analysis/build_ontology.py` into Unity Catalog column comments and the OWL file `ainpi-ndh.ttl`. Eleven metric definitions in `metrics/`, one per Directory Readings rule that is a measure, each naming the CC0 `ndh_quality` rule id and version it comes from. | Built. The ontology is live on the shared tables; the metric definitions are new. |
| 2. Mapping to the customer's own tables by a Genie Code installation skill that builds metric views | Five metric view templates (YAML 1.1) in `metric_views/`: four over the archive's resource tables and one over `directory_readings`. | Templates written, not run. No installation skill exists; see "Not built". |
| 3. Benchmark questions with expected answers, run before go-live | 50 questions in `benchmarks/questions.yaml` (and `questions.csv`), 10 of them refusals, each with the published file and key its answer was copied from. `analysis/tests/test_context_engine.py` fails when a published value changes. | Built. Not yet run against an agent. |
| 4. Skills and data connections, plus a configured Genie Agent | Nine agent skills (`databricks/skills/`), the AINPI MCP server (`https://ainpi.dev/api/mcp`), the release archive shared as `ainpi_r2.ainpi` over OpenSharing (formerly Delta Sharing) and the Marketplace listing, and the Genie space spec in `analysis/databricks_genie.py`. | Built separately. Not packaged together as a Genie Agent. |

## Contents

```text
databricks/context-engine/
├── README.md
├── metrics/          one YAML per measure (11)
├── metric_views/     Unity Catalog metric view templates (5), not yet run
└── benchmarks/       questions.yaml (source of truth) and questions.csv (generated)
```

### Metric definitions (`metrics/`)

One file per `ndh_quality` rule that has a numerator and a denominator and is a
measure: `endpoint-org-linkage`, `fhir-rest-endpoint-share`,
`npi-check-digit`, `organization-coded-type`, `payer-directory-endpoints`,
`payer-directory-path-signal`, `practitioner-phone-reachability`,
`role-references-resolve`, `role-specialty-agreement`, `ssn-exposures` and
`unresolved-references`. `endpoint-types-present` is left out: it is a
pipeline control (both connection types present, 2 of 2), not a measure.

Each file gives the business definition and the numerator, denominator,
control and verdict. It names the source tables and columns in
`ainpi_r2.ainpi` and the release grain: one value per `release_date`, never
added across releases. It also says where the published readings are and
lists the caveats that change how a number may be read.
The rule id and version are tested against every live row of
`frontend/public/api/v1/dq-results.json`, so a rule version bump without an
update here fails the test.

### Metric view templates (`metric_views/`)

Four rules are written in Spark SQL over the resource tables, each in its own
template, not yet compared with the rule's DuckDB SQL: `fhir_rest_endpoint_share`, `endpoint_org_linkage`,
`organization_coded_type` and `role_references_resolve`. Each measure comment
says which Directory Readings value it must equal, which is the acceptance
test once a template is run.

The other seven rules do not translate yet. Some use DuckDB list functions;
the payer rules use a Python classifier and InsurancePlan contract IDs, which
the archive does not hold. A template for `ssn-exposures` would pattern-match
identifier values in a customer's workspace. These seven use
`directory_readings.yaml`, which reads the published readings rather than
recomputing them.

The templates name `ainpi_r2.ainpi`, the catalog the share is served from. A
consumer's catalog has whatever name they gave it at install.

### Benchmark questions (`benchmarks/`)

Fifty questions written for three audiences (a payer network team, state
Medicaid program staff, a researcher), covering release sizes, Directory
Readings values, endpoint linkage (H50, H51), role coverage (H54), SSN
exposures (H27, corrected counts), exclusions (H24, H25) and id stability
across releases. Every expected answer was copied from a file already
published under `frontend/public/api/v1/`; none was computed for this
package.

Ten are refusals: the right answer is "not measured for that release" or
"cannot be told from these tables". Examples: a count of locations removed
between two releases (Location ids were reminted and Location has no reliable
key), a release that was never archived, role coverage for a state other than
Pennsylvania, and endpoint liveness for a release the probe did not cover.

`answerable_from` says where an agent can find each answer: the archive
tables, `directory_readings`, `measures`, a published finding (the exclusion
lists and the H54 category split are not in the archive), or nowhere.

To regenerate the CSV after editing the YAML:

```bash
python3 analysis/build_context_engine.py          # writes questions.csv
python3 analysis/build_context_engine.py --check  # fails if stale
python3 -m pytest analysis/tests/test_context_engine.py -q
```

Thirteen questions carry `volatile: true` because `weekly-refresh.yml`
rewrites the file they cite: `stats.json`, `measures.json` and the H24, H25
and H27 finding files (`REFRESH_WRITTEN` in `analysis/build_context_engine.py`).
That workflow pushes to main without running pytest. When one of these values
changes, the test skips the question and names the question, the file, the
old and new value and the fix, so main does not fail on the next unrelated
pull request. A changed value on any other question fails the test.

Refresh step, after each weekly refresh (or any reload):

```bash
python3 analysis/build_context_engine.py --check
```

It prints every stale answer, volatile or not, and exits 1 while any remains.
Update `source.value` and `expected_answer` in `benchmarks/questions.yaml` to
the new published value, run `python3 analysis/build_context_engine.py` to
rewrite the CSV, and run `--check` again until it exits 0. If the workflow
starts running a new script, the test fails until that script is added to
`REFRESH_SCRIPTS` and, when it writes a cited file, that file to
`REFRESH_WRITTEN`.

## Installing it (as intended, untested)

1. Install the AINPI release archive listing from Databricks Marketplace, which
   creates a catalog from the share. The metric views need the tables in Unity
   Catalog; a recipient reading through the open-sharing Python client cannot
   create them.
2. In each file under `metric_views/`, replace `ainpi_r2.ainpi` with the
   catalog and schema created at install, then run
   `CREATE OR REPLACE VIEW <your_catalog>.<your_schema>.<name> WITH METRICS LANGUAGE YAML AS $$ <file body> $$`
   in a schema you own. Creating a view runs no scan. Whether a metric view can
   be created over tables in a shared catalog has not been tried.
3. For each base-table view, query one release and compare it with
   `directory_readings` for the same rule and release:

   ```sql
   SELECT Release, MEASURE(`FHIR REST Endpoint Share`)
   FROM <your_catalog>.<your_schema>.fhir_rest_endpoint_share
   WHERE Release = '2026-10-07'
   GROUP BY ALL
   ```

   A view that does not reproduce the reading is wrong until shown otherwise.
   Each query scans the resource tables for the releases asked about; always
   filter on Release.
4. Create a Genie space over the views, `directory_readings` and `measures`,
   with the general instructions from `analysis/databricks_genie.py`. Ask each
   benchmark question and compare the answer with `expected_answer`, including
   the refusals.
5. Install the agent skills from `databricks/skills/` and, for single-provider
   lookups and exclusion checks, connect the MCP server.

## Not built

- **A Genie Code installation skill.** Databricks describes a skill that maps
  each metric to the customer's columns and has a domain expert approve the
  mapping. For a consumer of the AINPI archive the mapping is a catalog
  rename. Mapping onto a customer's own provider tables (a payer's roster or a
  credentialing system, not the NDH) is the real work and is not designed.
- **Spark SQL versions of seven rules.** Until they exist, those metrics are
  read from `directory_readings` rather than computed on the customer's tables.
- **A Genie Agent.** The Genie space spec exists; nothing has been packaged or
  deployed as a Genie Agent, and Genie One has not been tried.
- **Any run inside Genie or against a warehouse.** No template has been
  created, no benchmark question has been asked of an agent, and no cost has
  been measured.

## What testing inside Genie would need

A Databricks workspace with access to Genie for Industries, or at least to
Genie Code and Genie spaces, with the AINPI listing installed. A SQL warehouse
to create the views and answer the questions, which is paid warehouse time. A
person to review the mapping and mark each benchmark answer right or wrong,
refusals included. If the
healthcare and life sciences edition defines its own package format for
Context Engines, this folder would need converting to it.

## Rules this package keeps

- Directory Readings are measurements of one release. They are never scores,
  grades or rankings, and they are never compared across rule versions.
- No individual provider's NPI or name appears anywhere in the package.
- Every number is a copy of a published value, with the file and key it came
  from.
