# AINPI

Open audit of the CMS National Provider Directory (NPD) public use files.

**Live:** <https://ainpi.dev>

> **Work in progress.** AINPI is research and educational work. Data may be
> incomplete, stale, or wrong. Verify every number against primary sources
> before any business or clinical decision. The [`/insights`](https://ainpi.dev/insights)
> page carries the full provenance analysis.

## What it does

CMS publishes the National Provider Directory as FHIR R4 NDJSON files at
[directory.cms.gov](https://directory.cms.gov/) and serves only the newest
release. The BigQuery warehouse holds the 2026-10-07 release (24.8M records
across Practitioner, PractitionerRole, Organization, OrganizationAffiliation,
Location and Endpoint). AINPI does four things with it.

1. **Ingests** the dataset into BigQuery and runs pre-registered findings.
   Some audit the directory itself. Others cross-check it against federal
   claims data: Medicaid spending, Medicare Part B and Part D, Open Payments,
   DMEPOS, and nursing-home ownership. The catalog, with each finding's status,
   is at [/findings](https://ainpi.dev/findings).
2. **Publishes** every result as a static JSON file on a stable URL, with the
   null hypothesis and denominator registered before the numbers land.
3. **Cross-audits** federal exclusion lists (OIG LEIE and SAM.gov) against the
   directory. This closes 3 of the 4 federal database checks in 42 CFR
   455.436. SSA-DMF stays restricted-access.
4. **Archives** every release it catches (2026-05-08, 2026-08-20, 2026-10-07,
   2026-11-03 and 2026-12-10) as Delta tables on Databricks, shared over
   OpenSharing (formerly Delta Sharing). See
   [/databricks](https://ainpi.dev/databricks).

Each finding states what was measured, what it does not cover, and how to
reproduce it. Where a result contradicts the registered prior, the page says so.

## Following new findings

New and updated findings appear on [/findings](https://ainpi.dev/findings) and
in the RSS feed at [/feed.xml](https://ainpi.dev/feed.xml).

## Pages

| Path | What it is |
|---|---|
| [`/`](https://ainpi.dev/) | Landscape treemap. Every state and specialty cell scored on 6 audit dimensions. |
| [`/map`](https://ainpi.dev/map) | US choropleth of federally-excluded NPIs per state. |
| [`/findings`](https://ainpi.dev/findings) | Every finding. Each registers its null hypothesis and denominator before numbers drop. |
| [`/readings`](https://ainpi.dev/readings) | Directory Readings: the same rules measured on each CMS release, side by side. |
| [`/npi`](https://ainpi.dev/npi) | Per-NPI report cards for the high-risk cohort, with primary-source verify links. |
| [`/states`](https://ainpi.dev/states) | Per-state audit slices. All 50 states and DC. |
| [`/for-state-medicaid`](https://ainpi.dev/for-state-medicaid) | Per-state pages written for Medicaid CMOs. Count and action first. |
| [`/methodology`](https://ainpi.dev/methodology) | Versioned methodology: DAMA DMBOK mapping, L0 to L7 scoring, reproduction commands. |
| [`/data-sources`](https://ainpi.dev/data-sources) | Every dataset AINPI ingests, considers, or rejects, with license and refresh cadence. |
| [`/developer`](https://ainpi.dev/developer) | API reference, code samples, and the MCP server. |
| [`/data-quality`](https://ainpi.dev/data-quality) | D3 dashboard: choropleth, sankey, knowledge graph, drill-down, validation. |
| [`/insights`](https://ainpi.dev/insights) | Provenance and variance analysis against published org numbers. |
| [`/provider-search`](https://ainpi.dev/provider-search) | Live cross-source search across the NDH, NPPES, and 4 payer FHIR directories. |
| [`/npd`](https://ainpi.dev/npd) | Provider search by NPI, name, specialty and place. No login. |
| `/provider/<npi>` | One provider's record checked against CMS, NPPES, the exclusion lists and Medicare's public files. |
| [`/networks`](https://ainpi.dev/networks) | Health data networks by use case and state, each with a primary source. |
| [`/databricks`](https://ainpi.dev/databricks) | The release archive on Databricks: architecture, tables, quickstart. |
| [`/access`](https://ainpi.dev/access) | Free self-serve developer key, which lapses after 90 days unused, and the partner application. |
| [`/npd-mcp`](https://ainpi.dev/npd-mcp) | NPD MCP working group: tool goals and sign-up. |

## Public URL contract

Static JSON, CDN-cached, safe to depend on across releases:

- [`/api/v1/manifest.json`](https://ainpi.dev/api/v1/manifest.json) discovery
  index: every finding and state URL, plus AI-agent tool schemas
- [`/api/v1/stats.json`](https://ainpi.dev/api/v1/stats.json) site-wide
  counters, methodology version, commit SHA
- `/api/v1/findings/<slug>.json` one per finding
  ([types](./frontend/src/lib/api-v1-types.ts))
- `/api/v1/states/<state>.json` per-state slice, 50 states and DC

Breaking changes bump the path to `/api/v2/`. The shape never changes in place.

The full API reference is at <https://ainpi.dev/developer>.

An MCP server at `https://ainpi.dev/api/mcp` exposes 17 tools: findings and
state audits (`list_findings`, `get_finding`, `get_state_audit`,
`check_npi_cohort`), provider and organization lookup (`lookup_npi`,
`lookup_organization`, `search_organizations`, `search_practitioners`),
per-provider checks (`check_exclusions`, `check_medicare_enrollment`,
`get_record_issues`, `find_clinical_endpoints`, `get_endpoint_capabilities`,
`check_payer_directory_listing`), roster verification with an API key
(`verify_roster`), and the working group's report sandbox
(`report_interaction`, `get_interaction_report`). The list is defined in
[`frontend/src/lib/mcp-server.ts`](./frontend/src/lib/mcp-server.ts).

## Open data

The release archive holds five NDH releases (2026-05-08, 2026-08-20,
2026-10-07, 2026-11-03, 2026-12-10), flattened with the same extraction logic
as the BigQuery tables, so numbers reproduce. directory.cms.gov serves only the
latest release, so the archive is the only way to diff one release against
another. Access is described at [/archive](https://ainpi.dev/archive) and
[/databricks](https://ainpi.dev/databricks). Worked DuckDB examples that reproduce published
findings live in [`examples/duckdb/`](./examples/duckdb).

## What is in this repo

```text
frontend/          Next.js 15 app: routes, API, charts, tests
analysis/          Python compute scripts, one per finding, output to /api/v1
crawler/           FHIR endpoint liveness crawler
docs/methodology/  Versioned methodology, rendered at /methodology
docs/reports/      Release updates, rendered at /reports/<slug>
docs/articles/     Long-form articles, rendered at /articles/<slug>
examples/duckdb/   SQL that reproduces published findings against the parquet
.github/           CI, CodeQL, secret scanning, weekly refresh, release
```

## Architecture

```text
       ┌────────────────────────────────┐
       │ directory.cms.gov              │
       │ manifest.json to 8 NDJSON.zst  │
       └──────────────┬─────────────────┘
                      │ analysis/fast_ingest_ndh.py
                      ▼
       ┌────────────────────────────────┐
       │ BigQuery (cms_npd dataset)     │
       │ resource:JSON + _* flat fields │
       │ 6 tables + 5 analytics views   │
       └──────┬─────────────────────┬───┘
              │                     │
  analysis/   │                     │ scripts/sync-bq-to-supabase.ts
  h*.py       │                     │
              ▼                     ▼
       ┌──────────────┐     ┌──────────────────┐
       │ static JSON  │     │ Supabase Postgres│
       │ /api/v1/*    │     │ Prisma ORM       │
       │ on Vercel    │     │ pre-agg metrics  │
       └──────┬───────┘     └──────────────────┘
              │
              ▼
       ┌────────────────────────────────┐
       │ React + D3, static pages       │
       └────────────────────────────────┘
```

**Why this split.** BigQuery holds 40 GB of FHIR JSON for under $1 a month and
every query runs under a hard byte cap. Findings compute offline and publish as
static JSON, so most page views never trigger a paid query. The live search and
provider routes do query, under byte caps and rate limits. Supabase holds
pre-aggregated metrics, API keys, rate-limit counters and removal requests.

## Quickstart

```bash
cd frontend
npm ci
cp .env.example .env.local   # fill in Supabase + GCP values
npx prisma generate
npm run dev                  # http://localhost:3000
```

To reload the warehouse, which is only needed when CMS publishes a release:

```bash
python analysis/fast_ingest_ndh.py --print-manifest-only   # check for a new release
python analysis/fast_ingest_ndh.py                         # download and load
npm run bq:sync                                            # aggregate to Supabase
```

Several database tables must be created from the SQL files in
`frontend/prisma/sql/`, never with `prisma db push`; see
[DATABASE_SETUP.md](./DATABASE_SETUP.md).

## Testing

```bash
cd frontend
npm run test                       # Vitest unit tests
npm run test:e2e                   # Playwright
python3 -m pytest analysis/tests/  # from the repo root: analysis unit tests
```

## Documentation

- [CLAUDE.md](./CLAUDE.md) architecture and developer reference
- <https://ainpi.dev/developer> API reference
- [DATABASE_SETUP.md](./DATABASE_SETUP.md) Supabase, Prisma, and BigQuery setup

## Sibling repositories

| Repo | Scope |
|---|---|
| [`FHIR-IQ/ainpi-probe`](https://github.com/FHIR-IQ/ainpi-probe) | FHIR endpoint liveness crawler (L0 to L7). Runs separately from the site so operators can audit the code that hits their endpoints. |
| [`FHIR-IQ/ainpi-examples`](https://github.com/FHIR-IQ/ainpi-examples) | Python and DuckDB examples for the `/api/v1/*` contract. |

## Key references

- [CMS National Provider Directory](https://directory.cms.gov/)
- [HTE Data Release Specifications](https://github.com/ftrotter-gov/HTE_data_release_specifications)
- [NDH FHIR IG STU1 v1.0.0](https://hl7.org/fhir/us/ndh/STU1/), the published
  spec. The [STU2 CI build](https://build.fhir.org/ig/HL7/fhir-us-ndh/) tracks
  upcoming changes and is not a stable reference.
