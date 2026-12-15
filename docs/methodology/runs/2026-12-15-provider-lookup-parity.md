# 2026-12-15: provider lookup against CMS's own page, with latency and cost

**Status:** engineering evidence for `/npd` and `/provider/<NPI>` before they ship. Not a finding about the directory, and not pre-registered.

**Sample:** 20 individuals in 20 states and 18 specialties, and 3 organizations (clinic, hospital, pharmacy). The individuals are physicians, nurse practitioners, physician assistants, a dentist, a pharmacist, therapists, behavioral health providers, a nurse and an optometrist. They come from the public NPPES registry API, by state and taxonomy. The NPIs are not in this repository. The sample is small and not random, so the shares below describe these 23 records and nothing wider.

**Script:** `frontend/scripts/profile-latency.ts`, run from `frontend/` with a local file of NPIs: `npx tsx --env-file=<env file> scripts/profile-latency.ts <sample.json>`

**Cost:** 41 BigQuery queries for the latency and search runs, 3.10 GB billed, about $0.02 at $6.25 per TiB. Further page views of the same profiles added about $0.0001 each.

## Result

| Check | Limit | Measured | Result |
| --- | --- | --- | --- |
| p95 lookup, individuals (n=20) | under 2,000 ms | 1,034 ms | pass |
| p95 lookup, organizations (n=3) | under 2,000 ms | 1,317 ms, which is also the maximum | pass |
| First lookup in a new process (n=6) | none set | 1,794 to 2,280 ms | 4 of 6 over 2,000 ms |
| Cost of 10,000 profiles | under $1 | $0.60 | pass |
| Fields on CMS's page that ours neither shows nor names as missing | 0 | 0 after this run's copy changes | pass, see below |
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
| Languages | 1 | "No spoken language is listed in the record" | no |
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

`/npd` said "CMS's fields are all here too". They were not. CMS's form has four things ours lacks: the authorized official's first and last name, the genders Other and Unknown, and the state codes AA, AE, AP, FM, MH and PW. CMS also accepts a search with no state, and ours needs a state or a ZIP code. The page now says so. Ours adds one text box, distance from a ZIP code, and accepting new patients.

## Problems found and not fixed here

1. **Nine current affiliations are missing from our page while our own archive has them.** The 2026-12-10 bulk file marks all nine roles inactive, and CMS's live API returned none of them on the day of this run. CMS's page still lists those organizations, three as "Active" and six with no status. The profile reads roles from the live API only. Three people therefore read "No practice or group is named in the sources read", although the 2026-12-10 file on the same page names one to three.
2. **"None found" for a provider who has an address.** For 5 of 20 individuals a role in CMS's public data names a Direct address, and our lookup reads it. The page shows it for none of them, and for 4 it says "No endpoint was found in the sources checked".
3. **An organization can show a different record's details.** For one of the three, CMS's API returned two records for the NPI: a tax-level record listing six NPIs, and the NPI's own. The lookup takes the first. The page therefore shows the tax-level name, type and phone number, and the name check compares that name.
4. **The header names the wrong specialty for 2 of 20.** It uses the first specialty in the CMS record. CMS's page and NPPES both mark another one as primary.
5. **A billing address can be the header's "Practice location".** Seen for 2 of 20 individuals.
6. **Credentials repeat** for 6 of 20, mostly when two sources punctuate them differently ("M.D., MD").
7. **The link for organizations can be direct.** CMS's organization page is `directory.cms.gov/organization/<NPI>`. Our link goes to the CMS search page because the path was unconfirmed when it was written.

## Build

`npm run build` completed on the branch before the copy changes. `/npd` is static. `/provider/[npi]`, `/provider/[npi]/verify` and `/api/npd/search` are rendered on demand.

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
