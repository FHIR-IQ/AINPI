# Release measures, step 1: every archived release, read from the archive, 2026-12-18

The measures this project publishes in `measures.json` were computed release by release with BigQuery while each release sat in the warehouse, and only three releases ever did. This run computes them, plus one new measure, for all five releases the archive holds (2026-05-08, 2026-08-20, 2026-10-07, 2026-11-03, 2026-12-10) with one code path: the CC0 rules in `ndh_quality/`, reading the archive's Delta tables directly. Results are merged into `frontend/public/api/v1/dq-results.json`. Nothing here changes a published measure or a page.

## Method

### The archive as the source

`ndh_quality.r2.R2Archive` opens duckdb with the `delta` and `httpfs` extensions and a read-only key to the bucket that serves the OpenSharing (formerly Delta Sharing) archive. Every read is `delta_scan(<table>) WHERE release_date = '<release>'`, so a rule reads one release partition and only the columns its query names.

- **Tables are found, not named.** The source lists every Delta log in the bucket and reads each table's columns. A resource maps to the one table whose columns include its signature (for example `_practitioner_id`, `_org_id`, `_specialty_codes`, `_location_ids` for PractitionerRole). A resource that matches no table, or more than one, stops the run. So does a release with zero rows in any resource, checked for every release before any rule runs.
- **Credentials stay out of output.** The key, the bucket and the account are read from four environment variables. Every error message is redacted before it is printed or stored, and no row carries a path.
- **Fingerprint.** A row from this source carries `{"source": "r2-delta", <resource>: {"rows": n}}` as its input fingerprint. This differs from the parquet fingerprint, so the ten parquet rows of the 2026-11-03 first slice (2026-08-20 and 2026-10-07) are marked superseded by these rows rather than overwritten, following `dq_run.py`'s existing rule.
- **Failures stay local.** The first full attempt lost one long practitioner scan to an HTTP error, and the failed read left duckdb's single connection unusable, so every later rule for that release became an error too. `run_rules` now drops the connection after any failing rule, and the R2 runs use a 120 s HTTP timeout with 8 retries (duckdb's defaults are 30 s and 3).

`dq_run.py --source r2` runs this path. `--source parquet` (the default) still reads a local export, for anyone running the rules on their own copy.

### Rules ported

Five measures were ported from their BigQuery scripts to rules. Each keeps the positive control of the script it came from, so a field that reads empty is reported as `control_failed`, not as zero.

| Rule | Measure in `measures.json` | Ported from | Control |
| --- | --- | --- | --- |
| `ssn-exposures` | ssn-exposures | `h27_pii_exposure.py` | records that carry a `qualification` array |
| `practitioner-phone-reachability` | practitioner-phone-reachability | `h43_practitioner_phone.py` | active practitioners with any telecom entry |
| `organization-coded-type` | organization-coded-type | `release_snapshot.py` (`shape.organization_types`) | organizations with a coded first type |
| `role-specialty-agreement` | role-specialty-agreement (definition 2) | `h10_h13_with_crosswalk.py`, H13 | role specialty codes shaped like NUCC taxonomy codes |
| `payer-directory-endpoints` | payer-directory-endpoints | `payer_directory.py` | the classifier's own controls (`check_controls`) |

Two choices in the ports need stating:

- `ssn-exposures` reads the stored JSON, which the archive keeps with spaces after colons. H27's location patterns were written for minified JSON, so the rule minifies with `json()` before matching. Only counts leave the query.
- `payer-directory-endpoints` needs the release's InsurancePlan file to recognise contract IDs, and the archive does not hold InsurancePlan. The rule reads the local `.ndjson.zst` file when one is given. When none is given, it measures only if no endpoint address carries a contract-shaped token, because then the plans cannot change the count; otherwise it records an error, never a smaller number. `payer-directory-path-signal` keeps the narrower path-keyword count that the 2026-10-14 update published (FHI-71).

Left out on purpose, as the spec says: `vendor-filled-attribution` (needs vendor files fetched at run time) and `role-coverage-pa` (needs NPPES taxonomy in BigQuery).

### New rule: unresolved references (H59)

H59 was registered in `findings.ts` before this run. The rule checks eight reference fields and reports, for each, how many records carry the reference (presence) and how many of those point at no record of the expected type in the same release (resolution):

- PractitionerRole: `organization`, `location`, `endpoint`
- OrganizationAffiliation: `organization`, `participatingOrganization`, `location`, `endpoint`
- Endpoint: `managingOrganization`

A reference to the wrong resource type counts as unresolved. The registered expectation is that at least 99% of present references resolve in every field; the rule's numerator and denominator sum over all eight fields, and its detail line gives each field separately. Its control is the count of PractitionerRole records carrying an organization reference.

## What ran

All on 2026-12-18 and 2026-12-19, from a laptop, with the scratch environment's duckdb 2.0.0:

1. `dq_run.py --source r2` for all five releases, with the local InsurancePlan files for 2026-10-07 and 2026-11-03. About 9 to 14 minutes per release; the practitioner phone scan is most of it.
2. The first attempt was lost to DNS failures on the local network, and so was part of the 2026-12-10 rerun. Those rules were run again with `--rule`; since then `dq_run.py` reruns any rule whose error reads as a network failure, waiting 60 s, up to five times.
3. The 2026-12-10 InsurancePlan file (`05-InsurancePlan.ndjson.zst`, 460,319 bytes, 7,338 plans) was downloaded from CMS on 2026-12-19, when the live manifest still named 2026-12-10 as its release; its size equals the manifest's `compressed_bytes`. It is kept outside git, beside the other release files.
4. `analysis/h58_lastupdated_check.py` over all five releases (see H58 below).

Every release was checked before any rule ran: each of the six resources has rows in every release, and the counts equal the published baselines.

| Resource | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-11-03 | 2026-12-10 |
| --- | --- | --- | --- | --- | --- |
| practitioner | 7,441,211 | 7,373,232 | 7,481,907 | 7,538,602 | 7,578,182 |
| organization | 3,414,375 | 4,402,671 | 2,058,500 | 2,074,486 | 2,088,890 |
| location | 1,362,869 | 2,535,686 | 2,558,069 | 2,569,108 | 2,685,422 |
| endpoint | 1,360,585 | 1,128,169 | 1,140,836 | 1,269,382 | 1,280,629 |
| practitioner_role | 7,028,001 | 16,545,158 | 11,056,751 | 11,192,937 | 23,678,156 |
| organization_affiliation | 1,086,694 | 483,992 | 465,876 | 495,431 | 6,274,073 |

## Results

Numerator over denominator, per rule and release. All 60 rows are in `dq-results.json`.

RESULTS_TABLE

## Agreement with the published points

Every rule paired with a measure in `measures.json` reproduces the published point exactly, in every release that has one: 19 of 19 pairs (`measure_agrees: true`). No rule was adjusted to make a pair agree. The pairs are endpoint-org-linkage, organization-coded-type, payer-directory-endpoints, practitioner-phone-reachability and ssn-exposures for 2026-05-08, 2026-08-20 and 2026-10-07; npi-check-digit for 2026-05-08 and 2026-08-20; and role-specialty-agreement for 2026-08-20 and 2026-10-07.

- `fhir-rest-endpoint-share` is not paired by `dq_run.py`, but its three values equal the published points (114,071 / 1,360,585; 110,973 / 1,128,169; 111,259 / 1,140,836).
- `role-specialty-agreement` at 2026-05-08 is not comparable: the published May point uses definition 1 (role codes were CMS Medicare specialty codes then, matched through the crosswalk), and the rule implements definition 2. The rule's May value, 2,137,153 of 5,346,390 pairs, counts only role codes shaped like NUCC codes; it is stored, not compared.
- `ssn-exposures` at 2026-05-08 found 50 SSN-shaped values: 41 in `qualification`, which is the published 41, 5 records whose only match is an international phone number, which H27 excludes, and 4 records where the pattern sits outside a name or an identifier value, which H27 does not count either. No value was selected or stored.
- 2026-11-03 and 2026-12-10 have no published points, so their rows read `no_point`. They are new measurements, published here only as rows in `dq-results.json`.

The ten parquet rows of the first slice (2026-08-20 and 2026-10-07, five rules) now carry `superseded_by`, because these rows were read from a different input. Their values are identical.

## Unresolved references (H59)

Present / unresolved, per field:

| Field | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-11-03 | 2026-12-10 |
| --- | --- | --- | --- | --- | --- |
| role.organization | 7,028,001 / 0 | 15,203,466 / 0 | 9,698,531 / 0 | 9,717,538 / 0 | 9,751,607 / 0 |
| role.location | 13,691,703 / 5,085 | 35,849,357 / 0 | 24,563,052 / 0 | 24,616,576 / 0 | 24,662,688 / 0 |
| role.endpoint | 421,114 / 23,882 | 1,489,106 / 0 | 1,282,745 / 0 | 1,409,719 / 0 | 1,512,622 / 0 |
| affiliation.organization | 1,086,694 / 224,445 | 483,980 / 0 | 465,876 / 0 | 495,431 / 0 | 6,274,073 / 0 |
| affiliation.participatingOrganization | 1,086,694 / 6,041 | 483,973 / 0 | 465,876 / 0 | 495,431 / 0 | 6,274,073 / 0 |
| affiliation.location | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| affiliation.endpoint | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| endpoint.managingOrganization | 130,318 / 0 | 108,584 / 724 | 109,215 / 841 | 121,278 / 920 | 124,203 / 930 |

The registered expectation (at least 99% of present references resolve) holds in every release except 2026-05-08, where 259,453 of 23,444,524 references point at nothing (98.9%). Almost all of it is one field: 224,445 of the 1,086,694 OrganizationAffiliation `organization` references (20.7%) name an organization that is not in the May Organization file. From 2026-08-20 on, the only unresolved references are endpoints' managing organizations, 724 to 930 a release, under 1% of those present. No OrganizationAffiliation in any release carries a location or endpoint reference. The rule's status is computed over all eight fields together. Read per referring resource type, as the registration states it, the verdict is the same: in May only OrganizationAffiliation falls below 99% (230,486 of 2,173,388 references unresolved, 10.6%); PractitionerRole and Endpoint stay above it in every release.

Network references are not part of H59 as registered, because the registration lists its eight fields. They appear first at 2026-12-10 (the role extension and `OrganizationAffiliation.network`), and all of them resolve; they are reported in the next section and would need a registration change to join the measure.

## The 2026-12-10 release changed identifiers and grew two files

**Identifiers.** At 2026-12-10 CMS changed how ids and references are written. Practitioner and Organization `id` went from `Practitioner-<NPI>` and `Organization-<NPI>` to the bare NPI, and references followed (`Practitioner/<NPI>`, `Organization/<NPI>`). Inside the release ids and references agree, and every rule here resolves references within one release only, so no rule is affected: `role-references-resolve` resolves all 33,429,763 practitioner and organization references and H59 finds no unresolved role or affiliation reference. No rule joins or compares across releases on an `_id` or a raw reference; the only cross-release value is each rule's control count, which is a count. Any later diff between releases must join Practitioner and Organization on the NPI, not on `_id`, or it will report every record as changed.

**Null organization references are absent, not unresolved.** 13,926,549 of the 23,678,156 roles carry no organization reference. Both `role-references-resolve` and H59 count a missing or empty reference as absent: it leaves the denominator, and it is never counted as unresolved. That is the rule H50 set (presence and resolution are different defects), and the H59 registration says the same.

**What the rules show about the jump.** PractitionerRole went from 11,192,937 records at 2026-11-03 to 23,678,156, and OrganizationAffiliation from 495,431 to 6,274,073. The rules show:

- Roles with an organization reference barely moved: 9,717,538 to 9,751,607. Roles with a location reference moved from 8,900,032 to 8,918,692. Almost all of the growth is roles with no organization: 1,475,399 at 2026-11-03, 13,926,549 at 2026-12-10.
- Of those 13,926,549 roles, 1,079,263 carry an endpoint reference. The other 12,847,286 carry only a practitioner reference and one extension, the NDH network reference (`base-ext-network-reference`), which names an Organization: these are roles that place a practitioner in a network and nowhere else. All 12,847,286 network references resolve, to 1,038 distinct organizations.
- Every one of the 6,274,073 affiliations names an organization and a participating organization, and every one resolves. 5,783,302 of them also carry a `network` reference (all resolve, to 2,218 distinct organizations) and 490,771 carry a `code` instead.
- Role specialty pairs grew from 3,250,750 to 3,274,078 while roles grew by 12.5 million, so the added roles carry almost no specialty code. Phone reachability held at 97.9% of active practitioners.

These are counts, not an explanation. Why CMS added the records is not something these files say.

## H58: is meta.lastUpdated a real edit date?

No. In all five releases `meta.lastUpdated` is stamped when CMS writes the export, not when a record changes, so these files carry no staleness measure, and none is published.

`analysis/h58_lastupdated_check.py` grouped `meta.lastUpdated` by calendar day for every record of every resource in every release (counts only; output in `2026-12-18-h58-lastupdated.json` beside this file). It checked that the rows it read equal the archive's count for each table.

- Each file carries one to seven distinct timestamps in total. Practitioner, Location and Endpoint carry exactly one per release: all 7,578,182 practitioners at 2026-12-10 read `2026-12-10T07:56:04.348868Z`. PractitionerRole and OrganizationAffiliation carry two, Organization five to seven.
- Within a release, every timestamp falls inside a window of a little over two hours. The only file spanning two calendar days is Organization at 2026-10-07: 1,042 of 2,058,500 records read 2026-10-06, from 22:35 UTC on 2026-10-06, a couple of hours before the rest: one export run crossing midnight UTC.
- 2026-08-20 is stamped 2026-08-05 throughout, fifteen days before the date the manifest gives the release. That dates the export, not the records.
- 37 organizations at 2026-08-20 and 20 at each later release carry no `meta.lastUpdated`.

Inside a release, every record of a file reads the same date whether or not it changed. A staleness measure would need a source that dates edits, which these files are not. The H58 registration stays as registered. Its null hypothesis held, with one difference from its wording: at 2026-08-20 the stamp is fifteen days before the release date, not on or just before it.

## Payer directory endpoints at 2026-12-10

With the 2026-12-10 InsurancePlan file, 610 of 122,621 FHIR REST endpoints are payer provider-directory addresses, against 194 at 2026-10-07 and 2026-11-03: 537 are CMS Medicare Advantage bulk-file addresses matched through a contract ID and 71 are FHIR API bases (path only 55, host only 502, both 53). The narrower path-keyword count is 108. This is a measured row, not a published point; whether it should become one is for the measures page to decide.

## Cost

$0. Nothing ran on BigQuery or a Databricks warehouse, and no paid service was added.

- The rules read the archive's Delta tables on R2 with a read-only key. R2 charges no egress fee. Reads are billed per request as class B operations; the request count was not measured, and the account's monthly free allowance of class B operations is far above what a run of this size makes.
- Read volume: each release reads the flattened columns the rules name, plus the stored JSON of practitioner, role, location, affiliation and endpoint for the JSON rules. Bytes were not metered per run; one sample of the process during a May practitioner scan showed about 1.7 GB received.
- The 2026-12-10 InsurancePlan file came from CMS's public download (460 KB).

## Left open

- `vendor-filled-attribution` and `role-coverage-pa` are not rules, as planned.
- The local laptop network dropped several times overnight. The retry and `--rule` changes make a rerun cheap, but a scheduled run would be steadier on a runner than on a laptop.
- H57 (NPPES record agreement) is registered and not computed; it is the next step's work.
