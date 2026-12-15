# Provider lookup that beats the CMS NPD page: design

Date: 2026-12-14. Status: draft for approval. Reviewed by a builder check; Gene's answers and the calls made after it are in "Decisions" below.

## Intent

ainpi.dev/npd (search plus the per-NPI profile) must be better in every way
than the CMS National Provider Directory's own search and provider page
(directory.cms.gov/search, directory.cms.gov/provider/<NPI>). If it is not,
there is no reason for it to exist.

"Better" has two halves. First, nothing CMS shows a visitor may be missing or
staler here. Second, this page does what CMS's page structurally cannot: it
checks the record against other sources, says where each value came from and
whether it is right, shows how it changed across releases, and tells a
provider where to fix what is wrong.

## Who it is for and what they decide

| Audience | Deciding | Needs at the top |
| --- | --- | --- |
| Payers and credentialing teams | Can I trust this provider record? | A verdict per fact with source and date; exclusions; what changed since the last release; something to file (verify sheet) |
| Providers looking at their own record | Is my data right, and if not, where do I fix it? | Every disagreement, and for each one the system to correct and a link to it |
| Patients | Is this the right person, and how do I reach them? | Current name, specialty in plain words, active practice location, phone, accepting new patients where the record says so |

Providers fix data **at the source**. AINPI does not take corrections,
attestations or sign-in from providers (decided 2026-12-14).

## Goals

1. Parity: every field the CMS provider page shows is shown here, or the
   page says plainly why not (see "Parity gap" below).
2. Freshness: the profile reflects CMS's current public data, not the
   warehouse release.
3. A record check at the top of every profile: one row per fact, each with a
   verdict, the sources compared, their dates, and a "fix it at" link.
4. A verify sheet: the record check plus the full record as a printable page
   and JSON, timestamped, for a credentialing file.
5. History: what changed for this NPI across the archived releases.
6. Search that does everything CMS's search does plus one-box text search,
   near-me, an accepting-new-patients filter, and record-check badges on
   results.
7. The same record check through the API and the MCP `lookup_npi` tool.

## Non-goals

- Provider sign-in, corrections, attestations or claim-your-profile.
- Insurance accepted, network status, appointment availability: no federal
  file holds them. The page says so where a patient would look for them.
- Batch verification. That stays the paid `verify_roster` product; one NPI at
  a time is free.
- Replacing `/npi/[npi]` cohort report cards. They keep their static cost
  contract and link to the profile.

## Anti-goals (a failure even if it works)

- Any page view or crawl that can run an unbounded BigQuery or Databricks
  query. A crawler walking 7.6M profiles must cost close to nothing.
- Reading CMS's undocumented app API (`directory.cms.gov/api/search/...`).
  Only the documented public FHIR API (`directory.cms.gov/fhir`).
- "Not found" shown when a source was not checked (timeout, outage). The two
  are always distinct, as in the NPPES cross-check today.
- Calling a check clean when the reference data could not answer (stale
  NPPES snapshot, empty exclusion file). Positive controls, as elsewhere in
  the project.
- Implying CMS produced, reviewed or endorses the page, or presenting a
  verdict as a CMS accuracy score.
- Showing a suppressed NPI. The removal list applies to live CMS data too.

## Constraints

- Cost rules in CLAUDE.md: every BigQuery query uses a byte cap and filters on
  a cluster key; rate limiter on every route (`enforceRateLimit` with a query
  shape); no new paid service without Gene's approval.
- The CMS public FHIR API (measured 2026-12-14): no account, 170 to 350 ms per
  call. Search parameters: Practitioner by name, family, given, identifier,
  active, address-state; PractitionerRole by practitioner, organization,
  specialty, location, network, new-patient; Organization by name, city,
  state, ZIP, identifier, partof; Location by city, state, ZIP, organization,
  new-patient. Practitioner cannot be searched by city, ZIP or specialty.
  `/metadata?_summary=true` returns 403; the full `/metadata` works.
  PractitionerRole is searched as `practitioner=<NPI>`; the
  `Practitioner/Practitioner-<NPI>` form returns nothing.
- The CMS page shows data the public API does not carry: former affiliations
  with dates, active or inactive flags on locations and affiliations, license
  numbers. Its source is not public.
- Suppression: `getSuppressedNpis()` filters every response, live or cached.

## Approaches considered

1. **Live CMS API plus AINPI checks only.** Current and cheap, no history,
   depends on CMS's API being up.
2. **Warehouse only.** Reload BigQuery each release and enrich in SQL. Always
   behind CMS (CMS now publishes about weekly) and costs BigQuery per search.
   Fails the freshness goal.
3. **Both (chosen 2026-12-14).** The live public API for the current record;
   precomputed AINPI layers for what CMS cannot show; a per-release search
   index for the queries the API cannot answer. More work; the only option
   that beats CMS on freshness and on checks.

## Design

### Profile data, by layer

| Layer | Source | How fetched | Cache | Cost |
| --- | --- | --- | --- | --- |
| Current record | CMS FHIR API: Practitioner, PractitionerRole (`practitioner=<NPI>`), the referenced Organization, Location, Endpoint | Live, parallel, 4 s timeout each | 6 h per NPI | Free |
| NPPES | NPPES registry API (existing `fetchNppesDetail`) | Live | 6 h | Free |
| Exclusions | OIG LEIE and SAM, exported at each refresh to a small NPI-keyed file | In-memory index, as in `org-lookup.ts` | 6 h | Free (CDN file); no BigQuery per page view |
| Medicare enrollment and group, and history | One BigQuery table `provider_npi_digest`, clustered on NPI, one row per NPI per release: names with use codes, addresses, role organizations, specialty codes, flags (from the Databricks archive), plus the Medicare clinician file fields (`mj5m-pzi6`, national) | One query per profile, filtered on NPI, capped | 24 h | One table referenced, so about $0.06 per 1,000 uncached profiles at BigQuery's 10 MB minimum |
| Endpoint reach | H50 crosswalk, H51 vendor file, H53 enrollment map | In-memory indexes as in `org-lookup.ts` | 6 h | Free (CDN files) |
| Fallback record | The newest release's row in `provider_npi_digest` | Only when the CMS API fails | n/a | Same query as above |

The CMS calls run in two parallel rounds: Practitioner and
`PractitionerRole?practitioner=<NPI>` together (both keyed by NPI), then every
referenced Organization, Location and Endpoint together. With NPPES and the
digest query running alongside the first round, a cold profile is about two
CMS round trips.

When the CMS API fails, the profile shows the newest archived release's
record from `provider_npi_digest`, says which release it is, and says the
live record could not be read.

Every per-NPI file and table above is built from the newest CMS release in
the Databricks archive, never from the warehouse pin (2026-10-07 today). The
rebuild runs once per release; Gene approved its cost on 2026-12-14 (see
Decisions).

### Record check

The top of the profile, one row per fact:

| Fact | Compared | Verdicts | Fix it at |
| --- | --- | --- | --- |
| Identity | NPPES status (active, deactivated, not found), CMS identity-verified flag | ✓ active / ✕ deactivated / ! not in NPPES / – not checked | NPPES |
| Name | CMS names and use codes vs NPPES current and other names | ✓ / ✕ former name shown / ! other NPPES name / ! differs | NPPES (name), then CMS NPD Manage My Record if NPPES is right |
| Practice location | CMS addresses vs NPPES practice location vs Medicare practice address | ✓ / ! not listed / ! sources disagree | NPPES; PECOS for Medicare |
| Specialty | CMS taxonomy codes vs NPPES primary taxonomy | ✓ / ! | NPPES |
| License | CMS license states vs NPPES taxonomy license states | ✓ / ! | State board, then NPPES |
| Exclusions | OIG LEIE, SAM (SAM hit needs review unless the SAM name matches NPPES, as in roster) | ✓ none / ✕ excluded / ! review | OIG or SAM reinstatement process |
| Medicare | CMS enrollment extension vs Medicare clinician file | ✓ / ! | PECOS |
| Reachable | Endpoint through any AINPI resolution tier, labelled by tier | ✓ deterministic / ! inferred / – none found | The organization or its EHR vendor |
| Accepting new patients | CMS role and location extension | shown as stated by the record, or "not stated" | The practice |

Each row shows the sources and their as-of dates. "Fix it at" links go to the
public page for that system (NPPES, PECOS, CMS NPD Manage My Record, the
state board lookup where one URL exists). A fact a source could not answer
reads "not checked", never a verdict.

### Page order

```
Name · specialty in plain words · active practice location · phone · NPI
Accepting new patients: as stated, or "not stated in any federal file"
RECORD CHECK (rows above)                       [Verify sheet] [Print]
Practices and affiliations  (CMS roles + Medicare group, each labelled)
Locations (active first), licenses, credentials, languages, telehealth
What changed across releases (history)
For providers: what to fix and where (only the rows that failed)
Where this data comes from (existing sources panel)
```

Patients read the first two lines; credentialing reads the record check and
the verify sheet; providers read the fix list. One page, one URL.

### Parity gap

The CMS page shows former affiliations with dates, active flags and license
numbers from a source that is not public. Where AINPI cannot show a field CMS
shows, the section says "CMS's site shows this from data it does not publish"
and links to the CMS page for that NPI. The Medicare clinician file closes
part of the affiliation gap from a public source.

### Search

Everything CMS's search has: individual or organization, NPI, first and last
name, gender, specialty, credentials, city, state, ZIP, exact match. Plus a
single text box (name, NPI, organization or place), typo-tolerant name match,
near-me radius (existing `/api/npd/geo-search` approach), an
accepting-new-patients filter, and two badges on each result: excluded (OIG
or SAM) and not in the current CMS file. Both come from release data and are
safe to precompute. No NPPES-status badge: the only bulk NPPES copy
(`bigquery-public-data.nppes.npi_raw`) stops at 2026-02-07 and would mark
newer providers as missing. The live checks run on the profile.

Data: a per-release search index in BigQuery (`practitioner_search`: NPI,
normalized names, city, state, ZIP, taxonomy codes, credential, gender,
lat/lng, new-patient flag) clustered on state and normalized family name,
rebuilt from the newest release in the Databricks archive each time CMS
publishes (the same job as `provider_npi_digest`). NPI and name-plus-state go to the live CMS API
first; everything else uses the index. Results always open the live profile,
so a search row that is a release behind still lands on current data.

### API and MCP

`/api/npd/search?npi=` returns the same record check object the page renders,
and `lookup_npi` returns it too. One builder function, three consumers.

## Success criteria

- For 20 NPIs sampled across specialties and states, every field the CMS page
  shows is either shown here or covered by a parity-gap note. Recorded in a
  run doc.
- Every record-check row has a positive control test that tells "clean" from
  "not checked".
- Profile p95 under 2 s with cold caches.
- 10,000 uncached profile views cost under $1 of BigQuery, measured with a
  synthetic run, not estimated (the design's estimate is about $0.60).
- The first per-release rebuild records its measured Databricks and BigQuery
  cost in a run doc; if it exceeds $2, stop and report before the next one.

## Left to the builder

Component structure, cache implementation (in-memory plus Vercel data cache),
exact verdict wording, the plain-language specialty map (use
`nucc_taxonomy.py` data), visual design within the site's tokens, and task
order.

## Decisions

Gene, 2026-12-14:

- **Profiles are shareable but hidden from search.** Each profile is a
  server-rendered page at `/provider/<NPI>` with a clean URL to cite and
  share, `noindex` (meta tag and `X-Robots-Tag`), left out of every sitemap,
  and disallowed in `robots.txt` so crawlers do not walk 7.6M pages against
  the CMS and NPPES APIs. `/npd?npi=<NPI>` redirects there; search stays at
  `/npd`. A crawler that ignores robots.txt meets the route's rate limiter.
  A bare URL linked from elsewhere can still appear in Google without its
  content; that is accepted. Removal requests keep working as today
  (suppressed NPIs 404).
- **The per-release rebuild is approved** at about $1 to $2 per release,
  to keep `provider_npi_digest` and `practitioner_search` on the newest
  release. The first rebuild is measured (see Success criteria).

Calls made after the builder check (Gene can overrule):

- Exclusions come from an in-memory index, not a BigQuery query per profile.
  The exported file is an NPI-valued published file, so suppression
  `--apply` and `--check` cover it.
- Medicare and history share one clustered table, so a profile references one
  BigQuery table.
- Organization (Type 2) NPIs are in scope: search, a profile with parity to
  the CMS organization page, and the record-check rows that apply to an
  organization (identity, name, address, exclusions, endpoints). License,
  specialty-vs-taxonomy, Medicare clinician and accepting-new-patients rows
  are individual-only. Individuals ship first. Organization NPIs are never
  suppressed, as today.
- Search badges are limited to the two release-derived ones above.

## Open items

None blocking. Spend beyond the approved per-release rebuild (for example a
reload of the warehouse) still needs Gene's approval.
