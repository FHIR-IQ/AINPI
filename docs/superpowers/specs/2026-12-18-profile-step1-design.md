# Profile step 1: Medicare enrollment facts, digital contact, presentation, MCP tools, watch alerts

Date: 2026-12-18. Requested by Gene ("start step 1, add the four CMS enrollment files", then "do 2 3 4 5") from the roadmap in the private research of the same date. Builds on the enrichment spec `2026-12-17-search-front-door-and-profile-story-design.md` and on PR #254 (enrichment shards on R2), #255 (SAM refresh) and #256 (owner groups).

## Why

A provider profile already shows the CMS directory record against NPPES, the exclusion lists and endpoint reach. Credentialing, billing and roster teams ask four more questions every day that CMS answers in small public files keyed by NPI: can this clinician order or refer in Medicare, have they opted out, when is their revalidation due, and was this NPI deactivated. CMS also publishes a list of providers with no digital contact information in NPPES, which is this project's own subject. Presentation changes make the existing facts faster to read, MCP tools give agents the same answers, and watch alerts are the first thing an organization would come back for.

## Global rules (every part)

- Three states. Each source is found, none or not checked. A source missing from the build, older than its age limit, or unreadable is "not checked" with its reason, never "none".
- Every fact names its source and the source's own date, never a build or generation time.
- No score, rank, "verified" or "clear". Wording is "listed in X dated Y" or "not in X dated Y".
- Never imply CMS, HHS, NCQA or a payer produced or endorsed AINPI.
- Suppression first: a removed NPI is never looked up, watched or returned.
- Cost: no new paid service. R2 and static files; BigQuery only on cluster keys under the existing caps; live third-party calls only where already allowed, with `withDeadline`.
- Synthetic check-digit-valid NPIs in tests. No em dashes in copy. Plain words.

## Part A: four enrollment files and the digital contact list (one PR)

### Sources, added to `analysis/build_provider_enrichment.py`

| Key | File | Resolved from | Shard field |
| --- | --- | --- | --- |
| `order_referring` | Order and Referring (data.cms.gov, about twice weekly) | data.json title | `or`: object of booleans `b` Part B, `d` DME, `h` home health, `p` power mobility, `s` hospice |
| `fiss_attending` | FISS Attending and Rendering (same family) | data.json title | `ar`: 1 |
| `opt_out` | Opt Out Affidavits (monthly) | data.json title | `oo`: `{start, end, order_refer}`; address never stored |
| `revalidation` | Revalidation Due Date List (monthly) | data.json title | `rv`: list of `{due, state, type}`, `due` an ISO date or `"TBD"` |
| `deactivated` | NPPES Deactivated NPI Report (monthly xlsx, download.cms.gov/nppes) | newest file named on `NPI_Files.html` | `dx`: deactivation date |
| `no_digital_contact` | Public Reporting of Missing Digital Contact Information (quarterly) | data.json title | `ndc`: 1 |

Each source gets required header columns, a row floor and a parsed floor at 0.9 x the measured count, the same as the existing sources. The xlsx reader is `openpyxl`, added to the refresh workflow's install line. URLs are resolved from catalogs, never hardcoded, because they rotate.

### Age limits (new)

These files change often, so an old copy is worse than none. The reader treats a source as not checked when its `as_of` is older than: order_referring and fiss_attending 30 days; opt_out, revalidation and deactivated 60 days; no_digital_contact 150 days. The sentence says why: "Our copy of <file> is from <date>, too old to rely on." `provider-enrichment-refresh.yml` gains a weekly schedule (Monday 07:00 UTC) in addition to dispatch, which keeps every source inside its limit at $0 (R2 writes stay far inside the free tier).

### Profile

- New Context section "Medicare enrollment", after Hospitals for individuals and first for organizations. Rows (individuals): Ordering and referring (which of the five it may order or refer, or "Not on Medicare's Order and Referring file dated D: Medicare does not list this NPI as eligible to order or refer"), Attending or rendering on hospital claims, Opt-out ("Opted out of Medicare from S to E; may still order and refer: yes/no", or "Not on the opt-out list dated D"), Revalidation ("Due D for the PA enrollment", or "Enrolled; CMS sets a due date only within six months, so none is listed yet", or "Not on the revalidation list dated D"). Organizations show revalidation only.
- Summary: an opt-out adds ", opted out of Medicare from S to E per CMS's opt-out list (Month YYYY)". Nothing else from Part A enters the summary.
- Deactivation: when NPPES returns no record and the deactivated report lists the NPI, the identity row says "NPPES deactivated this NPI on D (NPPES Deactivated NPI Report, Month YYYY)" with verdict Problem, instead of reading as absent. When the report is unread or too old, today's wording stays.
- Digital contact: the endpoints section adds "CMS lists this NPI on its public report of providers with no digital contact information in NPPES (Qn YYYY)." when `ndc` is set, and the fix card gains "Add a Direct address or FHIR endpoint in NPPES" with the NPPES link. When the NPI has a Direct address or endpoint in AINPI's data and is still on the list, say both: the list is CMS's reading of NPPES, not of the CMS directory.
- `/data-sources` entries, `PARITY_GAPS` review, CLAUDE.md paragraph, run doc with measured counts.

## Part B: profile presentation (one PR, after A)

All from data already on the page:

1. A strip of fact chips under the summary, one per record-check row that is Problem, Review or Not checked, each linking to its row.
2. The source and its date printed on every record-check row without expanding.
3. A field checklist ("On the record" / "Missing" / "Where to add it") for the fields a directory user looks for: specialty, practice address, phone, a Direct address or FHIR endpoint, an organization affiliation, accepting new patients. No meter, percentage or score.
4. A release timeline: first seen, then one line per release pair with the fields that changed, from the existing history.
5. An "Ask an agent" panel: the MCP address, one example prompt using this NPI, a link to `/developer`.

## Part C: MCP tools (one PR, parallel with A; one follow-up after A)

Registered in `frontend/src/lib/mcp-server.ts`, each response carrying source, `as_of` and three-state fields, charged through the existing units:

- `search_practitioners`: name, place and specialty search through `/api/npd/search`, forwarding the caller's key.
- `check_exclusions`: LEIE and SAM for up to 25 NPIs from the exclusions index, with list dates, the 45-day rule and the SAM name rule.
- `find_clinical_endpoints`: FHIR base URLs with tier (deterministic or inferred) and Direct addresses, from the profile.
- `get_endpoint_capabilities`: the stored probe result for an endpoint in AINPI's index. A live check (`/metadata`, SMART configuration) only for keyed callers, only for URLs already in the index, 5 s deadline, cached 6 hours. A blocked or failed request is not checked.
- `get_record_issues`: record-check rows that are Problem, Review or Not checked, each with where the fix is made (NPPES, PECOS, CMS directory, payer).
- `check_payer_directory_listing`: listed, not listed or not checked in the payer directories `/api/provider-search` already queries.
- After Part A merges: `check_medicare_enrollment` (the Part A facts) and the deactivated state in `verify_roster` (`nppes_deactivated` beside `not_in_nppes` when the report lists it; changed from "instead of" on 2026-12-19 so callers filtering on `not_in_nppes` keep working).

## Part D: watch alerts (one PR, ships switched off)

- A person enters an email and up to 25 NPIs. Double opt-in: nothing is stored as active until the link in a confirmation email is clicked. Every alert carries a one-click unsubscribe.
- A daily cron compares each watched NPI with its last snapshot on cheap sources only: exclusions index (LEIE, SAM), the enrichment shard (order and referring, opt-out, revalidation date, deactivation) and, when a new release has been loaded, the CMS directory digest row (one capped BigQuery read per NPI, run once per release). One email per address per day, only when something changed, listing each change with its source and date.
- Caps: 25 NPIs per address, 500 active addresses, 2,000 watched NPIs in total, 300 emails a day; one admin alert at each cap. A suppressed NPI cannot be watched and is dropped from existing watches.
- Storage: tables from a SQL file run by hand in Supabase (RLS on, no grants to API roles), never `db:push`. Emails are stored only to send alerts and are deleted on unsubscribe.
- Off unless `WATCH_ENABLED=1`. Turning it on (running the SQL, setting the variable, adding the cron) is Gene's step. No price and no billing in this PR.

## Order and review

A and C run in parallel. B and the C follow-up start when A merges; D runs alongside B. Each PR: implementation with tests, an independent review of the diff, fixes, CI, a check on the Vercel preview, then merge per the auto-merge rule.
