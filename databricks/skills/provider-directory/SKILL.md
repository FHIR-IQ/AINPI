---
name: provider-directory
description: Query the AINPI archive of the CMS National Provider Directory (workspace.ainpi) correctly, and call the AINPI MCP tools for single-provider lookups, roster checks and published findings. Use when a question involves NPIs, practitioners, organizations, PractitionerRole coverage, FHIR endpoints, NDH releases, or federal exclusion checks.
---

# Provider directory (AINPI archive of the CMS NDH)

AINPI is independent research. It archives the public bulk export of the CMS
National Provider Directory (NDH) and publishes measured findings at
https://ainpi.dev. Nothing here is produced, reviewed or endorsed by CMS or the
NPD team. Say so when you report a result to someone who might assume otherwise.

Related skills: `provider-data-answers` (how to ground and report any
answer), `provider-data-quality` (auditing accuracy), `provider-entity-resolution`
(matching across sources), `provider-roster-reconciliation` (checking a
roster), `fhir-endpoint-assessment` (endpoint reach), `healthcare-data-analyst`
(analysis craft on healthcare and FHIR data), `provider-data-mdm` (provider
master data for credentialing, directories and quality measurement).

## Pick the right path

| Question | Use |
| --- | --- |
| Counts, shares or trends over many records | SQL on `workspace.ainpi` |
| A number AINPI has already published | the `measures` table or the `measure_series` metric view, or the MCP tool `get_finding` |
| One NPI: what does the directory say about it | MCP `lookup_npi` |
| One organization NPI: which FHIR endpoints reach it | MCP `lookup_organization` (or the `org_endpoint` table) |
| An organization by name | MCP `search_organizations` |
| A person by name, specialty and place | MCP `search_practitioners` |
| Up to 25 NPIs against the OIG and SAM exclusion lists, with each list's date | MCP `check_exclusions` |
| One NPI: its FHIR endpoints and Direct addresses | MCP `find_clinical_endpoints` |
| What a listed FHIR endpoint says about its version, software and SMART support | MCP `get_endpoint_capabilities` (a live read needs an AINPI API key) |
| One NPI: where the public sources disagree, and where to correct each | MCP `get_record_issues` |
| One NPI: whether four payers' public provider directories hold it | MCP `check_payer_directory_listing` |
| One NPI: six CMS public files (Order and Referring, FISS Attending and Rendering, Opt Out Affidavits, Revalidation Due Date List, NPPES Deactivated NPI Report, missing digital contact), each found, none or not_checked with its date | MCP `check_medicare_enrollment` |
| A list of NPIs: NDH record, live NPPES status, OIG and SAM exclusions, endpoint reach, the same six CMS files | MCP `verify_roster` (needs an AINPI API key) |
| Is an NPI in the high-risk cohort | MCP `check_npi_cohort` |
| One state's audit slice | MCP `get_state_audit` |
| What findings exist | MCP `list_findings` |
| Report how an exchange went (working-group sandbox only) | MCP `report_interaction`, `get_interaction_report` |

Prefer a published number to a recomputed one. If you recompute, say which
release you used and how your definition differs from the published one.

## Where the data and tools come from

- **The archive.** The examples below use `workspace.ainpi`, the catalog name
  on AINPI's own workspace. If you installed the archive from Databricks
  Marketplace ("CMS National Provider Directory: Release Archive"), the same
  tables sit under the catalog name you chose at install. Replace
  `workspace.ainpi` with it.
- **Metric views are not shared.** `measure_series`,
  `practitioner_role_coverage` and `endpoint_coverage` exist only on AINPI's
  workspace. A consumer reads the same series from the shared `measures` table.
- **The MCP server** is https://ainpi.dev/api/mcp, also listed on Marketplace
  as "AINPI Provider Directory Audit (MCP)". It works without a key; an AINPI
  API key raises the limits and is required for `verify_roster`.

## The archive

Tables in `workspace.ainpi`, one per FHIR resource, each partitioned by
`release_date` (a STRING such as `'2026-10-07'`). The archive holds
`2026-05-08`, `2026-08-20`, `2026-10-07`, `2026-11-03` and `2026-12-10`. The
published AINPI numbers are computed on `2026-10-07`; the two later releases
are archived but not yet measured. List the releases with
`SELECT DISTINCT release_date FROM <catalog>.ainpi.practitioner` rather than
trusting this list.

- `practitioner`, `organization`, `location`, `endpoint`, `practitioner_role`,
  `organization_affiliation`: the full FHIR resource in `resource`, plus
  flattened `_*` columns.
- `org_endpoint`, `org_endpoint_summary`: organization NPI to FHIR base URL.
- `measures`: the AINPI measure series, one row per measure and release.
- `directory_readings`: the rows behind ainpi.dev/readings, one per rule, rule
  version and release. Filter on `live`. A rule with no row for a release was
  not measured, never zero; an `error` or `control_failed` row has no value.

Metric views (AINPI's workspace only): `measure_series`, `practitioner_role_coverage`,
`endpoint_coverage`. Query them with `MEASURE()`; `SELECT *` does not work on a
metric view.

## Rules that change the answer

1. **Always filter or group by `release_date`.** Adding counts across releases
   counts the same provider up to four times. A query with no release filter
   also reads every partition, which costs more.
2. **References are full FHIR strings.** `practitioner_role._practitioner_id`
   holds `Practitioner/Practitioner-1234567893`, not an NPI and not a bare id.
   Join with `r._practitioner_id = CONCAT('Practitioner/', p._id)`, and the same
   pattern for `_org_id` and `_managing_org_id` with `'Organization/'`. Join on
   `release_date` too.
3. **Count practitioners with `COUNT(DISTINCT ...)`.** A covered practitioner
   carries about 3.2 roles at 2026-10-07, so a plain count of role rows is not a
   count of people.
4. **Specialty is multi-valued.** `_specialty_code` holds only the first
   specialty of a role. Use `_specialty_codes` (pipe-joined) and split with
   `split(_specialty_codes, '[|]')`; a bare `'|'` is a regex alternation and
   splits every character. Since 2026-08-20 role specialties are NUCC taxonomy
   codes (`207R00000X`). In 2026-05-08 most already are, but 155,685 of
   2,276,748 coded roles carry CMS Medicare specialty codes (`14-50`) and
   142,481 fit neither form. Compare NUCC codes directly; do not translate them.
5. **Endpoint type matters.** `_connection_type = 'hl7-fhir-rest'` is a FHIR API
   a system can call. `'direct-project'` is a Direct secure-messaging address.
   About 90% of endpoint rows are Direct addresses, so "endpoints" without that
   filter is mostly not FHIR.
6. **Join endpoints across releases on `_address`, never `_id`.** CMS
   regenerated Endpoint and Location ids at 2026-05-08 and again at 2026-08-20,
   so an `_id` join reports false churn. Location has no reliable cross-release
   key; any Location comparison across releases is lossy and must state its
   match rate.
7. **Organization type.** `_org_type = 'prov'` is a provider organization,
   `'pay'` a payer. NULL is mostly `ein` tax-identifier records, which are not
   care-delivery sites.
8. **Addresses differ by table.** Organization `_state`, `_city` and
   `_address_line` come from the physical address. Practitioner address columns
   come from the first listed address, which is often a billing address.
   Practitioner `_state` is NULL for about 1.17M practitioners; report those as
   "state not recorded", never drop them silently.
9. **Endpoint sources.** In `org_endpoint`, `source = 'ndh'` means the NDH
   itself links the endpoint to the organization. `source = 'vendor_file'` means
   an EHR vendor's public endpoint list names it: that is the vendor's claim,
   not CMS data. Exclude the placeholder `org_npi = '1234567890'`.
10. **A missing measure row is a refused point, not a zero.** In `measures`, a
    release with no row for a slug means the generator refused to publish it
    (for example a failed positive control). `restated = true` marks a point
    corrected after publication; the original is in `as_published_value`.

## Worked SQL

Role coverage by state at one release (the first link of every connectivity
chain: a practitioner reaches an organization only through a role):

```sql
SELECT p._state,
       COUNT(DISTINCT p._npi) AS active_practitioners,
       COUNT(DISTINCT CASE WHEN r._practitioner_id IS NOT NULL THEN p._npi END) AS with_active_role
FROM workspace.ainpi.practitioner p
LEFT JOIN workspace.ainpi.practitioner_role r
  ON r.release_date = p.release_date
 AND r._practitioner_id = CONCAT('Practitioner/', p._id)
 AND r._active = true
WHERE p.release_date = '2026-10-07' AND p._active = true
GROUP BY p._state
ORDER BY active_practitioners DESC;
```

On 2026-10-07 this gives 227,917 active practitioners in PA and 100,379 with an
active role (44.0%), the same as AINPI's published H54 figure. The largest
group in the result has no state at all: 1,173,300 of 7,481,907 active
practitioners carry no `_state` on 2026-10-07. Report them as a separate row,
never drop them silently.

FHIR REST endpoints that persisted from one release to the next, joined on
address:

```sql
WITH a AS (SELECT DISTINCT _address FROM workspace.ainpi.endpoint
           WHERE release_date = '2026-08-20' AND _connection_type = 'hl7-fhir-rest'),
     b AS (SELECT DISTINCT _address FROM workspace.ainpi.endpoint
           WHERE release_date = '2026-10-07' AND _connection_type = 'hl7-fhir-rest')
SELECT COUNT(*) AS in_both,
       (SELECT COUNT(*) FROM a) AS in_earlier,
       (SELECT COUNT(*) FROM b) AS in_later
FROM a JOIN b USING (_address);
```

Specialties across all of a role's codes:

```sql
SELECT code, COUNT(DISTINCT _practitioner_id) AS practitioners
FROM workspace.ainpi.practitioner_role
LATERAL VIEW explode(split(_specialty_codes, '[|]')) s AS code
WHERE release_date = '2026-10-07' AND _active = true AND code <> ''
GROUP BY code
ORDER BY practitioners DESC
LIMIT 20;
```

A published measure over time, from the metric view:

```sql
SELECT `Release`, MEASURE(`Published Value`), MEASURE(`Restated Points`)
FROM workspace.ainpi.measure_series
WHERE `Measure` = 'fhir-rest-endpoint-share'
GROUP BY ALL
ORDER BY `Release`;
```

The same series from the shared `measures` table, for a Marketplace consumer
(replace the catalog name with yours):

```sql
SELECT release_date, value, numerator, denominator, restated, as_published_value
FROM workspace.ainpi.measures
WHERE slug = 'fhir-rest-endpoint-share'
ORDER BY release_date;
```

FHIR endpoints for one organization, by source. `org_endpoint` holds two
builds, `2026-08-20` and `2026-12-10`, so always filter on one. Do not compare
the two by exact URL: between them athenahealth moved most of its published
practice URLs from `/brand/1/` to `/brand/0/` while the NDH kept the old form,
and both forms answer. Compare on organization NPI instead.

```sql
SELECT base_url, vendor, source, in_ndh
FROM workspace.ainpi.org_endpoint
WHERE release_date = '2026-12-10' AND org_npi = '1588157424';
```

These queries were run against the archive on 2026-12-08; the `org_endpoint` query was rerun on the 2026-12-10 build on 2026-12-13. The role-coverage
query and the metric views reproduce AINPI's published H54, H28 and H50 counts.
Check row counts against a published finding before relying on a new query.

## What MCP results mean

- **`check_npi_cohort` flags disagreement between sources, not wrongdoing.** A
  high score means federal sources (OIG LEIE, SAM.gov, NPPES, the NPI check
  digit) disagree with the directory record. Confirm each flag with the
  primary-source links returned before acting on it.
- **A SAM.gov match is "needs review" unless the SAM name matches NPPES.** The
  SAM extract sometimes carries an NPI that belongs to someone else. Three of
  four early AINPI candidates were false positives of this kind.
- **"Not checked" is not "not found".** `verify_roster` returns
  `nppes_not_checked` when the live NPPES call failed, which says nothing about
  whether the NPI exists. Report it as unknown.
- **Medicare enrollment comes from six CMS public files, each with its own
  date.** `verify_roster` reports them per NPI under `medicare_enrollment.files`,
  and `check_medicare_enrollment` for one NPI. A file marked `not_checked` (too
  old, missing from the build, or not read in time) is unknown, never "not
  listed". `summary.medicare_enrollment_complete` covers these files;
  `summary.complete` does not. `nppes_deactivated` means NPPES returned no
  record and a current NPPES Deactivated NPI Report lists the NPI. No other
  Medicare enrollment record (PECOS) is read.
- **Endpoint reach excludes large vendor lists.** A vendor URL listing more
  than 10 NPIs (a practice-wide or brand-wide list) is not counted as reaching
  a specific clinician. `lookup_organization` labels each endpoint `ndh` or
  `vendor_file`; report the label.
- **Some providers are deliberately absent.** Individuals can ask for removal
  from ainpi.dev. A removed NPI reads as not found in AINPI tools, though it
  remains in the CMS file. Do not try to re-identify it from other sources.
- **`report_interaction` is a sandbox** of a proposed feedback API, run by
  AINPI for a working group. It is not a CMS service, and reports go nowhere
  outside that sandbox.

## Reporting results

State the release date, the denominator, and whether the number is published by
AINPI or computed by you. Name the AINPI finding the definition comes from when
there is one (for example H54 for role coverage, H28 for FHIR REST share, H50
for endpoint-to-organization linkage). Keep missing and zero apart. Do not
describe AINPI output as an official CMS figure.
