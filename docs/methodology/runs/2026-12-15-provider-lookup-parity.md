# 2026-12-15: provider lookup against CMS's own page, with latency and cost

**Status:** engineering evidence for `/npd` and `/provider/<NPI>` before they ship. Not a finding about the directory, and not pre-registered.

**This document has two states.** The first run measured the pages and noted what was missing. A later change the same day fixed the seven problems and added the fields. [After the fixes](#after-the-fixes) holds the current result; the tables before it describe the first run.

**Sample:** 20 individuals in 20 states and 18 specialties, and 3 organizations (clinic, hospital, pharmacy). The individuals are physicians, nurse practitioners, physician assistants, a dentist, a pharmacist, therapists, behavioral health providers, a nurse and an optometrist. They come from the public NPPES registry API, by state and taxonomy. The NPIs are not in this repository. The sample is small and not random, so the shares below describe these 23 records and nothing wider.

**Script:** `frontend/scripts/profile-latency.ts`, run from `frontend/` with a local file of NPIs: `npx tsx --env-file=<env file> scripts/profile-latency.ts <sample.json>`

**Cost:** 41 BigQuery queries for the latency and search runs, 3.10 GB billed, about $0.02 at $6.25 per TiB. Further page views of the same profiles added about $0.00006 each. The run after the fixes added 23 profile queries (0.24 GB, about $0.0014) and 10 searches. We did not record the bytes of those searches; at the first run's mean of 233 MB they come to about 2.3 GB, or $0.013.

## Result

| Check | Limit | Measured | Result |
| --- | --- | --- | --- |
| p95 lookup, individuals (n=20) | under 2,000 ms | 1,034 ms in the first run, 1,220 ms after the fixes | pass |
| p95 lookup, organizations (n=3) | under 2,000 ms | 1,317 ms in the first run, 1,084 ms after the fixes; each is also the maximum | pass |
| First lookup in a new process (n=6) | none set | 1,794 to 2,280 ms | 4 of 6 over 2,000 ms |
| Cost of 10,000 profiles | under $1 | $0.60 | pass |
| Fields on CMS's page that ours neither shows nor names as missing | 0 | 0 for people and 0 for organizations, after the fixes | pass, see [After the fixes](#after-the-fixes) |
| `/npd` is static | yes | static | pass |

## Latency

Each NPI was looked up once per process, so no per-NPI cache was warm. The endpoint index was loaded first (907 ms) and is not in the per-profile times. All 23 records were read live and none was partial.

| | p50 | p95 | Max |
| --- | --- | --- | --- |
| Individuals (20) | 746 ms | 1,034 ms | 1,771 ms |
| Organizations (3) | 677 ms | 1,317 ms | 1,317 ms |

The individual maximum is the first lookup of the run. It includes 619 ms to connect to the removal list database.

| Source, individuals | p50 | p95 | Max |
| --- | --- | --- | --- |
| Release history (BigQuery) | 673 ms | 985 ms | 1,118 ms |
| CMS FHIR API | 265 ms | 827 ms | 947 ms |
| NPPES | 126 ms | 319 ms | 419 ms |
| Exclusions index (a failed fetch, see limits) | 110 ms | 183 ms | 393 ms |
| Endpoint index | 7 ms | 18 ms | 134 ms |
| Removal list | 0 ms | 3 ms | 619 ms |

BigQuery was the slowest source for 18 of 20 individuals and 2 of 3 organizations. CMS was the slowest for the rest.

**A new server instance is slower.** Six lookups, each in its own process, took 1,794, 1,970, 2,022, 2,026, 2,046 and 2,280 ms. About half a second to 840 ms is the database connection. The endpoint index then takes 1.1 to 1.5 s to load, in parallel with the first BigQuery query.

## Cost

Every profile made one BigQuery query and was billed the 10 MB minimum: 241,172,480 bytes for 23 profiles. At $6.25 per TiB that is **$0.60 per 10,000 profiles**.

**That figure grows with the archive.** The query reads one partition, which holds about 1.7 MB per release. A dry run at 5 releases reads up to 8,416,570 bytes. At that rate the 7th release takes it past the 10 MB minimum, and the 11th takes it past $1 per 10,000 profiles. Two ways to stop that: keep only the newest N releases in the table, or store a row only when a provider's record changed.

Twelve searches covered the common shapes: a surname in a small and a large state, a full name, organization words, a specialty or credential with a city, a ZIP code, 5 and 50 miles, and every filter at once. They billed 159 to 314 MB each, mean 233 MB, and took 809 to 1,479 ms. That is **$1.33 per 1,000 searches** on average and $1.78 at the largest. The per-caller rate limit is what bounds this total.

`2026-12-14-provider-digest-backfill.md` records what building the data cost. Moving the history table to its partitioned form billed 32.6 GB (about $0.20), and checking it billed 1.8 GB. Each build of the search index bills 10.0 GB (about $0.06).

## Parity, individuals

We opened CMS's page for each NPI in a browser, expanded its lists, and compared every field with ours. "In CMS's public data" means the practitioner, role, location and endpoint records our lookup reads from CMS's public FHIR API, unless the row says otherwise.

| Field on CMS's page | CMS page has a value | Our page | In CMS's public data |
| --- | --- | --- | --- |
| Name, NPI | 20 | shown | yes |
| Primary specialty | 20 | shown; the header names another listed specialty for 2 | yes, not marked primary |
| Secondary specialties | 3 | shown | yes |
| Credential | 17 | shown for 16 | yes |
| Telehealth | 0 ("Not available" on all 20) | shown, from the Medicare clinician file | no |
| License states | 17 | all shown for 12, some for 5 | some |
| Medicare participation, insurance participation | 20 | shown as the Medicare check | yes |
| Identity verification | 20 | shown | yes |
| Current affiliations | 32 at 14 people | 23 shown, 9 not | 23 in the live API, all 32 in the 2026-12-10 bulk file |
| Practice locations, phone numbers | 19 and 20 | shown when the public records have them | most |
| Accepting new patients | 2 | shown | yes |
| Languages | 1 | "No spoken language is listed in the record"; the note names languages among the fields that are only on the CMS page | no |
| Former affiliations with dates | 18 at 9 people | noted | no, in neither the live API nor the newest bulk file |
| Active or inactive status of an affiliation | most | noted | yes, in the bulk file |
| License numbers | 17 | noted; the old note was wrong | yes, for 14 of 20 |
| Other names | 13 | noted in this run | yes |
| Gender | 20 | noted in this run | yes |
| Enumeration date | 20 | noted in this run | yes |
| Full name of the credential | 17 | noted in this run | some |
| Taxonomy codes | 20 | noted in this run | yes |
| Medicare specialties | 8 | noted in this run | no |
| Board certifications | 1 | noted in this run | not found |
| Sole proprietor status | 5 | noted in this run | not found |
| NPI of each affiliated organization | 14 people | noted in this run | yes |
| Start date of an affiliation | 11 | noted in this run | yes, for 9 |
| Specialty per affiliation | 7 | noted in this run | yes, for 5 |
| Managing organization of an affiliation | 3 | noted in this run | not compared |
| Fax numbers | 6 | noted in this run | yes |
| Status and dates of a location, which address is for mail | most | noted in this run | in part |
| FHIR endpoints | 8 | noted in this run | not in the records read |
| Direct addresses | 5 | noted in this run | yes |
| NPD attestation status | 20 | noted in this run | not found |
| Names of data networks | 10 | noted in this run | a yes or no flag only |
| License dates, federal license portability | 0 ("Not provided" or "none claimed") | noted in this run | not found |

Before this run the page noted three fields: former affiliations, active flags and license numbers. Its sentence said CMS shows these "from data it does not publish". Only former affiliations fit that, as far as the live API and the newest bulk file show. Earlier releases name some of the same organizations, without dates in our history table. CMS's live API carries license numbers for 14 of the 20, and its bulk file carries an active flag on the roles of all the sampled people who have one.

**Copy changed in this run.** The note now says that CMS's site shows these fields and this page does not, names all of them, and no longer says license numbers are unpublished. The API field `parity_gaps` carries the same list.

## Parity, organizations

Our page had no note for organizations. Their CMS pages show these fields, and ours shows the name, NPI, one address, one phone number and the absence of an endpoint. Everything else is now in a note for organizations.

| Field on CMS's page | CMS page has a value (of 3) | Our page |
| --- | --- | --- |
| Name, NPI, practice address, phone | 3 | shown, one address and one phone |
| Endpoints | 0 | shown as none found |
| Authorized official | 3 | noted in this run |
| Other names | 2 | noted in this run |
| Specialties and taxonomy codes | 3 | noted in this run |
| Subpart status | 3 | noted in this run |
| Parent organization, billing affiliation | 1 | noted in this run |
| Further practice addresses | 2 | noted in this run |
| Mailing address, fax, other phone numbers | 3 | noted in this run |
| Enumeration date | 3 | noted in this run |
| Last verified date, attestation status | 0 and 3 | noted in this run |
| CLIA certificate | 1 | noted in this run |
| Names of data networks | 1 | noted in this run |

Our page also lists the people with a role at the organization and the locations it manages. CMS's organization page does not list the people.

## The search form

In the first run, `/npd` said "CMS's fields are all here too". They were not. CMS's form has four things ours lacks: the authorized official's first and last name, the genders Other and Unknown, and the state codes AA, AE, AP, FM, MH and PW. CMS also accepts a search with no state, and ours needs a state or a ZIP code. The page now says so. Ours adds one text box, distance from a ZIP code, and accepting new patients.

## Problems found in the first run

All seven are fixed; see [After the fixes](#after-the-fixes).

1. **Nine current affiliations are missing from our page while our own archive has them.** The 2026-12-10 bulk file marks all nine roles inactive, and CMS's live API returned none of them on the day of this run. CMS's page still lists those organizations, three as "Active" and six with no status. The profile reads roles from the live API only. Three people therefore read "No practice or group is named in the sources read", although the 2026-12-10 file on the same page names one to three.
2. **"None found" for a provider who has an address.** For 5 of 20 individuals a role in CMS's public data names a Direct address, and our lookup reads it. The page shows it for none of them, and for 4 it says "No endpoint was found in the sources checked".
3. **An organization can show a different record's details.** For one of the three, CMS's API returned two records for the NPI: a tax-level record listing six NPIs, and the NPI's own. The lookup takes the first. The page therefore shows the tax-level name, type and phone number, and the name check compares that name.
4. **The header names the wrong specialty for 2 of 20.** It uses the first specialty in the CMS record. CMS's page and NPPES both mark another one as primary.
5. **A billing address can be the header's "Practice location".** Seen for 2 of 20 individuals.
6. **Credentials repeat** for 6 of 20, mostly when two sources punctuate them differently ("M.D., MD").
7. **The link for organizations can be direct.** CMS's organization page is `directory.cms.gov/organization/<NPI>`. Our link goes to the CMS search page because the path was unconfirmed when it was written.

## After the fixes

Same day, same 23 records. We compared our verify sheet with the CMS pages saved in the first run and did not open CMS's pages again. "Shown" means that our page has the same value. "Noted" means that the page names the field and gives the reason it is absent.

| | Shown in full | Shown where the public record has it, rest noted | Noted only | Missing |
| --- | --- | --- | --- | --- |
| People (20) | 18 fields | 11 fields | 9 fields | 0 |
| Organizations (3) | 11 fields | 2 fields | 6 fields | 0 |

The counts cover fields with a value on at least one CMS page. License dates, federal license portability and an organization's last verified date have no value on any of these pages; the notes name them too. Telehealth reads "Not available" on all 20 CMS pages, and ours shows it from the Medicare clinician file.

### What changed for the seven problems

1. **Affiliations.** The profile adds organizations from the newest bulk file that the live API did not return, with their status and the file's date. All 32 current affiliations are shown, each with its NPI.
2. **Direct addresses.** They have their own list. All 7 addresses, at 5 people, are shown, and the page no longer says "none" for those people.
3. **Two records for one NPI.** The lookup takes the record whose id is the requested NPI. If there is none, it takes the one that lists the fewest NPIs.
4. **Primary specialty.** The header uses the one that NPPES marks primary when the CMS record lists it too. It matches CMS's page for 20 of 20.
5. **Mail addresses.** An address that a source marks for mail is labelled so, and is no longer the header's practice location.
6. **Credentials.** Different punctuation no longer repeats a credential.
7. **Organization link.** It opens CMS's page for that organization.

The record check now also reads CMS's own flag for an HHS exclusion list, which the page had ignored. A true flag asks for a review. A false one is reported as CMS's statement and does not clear anybody. Either way the row lists CMS among its sources.

### Corrections after review

A code review of these fixes found more wrong outputs. They are fixed, and the 23 records were read again the same day.

- **Phone and fax rows.** On 5 of the 20 people's sheets the row "Fax numbers" said "None listed" while a practice or a location on the same sheet had a fax. The phone and fax rows now include the numbers of roles and locations. No sheet says "None listed" for a kind of number it shows elsewhere. If a role or a location was not read, the row says so.
- **Credentials.** "LAC" (a counselor) was rewritten as "LAc" (an acupuncturist). Credentials that differ only in case now keep the spelling of the source and are not merged. Beside the name the page shows only a credential that CMS codes or that is on the site's list, because these fields also hold words such as "STUDENT". This changed the heading of 1 of the 20 people.
- **Archived records.** When CMS has no current record and the page shows an archived release, fields that the archive does not keep say "Not held in the archived release". They said "None listed" or "Not stated".
- **Direct addresses.** When one address was read and another was not, the page says that FHIR endpoints could not be checked. It said that none was found.
- **Primary in NPPES.** Only a specialty that NPPES marks primary is called so. When none was marked, the first in the list was.

### People

Shown in full (18): name, NPI, gender, other names, credential, primary specialty, secondary specialties, taxonomy codes, sole proprietor status, current affiliations, NPI of each affiliated organization, fax numbers, Medicare participation, insurance participation, identity verification, enumeration date, Direct addresses, accepting new patients.

| Shown in part | People with a value on CMS's page | All shown | Some shown | None shown |
| --- | --- | --- | --- | --- |
| Full name of the credential | 17 | 10 | 0 | 7 |
| Medicare specialties | 8 | 6 | 0 | 2 |
| License states | 17 | 12 | 5 | 0 |
| License numbers | 17 | 12 | 5 | 0 |
| Active or inactive status of an affiliation | 11 | 9 | 0 | 2 |
| Start date of an affiliation | 11 | 9 | 0 | 2 |
| Specialty per affiliation | 7 | 5 | 0 | 2 |
| Practice locations of current affiliations | 13 | 10 | 3 | 0 |
| Practice locations with no organization | 10 | 5 | 3 | 2 |
| Mail addresses | 10 | 6 | 1 | 3 |
| Phone numbers | 19 | 16 | 3 | 0 |
| Status of a location | 13 | 6 | 3 | 4 |

The two practice location rows are one field.

**Two status fields can contradict CMS's page.** Our page follows CMS's public records, and CMS's page does not always agree with them.

- Affiliations: CMS's page gives a status for 18. Ours agrees on 15. The other 3, at 2 people, read "Active" on CMS's page. The 2026-12-10 bulk file marks them inactive and the live API does not return them, so ours says "In the 2026-12-10 CMS file, not in today's live record, marked inactive".
- Locations: CMS's page gives a status for 44 addresses. Ours agrees on 23. For 3, at 2 people, CMS's page says "Inactive" and the live record says active. The other 18 have no status on ours: 12 of those addresses are not in the records this page reads, and 6 come without a status.

Twenty of the 26 license numbers are shown. Four of those 20 differ from CMS's page in a prefix, a suffix or punctuation.

| Noted only | People with a value on CMS's page | Reason on our page |
| --- | --- | --- |
| Former affiliations with dates | 9 | The public data this page reads gives no dates and does not name them all |
| Managing organization of an affiliation | 3 | The public record gives only an internal id |
| Medicare specialty codes | 8 | The Medicare file gives the name and no code |
| Board certifications | 1 | Not in the public data this page reads |
| Dates of a location | 11 | Not in the public data this page reads |
| Attestation status | 20 | Not in the public data this page reads |
| Names of data networks | 10 | Not in the public data this page reads; the yes or no flag is shown |
| FHIR endpoints of an affiliated organization | 8 | Its public record can point to thousands, and this page does not read them |
| Languages | 1 | On CMS's page and not in the public record |

### Organizations

Shown in full (11): name, NPI, other names, specialties with the kind of group, taxonomy codes, subpart status, parent organization, practice addresses, mail addresses, enumeration date, endpoints (none on CMS's page, none on ours).

Shown in part (2): phone numbers (9 of 11) and fax numbers (3 of 5). The others are not in the records this page reads.

| Noted only | Organizations with a value on CMS's page | Reason on our page |
| --- | --- | --- |
| Authorized official | 3 | Left out on purpose: a removal request could not be matched to this person |
| Attestation status | 3 | Not in the public data this page reads |
| Supplier type and its code | 2 | Not in the public data this page reads |
| Billing affiliation | 1 | Not in the public data this page reads |
| Names of data networks | 1 | Not in the public data this page reads |
| CLIA certificate | 1 | Shown only when the public record carries its number; this one does not |

### The search form

The state field now also takes AA, AE, AP, FM, MH and PW. Searches by specialty returned people for AE and AP, all in that state. The other four returned none for the filters tried, by specialty and by city. The form still lacks the authorized official, the genders Other and Unknown, and a search with no state, and the page says so.

### Latency after the fixes

Same method, with the BigQuery result cache turned off in the script. No query was answered from the cache. All 23 records were read live. The fixes add no read and no query.

| | p50 | p95 | Max |
| --- | --- | --- | --- |
| Individuals (20) | 645 ms | 1,220 ms | 1,693 ms |
| Organizations (3) | 702 ms | 1,084 ms | 1,084 ms |

The individual maximum is again the first lookup, with 398 ms to connect to the removal list. BigQuery was the slowest source for all 20 individuals and 2 of 3 organizations. The cost did not change: 241,172,480 bytes for 23 profiles, $0.60 per 10,000.

## Build

`npm run build` completed on the branch before the copy changes and the fixes. It was not repeated after them. `/npd` is static. `/provider/[npi]`, `/provider/[npi]/verify` and `/api/npd/search` are rendered on demand.

| Function | Files traced | Size | Files from `public/api/v1/findings` or `states` |
| --- | --- | --- | --- |
| `/provider/[npi]` | 41 | 20.1 MB | 0 |
| `/provider/[npi]/verify` | 41 | 20.1 MB | 0 |
| `/api/npd/search` | 39 | 21.7 MB | 0 |

Of each total, 18.5 MB is the Prisma engine for macOS. Vercel ships the Linux one, so the deployed size differs.

## Limits

- **Measured on a laptop, not on Vercel.** Times include a home network connection to CMS, NPPES, Supabase and BigQuery. They leave out the function's own start-up.
- **Exclusions were not checked.** The exclusions index is written by the weekly refresh and does not exist until that job has run once after the merge. Until then every profile says "not checked". A new process will also load that index, and its load time is not in these figures.
- **One read per provider, on one day.** CMS's page and API can change between reads.
- **Three organizations are too few for a p95.** It equals the maximum.
- **Large organizations.** One with 658 roles and 293 locations was checked separately during development, and its counts matched CMS's. It is not in this sample.
- **Old addresses without a street.** Some rows in the 2026-05-08 archive hold a city and ZIP code with no street. Later releases have the street: for one organization, 96 of 771 addresses lacked it in May and none did later. The history can show such an address as removed in August. This is most likely how CMS published it that month. The source file was not re-read to confirm it.

## Where two figures in the page text come from

- **"About 15% of people in the CMS file have no address there."** In the
  2026-12-10 file, 1,170,293 of 7,577,634 individuals (15.4%) have no address.
- **"Most entries in both lists carry no NPI."** OIG LEIE: 9,116 of 84,316 rows
  carry one (2026-12-15 copy). SAM: 7,064 of 167,262 rows carry one
  (2026-04-30 extract).
