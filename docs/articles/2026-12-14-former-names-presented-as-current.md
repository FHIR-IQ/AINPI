# Former names presented as current in the National Provider Directory

*by Eugene Vestel · 2026-12-14 · for anyone who builds on provider data. Shared with the CMS NPD provider workgroup.*

AINPI is independent research on public data. CMS did not produce, review or
endorse this analysis.

---

## Summary

The NDH Practitioner records give a consumer no way to tell a former name from
a current one. Across the four releases we measured (2026-05-08 to 2026-12-10),
every name carries `use` = `official` or `usual`. No name is marked `old` or
`maiden`. One record, in October, carried a `period.end`; the December release
has none. On 2026-12-10, 799,062 active practitioners carry more than one family
name. In 596,915 records, two or more names marked `official` have different
family names.

We found this through one physician who looked up their own record. NPPES
lists the current legal name and lists an earlier name as a "Former Name". The
directory lists both names and labels the former one `usual`. From the August
release it also labels it `official` and lists it first. A consumer that
follows the FHIR R4 display guidance shows the former name in every release,
and one that reads the first name shows it from August.

The CMS directory website shows the current name, so the right answer exists
somewhere in the CMS pipeline. The FHIR record that the public API and the bulk
export serve does not say which name is current.

We propose six changes, listed below. Most are mapping rules at the point where
the directory builds `Practitioner.name`. The release counts can be rerun with the first query under "Check it
yourself" below. The NPPES comparison is in the repo as
`analysis/explore_former_names.sql`.

## One record across releases

The physician asked us to look at their record. We describe it without their
name, NPI or other identifying detail. Name A is the current legal name. Name B
is the earlier name.

| Source | What it says |
| --- | --- |
| NPPES (live registry) | Name A is the legal name. Name B is listed as Other Name, type "Former Name". |
| State medical boards that license the physician | Name A |
| NDH bulk export, April and May 2026 | Name A first, marked `official`. Name B marked `usual`, with a start date and no end date. |
| NDH bulk export, August and October 2026 | Name B first, marked `official`, and again as `usual`. Name A last, marked `official`. |
| NDH public FHIR API, record last updated 2026-12-10 (read 2026-12-14) | Name B first, marked `official`. Name A also marked `official`, further down. No name marked `old`. |
| CMS directory website, same day | Displays Name A. Lists both forms of Name B and Name A under "Other names". |
| Four payer FHIR directories we queried | No record for this NPI |

Three things in that record conflict with NPPES or with the R4 guidance:

1. Name B is marked `usual` in every release. The FHIR R4 comments on
   `Practitioner.name` say to pick the display name in this order: usual, then
   a period current at the date of use, then official. Under that guidance a
   client presents Name B in every release, including May.
2. From August, Name B is also marked `official` and listed first. A consumer
   that reads `name[0]` would have switched from Name A to Name B between May
   and August, with no change in any source we could find.
3. Name A, the only name NPPES calls current, shares its `official` label with
   the former name and never comes first after May.

The website's name matches NPPES. Its displayed address does not: it shows one
of the directory's addresses, not the NPPES practice location. We do not know
the rule the website uses. We could not identify which upstream source supplies
Name B as `official`. It is not the current-name field in NPPES, and the NPI
does not appear in the current CMS provider files we checked.

## How often this pattern occurs

Counts from the full Practitioner file of four public releases. Rows count
active practitioners. The May file also contains inactive records (7,441,211 in
total); the later files contain none.

| Active practitioners | 2026-05-08 | 2026-08-20 | 2026-10-07 | 2026-12-10 |
| --- | --: | --: | --: | --: |
| Total | 7,196,385 | 7,373,232 | 7,481,907 | 7,578,182 |
| More than one distinct family name | 520,585 | 796,349 | 783,780 | 799,062 |
| ...of those, any name marked `old` or `maiden`, or with `period.end` | 0 | 0 | 1 | 0 |
| Two or more `official` names with different family names | 219,372 | 592,610 | 580,174 | 596,915 |
| More than one `usual` name | 131,279 | 191,991 | 139,227 | 64,658 |
| No `name` element | 342 (all records) | 733 | 11,562 | 322 |
| `name.text` populated | 0 | 0 | 0 | 0 |
| `use` values present | official, usual | official, usual | official, usual | official, usual |

December improved two rows: records with no name fell from 11,562 to 322, and
records with more than one `usual` name fell by more than half (139,227 to
64,658). The table shows that
former names are still not labelled. It does not show how many listed names
are wrong. A practitioner with two family names may use both.

To estimate how often a record's first `official` name is one NPPES calls
former, we compared the 2026-10-07 directory with the NPPES snapshot in
BigQuery's public datasets (last enumeration 2026-02-07). Of the 7,121,759
active practitioners present in both:

- 6,645,620 (93.3%) have a first `official` family name that matches the NPPES
  legal last name.
- 475,566 (6.7%) do not.
  - 117,275 of those match the NPPES "other last name".
    - 105,470 of those have NPPES other-name type 1, "Former Name".
- 573 have no family name on one side.

So about 105,000 active practitioners have a first `official` family name that
NPPES files as former. A further 11,805 match an NPPES other name of a
different type. The remaining 358,291 differences are not explained here. They
may include spelling or hyphenation differences and name changes after
February 2026. We do not count them as errors.

## What the specifications say

The NDH IG (STU1 1.0.0) profiles `Practitioner.name` as 1..\* and Must Support,
with `name.family` 1..1 and `name.text` Must Support. It sets no rules for
`use`, `period` or display order, so the base FHIR R4 guidance applies:

- `HumanName.use`, comments: "Applications can assume that a name is current
  unless it explicitly says that it is temporary or old."
- `HumanName.use` is a modifier element because "applications should not
  mistake a temporary or old name etc.for a current/permanent one".
- `Practitioner.name`, comments: the selection of `use` "should ensure that
  there is a single usual name specified", and the others "use the nickname
  (alias), old, or other values as appropriate".
- The NameUse code `official` is "The formal name as registered in an official
  (government) registry, but which name might not be commonly used." The code
  `old` is "This name is no longer in use (or was never correct, but retained
  for records)."
- `HumanName.period` "Allows names to be placed in historical context."
- `HumanName.text` is "the entire name as it should be displayed", and
  applications "SHOULD populate the text element for future robustness."

Measured against these:

- 322 records in the 2026-12-10 release have no `name` element at all, against
  a 1..\* cardinality (11,562 in October, 11,207 of which carried only
  `active`, `gender` and extensions).
- 64,658 records in the 2026-12-10 release carry more than one `usual` name.
- In the case above, a name NPPES files as former is labelled `usual`, and from
  August also `official`. A client following the R4 guidance would treat it as
  current.
- `name.text` is Must Support, and R4 says applications SHOULD populate it. It
  is empty in every record, so a client has no publisher-chosen display name to
  fall back on.

## Why it matters

A directory consumer cannot repair this from the record alone. The record
contains no signal that separates the current name from the former one.
Following the R4 guidance makes the result worse in this case, because it tells
the client to prefer `usual`. For this record the CMS website shows the current
name, so it uses a rule or a source that the published record does not carry.

Any system that matches on name (credentialing, payer directory
reconciliation, patient-facing search, referral lookups) can pick up the former
name. For this physician, the published record leads with a name they no longer
use, and NPPES already records which name is current.

## Proposed changes

1. Map NPPES other-name type 1 "Former Name" to `use` = `old`, with
   `period.end` when a date is known. Never `official`.
2. Mark exactly one name `usual`: the current name.
3. Reserve `official` for the current legal name from NPPES. Where another
   source disagrees, keep NPPES as `official` and carry the other name as
   `old`, or omit it.
4. Populate `name.text` with the current display name. Whatever rule the CMS
   website uses to pick the display name could fill it.
5. Ensure every Practitioner has at least one name, or document why a record
   has none.
6. Say where each name came from, for example with `meta.source` on the
   resource or an extension on the name, so a provider who sees an outdated
   name knows which system to correct.

## Check it yourself

**One NPI, no account needed.** Put a 10-digit NPI in each of these and compare
the names:

- NPPES registry: `https://npiregistry.cms.hhs.gov/api/?version=2.1&number=<NPI>`
- The directory's public FHIR API: `https://directory.cms.gov/fhir/Practitioner/Practitioner-<NPI>`
- AINPI, which shows both side by side and flags a shown name that NPPES types
  as a "Former Name": `https://ainpi.dev/npd?npi=<NPI>`

**Every record, on Databricks.** The
[CMS National Provider Directory: Release Archive](https://marketplace.databricks.com/details/6cf064b7-1fca-4a8f-addf-03ffd8bfdfd6/FHIR-IQ_CMS-National-Provider-Directory-Release-Archive)
listing on Databricks Marketplace is free and holds five releases, 2026-05-08
to 2026-12-10 (the four above plus 2026-11-03), with the untouched FHIR JSON in
the `resource` column. Replace `<catalog>` with
the catalog name you chose when you added the listing. The first query
reproduces every count in the 2026-12-10 column above (we ran it on 2026-12-14
and every row matched); change the date for another release. It reads one release, about 7.6 million records, and the
compute runs on your own warehouse.

```sql
WITH r AS (
  SELECT from_json(resource,
    'struct<active:boolean, name:array<struct<use:string, family:string, text:string, period:struct<`end`:string>>>>') AS p
  FROM <catalog>.ainpi.practitioner
  WHERE release_date = '2026-12-10'
),
f AS (
  SELECT
    p.active AS active,
    p.name AS name,
    array_distinct(filter(transform(p.name,
      n -> regexp_replace(upper(n.family), '[^\\p{L}]', '')), x -> x != '')) AS families,
    array_distinct(filter(transform(filter(p.name, n -> n.use = 'official'),
      n -> regexp_replace(upper(n.family), '[^\\p{L}]', '')), x -> x != '')) AS official_families
  FROM r
)
SELECT
  count_if(active) AS active_practitioners,
  count_if(active AND size(families) > 1) AS more_than_one_family_name,
  count_if(active AND size(families) > 1
    AND exists(name, n -> n.use IN ('old', 'maiden') OR n.period.`end` IS NOT NULL)) AS of_those_marked_old_or_ended,
  count_if(active AND size(official_families) > 1) AS official_family_names_disagree,
  count_if(active AND size(filter(name, n -> n.use = 'usual')) > 1) AS more_than_one_usual,
  count_if(name IS NULL OR size(name) = 0) AS no_name_element,
  count_if(exists(name, n -> n.text IS NOT NULL AND n.text != '')) AS name_text_populated,
  count_if(exists(name, n -> n.use IN ('old', 'maiden'))) AS any_name_marked_old
FROM f;
```

The second lists every name one NPI carries in every archived release, in the
order the record gives them. It reads every archived release, filtered to one
NPI:

```sql
SELECT release_date, pos AS position, n.use, n.family,
       array_join(n.given, ' ') AS given, n.period.start AS since
FROM <catalog>.ainpi.practitioner
LATERAL VIEW posexplode(from_json(resource,
  'struct<name:array<struct<use:string, family:string, given:array<string>,
   period:struct<start:string, `end`:string>>>>').name) AS pos, n
WHERE _npi = '<NPI>'
ORDER BY release_date, pos;
```

## Method and limits

- Release counts: one Python pass (`analysis/explore_name_use.py`) over each
  release's Practitioner NDJSON,
  reading the raw `name` array, not any flattened column. Family names are
  compared on letters only and case-insensitively. Row totals for May, August
  and October match the published file counts, as a check that each file was
  read completely. December has no published count to check against; its file
  was read to the end.
- NPPES comparison: one BigQuery query joining the 2026-10-07 directory (family
  name of the first `official` name) to `bigquery-public-data.nppes.npi_raw`,
  compared on letters only and case-insensitively. That table carries one other
  name per NPI, so practitioners who changed names more than once are
  undercounted. The snapshot is eight months older than the release.
- The R4 display order (usual first) would pick a different name than our
  first-official rule for some records. We did not count how many.
- The single case was checked against the live NPPES registry, the CMS
  directory website and its public FHIR API, the state license lookups, four
  payer FHIR directories (Humana, UnitedHealthcare via Optum, Molina, Cigna)
  and current CMS provider files. The physician raised the question with us.
  They are not named here, and the record should not be identified without
  their agreement.
- Spec text is quoted from hl7.org/fhir/R4 (`datatypes.html`,
  `datatypes-definitions.html`, `practitioner-definitions.html`,
  `valueset-name-use.html`) and the
  [NDH STU1 Practitioner profile](https://hl7.org/fhir/us/ndh/STU1/StructureDefinition-ndh-Practitioner.html).

Questions or corrections: Eugene Vestel, gene@fhiriq.com. Method and code are
open at [github.com/FHIR-IQ/AINPI](https://github.com/FHIR-IQ/AINPI). Check any
number here against the primary source before you rely on it.
