# Provider enrichment: public files on the profile, 2026-12-18

## What changed

`/provider/[npi]` now shows Context sections built from public CMS, HRSA, USDA and Census files. An individual gets Hospitals, Medicare patients and Area. An organization gets Hospital facts and Area. Each section is found, none found or not checked, and a failed read is never shown as an empty list. The sections state what the source file says and nothing more. No agency made, reviewed or endorsed this work.

## Sources and row counts

We measured all counts on 2026-12-18. The build refuses to run when a source falls below its floor, which is 90% of the count below (`FLOORS` in `analysis/build_provider_enrichment.py`).

| Source | Rows |
| --- | --- |
| Medicare Facility Affiliation (`27ea-46a8`) | 2,303,305 |
| Hospital General Information (`xubh-q36u`) | 5,435 |
| Medicare Physician & Other Practitioners by Provider (CY2024 data, CMS title date 2024-12-01) | 1,296,739 |
| HRSA HPSA primary care | 81,289 |
| HRSA HPSA mental health | 42,683 |
| HRSA HPSA dental | 47,978 |
| USDA ERS Rural-Urban Continuum Codes 2023 | 9,703 |
| Hospital Enrollments (data.cms.gov) | 9,120 |
| Hospital All Owners (data.cms.gov) | 147,029 (type I 124,294, type O 22,735) |
| Census 2010 ZCTA-to-county (`analysis/zip_county.py`) | 33,120 |

The HRSA files are `BCD_HPSA_FCT_DET_PC.csv`, `_MH.csv` and `_DH.csv`. The RUCC file is `https://www.ers.usda.gov/media/5768/2023-rural-urban-continuum-codes.csv`; the earlier `_laserfiche` link is dead and was fixed in PR #252.

## Build output

3,900 per-NPI shard files totalling 31,690,043 bytes (build `20261218T1757Z`, after the fixes below), the largest 9,312 bytes. 1,466,364 NPIs carry at least one fact. The hospital reference holds 5,435 hospitals and the area reference 33,120 ZIPs. The build took about 2 minutes and peaked at 4.1 GB of memory on a laptop.

## Controls on what was parsed

A row floor cannot see a renamed column: the file still has its rows, the parse yields nothing, and every profile would read "none found". Three more checks run before anything is written.

**Header columns.** `REQUIRED_COLUMNS` lists the columns each source is read by, the ownership crosswalk included. A missing column, or a file with no rows, raises naming the source and the column.

**Parsed floors.** `PARSED_FLOORS` is 90% of the build of 2026-12-18:

| Parsed result | Measured | Floor |
| --- | --- | --- |
| NPIs with a hospital affiliation | 945,737 | 851,163 |
| NPIs in the Medicare by-provider file | 1,296,739 | 1,167,065 |
| Counties in a primary care shortage area (whole or part) | 1,200 | 1,080 |
| Counties in a mental health shortage area | 2,035 | 1,831 |
| Counties in a dental care shortage area | 671 | 603 |
| Counties with a 2023 RUCC | 3,233 | 2,909 |
| Hospitals in Hospital General Information with an ownership entry | 5,186 | 4,667 |

**CCN padding and its control.** The ownership crosswalk (`hospital-ownership-crosswalk.csv`) drops the leading zero of some CCNs: 2,507 of its 22,302 rows carry a 5-digit CCN. Hospital General Information and Hospital Enrollments carry 6. The build pads every all-digit CCN to 6 characters (`ccn6`) in all four files it reads them from; a CCN with a letter is left as it is. The published crosswalk and `analysis/ingest_cms_ownership.py` are unchanged (a separate follow-up). Of the 7,521 distinct normalised crosswalk CCNs, 4,280 are in Hospital General Information (0.5691); before padding 3,592 matched, so 688 hospitals gained their ownership facts. The rest are not in that file, so the share is low by nature. `CCN_IN_HGI_FLOOR` is 0.512, 90% of the measured share, and catches a normalisation that breaks.

The HRSA date is now required: a discipline file with no readable record date raises instead of taking today's date.

## County codes: 2010 against current

The ZIP-to-county file is Census 2010 and keys on 2010 county codes. RUCC 2023 and HRSA key on current ones. Before this fix a ZIP whose 2010 code has no RUCC 2023 row read "Not in a geographic shortage area" for all three disciplines, which was false for 46102 and 02158: both are whole-county shortage areas for primary care in the HRSA file. `FIPS_RENAMED` maps three 2010 codes that are absent from RUCC 2023, each to the one current code that is present, before both lookups, and the area keeps the current code:

| 2010 code | Current code | County | ZIPs in the ZIP file |
| --- | --- | --- | --- |
| 46113 | 46102 | Oglala Lakota County, SD | 7 |
| 02270 | 02158 | Kusilvak Census Area, AK | 12 |
| 51515 | 51019 | Bedford city, VA, mapped to Bedford County | 0 (no ZIP has it as its main county) |

Checked on the build of 2026-12-18: ZIP 57770 now reads code 46102, RUCC 9, and a whole-county shortage area for primary care, mental health and dental care; so does 57752.

A county still absent from RUCC after the mapping is unmatched, and its RUCC and its shortage status are both null, never "none", because HRSA uses the same current codes. That is Valdez-Cordova, AK (02261, 8 ZIPs) and the eight Connecticut 2010 counties (09001 to 09015, 282 ZIPs; RUCC 2023 lists Connecticut planning regions instead): 290 ZIPs in all. The page prints "Rural or metro: not matched for this county." and "Shortage areas: not matched for this county. The ZIP file uses 2010 county codes and HRSA uses current ones."

## Why R2 and not a second BigQuery table

BigQuery bills a 10 MB minimum for each table a query references. The existing digest query alone billed 10,485,760 bytes. The same query joined to a second table billed 20,971,520 bytes, so enrichment in BigQuery would have doubled the per-profile cost. The enrichment files sit in a private Cloudflare R2 bucket instead. That adds no BigQuery bytes. R2 has no egress fee, and its free tier (10 GB-month of storage, 1 million Class A and 10 million Class B operations a month) covers the current use, so the read cost per profile is $0 at current traffic.

## Why a daily ceiling on digest queries

On 2026-12-15 from 21:00 to 2026-12-16 02:00 UTC, about 22,000 uncached digest queries ran on distinct NPIs from a source we could not identify. `PROFILE_QUERY_DAILY_CEILING` (default 3000, `src/lib/profile-ceiling.ts`) now bounds that at 3,000 a day. The counter is `profile-bq:d:<YYYY-MM-DD>` in `rate_limit_buckets`, the admin gets one alert a day, and a counter that cannot be read fails open, so a database fault does not take profiles down. Cache hits and joins to a query already in flight do not count; only a query about to run does. The ceiling check runs inside the digest's 20-second limit with its own 2-second limit, and a check that is late or fails allows the query. When the ceiling refuses the query and CMS and NPPES both have no record, the profile is a 404, the same answer an unknown NPI or a removed one gets.

## Access

The bucket `ainpi-enrichment` is private with public access off. Two tokens, each scoped to that bucket only: a write token (GitHub secrets `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RW_KEY_ID`, `R2_ENRICH_RW_SECRET`) used by `.github/workflows/provider-enrichment-refresh.yml`, and a read-only token (Vercel production and preview `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RO_KEY_ID`, `R2_ENRICH_RO_SECRET`) used by `frontend/src/lib/provider-enrichment.ts`. Checked 2026-12-18: the read key cannot write, the write key cannot reach the archive bucket, and no public URL answers.

## Upload

The first two builds were uploaded from a local run with `--upload` on 2026-12-18, because a dispatch-only workflow cannot run before it is on main. Build `20261218T1741Z` came from the code before the final review fixes. Build `20261218T1808Z` came from the fixed code and is the one `current.json` points to. The row counts and parsed counts matched the measured run above, and the script reported "uploaded and verified".

Read back with the read-only key:

- `enrichment/current.json` is `{"build":"20261218T1808Z"}`.
- The manifest lists seven sources (facility_affiliation, hospital_general, hospital_ownership, hpsa, medicare_by_provider, rucc, zip_county) and 1,466,364 NPIs.
- ZIP 57770 reads FIPS 46102 (Oglala Lakota County, SD), RUCC 9, and a whole-county shortage area in all three disciplines. Under the retired code 46113 it had read as no shortage area.
- ZIP 06010 reads FIPS 09003 with no county, RUCC or shortage data. That is the unmatched case: the ZIP file uses 2010 county codes and Connecticut's no longer exist in the current files.
- npi/ is 31,690,043 bytes and the largest shard is 9,312 bytes.

Both builds are under `enrichment/`. The build keeps the newest three, so the older one is pruned after two more builds.

## Limits

A clinician absent from a file reads "none found", which describes the file, not the person. CMS leaves out clinicians with fewer than 11 Medicare patients, and anyone who did not bill Part B that year. The ZCTA file is 2010 geography. Open Payments is not part of the enrichment and is not shown on profiles.
