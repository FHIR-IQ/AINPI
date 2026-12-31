---
title: Changelog
last_updated: 2026-12-30
---

# Changelog

Changes to ainpi.dev pages, the API, the MCP server, the published data and the release archive, newest first. Each entry links to the page or the pull request. Live routes under `/api/npd/*` carry no stability promise; the static files under `/api/v1/` change shape only by moving to `/api/v2/`. The [API reference](/developer/api) describes the current shapes.

## December 2026

### 2026-12-30

- Corrected why Practitioner-to-Role specialty agreement read 9.1% in the 2026-05-08 release and 99.998% in 2026-08-20. We said CMS changed the role codes at 2026-08-20. Most of that change came at 2026-05-08, when 1,978,582 of 2,276,748 coded roles already carried NUCC taxonomy codes. Our check still translated them as Medicare codes, so identical codes counted as mismatches. The 9.1% stays in the file as published, marked not comparable. No measured number changed. [Finding](/findings/npi-taxonomy-correctness), [measures](/api/v1/measures.json), [source changes](/api/v1/source-changes.json)
- Updated H49 to the 2026-12-10 release. The CMS directory now links many payers to a provider directory: 491 of 786 payer organizations list an endpoint, 438 of them list at least one provider directory address, and 609 of the 610 payer directory addresses found are listed by a payer organization. In the 2026-10-07 release no payer organization listed an endpoint. The file adds link counts under `detail.payer_directory_classification.linkage` and a fifth chart bar; no field was removed. [Finding](/findings/ndh-payer-endpoint-coverage)
- Added a guide to working with the CMS provider directory: what each record means, queries to copy (Direct addresses included), current data checks, suggested improvements, other data sets to combine, AI agent setup and project ideas. [Guide](/developer/guide)

### 2026-12-23

- Added a link to the MCP server's Glama listing on the developer page. [MCP tools](/developer#mcp)

### 2026-12-22

- Updated the primer to list all eight resource types in the CMS directory file. It listed six, from before CMS added HealthcareService and InsurancePlan in the 2026-08-20 release. The share of endpoints that are messaging addresses is now the 2026-10-07 figure, 90.2%. [Primer](/primer)
- Fixed the referential integrity page, whose advice for each audience still described an earlier release. It said 97% of endpoints name no organization (90.4% in the 2026-10-07 release), that no reference is broken (841 are, all from endpoints), and that HealthcareService and InsurancePlan are missing (CMS added both in the 2026-08-20 release). The page's measured results were already current. [Finding](/findings/referential-integrity)
- Fixed the notes in all 51 state audit files (`/api/v1/states/<state>.json`). They said the five sample providers were missing from NPPES; the providers are sampled because their NPI was on the OIG exclusion list, as each row already said. The files also said about 3% of endpoints lead to an organization; they now give the published share of FHIR REST endpoints, 14.6% in the 2026-10-07 release. Each state page now links the samples to the OIG site as well as NPPES. No measured number changed. [States](/states)
- Fixed the status of 11 findings whose results were already published but which `/findings`, the MCP tool `list_findings` and the counts in `/api/v1/stats.json` still listed as pre-registered. The counts are now 35 published, 1 in progress and 7 pre-registered. No result changed. [Findings](/findings)
- Fixed the MCP tool `get_finding`, which said a published finding was only pre-registered when its file could not be read. A failed read is now a tool error. [MCP tools](/developer#mcp)
- Changed four MCP tools (`lookup_npi`, `search_practitioners`, `find_clinical_endpoints`, `get_record_issues`) to declare `openWorldHint: true`, because they read the live CMS directory API, and all but the search also read NPPES. What they return is unchanged. [MCP tools](/developer#mcp)
- Added `server.json`, a description of the AINPI MCP server in the MCP Registry's format, and the public key at `/.well-known/mcp-registry-auth` that lets the registry check who controls ainpi.dev. The server is listed there as `dev.ainpi/npd`, version 1.0.0. [MCP tools](/developer#mcp)
- Added a partner application at [/access](/access#partner), with the review steps and what partners agree to. Each application is reviewed by hand within 5 business days. An approved partner keeps its existing key, with partner limits, or receives a new one, and is listed on [/partners](/partners) only if it asked to be. [Partner with AINPI](/access#partner)
- Replaced the 14-day API trial with a free developer key at [/access](/access); `/trial` redirects there. The key has no end date and lapses after 90 days without use; signing in an MCP application or refreshing its token counts as use. Limits are 600 units a minute and 20,000 a day, roster batches of 25, and the key shares the self-serve daily pool and pauses with anonymous traffic when the daily ceiling trips. A live trial key becomes a developer key in place when its holder asks again from the same address. Each MCP tool now also carries its title at the top level, where some clients read it. [Developer access](/access)

### 2026-12-21

- Added a draft context engine package for the release archive in `databricks/context-engine/`, shaped after Databricks' published description of a Genie Context Engine. It holds 11 metric definitions, one per Directory Readings rule that is a measure, each with its business definition, calculation, source tables in `ainpi_r2.ainpi` and the rule id and version it comes from. It also holds 5 Unity Catalog metric view templates, not yet run against a warehouse, and 50 benchmark questions whose expected answers are copied from published files. For 10 of them the right answer is that the number was not measured for that release or cannot be told from the tables. It is an independent package, not a Databricks product, and it has not been tested inside Genie. [Pull request #305](https://github.com/FHIR-IQ/AINPI/pull/305)
- Added OAuth Client ID Metadata Documents to the MCP sign-in. An application can give an https address as its `client_id`, and AINPI reads its name and return addresses from the JSON document there instead of asking it to register. The authorization server metadata now says `client_id_metadata_document_supported: true`. Registration at `/api/oauth/register` is unchanged. A document may list a loopback (localhost) return address, as Claude Code's does; when a sign-in returns to one, the sign-in page warns that it will return to a program on this computer. [API reference](/developer/api)
- The MCP sign-in now applies two more rules for applications that sign in with a client metadata document. A token request from one that sends a non-empty client secret (as `client_secret` or in a Basic header) or a client assertion is refused with `invalid_client`, because these applications are public clients. If AINPI fetches a document at a later sign-in and it names a `client_id` other than its own address, AINPI revokes every token it issued to that application and spends its unused codes. Registered applications are unchanged. [API reference](/developer/api)

### 2026-12-20

- Changed the signed-in MCP endpoint `/api/account/mcp` to leave out `report_interaction` and `get_interaction_report`, which answer only an NPD MCP working group key. Both stay on `/api/mcp`, where working-group members already connect. [MCP tools](/developer#mcp)
- Changed the privacy policy (version 0.9.0) to cover the MCP server and its OAuth sign-in: what reaches the server, what it keeps and for how long, which tools send an NPI or a name to which public service, and what logs hold. [Privacy policy](/privacy)
- Changed the rate limit of the OAuth token endpoint `/api/oauth/token` from 60 requests a minute per IP address to 10 a minute per sign-in and 1,200 a minute for all sign-ins together. Requests whose code or refresh token matches nothing are still limited to 60 a minute per IP address, plus 600 a minute in all, and no longer count against real sign-ins from the same address. A hosted client sends every user's requests from a few shared addresses, so a per-IP limit capped all its users together. [API reference](/developer/api)
- Changed `/api/npd/validation` to report the release the warehouse holds (2026-10-07) and compare it with the row counts recorded when that release was loaded. It had kept the 2026-05-08 date and counts. The answer adds `expected_counts`, which says what `expected` is. The `ndh` source note in `/api/provider-search` also names the current release. [API reference](/developer/api)
- Added an OpenAPI 3.1 description of the public API at `/api/v1/openapi.json`, a rendered reference at `/developer/api`, `llms.txt`, and this changelog. [API reference](/developer/api)
- Changed `/api/npd/search?npi=` to count CMS's raw FHIR records instead of returning them (`cms.raw_records: "omitted"` with `*_omitted` counts). `include=cms` with an API key returns them, charged one unit per started 256 KB. [Pull request #278](https://github.com/FHIR-IQ/AINPI/pull/278)
- Changed the profile's Download menu to fetch the full-record JSON when clicked, which took 2.0 MB out of a 2.5 MB page for a person linked to 63 organizations. [Pull request #277](https://github.com/FHIR-IQ/AINPI/pull/277)
- Fixed the MCP tool `get_state_audit`, which refused every state. [Pull request #288](https://github.com/FHIR-IQ/AINPI/pull/288)
- Changed the site to Next.js 15.5 and React 19.2. [Pull request #286](https://github.com/FHIR-IQ/AINPI/pull/286)
- Removed the pages and routes left from the project this repository started as: `/magic-scanner`, `/login`, `/dashboard`, `/demo`, `/audit-log`, `/providers/new`, `/api/providers`, `/api/auth/*`, `/api/practitioners/me`, `/api/practitioner-roles`, `/api/demo/*` and `/api/magic-scanner`. Use `/npd` and `/provider/<npi>` instead. [Pull request #289](https://github.com/FHIR-IQ/AINPI/pull/289)

### 2026-12-19

- Added Directory Readings at `/readings` and `/readings/<release>`: open data-quality rules run against every archived release, one table with releases across. [Directory Readings](/readings)
- Fixed the H27 count of social security numbers in CMS's files: 42 records in the 2026-04-09 release and 36 in 2026-05-08, corrected from 46 and 41. The earlier rule counted 5 records in each release whose only match was an international fax number, and in 2026-04-09 it missed one license value. [Finding](/findings/pii-exposure-ndh)
- Changed the release archive to remove social security numbers from the 2026-05-08 practitioner records, and to remove them on every future load. [Release archive](/archive)
- Added the MCP tool `check_medicare_enrollment`, and Medicare enrollment files and the NPPES deactivation report to roster verification. [MCP tools](/developer#mcp)
- Added fields CMS's own provider page shows to the profile: Medicare specialty codes, previously listed affiliations, role start dates and endpoints per affiliated organization. [Pull request #265](https://github.com/FHIR-IQ/AINPI/pull/265)
- Added fact chips, a source line per row and a release timeline to the profile. [Pull request #260](https://github.com/FHIR-IQ/AINPI/pull/260)
- Added pre-registrations for H57 (NPPES record agreement), H58 (staleness check) and H59 (unresolved references). [Findings](/findings)
- Changed the archive page to list five archived releases. [Release archive](/archive)
- Fixed every page declaring the homepage as its canonical URL. [Pull request #266](https://github.com/FHIR-IQ/AINPI/pull/266)

### 2026-12-18

- Added six MCP tools: `search_practitioners`, `check_exclusions`, `find_clinical_endpoints`, `get_record_issues`, `get_endpoint_capabilities` and `check_payer_directory_listing`. [MCP tools](/developer#mcp)
- Added Medicare enrollment facts to the profile from six CMS public files, each with its own date. [Pull request #257](https://github.com/FHIR-IQ/AINPI/pull/257)
- Added hospitals, Medicare patients, county context and hospital facts to the profile. [Pull request #254](https://github.com/FHIR-IQ/AINPI/pull/254)
- Changed the exclusions index to the SAM.gov extract of 2026-12-17. [Pull request #255](https://github.com/FHIR-IQ/AINPI/pull/255)
- Added a provider search box to the homepage and cut the main navigation to six items. [Pull request #249](https://github.com/FHIR-IQ/AINPI/pull/249)
- Added a summary, a fix card, a section nav and downloads to the profile. [Pull request #250](https://github.com/FHIR-IQ/AINPI/pull/250)
- Fixed two moved USDA ERS links on the rural health pages. [Rural health](/rural-health)

### 2026-12-17

- Added an ontology of the archive's tables and columns, `ainpi-ndh.ttl`, and column comments on the shared tables. [Pull request #247](https://github.com/FHIR-IQ/AINPI/pull/247)

### 2026-12-15

- Added provider profiles at `/provider/<npi>`, a rebuilt search at `/npd`, and a record check with one row per fact. `/api/npd/search` changed shape for profiles and for name, place and specialty searches. [Provider search](/npd)

### 2026-12-14

- Changed the practitioner name columns to read the record's official name rather than the first name listed. [Pull request #240](https://github.com/FHIR-IQ/AINPI/pull/240)
- Added a live NPPES cross-check to the profile. [Pull request #242](https://github.com/FHIR-IQ/AINPI/pull/242)
- Added the NPPES current name to the profile heading when the record lists it. [Pull request #243](https://github.com/FHIR-IQ/AINPI/pull/243)
- Added an article on former names presented as current in the directory. [Article](/articles/former-names-presented-as-current)

### 2026-12-13

- Added the 2026-12-10 release to the archive. [Release archive](/archive)
- Fixed `HEAD` requests to the MCP endpoints, which timed out; they now answer 405. [Pull request #235](https://github.com/FHIR-IQ/AINPI/pull/235)

### 2026-12-10

- Added the Endpoint Feedback track to the connectathon page, with the results of an asynchronous test run. [Connectathon](/connectathon)
- Added an agent skill for filing reports to the proposed NPD Endpoint Feedback API. [Pull request #222](https://github.com/FHIR-IQ/AINPI/pull/222)
- Added an exploratory count of endpoint links in both directions on the 2026-12-09 release, with a dated note on H50. H50's own figures stay on the 2026-10-07 release. [Finding](/findings/endpoint-org-linkage)

### 2026-12-09

- Added an article on what a provider record is made of. [Article](/articles/what-a-provider-record-is-made-of)
- Added the provider-data agent skills to the Databricks Marketplace. [Pull request #219](https://github.com/FHIR-IQ/AINPI/pull/219)

### 2026-12-08

- Added provider-data agent skills as a Claude Code plugin (`/plugin install provider-data-skills@ainpi`). [Agent skills](/developer#skills)
- Added an exploratory reading of which NDH elements can carry the data CMS-4214-P asks for, on the 2026-12-02 release. [Pull request #215](https://github.com/FHIR-IQ/AINPI/pull/215)
- Changed the NPD MCP page to say the report sandbox is not the CMS Endpoint Feedback API. [NPD MCP](/npd-mcp)

### 2026-12-07

- Added the pre-registration of H56, payer endpoint seed coverage. [Findings](/findings)

### 2026-12-02

- Fixed the Databricks page's statement about CMS regenerating ids between releases. [AINPI on Databricks](/databricks)

## November 2026

### 2026-11-24

- Changed the newsletter to one list, on Substack. [Subscribe](/subscribe)

### 2026-11-23

- Added tool annotations to the MCP server and a data-handling statement. [Pull request #206](https://github.com/FHIR-IQ/AINPI/pull/206)

### 2026-11-22

- Added roster verification (`POST /api/v1/roster/verify` and the MCP tool `verify_roster`) and OAuth sign-in for the MCP server at `/api/account/mcp`. [API reference](/developer/api)
- Added a self-serve 14-day API trial. [Trial](/trial)
- Added the report sandbox (`/api/v1/interaction-reports`, `report_interaction`, `get_interaction_report`), the MCP tool `search_organizations`, and test keys for working-group participants. [NPD MCP](/npd-mcp)
- Fixed two metric labels on the homepage landscape. [Pull request #195](https://github.com/FHIR-IQ/AINPI/pull/195)

### 2026-11-19

- Added the NPD MCP working group page, with the tool goals sent to CMS and a sign-up form. [NPD MCP](/npd-mcp)

### 2026-11-18

- Added the 2026-11-03 release to the archive, and a daily copy of each release's raw files while CMS serves it. [Release archive](/archive)

### 2026-11-07

- Added `/networks`, a guide to US health data exchange networks by use case. [Networks](/networks)

### 2026-11-03

- Added `ndh_quality`, open data-quality rules (CC0), and their first results in `dq-results.json` for the 2026-08-20 and 2026-10-07 releases. [Directory Readings](/readings)

## October 2026

### 2026-10-26

- Changed organization state, city and address to read the physical address instead of the first address listed, which is often a billing address. Pennsylvania figures that depend on it were regenerated. [Pull request #190](https://github.com/FHIR-IQ/AINPI/pull/190)
- Added an article on pharmacies in the National Directory. [Article](/articles/pharmacies-in-the-national-directory)

### 2026-10-24

- Added removal requests for an individual provider's page. [Request removal](/privacy/remove)

### 2026-10-22

- Fixed the CMS-4214-P comment links to point at the working regulations.gov docket. [Pull request #186](https://github.com/FHIR-IQ/AINPI/pull/186)

### 2026-10-18

- Fixed the § 6220 claims on the REAL Health Providers Act page against the enrolled bill text. [REAL Health Providers Act](/real-health-providers)

### 2026-10-17

- Fixed the 2026-10-14 update's statements on insurer directories, the test directory and Pennsylvania endpoint reach. [Report](/reports/2026-10-14-update)

### 2026-10-16

- Added a same-method comparison of Pennsylvania endpoint reach on the 2026-08-20 and 2026-10-07 releases. [Pull request #183](https://github.com/FHIR-IQ/AINPI/pull/183)
- Fixed H49 to classify payer directory addresses by host as well as by path. [Pull request #182](https://github.com/FHIR-IQ/AINPI/pull/182)
- Fixed the health-system table on the Pennsylvania connectivity ledger: endpoints are now counted at every tier, and each clinician once. [Connectivity ledger](/states/pa/connectivity)
- Added the measure series as a table in the Databricks share. [Pull request #177](https://github.com/FHIR-IQ/AINPI/pull/177)

### 2026-10-13

- Changed the warehouse and the findings computed on the directory to the 2026-10-07 release, and published the 2026-10-14 update. [Report](/reports/2026-10-14-update)
- Added `measures.json`, the measure series across releases. [Pull request #168](https://github.com/FHIR-IQ/AINPI/pull/168)
