---
date: 2026-12-19
topic: Provider profile, closing parity gaps with CMS's page
status: built, not deployed
---

# Provider profile: closing parity gaps (2026-12-19)

Follows `2026-12-15-provider-lookup-parity.md`, which listed what CMS's provider page shows and `/provider/<npi>` did not. This run closes the gaps that public data can close and rewords the lines for the rest. Nothing here ran a BigQuery query, uploaded to R2 or spent money. The PPEF and crosswalk files were downloaded once to a scratch directory to measure them; the PPEF copy, which holds names, was deleted afterwards.

## What changed on the page

**Medicare codes.** Details on the record gains three rows, all left out when the enrichment store is not set up:

- "Medicare specialty code" (a person): each taxonomy code the page lists, run through CMS's Medicare Provider and Supplier Taxonomy Crosswalk, printed as "06 Physician/Cardiovascular Disease (Cardiology), from CMS's taxonomy crosswalk for taxonomy 207RC0000X", with the note "Derived by AINPI from the taxonomy codes listed, through CMS's taxonomy crosswalk of 2026-08-01; not read from this provider's record. Each code and description is printed as the crosswalk gives it, without its footnote markers." The code and description are the crosswalk's `MEDICARE SPECIALTY CODE` and `MEDICARE PROVIDER/SUPPLIER TYPE DESCRIPTION` columns as published. The crosswalk has no provider-type column (its four columns are those two, `PROVIDER TAXONOMY CODE` and the taxonomy description), so no prefix such as `14-` is added, although CMS's own page wrote "14-06" on the page compared.
- "Medicare enrolled type" (a person): the provider type of each Medicare enrollment, as PPEF lists it: "14-08 PRACTITIONER - FAMILY PRACTICE, as CMS's enrollment file of 2026-09-29 lists it".
- "Medicare provider type" (an organization): "12-70 PART B SUPPLIER - CLINIC/GROUP PRACTICE, per CMS's enrollment file of 2026-09-29".

Each row has three states. Not in the file: "Not in CMS's enrollment file of <date>". A copy past its age limit: "Not checked: AINPI's copy of CMS's enrollment file is dated <date>, and a copy more than 160 days old is not relied on" (400 days for the crosswalk). A build without the file: "Not checked: AINPI's current build does not carry this file yet", in the row and in the page's sources list. A failed read, or a PPEF entry the build carries but that cannot be read (a malformed `pt`, an index the type table cannot answer; reason `unread`): "Could not be read just now".

**Previously listed affiliations** (a person). The organizations that earlier releases of CMS's file name and the current record does not, from the archived digest rows the profile already reads, so no new query: "Listed in CMS's files from 2026-05-08 to 2026-08-20". The section says this is not CMS's list of former affiliations and that the dates are those of CMS's files, not of the work. The page shows 20 and then "and N more"; the verify sheet shows all. It reads "Could not be checked just now" unless the archive and every current role were read, and when any earlier row's role list cannot be read. An organization the current record gives by NPI alone counts as current. Removals apply by NPI and by name.

**Role start date and parent organization.** `DigestRoleOrg` may carry `period_start`, `parent_npi` and `parent_name`, which only releases rebuilt after this change carry (the 2026-12-10 release is the one approved for rebuilding). A missing key means unknown. When present, an affiliation shows "since <date>" and "part of <parent> (NPI <n>), per CMS's file of <release>". A parent removed on request is dropped by NPI, or by name when an earlier release files the removed NPI under that name.

**Reader-only fixes.**

- FHIR endpoints of each affiliated organization: up to 5 per organization from AINPI's endpoint index (the H50 crosswalk of an earlier release and the H51 vendor files), with the count. A vendor address listed for more than 10 NPIs is labelled inferred. The organization's name is the CMS record's or the archive's; the index's name is used only when neither names it, labelled "name from the endpoint index", because a vendor's practice-wide list can name a sibling department, and it passes the same removal name screen as every other name on the page.
- A location shows the start date of the role that lists it.
- A phone or fax value with more digits than a phone number is shown as written with "as written, more digits than a phone number, perhaps with an extension run on".
- An archived role entry with neither an organization NPI nor a name is never dropped. A row rebuilt with #262 is told by its entries carrying the `parent_npi` key (null or not), not by `period_start`, which a role can lack. On a rebuilt row network-only roles are no longer in the row, so such an entry is an organization the release does not name, counted once per `unnamed_org`: "N practices in the <release> release have no name there, so they are not shown". On an older row it keeps #262's classification, a role that names no organization, counted one per entry in `no_org_roles`: "N roles in the <release> release name no organization that release resolves", never called a practice, because that row cannot tell an unresolved organization from a network membership. Either kind makes the archived list incomplete, so "No practice or group is named in the sources read" is not printed beside it and previously listed affiliations read as not checked.

**`PARITY_GAPS`.** Removed: "Medicare specialty codes" and "Supplier type and its code". Reworded: former affiliations, managing organization, end dates of a location, endpoints of an affiliated organization, and billing affiliations ("CMS's page builds them from its own records; the Medicare enrollment and reassignment files this page could read list different organizations and people, so they are not shown here.").

## What was measured

**PPEF** (data.json title "Medicare Fee-For-Service Public Provider Enrollment : 2026-10-01", file `PPEF_Enrollment_Extract_2026.09.29.csv`, catalog period 2026-10-01 to 2026-12-31):

- 3,030,022 data rows, 2,576,755 distinct NPIs. Floors: 2,727,019 rows and 2,319,079 NPIs with a type (90%). `parse_ppef` run on the real file on 2026-12-19 gave the same two counts: 321 distinct code and description pairs, 54,665 NPIs with more than one type (at most 6), and a peak of 495 MB RSS for the parse alone, on top of the build's other sources. The copy was deleted after the run.
- Header: `NPI, MULTIPLE_NPI_FLAG, PECOS_ASCT_CNTL_ID, ENRLMT_ID, PROVIDER_TYPE_CD, PROVIDER_TYPE_DESC, STATE_CD, FIRST_NAME, MDL_NAME, LAST_NAME, ORG_NAME`. The build reads only the first, fifth and sixth.
- Not valid UTF-8; read as latin-1 under the repo's rule.
- Codes are not all `14-`: 2,425,742 rows carry a `14-` practitioner code, 170,292 a `33-` "ORDER AND REFERRING ONLY" code, and others `12-`, `30-`, `00-` and `53-`. Of the 321 pairs, 102 are `14-`, 95 `33-`, 79 `30-`, 24 `12-`, 18 `00-` and 3 `53-`. Individuals carry `33-` codes too, so the page prints the code as the file writes it.
- The catalog keeps older dated titles (2026-07-01, file 2026-07-17; 2026-01-02, file 2026-04-01). The newest exact title wins; the file name's date is the data date, never the title's.
- Age limit 160 days. Between the 2026-04-01 and 2026-07-17 files the gap was 107 days, and between 2026-07-17 and 2026-09-29 it was 74. The 2026-04-01 file was uploaded on 2026-05-11, 40 days after its date (HTTP `Last-Modified`); the 2026-07-17 and 2026-09-29 files went up within 4 days and 1 day. 107 + 40 + up to 7 days of build lag is 154, so 160. A quarter later than that reads as not checked, never "not listed".
- A PPEF file with no date in its name is refused: the catalog title's date is the start of a period, and the 2026-01-02 title held the 2026-04-01 extract.
- Shards carry `pt` as indexes into a type table written once in the manifest (`ppef_types`, apart from `sources`, which goes out with every profile), not as the code and description per NPI. An index the table cannot answer, or a `pt` that is not a list of indexes, reads as not checked with reason `unread` ("Could not be read just now"), never as a build without the file.

**Taxonomy crosswalk** (title "Medicare Provider and Supplier Taxonomy Crosswalk : 2026-08-01", file `..._August_2026.csv`):

- 566 data rows, 459 taxonomy codes, 126 Medicare specialty codes; 85 taxonomy codes map to more than one specialty code (207RC0000X to 06 and 11; 208D00000X to 01 and 99). Counting before trimming gives 86, because `101YP2500X ` carries a trailing space.
- Footnote markers sit inside codes and descriptions (`87[3]`, `96[5]`, `A0[7]`, `Mass Immunizer Roster Biller[2]`) and are removed. Four rows carry no taxonomy code (73, 88, 95, C9) and map nothing.
- Floors: 509 rows, 413 taxonomy codes. Written whole: 27,545 bytes of JSON, 4,274 gzipped.

**Roles that name no organization, live record.** The live CMS branch now follows the archived one: a role that names neither an organization nor its NPI is skipped and not counted. A role whose organization reference carries only an NPI (a valid check digit, no name) is still counted, and the line reads "N roles in the CMS record give an organization's NPI and no name".

**PECOS catalog titles.** `analysis/ingest_pecos_affiliations.py` named PPEF with a double space and looked up "Revalidation Reassignment List" undated; neither matches a current data.json title, which are all dated. It now takes `PPEF_TITLE` from the enrichment builder's `ENROLLMENT_TITLES` and resolves both through the builder's `pick_dated_title`, the newest `<title> : YYYY-MM-DD`.

## Cost and latency

$0. No BigQuery query was added. A person's lookup with at least one taxonomy code may read one more R2 object, the 4 KB crosswalk, in parallel with the shard and ZIP file and cached for 6 hours. A failed crosswalk read, or one slower than 2 s (`CROSSWALK_READ_MS`), marks only the crosswalk not checked. Each enrollment shard grows by a list of small integers per NPI in PPEF; the size and peak memory of a full build with PPEF have not been measured yet.

## Open

- The live profile shows the three Medicare rows as "Not checked: AINPI's current build does not carry this file yet" until a build carrying PPEF and the crosswalk is uploaded.
- Shard size and peak build memory with PPEF are estimated, not measured: about 2.58 million NPIs gain a `pt` entry. Record both from the first full build.
- Parents show only once the 2026-12-10 digest rebuild (#262) has run; until then the managing organization gap line holds, and no parent is shown.
- Roster verification and `check_medicare_enrollment` still answer for the same six files; PPEF is shown on the profile only.
