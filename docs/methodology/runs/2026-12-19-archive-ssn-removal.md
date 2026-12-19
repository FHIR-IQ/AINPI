# Social security numbers removed from the release archive

Run date: 2026-12-19. Scope: the Delta tables behind the open share
`ainpi-ndh-archive` (`ainpi_r2.ainpi`, on Cloudflare R2) and the staging copy
(`workspace.ainpi`). Counts only: this document records no value, NPI or record id.

## Why

CMS's 2026-05-08 NDH export carried social security numbers in Practitioner
records (H27). CMS removed them from later releases, but the archive keeps every
release as CMS published it, so it was republishing them.

## What the archive held

AINPI read every count below from R2 with the read-only key, at no warehouse cost.

| Release | Practitioner records with a JSON `"value"` that is exactly `###-##-####` |
| --- | --- |
| 2026-05-08 | 36 |
| 2026-08-20, 2026-10-07, 2026-11-03, 2026-12-10 | 0 |

Organization records held none in any release, and neither did the flattened
`_telecom` column. Each of the 36 records holds one such value, in
`qualification[].identifier[].value`, with no identifier type. No name field
held one.

## Every record H27's pattern flags, accounted for

H27 and the `ssn-exposures` rule first flag any Practitioner record whose JSON
holds `\b\d{3}-\d{2}-\d{4}\b`. For 2026-05-08 that is 50 records. AINPI read each
match from the local copy of CMS's original file and recorded only its field,
its shape with digits masked, and its first digits. `011` is the US
international dialing prefix; `00` is the prefix most other countries use.

| Records | Field and shape | Reading | Rule bucket | Archive |
| --- | --- | --- | --- | --- |
| 36 | identifier value, exactly `###-##-####` | social security number | `in_qualification` | replaced |
| 5 | 7 fax values `###-##-####-##-####`, 6 beginning `011`, 1 beginning `00` | international fax number | `in_qualification` | kept |
| 4 | 6 phone values `###-##-####-####` or `###-##-####-######`, all beginning `011` | international phone number | not counted | kept |
| 4 | identifier values `x###-###-##-####` | identifier with a letter prefix, not read further | `intl_phone_false_positives` | kept |
| 1 | phone value `##-###-##-####` | international phone number | `intl_phone_false_positives` | kept |

H27 and the reading counted 41 for 2026-05-08, 5 more than the 36 above. Its
phone guard looks for `##-###-##-####` anywhere in the record and does not catch
the fax shape, so those 5 records count as confirmed. The published 41 is
therefore 36 records with a social security number and 5 records with
international fax numbers. H27 and the reading were corrected to 36 the same
day (`2026-12-19-h27-correction.md`). The 4 identifiers of shape `x###-###-##-####` were not examined beyond
their shape, and stay as CMS published them.

## What AINPI did

1. `analysis/databricks_publish.py --redact-ssn --release 2026-05-08`. It first
   checks the pattern on the warehouse against a synthetic literal. It then
   UPDATEs every matching value to `[removed by AINPI]` and runs
   `REORG ... APPLY (PURGE)` on both catalogs, with `ainpi-r2-location`
   switched to the read-write credential for the write and back to read-only
   after.
2. History sharing cannot be turned off for these tables: Databricks requires a
   table with deletion vectors to be shared WITH HISTORY
   (<https://docs.databricks.com/aws/en/opensharing/create-share>). Instead,
   `delta.deletedFileRetentionDuration` was set to 0 for one
   `VACUUM ... RETAIN 0 HOURS` on each practitioner table, then unset. The VACUUM
   deleted the files that held the values, so no version of the table can
   return them.
3. **Correction made the same day.** The first pass used a wider pattern that
   also matched the 7 international fax numbers and replaced them. AINPI
   restored them from the local original, after checking that each of the 5
   archive records matched CMS's original byte for byte apart from the
   markers. The pattern now matches the exact form only. The intermediate files
   held markers where the fax numbers had been, and no social security number. A final
   `REORG ... WHERE release_date = '2026-05-08' APPLY (PURGE)` rewrote the
   partition without deletion vectors.
4. The loader applies the same pattern on every practitioner and organization
   load, so a reload of 2026-05-08 cannot bring the values back.

## Checks after the change

| Check | Result |
| --- | --- |
| Warehouse, both catalogs: exact-form values in any release | 0 |
| Warehouse, both catalogs: 2026-05-08 records carrying the marker | 36 |
| Warehouse, both catalogs: 2026-05-08 rows | 7,441,211 (unchanged) |
| Raw read of every parquet object under the R2 2026-05-08 prefix, after the VACUUM and before the restore | 0 exact-form values |
| Recipient read through the public open-sharing credential (delta response format), 2026-05-08: files, deletion vectors | 9 files, none with a deletion vector |
| Same read: exact-form values, markers, rows | 0, 36, 7,441,211 |
| Recipient request for version 5, the last before the UPDATE: 2026-05-08 files listed, answering 404 | 8 of 8 |
| Same request for the current version, as a control: files answering 206 | 9 of 9 |
| Change Data Feed on the shared table | off (share listing `cdf_enabled: false`) |
| PractitionerRole, Location, Endpoint and OrganizationAffiliation, every release: records holding `\b###-##-####\b` anywhere | 0 |
| R2 location credential at the end | read-only |

## Not changed

- The staging parquet in the `staging` volume and the local exports still hold
  CMS's original file. Both are private.
- `dq-results.json` keeps 41 for 2026-05-08. It was read from the archive
  before this change (practitioner table version 5), and it carries the same 5
  fax records as H27. They sit in its `in_qualification=41` bucket, not in
  `intl_phone_false_positives=5`, which counts 5 other records the phone guard
  already excludes. Superseded the same day by version 2 rows, which read 36
  on the archive (`2026-12-19-h27-correction.md`).
- `workspace.ainpi.practitioner` received the same UPDATE, REORG and VACUUM, but
  its storage is managed by Databricks and was not read file by file. It is not
  shared.
- Recipients who downloaded 2026-05-08 before 2026-12-19 keep their copies.
- No ainpi.dev page or API returns these values today. The per-NPI digest
  stores no identifier or telecom values, `/api/provider-search` maps
  qualifications without their identifier values, and the live profile drops any
  identifier that holds a dashed social security number.
