# Search as the front door, and a profile that tells the story: design

Date: 2026-12-17. Status: approved by Gene on 2026-12-17, with Decisions 1 and 2 as proposed and Decision 3 left out of scope. Builds on the provider lookup
(`2026-12-14-provider-lookup-design.md`, live since #245). Open decisions
for Gene are at the end.

## Intent

ainpi.dev has a good provider lookup that almost nobody can find. It is not
on the homepage, not in the nav, and the site has no navigation on a phone at
all. The profile it leads to is thorough but reads as a list of tables: a
visitor has to scroll to the bottom to learn whether anything is wrong and
what to do about it.

Two changes:

1. **Search is the front door.** One box at the top of the homepage, a nav
   short enough to read, and a nav that works on a phone.
2. **The profile tells a story before it shows the evidence.** A plain
   summary at the top, sections grouped by where the facts come from, the
   fix list near the top, and public datasets that add context (where the
   provider works, which hospitals, what kind of patients, what kind of
   place) so the record means something to a person who is not a directory
   engineer.

Gene's words: "offer other data sets that help enrich provider data and
contextual data to build a story and make it useful."

The reference for the interface patterns is a commercial provider-data site
reviewed on 2026-12-17 (signed in, free tier). What it does well: one search
box with example searches as the whole homepage hero; search results that
fold an organization's child NPIs under it; a profile with a left section
nav grouped by source, a one-sentence summary, a breadcrumb, an export
button, a "common questions" block, and an "is this you?" correction line;
an organization page that opens with a short paragraph and a strip of
counts. What AINPI does not copy: data behind sign-up walls, claims-derived
data we have no licensed source for, and its sales framing. Never name that
site in anything shipped.

## Who it is for (unchanged from the provider lookup spec)

| Audience | Deciding | What this design adds for them |
| --- | --- | --- |
| Payers and credentialing teams | Can I trust this record? | The summary states the verdicts in one sentence; export of the record check |
| Providers checking their own record | Is it right, and where do I fix it? | The fix card sits under the summary, not at the bottom |
| Patients and caregivers | Is this the right person, and how do I reach them? | Plain specialty, where they practice, which hospitals, in the first screen |
| State Medicaid, researchers, interop builders | What does this provider or organization look like in context? | Hospital affiliations, Medicare patient mix, county context, system grouping, EHR and endpoint |

## Goals

1. A visitor on the homepage can search for a provider without scrolling or
   opening a menu, on desktop and on a phone.
2. The main nav has at most six items, includes search, and works on a
   phone.
3. Every profile opens with a summary of two to four plain sentences built
   only from fields on the page, each naming its source.
4. A provider can see what to fix within the first screen.
5. The profile is navigable by section, grouped by source.
6. The record check can be downloaded as CSV and JSON, as well as printed.
7. Phase 1 enrichment (below) appears on profiles with its source and data
   year, at no more than the current cost per profile.
8. Search results fold organizations under the parent the CMS directory
   names.

## Non-goals

- Sign-in, accounts, saved searches, or any paywall.
- Claims data AINPI cannot republish (payer mix by commercial payer,
  negotiated rates, diagnosis distributions).
- Health-system grouping by name inference outside Pennsylvania.
  `org_systems.py` stays a PA worked example in this design.
- Indexing profiles in search engines (Decision 3).
- Batch roster upload. Worth doing next; separate spec.
- Pagination of search results. "Showing the first N, add a place or
  specialty" stays.

## Anti-goals (a failure even if it works)

- A summary sentence that states something no row on the page shows, or
  says "verified", "accurate" or "confirmed by CMS".
- An enrichment row that reads "none" when the source was not loaded. The
  three-states rule applies to every new row: found, none found, not
  checked.
- Any new per-profile BigQuery job. Enrichment rides in the profile's one
  existing query (see Approaches).
- A homepage that stops being `force-static` or starts calling an API on
  load.
- Industry-payment dollars on an individual's page without Gene's explicit
  decision (Decision 1).
- Showing anything for a suppressed NPI. The profile already returns the
  same 404 before any source is read; the enrichment build must not change
  that order.

## Constraints

- Cost rules in CLAUDE.md. The profile's only metered source today is one
  BigQuery query on `provider_npi_digest`, filtered on `npi_bucket` and
  `npi`, billing the 10 MB minimum: about $0.60 per 10,000 uncached profiles
  (`docs/methodology/runs/2026-12-15-provider-lookup-parity.md`). Per-release
  rebuilds are approved at $1 to $2; above $2, stop and ask.
- data.cms.gov's provider-data API answers 403 to scripted clients
  (CLAUDE.md, roster section). Enrichment must come from bulk files
  downloaded at build time, never from a per-request API call.
- `/provider/[npi]` stays `noindex`, `force-dynamic`, rate-limited and
  disallowed in robots.
- Design system: paper, ink, signal, serif/sans/mono trio, hairlines, 2-3px
  radii. No default Tailwind blue-gray, rounded-lg or drop shadows. Chart
  ramps colorblind- and greyscale-safe.
- Copy: no em dashes, no marketing language, no H-numbers in the head of a
  page, "OpenSharing (formerly Delta Sharing)" on first mention. Never imply
  CMS, HHS or any state agency produced or endorses a page.
- The record check verdict vocabulary is fixed: OK, Problem, Review, Not
  checked, Not stated, None found. Never "score".

## Approaches considered

### Where enrichment data lives

1. **Live per-request APIs.** Ruled out: data.cms.gov refuses scripted
   clients, and every source would add a timeout to the profile.
2. **NPI-keyed CDN files read into memory**, as `exclusions-index.csv` is.
   Free per request, but the Medicare provider file alone is about 1.2M
   rows; a national file per source would be tens of MB per lambda cold
   start. Fine for small sources, wrong for these.
3. **A second BigQuery table, read in the same query as the digest
   (chosen).** `cms_npd.provider_enrichment`, one row per NPI (current
   values, not per release), partitioned on the same `npi_bucket =
   MOD(npi, 3900)` and clustered on `npi`. The profile's existing digest
   query becomes one statement that reads both tables for one bucket. One
   job, one 10 MB minimum. The enrichment partition is small (estimate well
   under 1 MB per bucket) so the bill per profile should not move; the
   builder measures it with a dry run before merge, and if it would pass $1
   per 10,000 profiles, stops and asks.

Small, slow-changing lookups that are not per NPI (county rural codes,
shortage areas, hospital facts by CCN) are folded into the enrichment row at
build time, so the profile never joins at request time.

### How search groups organizations

1. **NDH `Organization.partOf` (chosen).** CMS's own parent link, 100%
   resolvable since 2026-08-20, national. Needs one new digest field.
2. NPPES subpart parent name. Only in the live NPPES API or a static
   BigQuery snapshot frozen at 2026-02-07; too stale or too slow for search.
3. `org_systems.py` brand inference. PA only and labelled inference; stays
   on the connectivity ledger.

### Summary text

1. **Templates over fields (chosen).** Deterministic, testable, every clause
   traceable to a row.
2. An LLM-written paragraph. Ruled out: cost per profile, and it can state
   things no row shows, which is an anti-goal.

## Design

### Part 1: Homepage and nav

**Nav.** `NAV_ITEMS` in `components/Navbar.tsx` goes from 13 items to six:

| Item | Target |
| --- | --- |
| Search | `/npd` |
| Findings | `/findings` |
| States | `/states` |
| Networks | `/networks` |
| Data & API | `/developer` |
| More | menu: Landscape (`/#landscape`), Map, NPI check (`/npi`), Find care (`/find`), Explore (`/explorer`), Rural health, For States, Primer, Methodology |

Methodology also stays in the footer. Every page reachable today stays
reachable in one click from the nav or the More menu.

**Mobile nav.** Today the links sit in `hidden md:flex` with no
alternative, so a phone shows only the masthead. Add a menu button below
`md` that opens the same six items and the More list as a full-width sheet.
Keyboard: focus moves into the sheet on open, Escape closes it and returns
focus to the button.

**Homepage.** A new first section above the current hero:

```
PROVIDER SEARCH
Look up any provider or organization in the CMS directory,
checked against other federal sources
[ Name, NPI, organization, city or ZIP        ] [State v] [Search]
Try: an organization NPI · cardiology in Harrisburg, PA · UPMC, PA · near 17101
Every result shows where each fact came from and what disagrees.
```

- The form is a client component that navigates to `/npd?q=...&state=...`.
  It does not fetch. The homepage stays `force-static`.
- It reuses `SearchBox` and the state list (`SEARCH_STATE_NAMES`); the
  "name needs a state or ZIP" hint shows under the box, as on `/npd`.
- Example chips are links to `/npd?...`. Use organizations, specialties and
  places only, never a person's name.
- The current hero ("Where the federal provider directory is accurate...")
  becomes the second section with an `h2` and `id="landscape"` (the More
  menu's Landscape link targets `/#landscape`), followed by the two cards
  and the landscape as today. The `h1` belongs to the search section.

### Part 2: Search results

- **Organizations fold under their parent.** When two or more organization
  hits share an NDH `partOf` parent, or the parent itself is a hit, show the
  parent row with the children indented beneath it: the first three, then
  "+N more under <parent>", which expands in place. The parent row is
  labelled "Parent organization, per the CMS directory". An organization
  whose parent is not in the results shows a line "Part of <parent name>".
- This needs three nullable fields on organization rows of
  `practitioner_search` only: `part_of_ref` (the parent's FHIR id, the
  grouping key), `part_of_name` and `part_of_npi`. Group on `part_of_ref`,
  because the parent may carry no NPI (half the Organization file is `ein`
  or UUID records). The parent row links to a profile only when
  `part_of_npi` is set; otherwise it is a plain label. Use the immediate
  parent only; do not walk the chain to the root.
- Where they come from: `digest_organization()` sees one resource and
  cannot resolve a reference, so the index build resolves it. In
  `publish_provider_digest.py`, the step that builds `practitioner_search`
  from the newest release joins each organization's `partOf` reference to
  the parent organization of the same release (all organizations, including
  those with no NPI) to get name and NPI. `provider_npi_digest` and its
  per-release history do not change, so no old release is rebuilt.
- Schema: add the three columns to `practitioner_search` and to the column
  lists in `publish_provider_digest.py`; `provider-search.ts` reads them for
  organization hits. They arrive at the next per-release rebuild, which is
  the approved job; until then the columns are null and no grouping
  happens. Measure the build query by dry run; the join reads one
  release's organization rows, a small addition to the approved budget.
  Stop and ask if the rebuild would pass $2.
- Ranking does not change. An exact name match already ranks first (`RANK`
  in `lib/provider-search.ts`); add a test that pins it for both kinds.
- No other result changes in this design.

### Part 3: The profile

New order of `ProviderRecordView` (individual):

1. **Breadcrumb**: Provider search / <State> / <Specialty> / <Name>. State
   and specialty link to `/npd?state=XX` and `/npd?state=XX&specialty=<code>`.
   Omit a crumb whose value is not stated.
2. **Header** as today, plus a **Download** menu on the right: Record check
   (CSV), Full record (JSON), Verify sheet (print). Both files are built in
   the browser from the profile object the page already rendered (pass it
   to a small client component), never by a second request: a second call
   would cost another rate-limit unit and, on a cache miss, another
   BigQuery query. The JSON has the same shape as the `/api/npd/search?npi=`
   response. The CSV has one row per record-check fact (fact, verdict,
   sources, source dates, fix-at link) under a header row stating the NPI
   and checked-at time.
3. **Summary** (new, see below).
4. **Fix card** (new): only when the record check has a Problem or Review
   row. "Is this your record? N things to check" with the fact names and a
   link to the full fix list. Wording for a provider, not for a payer.
5. **Record check** as today.
6. **Section nav**: a left column on `lg` and up (sticky), a horizontal
   scrolling row of links under the header below `lg`. Groups:
   - On the CMS record: Practices and affiliations, Locations, Details on the
     record, Electronic endpoints
   - Context (new): Hospitals, Medicare patients, Area
   - Change and corrections: What changed across releases, What to fix and
     where
   - About this page: What this page does not show, Data sources, Common
     questions
   Each link targets a section `id`. The active section is highlighted as
   the reader scrolls (IntersectionObserver); without JavaScript the links
   still work as anchors. A group with no rendered section is not shown, so
   the Context group is absent until PR 3 ships, and a Context link is
   absent when its section is not rendered for that NPI.
7. The sections in the order of the section nav.

Organization profiles use the same frame with their own sections: On the
CMS record (Electronic endpoints, People who work here, Locations, Details),
Context (Parent and system, Hospital facts, Area), then the same last two
groups.

The verify sheet (`variant="sheet"`) keeps today's content and order and
gains the summary at the top. It does not get the section nav, the fix
card or the Download menu.

#### The summary

Two to four sentences from templates in a new `lib/profile-summary.ts`,
pure function of the profile object, so it can be tested without rendering.

Individual, example with synthetic values:

> Cardiologist (NPPES: Internal Medicine, Cardiovascular Disease) practicing
> in Harrisburg, PA, with privileges at 2 hospitals per Medicare's facility
> affiliation file (2025). The CMS directory lists the record as active; its
> name and practice address agree with NPPES. No exclusion was found in the
> OIG list (as of 2026-12-01) or SAM.gov (as of 2026-11-30). One fact needs
> review: the specialty differs between CMS and NPPES.

Organization:

> Hospital organization in Harrisburg, PA, part of <parent> per the CMS
> directory. The CMS directory lists 412 people at it and 9 locations. It
> publishes a FHIR endpoint through <vendor>. No exclusion was found ...

Rules:

- Each clause comes from one field the page shows, and names its source the
  way the row does. A clause whose source was not checked says so ("NPPES
  could not be read just now") for identity and exclusions, and is left out
  for context fields. Never "verified", "accurate", "good standing".
- The verdict count clause ("One fact needs review: ...") lists at most two
  facts by name and then "and N more".
- Specialty in plain words from the NUCC display, with the code only in the
  record check.
- No numbers from findings or aggregates; only this record's own values.

#### Common questions

At most five, templated, each answer one or two sentences from the page's
own fields: What is <name>'s NPI? Is <name> on a federal exclusion list?
Is <name>'s record in the CMS directory current? How can the record be
corrected? Can software reach <name> electronically? Plus one fixed
question: "Does AINPI work for CMS?" answered "No. AINPI is independent
research; CMS did not make or review this page."

### Part 4: Enrichment

Phase 1 (proposed; Decision 1 confirms). All national, all public, all
federal works (`https://www.usa.gov/publicdomain/label/1.0/`).

| Dataset | Per-NPI fields shown | Section | Data year shown as |
| --- | --- | --- | --- |
| Medicare Facility Affiliation (CMS Provider Data `27ea-46a8`) joined to Hospital General Information | Hospitals the clinician is affiliated with: name, CCN, city, hospital type, ownership type, overall star rating | Hospitals | "Medicare facility affiliation file, <month year>" |
| Medicare Physician & Other Practitioners, by Provider (latest calendar year) | Medicare beneficiaries, services, average beneficiary age, share dual-eligible, average risk score. No payment dollars | Medicare patients | "Medicare <year> (CMS publishes about two years behind)" |
| County context: ZIP to county (`analysis/zip_county.py`), USDA ERS Rural-Urban Continuum Codes, HRSA geographic Health Professional Shortage Areas (primary care, mental health, dental) | For the practice location: county, rural or metro (RUCC in words), shortage-area designations | Area | each source's own year |
| Hospital facts for organizations: `findings/hospital-ownership-crosswalk.csv` (`analysis/ingest_cms_ownership.py`, keyed by NPI and CCN) to find the CCN, then Hospital General Information by CCN | Hospital type, ownership type, star rating; owners that are organizations, with role and percent; individual owners as a count only ("and 2 individual owners"), never by name | Hospital facts | file month |
| EHR vendor and endpoint for organizations (H51 vendor file, H50 crosswalk; already read) | Vendor name in the summary and Context | Parent and system | as today |

Phase 2 (each its own decision, not built here): CMS Open Payments annual
totals per NPI; Medicare Part D prescriber summary; Quality Payment Program
final score; the PECOS group crosswalk for every state.

Build. Most of this is new code, not reuse: nothing in `analysis/` ingests
Facility Affiliation, Hospital General Information, RUCC, HRSA shortage
areas or Medicare by Provider today (`claims_sources/medicare_partb_by_hcpcs.py`
reads the by-service file, a different file). `zip_county.py` and
`ingest_cms_ownership.py` are reused. Size PR 3 accordingly.

- New `analysis/build_provider_enrichment.py` downloads each source through
  the CMS catalog (URLs rotate; resolve them, never hardcode, as
  `ingest_pecos_affiliations.py` does), reads with utf-8-sig then latin-1,
  and writes one row per NPI with a `sources` struct holding each source's
  as-of date, and one metadata row per source with its row count.
- Positive control: the build raises if any source loads fewer rows than a
  floor set per source at 90% of its first measured load (recorded in the
  script with the date it was measured), so an empty or truncated download
  never becomes "none found" on a million pages.
- Loaded with `bq load` (free) into a staging table, then swapped, as
  `fast_ingest_ndh.py` does. Byte cap on every query via `bq_job_config()`.
- Runs on a dispatch-only workflow `provider-enrichment-refresh.yml`, not in
  the weekly chain. The sources refresh monthly to yearly.
- Suppression: the table may hold suppressed NPIs (it is never published as
  a file), and the profile's removal check runs before the query, as today.
  `suppression.py --check` does not need to know about it.

Read:

- `getProviderProfile()` reads the enrichment columns in the same statement
  as the digest. A missing metadata row for a source is "Not checked" for
  that section. With a healthy metadata row, absence reads as follows, word
  for word apart from the placeholders:
  - Hospitals: "No hospital affiliation in Medicare's facility affiliation
    file (<month year>)."
  - Medicare patients: "Not in Medicare's <year> by-provider file. CMS
    leaves out clinicians with fewer than 11 Medicare patients and those who
    did not bill Medicare that year, so this does not mean the clinician
    sees no Medicare patients."
  - Area: no ZIP on the chosen address, or a ZIP with no county match:
    "No county could be matched to <ZIP>." Shortage areas with none found:
    "Not in a geographic shortage area for <discipline> (HRSA, <date>)."
  - Hospital facts: the section is shown only for organizations whose NPI
    is in the ownership crosswalk; it is omitted, not "none found", for
    every other organization.
- Area uses the same address the header and the summary show, so the
  county can never disagree with the city in the summary.
- New types in `ProviderProfile`: `enrichment: { hospitals, medicare,
  area, hospital_facts, sources }`, each nullable with a reason.
- The digest's 5 s limit covers both, since it is one query.

`/data-sources` is updated in the same PR as the enrichment: add every
Phase 1 source, and correct the stale entries (Open Payments and Medicare
utilization are marked roadmap and out of scope although scripts exist;
the Doctors and Clinicians file, Facility Affiliation, PECOS, Hospital
General Information, USDA RUCC and Census are missing).

## Delivery order

Four PRs, each shippable alone:

1. Nav to six items, mobile nav, homepage search section. No data changes.
2. Profile frame: breadcrumb, summary, fix card, section nav, Download menu,
   common questions. No new data; Context sections not rendered yet.
3. Enrichment build, table, profile read, Context sections, `/data-sources`.
   Needs Decisions 1 and 2.
4. `partOf` in the search index, and grouped search results.
   Lands with the next per-release rebuild.

## Testing

- `profile-summary.test.ts`: every template against `profile-fixtures.ts`,
  including all-not-checked, excluded, organization, no specialty, and a
  case asserting no forbidden word ("verified", "accurate", "score")
  appears in any output.
- Record-check CSV: header, one row per fact, quoting of commas and quotes.
- Navbar: six items, More menu, mobile sheet opens and closes, Escape
  returns focus.
- Homepage: search form builds the right `/npd` URL; page stays static
  (no fetch in the module graph of the homepage).
- Search: exact match first for both kinds; grouping with parent present,
  parent absent, one child only (no grouping), and no `part_of` fields
  (old index).
- Enrichment: three states per section; floor control raises on a short
  source; a suppressed NPI still 404s with the enrichment table present.
- Existing profile tests keep passing; update snapshots for the new order.

## Left to the builder

- Exact copy of section labels within the rules above, the example chips,
  and the More menu order.
- Whether the section nav lives in `ProviderRecordView` or a new component.
- Column names in `provider_enrichment`, as long as `npi_bucket` and `npi`
  are the partition and cluster keys.
- HRSA file choice (geographic HPSA designations by county), as long as it
  is a federal bulk download with a stated update date.

## Decisions (approved 2026-12-17: 1 and 2 as proposed; 3 out of scope)

1. **Phase 1 enrichment set.** Proposed: hospital affiliations with hospital
   facts, Medicare patient counts and mix without dollars, county rural and
   shortage areas, hospital ownership for organizations. Open Payments
   (industry payments per clinician) deferred to Phase 2: it is the most
   requested kind of context and the most sensitive on an individual's page.
2. **Build cost.** One-off and per-refresh BigQuery cost for the enrichment
   table, estimated under $1 per refresh (loads are free; the build query
   scans a few GB) and to be measured by dry run first, with the same
   stop-at-$2 rule as the release rebuild.
3. **Search-engine indexing.** Not in this design. Indexing organization
   profiles would bring traffic, but each uncached profile costs about
   $0.00006 in BigQuery plus CMS and NPPES calls, so one full crawl of
   about 2M organization NPIs is about $120. Recommend revisiting only with
   a static or cached organization page that does no per-request query.
