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

3,900 per-NPI shard files totalling 31,689,755 bytes, the largest 9,312 bytes. 1,466,364 NPIs carry at least one fact. The hospital reference holds 5,435 hospitals and the area reference 33,120 ZIPs. The build took about 2 minutes and peaked at 4.1 GB of memory on a laptop.

## Why R2 and not a second BigQuery table

BigQuery bills a 10 MB minimum for each table a query references. The existing digest query alone billed 10,485,760 bytes. The same query joined to a second table billed 20,971,520 bytes, so enrichment in BigQuery would have doubled the per-profile cost. The enrichment files sit in a private Cloudflare R2 bucket instead. That adds no BigQuery bytes. R2 has no egress fee, and its free tier (10 GB-month of storage, 1 million Class A and 10 million Class B operations a month) covers the current use, so the read cost per profile is $0 at current traffic.

## Why a daily ceiling on digest queries

On 2026-12-15 from 21:00 to 2026-12-16 02:00 UTC, about 22,000 uncached digest queries ran on distinct NPIs from a source we could not identify. `PROFILE_QUERY_DAILY_CEILING` (default 3000, `src/lib/profile-ceiling.ts`) now bounds that at 3,000 a day. The counter is `profile-bq:d:<YYYY-MM-DD>` in `rate_limit_buckets`, the admin gets one alert a day, and a counter that cannot be read fails open, so a database fault does not take profiles down. Cache hits and joins to a query already in flight do not count; only a query about to run does.

## Access

The bucket `ainpi-enrichment` is private with public access off. Two tokens, each scoped to that bucket only: a write token (GitHub secrets `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RW_KEY_ID`, `R2_ENRICH_RW_SECRET`) used by `.github/workflows/provider-enrichment-refresh.yml`, and a read-only token (Vercel production and preview `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RO_KEY_ID`, `R2_ENRICH_RO_SECRET`) used by `frontend/src/lib/provider-enrichment.ts`. Checked 2026-12-18: the read key cannot write, the write key cannot reach the archive bucket, and no public URL answers.

## Upload

Pending first workflow run. The controller records the build id, the `current.json` read-back and the manifest read-back here after it.

## Limits

A clinician absent from a file reads "none found", which describes the file, not the person. CMS leaves out clinicians with fewer than 11 Medicare patients, and anyone who did not bill Part B that year. The ZCTA file is 2010 geography. Open Payments is not part of the enrichment and is not shown on profiles.
