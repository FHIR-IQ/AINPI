# Medicare enrollment files on the profile, 2026-12-18

## What changed

The enrichment build (`analysis/build_provider_enrichment.py`) now reads six more public files, each by NPI only, and the provider profile shows what they say:

- a "Medicare enrollment" Context section: ordering and referring, attending or rendering on institutional claims, opt-out and revalidation for a person; revalidation only for an organization;
- one clause in the summary when a person opted out of Medicare;
- the identity row gives the deactivation date when NPPES returns no record and the NPPES Deactivated NPI Report lists the NPI;
- a line in the endpoints section, and a fix item, when CMS's report of providers with no digital contact information in NPPES lists the NPI.

Each fact names its file and the file's own date. A file older than its age limit is "not checked", never "not on the file". These sections restate what the files say. No agency made, reviewed or endorsed this work.

Spec: `docs/superpowers/specs/2026-12-18-profile-step1-design.md`, Part A.

## Sources

Every data.cms.gov file is resolved at build time through `https://data.cms.gov/data.json` by title (`<base> : <YYYY-MM-DD>`, newest date wins), because the download URLs carry a content hash that rotates. The deactivation report is the newest file named on `https://download.cms.gov/nppes/NPI_Files.html`, by the MMDDYY date in its name, V2 preferred. All reads used curl with the build's own user agent; data.cms.gov answered every request.

| Key | File (catalog title on 2026-12-18) | File name | Data date (`as_of`) | Shard field |
| --- | --- | --- | --- | --- |
| `order_referring` | Order and Referring : 2026-12-11 | `OrderReferring_20261210.csv` | 2026-12-10 | `or` |
| `fiss_attending` | Fiscal Intermediary Shared System Attending and Rendering : 2026-12-11 | `FISS_AR_20261210.csv` | 2026-12-10 | `ar` |
| `opt_out` | Opt Out Affidavits : 2026-10-02 | `Opt_Out_List_October2026_v2.csv` | 2026-12-03 | `oo` |
| `revalidation` | Revalidation Due Date List : 2026-12-01 | `revalidation_base.csv` | 2026-12-01 | `rv` |
| `deactivated` | NPPES Deactivated NPI Report | `NPPES_Deactivated_NPI_Report_121426_V2.zip` | 2026-12-14 | `dx` |
| `no_digital_contact` | Public Reporting of Missing Digital Contact Information : 2026-09-01 | `Q3_2026_Providers without Endpoints -30Sep2026 03-01-16.csv` | 2026-09-30 | `ndc` |

Decoy titles exist in the catalog and are not matched: "Revalidation Reassignment List", "Revalidation Clinic Group Practice Reassignment", and "Revalidation Due Date List : 2024-04-01a1" / "a2" (no clean date). A test covers them.

## Row counts and parsed counts

Measured on 2026-12-18. `FLOORS` and `PARSED_FLOORS` are 90% of these, rounded down. The build checks every floor before it writes anything.

| Source | Rows read | NPIs parsed | Row floor | Parsed floor |
| --- | --- | --- | --- | --- |
| Order and Referring | 2,081,389 | 2,081,385 | 1,873,250 | 1,873,246 |
| FISS Attending and Rendering | 2,073,188 | 2,073,187 | 1,865,869 | 1,865,868 |
| Opt Out Affidavits | 59,566 | 58,766 | 53,609 | 52,889 |
| Revalidation Due Date List | 3,004,706 | 2,489,223 | 2,704,235 | 2,240,300 |
| NPPES Deactivated NPI Report | 364,229 | 364,229 | 327,806 | 327,806 |
| Missing Digital Contact Information | 4,034,057 | 4,034,057 | 3,630,651 | 3,630,651 |

What the files hold, measured on the same copies:

- Order and Referring: columns `NPI, LAST_NAME, FIRST_NAME, PARTB, DME, HHA, PMD, HOSPICE`. 543 rows are N in all five columns; they are kept as "on the file, eligible for none of the five". A repeated NPI keeps every Y.
- Opt Out Affidavits: 738 NPIs have more than one row; 1,051 rows have an end date before the file's newest `Last Updated` (2026-12-03); 217 start on 2027-01-01. 2,529 rows carry the newest `Last Updated` date, 2026-12-03.
- Revalidation Due Date List: about 40 rows have a blank NPI and are skipped. `Revalidation Due Date` is blank in 2,713,225 rows (stored as "TBD") and a date in 291,481; `Adjusted Due Date` is always blank. Of the dated rows, 246,773 fall before 2026-12-01 (the oldest in July 2023) and 44,708 on or after it. Provider types: Non-DME Part B 2,863,783 rows, Part A 71,403, DME 69,520. One NPI carries up to 51 distinct (due, state, type) entries. No dated row failed to parse (`revalidation_bad_due` 0).
- NPPES Deactivated NPI Report: one `.xlsx` in the zip, sheet `DeactivatedNPIs`; row 1 reads "NPPES Deactivated Records as of Dec 14 2026", row 2 is the header `NPI, NPPES Deactivation Date`, dates are `MM/DD/YYYY` text.
- Missing Digital Contact Information: the header is `NPI, Provider Name` with a leading space on the second name, so header names are stripped. Every row is a distinct NPI.

## Build output

A full local build without `--upload` on 2026-12-18, timed with `/usr/bin/time -l`:

| Measure | Value |
| --- | --- |
| Wall time | 215 s (downloads included) |
| Peak resident memory | 4,165,730,304 bytes (4.17 GB); the build before these sources peaked near 4.1 GB, because the enrollment files are parsed after the affiliation and Medicare tables are freed |
| NPIs with any data | 5,392,252 |
| NPI shards | 3,900; 70,370,185 bytes gzipped, 543,787,501 bytes as JSON |
| Largest shard | 19,647 bytes gzipped; about 154 KB as JSON (median about 139 KB) |
| Whole build | 70,782,029 bytes in 3,904 objects |

The enrollment sources alone took 40.8 s and about 2.0 GB of resident memory when parsed on their own.

Reader cost at this size, measured in Node on 100 shards: about 0.34 MB of heap per parsed shard and 1.4 ms to gunzip and parse one. The reader's LRU holds up to 500 objects for 24 hours, so a full cache of bucket files would hold about 170 MB; the 4 s read limit is far above the parse time. R2 storage for the three builds kept is about 212 MB, and a weekly build is 3,904 writes, both inside the free tier.

## Age limits

`ENROLLMENT_MAX_AGE_DAYS` in `frontend/src/lib/provider-enrichment.ts`: order_referring and fiss_attending 30 days; opt_out 75; revalidation and deactivated 60; no_digital_contact 150. The reader compares each `as_of` with its own clock on every lookup, so a cached build ages correctly. A copy past its limit reads "Our copy of <file> is from <date>, too old to rely on." A date that cannot be read, or one in the future, is not relied on either. `provider-enrichment-refresh.yml` now runs weekly on Monday 07:00 UTC as well as on dispatch. A failed run opens one issue, "Provider enrichment refresh failed", or comments on it while it is open (the `ndh-release-watch.yml` pattern: `contents: read`, `issues: write`, the built-in token). The live build does not change on a failure, because `enrichment/current.json` is written last.

**Why opt-out is 75 days, not 60 (changed after review, 2026-12-18).** The spec set 60. CMS publishes this file about monthly but not on a schedule: the review counted a 59-day gap between updates. From the `modified` dates of the 42 "Opt Out Affidavits" entries in data.cms.gov's `data.json` (read 2026-12-18, 2023-05 to 2026-12) the longest gap is 55 days (2026-05-26 to 2026-07-20; there is no May 2026 file). Our `as_of` is the newest `Last Updated` inside the file, which runs about 4 days ahead of the catalog date (2026-12-03 against 2026-12-07), and the weekly build adds up to 7 days. A 59-day gap plus 4 plus 7 is 70 days, so at 60 a normal late month would turn every opt-out to "not checked" while the copy is still CMS's newest; 75 leaves 5 days over that. The cost is that a copy up to 75 days old is still read as current.

## Decisions

Choices the spec left open or that the real files forced, recorded here so they can be revisited.

1. **Opt-out date is the newest `Last Updated` in the file, not the catalog title date.** CMS titles the newest file "Opt Out Affidavits : 2026-10-02" and names it `October2026_v2`, but the data.json entry was modified 2026-12-07 and its rows run to `Last Updated` 2026-12-03. Read by title date, the copy was already 77 days old on 2026-12-18, past the spec's 60-day limit (and 2 days past the 75 days now used), and every opt-out would read "not checked". The row says "Medicare's opt-out list, entries updated through December 3, 2026" and the summary "per CMS's opt-out list (updated through December 2026)", wording chosen so that a reader holding CMS's file titled October 2026 is not told the date is the file's. The build raises if no `Last Updated` date can be read, rather than using the title date or the build date in its place.
2. **Order and Referring and FISS are dated by the date in the file name** (`_20261210`), not the title date (2026-12-11). The name falls back to the title date when it carries none.
3. **The digital contact report is dated by the date in its file name** (`30Sep2026`), else the end of the catalog's period (`temporal`), else the title date. The page shows it as a quarter, "Q3 2026".
4. **Revalidation is dated by the catalog title date**, because the file carries no date. A blank due date is stored as "TBD", which the CMS description defines ("If a provider's due date does not fall within the ensuing six months, the due date is marked 'TBD'"). A due date that cannot be parsed is skipped and counted (`revalidation_bad_due`), never turned into TBD.
5. **A due date before the list's own date is labelled as one.** 246,773 of 291,481 dated rows fall before 2026-12-01, back to July 2023, so "Due July 31, 2023" alone would read as an upcoming date. Such a line reads "Due <date> for the <state> enrollment (<type>), a date already past when CMS published the list." The page does not guess why.
6. **The deactivation report is dated by its sheet's title row** ("as of Dec 14 2026"). The build raises when that row is missing.
7. **Opt-out keeps one affidavit per NPI**: the one in force on the list's date, else the latest start, then the latest end. Of the 738 NPIs with more than one row, 11 had a renewal starting after the affidavit in force, which "latest start" alone would have shown. `order_refer` is yes, no or "not stated" when the column is neither Y nor N. A `Last Updated` date after the build day is ignored, so one mistyped row cannot date the whole file into the future.
7a. **An opt-out that had ended or not started on the list's date says so.** After the choice above, 1,030 NPIs carry an opt-out that ended before 2026-12-03 and 211 one that starts on 2027-01-01. Their line adds "an opt-out that had ended when CMS published the list" or "... had not started ...", and neither enters the summary: the summary clause is only for an opt-out in force on the list's date.
8. **`type` in revalidation is CMS's `Provider Type Text`** (Part A, DME, Non-DME Part B), written as CMS writes it.
9. **Revalidation lines**: dated enrollments first, soonest first, ten shown then "And N more with a due date"; enrollments with no date are listed together on one line, ten names then "and N more". Organizations see the same row.
10. **The deactivation sentence reaches the summary.** The summary already prints the identity row's summary, so when the report applies, "NPPES deactivated this NPI on <date> (NPPES Deactivated NPI Report, <Month YYYY>)." replaces "This NPI is not in NPPES, or it has been deactivated." there. The spec's "nothing else from Part A enters the summary" is read as "no new sentence": this changes an existing one.
11. **The deactivation branch needs NPPES read and silent.** If NPPES could not be read, the row stays "not checked"; the report does not stand in for the registry. The branch comes before the CMS-unread check, like the existing NPPES-inactive branch, and carries the "CMS directory could not be read" detail when that applies.
12. **A deactivated NPI that no source has is still a 404.** Not-found is decided from CMS, NPPES and the archive before enrichment is read, and the report does not change that.
13. **A build with none of the six files** shows one line, "Medicare's enrollment files could not be read just now." (organizations: "Medicare's revalidation due date list ..."), instead of four identical rows. Each file that is missing from an otherwise present set gets its own "could not be read just now" row.
13a. **The "both" digital contact wording names no source** for what the page shows ("a Direct address or FHIR endpoint linked to this NPI from other sources"), because an endpoint on the page can come from a vendor file or an inferred organization link, not only the CMS directory. Only an active Direct address counts toward "both"; an inactive one alone leaves the plain line.
13b. **The fix card lists the item by a short label**, "Digital contact in NPPES"; the fix list keeps the full title, "Add a Direct address or FHIR endpoint in NPPES", with the NPPES link.
13c. **A numeric NPI cell in the deactivation report** (an `.xlsx` cell that reads back as `1234567893.0`) is turned into an integer before it is made a string; a non-integer float is not an NPI and is skipped.
14. **The fix card can show for the digital contact item alone.** Before, it rendered only for a problem or review row. The fix list carries the same item with the NPPES link.
15. **Attending and rendering wording**: the row label is "Attending or rendering on institutional claims". The line: "On Medicare's attending and rendering list dated <date>, the list Medicare's claims system for hospitals and other institutions uses." CMS describes the file as the attending and rendering physicians for the Fiscal Intermediary Shared System, which processes institutional claims; the sentence claims no more.
16. **`PARITY_GAPS` is unchanged.** It lists what CMS's directory page shows and ours does not; these files add facts and close none of those gaps.

## Privacy

Only NPIs, flags and dates are stored. Names in Order and Referring, FISS, the revalidation list and the digital contact report are never read into the shards, and the opt-out file's street address is never copied out of the row it is parsed from. Tests assert that synthetic names and addresses in every input never reach a shard. Suppression is unchanged: a removed NPI is answered before enrichment is read.

## Upload

Build `20261219T0322Z` was uploaded on 2026-12-19 from the branch and verified twice: by the build's own read-back, and separately with the read-only key the site uses. `current.json` names that build; its manifest lists all six new sources beside the seven earlier ones; a sample individual's shard record carries `or`, `ar` and `rv`. Parsed counts: 2,081,385 NPIs on Order and Referring, 364,229 on the deactivation report, 58,766 on the opt-out list, 2,489,223 with a revalidation entry, 4,034,057 on the missing digital contact list. Source dates as read: order and referring 2026-12-10, FISS 2026-12-10, opt-out 2026-12-03 (newest entry), revalidation 2026-12-01, deactivation 2026-12-14, digital contact 2026-09-30. 70,370,162 bytes of shards, largest 19,647 bytes. Cost $0: R2 storage stays inside the free tier and the build reads only free public files.

## Limits

- Matching is by NPI only. A clinician's absence from Order and Referring or the revalidation list can also come from a different NPI on the enrollment.
- The digital contact report reads NPPES as of the end of a quarter; an NPI fixed since then stays on it until the next quarter's file.
- The revalidation list's sub-files (reassignment, clinic and group practice) are not read for profiles.
- The roster check (`verify_roster`) and an MCP enrollment tool do not use these files yet; that is Part C of the spec.
  - Note added 2026-12-19: both now read these files. `verify_roster` reports the six files per NPI (with `nppes_deactivated` and a separate `summary.medicare_enrollment_complete`), and the MCP tool `check_medicare_enrollment` reads them for one NPI. The line above records the state on 2026-12-18.

## Follow-up

- **Reader cache.** The reader's LRU (500 objects, 24 hours) was sized before these sources. With shards now about 150 KB of JSON and 0.34 MB of heap each once parsed, a full cache is about 170 MB per lambda instance. Not changed in this PR; revisit the entry count, or cap the cache by size, before traffic makes a full cache likely.
