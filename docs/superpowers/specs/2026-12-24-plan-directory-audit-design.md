# Health plan directory audit: design

Date: 2026-12-24. Approved by Gene the same day: the three parts below, and naming each plan on the public page.

## Intent

A health plan should be able to start today: load its provider roster next to the CMS National Provider Directory and get a list of records to check first, each with a source and a date. Public comparisons of published plan directories show why that is useful.

## Goals

- A Databricks notebook a plan runs in its own workspace on its own roster. The plan's data stays there and the plan pays for its own compute.
- A public page of counts per named plan company, computed from the bulk directory files plans publish for Medicare Plan Finder.
- A demonstration of the notebook logic on a public plan file.

## Non-goals and anti-goals

- No score, grade, ranking or league table. Plans are listed alphabetically.
- No claim about which side is wrong. A difference is a record to check.
- No clinician names or NPIs on the page or in its data file, and no exclusion matches.
- No republication of a plan's directory. Only counts are published.
- Nothing implies that the result counts toward a CMS measure or that a plan is out of compliance.

## Approaches

1. **Stream public files on a local machine, compare with DuckDB against the R2 archive, publish counts (chosen).** No warehouse and no egress charge. Limited by download time.
2. Load plan files into Databricks. Simpler to share, but every refresh costs money.
3. Query each plan's FHIR API. Samples only, and some directories reject NPI search.

## What is compared

Unit: a distinct NPI in the plan company's files, pooled over its contracts. One company's contracts can repeat one network: in a trial, two pairs of one company's contracts shared about 95% of their clinicians, so per-contract pages would repeat one result.

| Field | Outcomes |
| --- | --- |
| NPI | in the CMS release, or not |
| Organization role | CMS lists an active role at an organization, or not |
| Practice ZIP | at least one in common, none in common, not comparable (one side lists none) |
| Phone | at least one in common, none in common, not comparable |

Every phone on both sides is used, never the first only. CMS's side is active roles that name an organization, with their locations. Roles that name no organization carry no location in the 2026-12-10 release, so leaving them out does not affect ZIP or phone.

Three counts are always shown together. A percentage is always given with its denominator, and "not comparable" is never folded into agreement or difference.

Whether plans and CMS share an upstream source for a given value is not known, so agreement is not proof that a value is right.

## Safeguards

- The run fails if a file parses to no NPI, if under 90% of role references resolve to a practitioner, or if the CMS side holds under 7 million practitioners.
- At most two downloads at once per host. Files are read one at a time and deleted after extraction.
- Extracted facts stay under the gitignored `analysis/data/plan-audit/`.
- Each plan entry records the file dates, the contracts read, the source index addresses and where terms of use were looked for.
- Published as exploratory, not as a pre-registered finding, because the numbers were seen first.
- Plans are sent their numbers before the page goes live. Sending, publishing and any Databricks run each need Gene's approval.

## Notebook

Input is a roster table or CSV with `npi` and optional `zip` and `phone`. It joins to the shared archive, assigns the reason codes of the `provider-roster-reconciliation` skill where they apply, and lists exceptions first. The matching logic is tested offline. It says "not yet run on Databricks" until a priced run is approved.

## Order

1. Generator and tests. 2. Page. 3. Notebook. 4. Plans, one company at a time.

## Which plans

Only companies whose directory files are published under the federal Medicare Advantage directory rules. Each company's terms are read and recorded in `docs/sources/payer-terms/` before any file is downloaded. Gene chooses which companies are read. The page says so, and that a company's absence says nothing about its directory.
