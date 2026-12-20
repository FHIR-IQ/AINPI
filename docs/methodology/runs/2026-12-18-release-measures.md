# Directory Readings: every archived release measured from the archive

This project computed the measures in `measures.json` with BigQuery, one release at a time, while each release sat in the warehouse. The series holds three releases: 2026-05-08, 2026-08-20 and 2026-10-07. This run computes eight of its ten measures, plus one new measure, for all five releases the archive holds (2026-05-08, 2026-08-20, 2026-10-07, 2026-11-03, 2026-12-10). One code path does it: the CC0 rules in `ndh_quality/`, reading the archive's Delta tables directly. `dq_run.py` merges the results into `frontend/public/api/v1/dq-results.json`. AINPI will publish this per-release measure as Directory Readings. Nothing here changes a published measure or a page, and nothing here publishes a finding: H58 and H59 stay pre-registered in `findings.ts`.

## Method

### The archive as the source

`ndh_quality.r2.R2Archive` opens duckdb with the `delta` and `httpfs` extensions and a read-only key to the bucket that serves the OpenSharing (formerly Delta Sharing) archive. Every read is `delta_scan(<table>) WHERE release_date = '<release>'`, so a rule reads one release partition and only the columns its query names.

- **Tables are found, not named.** The source lists every Delta log in the bucket and reads each table's columns. A resource maps to the one table whose columns include its signature (for example `_practitioner_id`, `_org_id`, `_specialty_codes`, `_location_ids` for PractitionerRole). A resource that matches no table, or more than one, stops the run. So does a release with zero rows in any resource, checked for every release before any rule runs.
- **Credentials stay out of output.** The key, the bucket and the account are read from four environment variables. Every error message is redacted in full before it is cut to 200 characters, then printed or stored, and no row carries a path.
- **Fingerprint.** A row from this source carries `source: r2-delta`, each resource's row count and Delta table version, and `rules_sha256`, a hash of the rule code. The version is the table's newest commit, not one per release. Loading a new release raises it for every release in the table. A later rerun of an unchanged release then supersedes rows whose values are the same. The `payer-directory-endpoints` row also carries the size and sha256 of the InsurancePlan file it read. A rerun whose fingerprint, values or rule version differ marks the earlier row `superseded_by`; it never deletes it. A rerun identical in fingerprint and values replaced the row when these rows were written; since PR #270 it keeps the stored row, with its own `git_sha` and `run_at`, and adds nothing.
- **Errors never replace results.** A rule that errors keeps the earlier good row live and stores the error row as superseded.
- **Failures stay local.** In the first full attempt one long 2026-05-08 practitioner scan failed on an HTTP read. The failed read left duckdb's single connection unusable, so every later rule for that release failed too (commit 411e6b8 records this). `run_rules` now drops the connection after any failing rule, and the R2 runs use a 120 s HTTP timeout with 8 retries (duckdb's defaults are 30 s and 3).

`dq_run.py --source r2` runs this path. `--source parquet` (the default) still reads a local export, for anyone running the rules on their own copy.

### Rules ported

This run ports five measures from their BigQuery scripts to rules. Each keeps the positive control of the script it came from, so a field that reads empty is reported as `control_failed`, not as zero.

| Rule | Measure in `measures.json` | Ported from | Control |
| --- | --- | --- | --- |
| `ssn-exposures` | ssn-exposures | `h27_pii_exposure.py` | records that carry a `qualification` array |
| `practitioner-phone-reachability` | practitioner-phone-reachability | `h43_practitioner_phone.py` | active practitioners with any telecom entry |
| `organization-coded-type` | organization-coded-type | `release_snapshot.py` (`shape.organization_types`) | organizations with a coded first type |
| `role-specialty-agreement` | role-specialty-agreement (definition 2) | `h10_h13_with_crosswalk.py`, H13 | pairs whose role code is shaped like a NUCC taxonomy code |
| `payer-directory-endpoints` | payer-directory-endpoints | `payer_directory.py` | the classifier's own controls (`check_controls`) |

Three choices in the ports need stating:

- `ssn-exposures` reads the stored JSON, which the archive keeps with spaces after colons. H27's location patterns were written for minified JSON, so the rule minifies with `json()` before matching. Only counts leave the query.
- `role-specialty-agreement` compares NUCC codes with NUCC codes, so its denominator holds only pairs whose role code is NUCC-shaped (ten characters, the last an X). Pairs with any other code are counted in the detail as `excluded_non_nucc`.
- `payer-directory-endpoints` needs the release's InsurancePlan file to recognise contract IDs, and the archive does not hold InsurancePlan. The rule reads the local `.ndjson.zst` file when one is given. Without one, it measures only when no endpoint address carries a contract-shaped token, because then the plans cannot change the count. Otherwise it records an error, never a smaller number. `payer-directory-path-signal` keeps the narrower path-keyword count that the 2026-10-14 update published (FHI-71).

Left out on purpose, as `docs/superpowers/specs/2026-12-18-release-measures-program-design.md` says: `vendor-filled-attribution` (needs vendor files fetched at run time) and `role-coverage-pa` (needs NPPES taxonomy in BigQuery).

### New rule: unresolved references (H59)

Commit 36424ed on this branch registered H57 to H59 in `findings.ts`, before the results commit (22e0238). H59 stays pre-registered. The rows below are measurements, not a published finding. The rule checks eight reference fields. For each, it reports how many references are present, how many of those point at no record of the expected type in the same release, and how many records carry at least one:

- PractitionerRole: `organization`, `location`, `endpoint`
- OrganizationAffiliation: `organization`, `participatingOrganization`, `location`, `endpoint`
- Endpoint: `managingOrganization`

A reference to the wrong resource type counts as unresolved. A missing or empty reference is absent, not unresolved. The registered expectation is that at least 99% of present references resolve, for each of the three referring resource types. The rule tests each type and stores the worst type's resolved and present counts as the row's numerator and denominator, so the stored value is the one the pass or fail rests on. The detail gives every type and every field.

The location and endpoint fields come from the stored JSON, so the rule has two JSON controls besides the count of role organization references. They count the PractitionerRole and OrganizationAffiliation records whose JSON `organization.reference` equals the flattened `_org_id`. If either reads zero, the JSON was not read and the row is `control_failed`, not a clean zero.

## What ran

All runs took place on 2026-12-18 and 2026-12-19 US Eastern time, from a laptop, with the scratch environment's duckdb 2.0.0. Every live row's `run_at` is 2026-12-19 UTC.

1. `dq_run.py --source r2` for all five releases, with the local InsurancePlan files for 2026-10-07, 2026-11-03 and 2026-12-10.
2. A review of the first run found defects in the rules and in how `dq_run.py` stored rows. The fixes changed three rules (`unresolved-references`, `role-specialty-agreement` and `role-references-resolve`, each now version 2), and every rule was run again on all five releases after the fixes were committed. The current rows carry that commit as `git_sha`.
3. The first run's rows are not in the file. Their `git_sha` named commits that were rebased away, and the branch was later rebuilt from its history without them, so they cannot be recovered. Before the fix, a rerun with the same fingerprint also replaced its row in place, so the first-attempt error rows for 2026-12-10 were already gone.
4. The 2026-12-10 InsurancePlan file (`05-InsurancePlan.ndjson.zst`, 460,319 bytes; its size and sha256 are in the row's fingerprint) came from CMS's public export on 2026-12-19. It sits outside git, beside the other release files.
5. `analysis/h58_lastupdated_check.py` over all five releases (see H58 below).

Before any rule ran, the run checked that each of the six resources has rows in every release. For 2026-05-08, 2026-08-20 and 2026-10-07 the counts equal the snapshots in `analysis/release-snapshots/`; 2026-11-03 and 2026-12-10 have no snapshot to compare against.

| Resource | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-11-03 | 2026-12-10 |
| --- | --- | --- | --- | --- | --- |
| practitioner | 7,441,211 | 7,373,232 | 7,481,907 | 7,538,602 | 7,578,182 |
| organization | 3,414,375 | 4,402,671 | 2,058,500 | 2,074,486 | 2,088,890 |
| location | 1,362,869 | 2,535,686 | 2,558,069 | 2,569,108 | 2,685,422 |
| endpoint | 1,360,585 | 1,128,169 | 1,140,836 | 1,269,382 | 1,280,629 |
| practitioner_role | 7,028,001 | 16,545,158 | 11,056,751 | 11,192,937 | 23,678,156 |
| organization_affiliation | 1,086,694 | 483,992 | 465,876 | 495,431 | 6,274,073 |

## Results

Numerator over denominator, per rule and release, from the 60 live rows of `dq-results.json`.

| Rule | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-11-03 | 2026-12-10 |
| --- | --- | --- | --- | --- | --- |
| `endpoint-org-linkage` | 19,334 / 114,071 | 16,262 / 110,973 | 16,247 / 111,259 | 16,246 / 111,255 | 19,167 / 122,621 |
| `endpoint-types-present` | 2 / 2 | 2 / 2 | 2 / 2 | 2 / 2 | 2 / 2 |
| `fhir-rest-endpoint-share` | 114,071 / 1,360,585 | 110,973 / 1,128,169 | 111,259 / 1,140,836 | 111,255 / 1,269,382 | 122,621 / 1,280,629 |
| `npi-check-digit` | 10,853,453 / 10,853,455 | 11,607,652 / 11,607,656 | 9,526,462 / 9,526,462 | 9,599,152 / 9,599,152 | 9,650,027 / 9,650,027 |
| `organization-coded-type` | 1,999,818 / 3,414,375 | 2,202,759 / 4,402,671 | 1,978,403 / 2,058,500 | 1,993,395 / 2,074,486 | 2,004,491 / 2,088,890 |
| `payer-directory-endpoints` | 1 / 114,071 | 1 / 110,973 | 194 / 111,259 | 194 / 111,255 | 610 / 122,621 |
| `payer-directory-path-signal` | 1 / 114,071 | 1 / 110,973 | 50 / 111,259 | 50 / 111,255 | 108 / 122,621 |
| `practitioner-phone-reachability` | 7,195,270 / 7,196,385 | 7,371,320 / 7,373,232 | 7,313,129 / 7,481,907 | 7,380,913 / 7,538,602 | 7,420,153 / 7,578,182 |
| `role-references-resolve` | 14,056,002 / 14,056,002 | 31,748,624 / 31,748,624 | 20,755,282 / 20,755,282 | 20,910,475 / 20,910,475 | 33,429,763 / 33,429,763 |
| `role-specialty-agreement` | 2,137,153 / 2,137,157 | 5,759,067 / 5,759,162 | 3,156,480 / 3,228,638 | 3,174,045 / 3,250,750 | 3,197,181 / 3,274,078 |
| `ssn-exposures` | 41 / 7,441,211 | 0 / 7,373,232 | 0 / 7,481,907 | 0 / 7,538,602 | 0 / 7,578,182 |
| `unresolved-references` | 1,942,902 / 2,173,388 (fail) | 107,860 / 108,584 | 108,374 / 109,215 | 120,358 / 121,278 | 123,273 / 124,203 |

## Agreement with the published points

Every rule paired with a measure in `measures.json` reproduces the published point exactly, in every release that has one: 19 of 19 pairs (`measure_agrees: true`). The pairs are endpoint-org-linkage, organization-coded-type, payer-directory-endpoints, practitioner-phone-reachability and ssn-exposures for 2026-05-08, 2026-08-20 and 2026-10-07; npi-check-digit for 2026-05-08 and 2026-08-20; and role-specialty-agreement for 2026-08-20 and 2026-10-07.

- The payer pairing is not an independent check. The rule reuses the classifier that produced the published points, so agreement shows that the archive path reads the same addresses, not that the classifier is right.
- `fhir-rest-endpoint-share` is not paired by `dq_run.py`, but its three values equal the published points (114,071 / 1,360,585; 110,973 / 1,128,169; 111,259 / 1,140,836).
- `role-specialty-agreement` at 2026-05-08 is not comparable: the published May point uses definition 1 (role codes were CMS Medicare specialty codes then, matched through the crosswalk), and the rule implements definition 2. The May row is 2,137,153 of 2,137,157 NUCC-shaped pairs; 3,209,233 pairs with other codes are excluded. The row is stored, not compared.
- Correction, 2026-12-19: the 41 in the table above and in the next item includes 5 records whose only match is an international fax number. The next item's 5 "international phone number" records are a different set (4 identifiers with a letter prefix and 1 phone value, per `2026-12-19-archive-ssn-removal.md`), which the phone guard excluded. On CMS's original file the corrected rule (version 2) reads 36. See `2026-12-19-h27-correction.md`.
- `ssn-exposures` at 2026-05-08 flagged 50 records. 41 match in `qualification`, the published 41. In 5 the only match is an international phone number, which H27 excludes. In the other 4 the pattern sits outside a name or an identifier value, which H27 does not count either. No value was selected or stored.
- 2026-11-03 and 2026-12-10 have no published points, so their rows read `no_point`. They are new measurements, recorded only as rows in `dq-results.json`.

The ten parquet rows of the first slice (`2026-11-03-dq-first-slice.md`, releases 2026-08-20 and 2026-10-07, five rules) carry `superseded_by`. They read a different input, and the two `role-references-resolve` rows ran version 1 of the rule. Their values are identical.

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

Resolved / present, per referring resource type, which is what the expectation tests:

| Type | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-11-03 | 2026-12-10 |
| --- | --- | --- | --- | --- | --- |
| PractitionerRole | 21,111,851 / 21,140,818 (99.9%) | 52,541,929 / 52,541,929 (100.0%) | 35,544,328 / 35,544,328 (100.0%) | 35,743,833 / 35,743,833 (100.0%) | 35,926,917 / 35,926,917 (100.0%) |
| OrganizationAffiliation | 1,942,902 / 2,173,388 (89.4%) | 967,953 / 967,953 (100.0%) | 931,752 / 931,752 (100.0%) | 990,862 / 990,862 (100.0%) | 12,548,146 / 12,548,146 (100.0%) |
| Endpoint | 130,318 / 130,318 (100.0%) | 107,860 / 108,584 (99.3%) | 108,374 / 109,215 (99.2%) | 120,358 / 121,278 (99.2%) | 123,273 / 124,203 (99.3%) |

The expectation holds in every release except 2026-05-08. There OrganizationAffiliation resolves 1,942,902 of 2,173,388 references (89.4%), below 99%. Most of the gap is one field: 224,445 of the 1,086,694 affiliation `organization` references (20.7%) name an organization missing from the May Organization file. PractitionerRole and Endpoint stay above 99% in every release. From 2026-08-20 on, the only unresolved references are endpoints' managing organizations, 724 to 930 a release, so Endpoint is the worst type at 99.2% to 99.3%. No OrganizationAffiliation in any release carries a location or endpoint reference, and the JSON controls show the affiliation JSON was read in every release.

Network references are not part of H59 as registered, because the registration lists its eight fields. The rule reports them in its detail and leaves them out of the pass or fail test. They first appear at 2026-08-20, in the role extension and `OrganizationAffiliation.network`: 396,183 role and 17,536 affiliation network references then, about the same at 2026-10-07 and 2026-11-03, and none unresolved in any release. At 2026-12-10 they grow to the counts in the next section. 2026-05-08 carries none. Adding them to H59 would need a registration change.

## Identifiers and two larger files at 2026-12-10

**Identifiers.** Between 2026-11-03 and 2026-12-10 CMS dropped the type prefix from every resource id. The change first appeared in the 2026-12-02 export, which the archive does not hold (`2026-12-08-cms-4214-element-fitness.md`). `Practitioner-<NPI>` became the bare NPI, `Endpoint-<uuid>` the bare UUID, and references followed (`Practitioner/<NPI>`, `Organization/<NPI>`). Inside the release, ids and references agree. Every rule here resolves references within one release only, so the change affects no rule: `role-references-resolve` resolves all 33,429,763 practitioner and organization references, and H59 finds no unresolved role or affiliation reference. No rule joins or compares across releases on an `_id` or a raw reference; the only cross-release value is each rule's control count, which is a count. Any later diff across this change must join Practitioner and Organization on the NPI and strip the old prefix from Endpoint and Location ids, or it will report every record as changed. With the prefix stripped, endpoint and location ids carry over from 2026-11-03 to the 2026-12-02 export at 100.0%, rounded (the same run doc).

**Null organization references are absent, not unresolved.** 13,926,549 of the 23,678,156 roles carry no organization reference. Both `role-references-resolve` and H59 count a missing or empty reference as absent: it leaves the denominator, and it is never counted as unresolved. That is the rule H50 set (presence and resolution are different defects), and the H59 registration says the same.

**What the rules show about the jump.** PractitionerRole went from 11,192,937 records at 2026-11-03 to 23,678,156, and OrganizationAffiliation from 495,431 to 6,274,073. The H59 detail shows:

- Roles with an organization reference barely moved: 9,717,538 to 9,751,607. Roles with a location reference moved from 8,900,032 to 8,918,692. Almost all of the growth is roles with no organization: 1,475,399 at 2026-11-03, 13,926,549 at 2026-12-10.
- Of those 13,926,549 roles, 1,079,263 list an endpoint. 12,847,286 roles carry one network reference each, through the NDH extension `base-ext-network-reference`, which names an Organization. None is unresolved, and together they name 1,038 distinct organizations.
- Every one of the 6,274,073 affiliations names an organization and a participating organization, and every one resolves. 5,783,302 of them also carry one `network` reference each; none is unresolved, and they name 2,218 distinct organizations.
- Role specialty pairs grew from 3,250,750 to 3,274,078 while roles grew by 12.5 million, so almost none of the added roles carries a value in `_specialty_codes` that pairs with a practitioner taxonomy code. Phone reachability held at 97.9% of active practitioners.

These are counts, not an explanation. These files do not say why CMS added the records.

## H58: is meta.lastUpdated a real edit date?

No. In all five releases `meta.lastUpdated` behaves as an export stamp, not an edit date. That is inferred from one timestamp or one short window per file; when CMS wrote each export was not observed. So these files carry no staleness measure, and none is published. H58 stays pre-registered.

`analysis/h58_lastupdated_check.py` grouped `meta.lastUpdated` by calendar day for every record of every resource in every release (counts only; output in `2026-12-18-h58-lastupdated.json` beside this file). It checked that the rows it read equal the archive's count for each table.

- Each file carries one to seven distinct timestamps in total. Practitioner, Location and Endpoint carry exactly one per release: all 7,578,182 practitioners at 2026-12-10 read `2026-12-10T07:56:04.348868Z`. PractitionerRole and OrganizationAffiliation carry one at 2026-05-08 and two from 2026-08-20 on; Organization carries five to seven.
- Within a release, every timestamp falls inside one window. It is 21 minutes at 2026-05-08 and 9 hours 3 minutes at 2026-08-20, where Organization stamps run from 07:21 to 16:24 UTC. Each later release spans 2 hours 1 minute to 2 hours 18 minutes.
- The only file spanning two calendar days is Organization at 2026-10-07. 1,042 of its 2,058,500 records are stamped 2026-10-06, from 22:35 UTC; 2,057,438 read 2026-10-07 and 20 carry no stamp. That fits one export run crossing midnight UTC.
- 2026-08-20 is stamped 2026-08-05 throughout, fifteen days before the release date the archive records for it. That dates the export, not the records.
- 37 organizations at 2026-08-20 and 20 at each later release carry no `meta.lastUpdated`.

Inside a release, nearly every record of a file reads the same date, so the date cannot tell a changed record from an unchanged one. A staleness measure would need a source that dates edits, which these files are not. The H58 registration stays as registered. The first half of its null hypothesis held in every release: nearly every record of a file carries the same date. The second half did not hold at 2026-08-20: the stamp is fifteen days before the release date, not on or just before it.

## Payer directory endpoints at 2026-12-10

With the 2026-12-10 InsurancePlan file, 610 of 122,621 FHIR REST endpoints are payer provider-directory addresses, against 194 at 2026-10-07 and 2026-11-03. 537 are CMS Medicare Advantage bulk-file addresses, 71 are FHIR API bases and 2 are unfilled templates. The detail also counts 537 addresses that carry a plan's contract ID; that count is a separate signal and happens to equal the bulk-file count. By path and host: path only 55, host only 502, both 53. The narrower path-keyword count is 108. This is a measured row, not a published point; whether it becomes a published point in Directory Readings is Gene's decision.

## Cost

$0 expected; R2 requests were not metered. Nothing ran on BigQuery or a Databricks warehouse, and no paid service was added.

- The rules read the archive's Delta tables on R2 with a read-only key. R2 charges no egress fee. R2 bills reads per request as class B operations. The run did not count its requests, so the $0 assumes it stayed inside the account's monthly free allowance of class B operations.
- Read volume: each release reads the flattened columns the rules name, plus the stored JSON of practitioner, role, location, affiliation and endpoint for the JSON rules. Bytes were not metered.
- The 2026-12-10 InsurancePlan file came from CMS's public download (460 KB).

## Left open

- `vendor-filled-attribution` and `role-coverage-pa` are not rules, as planned.
- The local laptop network dropped several times overnight. The retry and `--rule` changes make a rerun cheap, but a scheduled run would be steadier on a runner than on a laptop.
- H57 (NPPES record agreement) is registered and not computed; it is the next step's work.
- Follow-ups from the code review of 2026-12-19, left unfixed so the rule code hash the rows carry stays valid:
  - Fixed in PR #270: `analysis/dq_run.py:204-206`: an identical rerun dropped the old row, and a row superseded by the dropped row kept a `superseded_by` stamp that no longer matched any row. Rather than re-point those stamps, an identical rerun now keeps the stored row and drops the new one, so no stamp changes and the original `git_sha` and `run_at` stay. A test reads the committed file through the merge with no new rows: it comes out byte-identical, with no dangling stamp.
  - Fixed in PR #270: `analysis/dq_run.py:198-199`: a lower-version row run later (from an old checkout) was stored live beside the higher version. It is now stored already superseded by the highest live higher-version row that is not an error. A higher live row that is an error does not block it, as an error never replaces a measurement elsewhere in the merge. A row that would be stored already superseded (a lower version, or an error behind a good row) is dropped when a stored row, live or superseded, is identical to it, so repeating such a run adds nothing.
  - `ndh_quality/ndh_quality/rules/rule_unresolved_references.py:110`: `has_ep` counts an endpoint entry with no reference. It feeds `role.no_organization_with_endpoint` (1,079,263 at 2026-12-10), which is reported, not tested. The fix is to count only non-empty references. Fixed 2026-12-19: no value moved (1,079,399 at 2026-11-03, 962,145 at 2026-10-07, 945,509 at 2026-08-20, 0 at 2026-05-08 and 1,079,263 at 2026-12-10, the same under both rules), because no role in those releases lists only endpoint entries without a reference.
