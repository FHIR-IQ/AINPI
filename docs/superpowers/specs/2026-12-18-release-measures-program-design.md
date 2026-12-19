# Release measures program: an outside, dated measure of the directory, release by release

Status: draft for approval, 2026-12-18.

## Intent

CMS serves only the newest National Provider Directory export. Work is under way to correct and enrich the directory, and CMS has said the public output should show fewer stale records and fewer inaccuracies over time. Nobody outside CMS publishes whether that happens, release by release, with the method and the data open.

AINPI already has most of the parts:
- a measure series (`measures.json`, 10 measures, 3 releases);
- CC0 data-quality rules (`ndh_quality/`, 5 rules);
- the release archive (5 releases on open sharing);
- the provider profile's record check.

This program connects them into one public, reproducible record. It has five parts, which match the five decisions of 2026-12-18.

## Goals

1. **Measure every archived release.** Each measure has a value for every release in the archive. It is computed with the same open code at $0 and published with its definition, denominator and positive control.
2. **Keep a public defect ledger.** It lists each defect AINPI has reported to CMS, with the date and channel, and whether the next release fixed it.
3. **Make the archive the before-and-after record.** The `/archive` page shows what changed between releases, measure by measure.
4. **Make the rules adoptable.** Anyone, CMS or its contractors included, can run `ndh_quality` and use the vendor endpoint files with no agreement.
5. **Keep a steady cadence.** A dated report per release, and a plain explainer within days of each CMS directory rule. Both are drafted automatically and published by Gene.

## Non-goals and anti-goals

- **No scores, grades, badges or rankings** of payers, vendors or organizations.
- **No naming** of any company working on the directory. AINPI measures the directory, not who works on it.
- **No phone or site audits, and no licensed data.**
- **Improvement is reported as plainly as decline.** A measure that improves is the measure working.
- **No measure of "ghost networks".** The public files cannot show whether a listed provider sees patients. The page says so rather than publishing a proxy under that name.
- **Nothing sent to CMS or published** without Gene's approval: no reports, posts or package uploads.

## Constraints

- **$0 cost.**
  - Measures run locally on parquet with duckdb.
  - BigQuery is used only for the warehouse release, with `bq_job_config()` caps.
  - The Databricks warehouse is never woken without asking.
- **Every measure follows the existing rules.**
  - It is pre-registered (H57 onward; H56 is the payer seed) before it is computed.
  - It has a positive control: a measure that can be zero proves it looked.
  - It obeys the three-states rule: a measure that cannot be computed for a release is "not measured", never zero.
- **Removal list.** Per-NPI output goes through `suppression.py`. The ledger names fields and counts, never NPIs.
- **Writing.** No em dashes. Plain language, in the voice of the general-reader reports.

## Parts

### 1. Measures across every archived release

The measures cover these releases:
- 2026-05-08, 2026-08-20 and 2026-10-07 (published today);
- 2026-11-03 and 2026-12-10 (archive only).

Every local parquet file is an iCloud placeholder and 2026-12-10 was never saved locally, so the rules do not read local files. They read the archive's Delta tables on R2 directly: duckdb `delta_scan` with the read-only R2 key, filtered on `release_date`, reading only the columns a rule needs. This was measured on 2026-12-18. All five releases read, with per-release counts equal to the published baselines and about 2 s per count. It costs nothing (R2 has no egress fee, and no warehouse is woken) and uses no local disk. Local parquet stays a supported source for anyone running the rules on their own export.

Port the existing measures to `ndh_quality` rules so one code path computes every release:

| Measure | Local on parquet | Notes |
| --- | --- | --- |
| fhir-rest-endpoint-share, endpoint-org-linkage, npi-validation-failures | yes | already rules |
| ssn-exposures, practitioner-phone-reachability, organization-coded-type, role-specialty-agreement | yes | port |
| payer-directory-endpoints | yes | `payer_directory.py` already has an NDJSON path |
| vendor-filled-attribution | yes | needs the vendor files fetched at run time; each release is dated by fetch date, and earlier releases are labelled "vendor files as of <date>" |
| role-coverage-pa | no | needs NPPES taxonomy; stays BigQuery-only, warehouse release only |

New measures, registered before computing. Each must pass a check first:

- **Record agreement with NPPES (H57).** Per fact, the share of records where the directory and NPPES agree, using the monthly NPPES file already loaded (`nppes_monthly.py`, November 2026):
  - name;
  - practice state;
  - primary taxonomy in any slot;
  - active status.

  This is the provider profile's record check, aggregated.
- **Staleness (H58).** A candidate only. Check first whether `meta.lastUpdated` reflects real edits or is stamped at export. If it is stamped at export, there is no staleness measure from these files, and the page says so.
- **Unresolved references (H59).** Organization, location and endpoint references that point at nothing, per release. This extends `role-references-resolve`.

### 2. Defect ledger

Hand-curated `frontend/public/api/v1/defect-ledger.json`, following the `networks.json` pattern:
- a JSON schema;
- a validator in `validate_contract.py`;
- each entry needs a dated primary record, or it is left out.

Each entry carries:
- what is wrong, which field, and a count;
- the release it was first seen in;
- the date and channel it was reported. Allowed channels: the CMS NPD weekly call, the CMS feedback form, or a public GitHub PR or issue.
- a status per later release: `fixed`, `not fixed` or `not checked`.

Status is measured by a rule wherever possible, never set by hand. The seed entries are the reports already made (the CMS fork PR and the feedback form submission), if their dates can be shown.

### 3. Archive as the before-and-after record

`/archive` gains a per-measure table: one row per measure, one column per release, with the ordinary-move band from `measures.json`. Moves outside the band are marked "changed". It also carries one sentence saying that CMS serves only the newest export.

### 4. Adoptable rules

A short `/open-rules` section on `/data-sources`, or a page if it grows. It gives:
- how to install `ndh_quality` from the repo and run it on one release;
- the licence (CC0);
- the vendor endpoint CSV URLs.

No PyPI or other registry upload without approval.

### 5. Cadence

- **Federal Register watch.** A daily workflow queries the Federal Register API (free, no key) for CMS documents that mention provider directories. It opens one issue per new document, carrying a draft-explainer checklist, using the same pattern as `ndh-release-watch.yml`.
- **Per-release report draft.** When the release watch fires and the measures run, a script drafts `docs/reports/<date>-update.md` from the measure table. Gene edits and publishes; the usual anti-slop and copy-review gates apply.

**Option, Gene to decide: payer directory API tracker.** A monthly probe of the payer directory endpoints the directory itself lists. H49 found at least 194, including 138 Medicare Advantage bulk files. Each probe checks:
- whether the endpoint answers;
- the CapabilityStatement;
- the declared profiles.

The probes use curl, as H46 does, with the method published. Any bulk-file download is sized first.

## Approaches considered

1. **Extend the existing series and rules (chosen).** It is one code path, it is already reviewed and CC0, it costs $0, and the archive behind it already exists.
2. **A new standalone dashboard over BigQuery.** It is faster to show. But every archived release would need a warehouse load or table, which costs money each release, and it would duplicate `measures.json`.
3. **Measure only the newest release.** It is cheapest, but it loses the before-and-after point, which is the reason for the program.

## Order

1. Add the R2 Delta source, port the measures to rules, and backfill all five releases.
2. Ledger schema and seed entries.
3. Per-measure table on `/archive`.
4. Federal Register watch and the report draft script.
5. The open-rules section.
6. The tracker, if Gene approves it.

Each step is its own PR, merged after QA.

## Left to the builder

- File names.
- Rule internals.
- Table layout within the design system.
