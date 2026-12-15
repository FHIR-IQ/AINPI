# Provider Lookup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `/npd?npi=` profile with a server-rendered `/provider/<NPI>` page, plus search, that beats the CMS NPD provider page on parity, freshness and checks.

**Architecture:** One builder function, `getProviderProfile(npi)`, assembles the live CMS FHIR record, live NPPES, an in-memory exclusions index, endpoint reach, and one clustered BigQuery lookup into `provider_npi_digest` (history plus Medicare). It returns a `ProviderProfile` with a `RecordCheck`. The page, `/api/npd/search?npi=` and the MCP `lookup_npi` tool all consume that function. Per-release Python jobs build the digest and the search index from the newest release.

**Tech Stack:** Next.js 14 App Router, TypeScript, Vitest; Python 3 with duckdb and pyarrow, pytest; BigQuery (`thematic-fort-453901-t7.cms_npd`).

**Spec:** `docs/superpowers/specs/2026-12-14-provider-lookup-design.md`

## Global Constraints

- The only CMS source is the documented public FHIR API, `https://directory.cms.gov/fhir`. Never use `directory.cms.gov/api/search/...`.
- Every BigQuery query passes `maximumBytesBilled` and filters on a cluster key. Profile lookup cap is `PROFILE_MAX_BYTES = 1_000_000_000`; search cap is `SEARCH_MAX_BYTES = 5_000_000_000`.
- No live BigQuery or Databricks call happens on a crawl path. `/provider/*` is disallowed in `robots.ts`, carries `X-Robots-Tag: noindex` (set in `next.config.js` `headers()`, never `vercel.json`) plus a `robots: { index: false }` metadata entry, and appears in no sitemap.
- Every source result is one of three states: checked and found, checked and not found, or not checked. "Not checked" is never rendered or serialized as "not found" or as a clean verdict.
- A suppressed NPI (`getSuppressedNpis()`) returns 404 on the page, and "not found" from the API and MCP. It is never sent to CMS, NPPES or BigQuery.
- An NPI failing `isValidNpi()` (`src/lib/suppression.ts`) gets a 404 before any outbound call.
- Tests use synthetic check-digit-valid NPIs such as `1234567893`, never a real provider's NPI or name. No real NPI appears in any committed file, commit message or PR text.
- Copy has no em dashes and no marketing language. It never implies CMS produced, reviewed or endorses the page, and never calls a verdict a CMS accuracy score.
- Per-release rebuild spend is approved at about $1 to $2 per release. Any other warehouse wake, load or paid scan needs Gene's approval first.
- Python BigQuery work uses `bq_job_config()` from `analysis/claims_sources/_cohorts.py`. TypeScript uses `queryBigQuery()` from `src/lib/bigquery.ts`.
- New UI uses the design tokens in `frontend/tailwind.config.ts` (paper, ink, signal, hairlines, 2-3px radii), not default Tailwind blue-gray, rounded-lg or shadows.

## Review Focus

1. The CMS API is slow or down: the profile renders the newest digest release, labelled with its date and "live record could not be read", and no row shows a verdict built from the missing source (Task 8 test `falls back to digest when CMS is unchecked`).
2. An NPI in NPPES but not in the CMS file (newly enumerated): the page renders with the NPPES data and an Identity row saying "not in the CMS directory", not a 404 (Task 8 test `renders NPPES-only provider`).
3. An NPI in no source at all: 404, after the sources answered "not found". If any source was not checked, show the page with "could not be checked", not a 404 (Task 8 tests `404 only when every source checked and found nothing` and `unchecked sources do not 404`).
4. An organization NPI at `/provider/<NPI>` gets organization rows only, with no license, specialty, Medicare clinician or new-patients rows (Task 7 test `organization rows omit individual-only facts`).
5. A crawler or script hammers `/provider/*`: the page-level limiter refuses past the anonymous tier without calling BigQuery, CMS or NPPES (Task 9 test `rate limited page makes no outbound calls`).

---

## File structure

Python (`analysis/`):
- `provider_digest.py`: builds the per-NPI digest and the search index rows from one release's parquet export plus the national Medicare clinician file. Pure functions plus a CLI.
- `publish_provider_digest.py`: loads the digest parquet into BigQuery (staging, then a transaction into the npi_bucket-partitioned table), then rebuilds `practitioner_search`.
- `build_exclusions_index.py`: writes `frontend/public/api/v1/exclusions-index.csv` from `oig_leie` and `sam_exclusions`.
- `tests/test_provider_digest.py`, `tests/test_exclusions_index.py`.
- `.github/workflows/provider-digest-refresh.yml`: dispatch-only per-release job.

TypeScript (`frontend/src/`):
- `lib/cms-fhir.ts`: live CMS FHIR client (record for one NPI; practitioner search by name and state).
- `lib/exclusions-index.ts`: CDN-file loader and lookup.
- `lib/provider-digest.ts`: the one BigQuery lookup and its row types.
- `lib/provider-history.ts`: release-to-release diff (pure).
- `lib/fix-links.ts`: "fix it at" targets.
- `lib/record-check.ts`: verdict rows (pure).
- `lib/provider-profile.ts`: `getProviderProfile`, the single builder.
- `lib/provider-search.ts`: search against CMS and `practitioner_search`.
- `app/provider/[npi]/page.tsx`, `app/provider/[npi]/verify/page.tsx`.
- `components/provider/`: `ProfileHeader.tsx`, `RecordCheckTable.tsx`, `HistoryList.tsx`, `FixList.tsx`, `ParityNote.tsx`.
- Modified: `app/api/npd/search/route.ts`, `app/npd/page.tsx`, `lib/mcp-server.ts`, `lib/rate-limit.ts`, `app/robots.ts`, `next.config.js`, `app/npi/[npi]/page.tsx` (link only).

---

### Task 1: Exclusions index file

**Files:**
- Create: `analysis/build_exclusions_index.py`, `analysis/tests/test_exclusions_index.py`
- Modify: `.github/workflows/weekly-refresh.yml` (add the step after the H24/H25 steps, before `suppression.py --apply`)

**Interfaces:**
- Produces: `frontend/public/api/v1/exclusions-index.csv` with header `npi,source,date,excl_type,sam_first,sam_last,sam_agency`. `source` is `leie` or `sam`, with one row per (npi, source). `date` is ISO `YYYY-MM-DD` (LEIE `EXCLDATE`, SAM `active_date`). Also writes `exclusions-index.json` holding `{generated_at, leie_rows, sam_rows, leie_source_rows, sam_source_rows}`, the positive-control counts.

- [ ] **Step 1: Write the failing tests** in `analysis/tests/test_exclusions_index.py`:
  - `test_rows_from_leie_and_sam`: `index_rows(leie=[{"NPI":"1234567893","EXCLDATE":"20190115","EXCLTYPE":"1128a1","REINDATE":"00000000"}], sam=[{"npi":"1234567893","active_date":"2020-02-01","first_name":"JANE","last_name":"DOE","excluding_agency":"HHS","record_status":"Active"}])` returns two rows, sources `{"leie","sam"}`, with LEIE date `"2019-01-15"`.
  - `test_reinstated_and_inactive_dropped`: a LEIE row with `REINDATE="20210101"` and a SAM row with `record_status="Inactive"` produce no rows.
  - `test_refuses_empty_reference`: `check_controls(leie_source_rows=0, sam_source_rows=500, ...)` raises `ValueError` naming LEIE. Do the same for SAM. Positive control: an empty source table is not "nobody excluded".
- [ ] **Step 2:** Run `python3 -m pytest analysis/tests/test_exclusions_index.py -q`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `index_rows(leie: list[dict], sam: list[dict]) -> list[dict]`, `check_controls(leie_source_rows: int, sam_source_rows: int, leie_rows: int, sam_rows: int) -> None` (raise when either source count is 0, or when kept rows are fewer than 1,000 LEIE or 100 SAM), and `main()`. `main()` reads both tables in one capped query each, using the same filters as `rosterSql()` in `frontend/src/lib/roster-sources.ts` (LEIE `REINDATE IN ('00000000','')` or NULL; SAM `record_status = 'Active'`; non-empty 10-digit NPI). It writes the CSV and JSON. It must not cross-check SAM names against NPPES: the profile does that live (Task 7).
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run `python3 analysis/build_exclusions_index.py` once locally (two small table scans; confirm bytes billed in the output stay under 100 MB), then `python3 analysis/suppression.py --apply` and `--check`. Expected: check passes.
- [ ] **Step 5:** Commit the script, tests, workflow step and the generated files: "Exclusions index for provider profiles".

### Task 2: Per-NPI digest builder

**Files:**
- Create: `analysis/provider_digest.py`, `analysis/tests/test_provider_digest.py`, `analysis/tests/fixtures/provider_digest/` (tiny parquet fixtures written by the test itself, not committed binaries)

**Interfaces:**
- Consumes: parquet from `analysis/export_parquet.py` at `frontend/data/parquet-export/<release>/` (`practitioner`, `practitioner_role`, `organization`, `location`), each with `resource` JSON plus `_*` columns. Also the national Doctors and Clinicians file `mj5m-pzi6`, resolved with `resolve_url` and read with `load_dac(path, states=None)` from `analysis/ingest_pecos_affiliations.py`.
- Produces: `frontend/data/provider-digest/<release>.parquet`, one row per NPI, schema:
  `npi STRING, release_date DATE, kind STRING ('individual'|'organization'), active BOOL, names_json STRING ([{use,family,given,period_end}] in record order), addresses_json STRING ([{use,type,line,city,state,postal_code}]), taxonomy_codes ARRAY<STRING>, role_orgs_json STRING ([{org_npi,org_name,active,new_patients}]), new_patients BOOL NULL, identity_verified BOOL NULL, medicare_enrolled BOOL NULL, medicare_groups_json STRING ([{org_pac_id,org_name,city,state,zip,specialty}]), medicare_accepts_assignment STRING NULL, telehealth BOOL NULL, gender STRING NULL, credentials ARRAY<STRING>, family_norm STRING, given_norm STRING, state STRING, city STRING, zip5 STRING, lat FLOAT64 NULL, lng FLOAT64 NULL`.
  `family_norm` and `given_norm` come from the name `picked_name()` (in `fast_ingest_ndh.py`) would choose: upper case, letters only. `state`, `city`, `zip5`, `lat` and `lng` come from the first physical address, then from the role locations' position.

- [ ] **Step 1: Write the failing tests** (build fixtures in a `tmp_path` with pyarrow, using NPI `1234567893` and an organization NPI `2000000002`):
  - `test_individual_row`: a practitioner with two `official` names (DOE then SMITH) and one role at an organization yields one row with `kind == "individual"`, `names_json` listing both names in order, `role_orgs_json[0]["org_npi"] == "2000000002"`, and `family_norm == "DOE"`.
  - `test_extensions_read`: the extensions `base-ext-cms-identity-verified` (true), `base-ext-cms_medicare_enrollment` (present) and `base-ext-newpatients` on the role (true) set `identity_verified`, `medicare_enrolled` and `new_patients` to True. Absent extensions give None, not False.
  - `test_organization_row`: an organization yields `kind == "organization"`, with `taxonomy_codes` from `Organization.type` codes where they are NUCC codes.
  - `test_medicare_join`: a DAC edge for the NPI fills `medicare_groups_json`. An NPI with no DAC row has `medicare_groups_json == "[]"` and `medicare_accepts_assignment is None`.
  - `test_refuses_empty_export`: `build(parquet_dir=<dir with 0-row practitioner>, ...)` raises `SystemExit` (silent-zero guard).
- [ ] **Step 2:** Run `python3 -m pytest analysis/tests/test_provider_digest.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `build(parquet_dir: Path, release: str, dac_path: Path | None) -> pyarrow.Table` and `main()` (`--release`, `--parquet-dir`, `--dac` optional; downloads DAC via `resolve_url` when omitted). Use duckdb over the parquet with JSON functions. Do the extension parsing in Python on the reduced row set if the duckdb JSON paths get unwieldy. The duckdb connection sets `memory_limit='6GB'` so a laptop run completes.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then build `2026-12-10` from its parquet export and print the row count, the count with `kind == "individual"`, and the count with non-empty `medicare_groups_json`. Expected: individuals within 1% of the release's active practitioner count (7,578,182 active at 2026-12-10 per the former-names article).
- [ ] **Step 5:** Commit: "Per-NPI provider digest builder".

### Task 3: Load the digest and build the search index in BigQuery

**Files:**
- Create: `analysis/publish_provider_digest.py`, `analysis/tests/test_publish_provider_digest.py`, `.github/workflows/provider-digest-refresh.yml`, `docs/methodology/runs/2026-12-XX-provider-digest-backfill.md`
- Modify: `analysis/ndh_release_check.py` (add one checklist line to the new-release issue: "Dispatch provider-digest-refresh.yml for <date>")

**Interfaces:**
- Consumes: Task 2 parquet.
- Produces: BigQuery tables:
  - `cms_npd.provider_npi_digest`: Task 2 schema, `PARTITION BY release_date CLUSTER BY npi`.
  - `cms_npd.practitioner_search`: one row per NPI, from that NPI's newest digest row. Columns `npi, kind, active, family_norm, given_norm, family_soundex, display_name, gender, credentials, taxonomy_codes, state, city, zip5, lat, lng, new_patients, newest_release DATE, in_current_release BOOL`, `CLUSTER BY state, family_norm`.

- [ ] **Step 1: Write the failing tests:** `test_load_command` asserts that `load_command("2026-12-10", path)` returns a `bq load` argv targeting `cms_npd.provider_npi_digest$20261210` with `--replace`, `--source_format=PARQUET`, `--time_partitioning_field=release_date` and `--clustering_fields=npi`. `test_search_sql` asserts that `search_index_sql(current_release="2026-12-10")` contains `QUALIFY ROW_NUMBER() OVER (PARTITION BY npi ORDER BY release_date DESC) = 1`, `SOUNDEX(family_norm)`, and `newest_release = DATE '2026-12-10' AS in_current_release`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement** `load_command(release: str, parquet: Path) -> list[str]`, `search_index_sql(current_release: str) -> str` (`CREATE OR REPLACE TABLE ... CLUSTER BY state, family_norm AS SELECT ...`), and `main()` (`--release`, `--dry-run`). Run the index build through `bq_job_config()` with the byte cap at 30 GB, and print bytes billed. The partition loads are BigQuery load jobs, which are free. The workflow is `workflow_dispatch` with input `release`. It downloads the release from CMS (`export_parquet.py --release <r> --download`), so it works only while CMS still serves that release, then runs Task 2 and this script. Secrets: `GCP_SERVICE_ACCOUNT_KEY`.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then backfill once (approved rebuild spend):
  - Releases 2026-05-08, 2026-08-20 and 2026-10-07 come from their local `.zst` via `export_parquet.py`.
  - 2026-11-03 and 2026-12-10 come from `/Volumes/workspace/ainpi/staging/raw/release_date=<r>/` via `databricks fs cp`. That is about 2.4 GB of Databricks-managed storage egress each, roughly $0.22.
  - Then load all five and build the search index once.
  - Record in the run doc: measured bytes billed for the index build, egress GB, the Databricks billing delta read from `system.billing.usage` the next day, and row counts per partition.
  - If the total exceeds $2 per release, stop and report before going on.
  - The run doc names no NPI.
- [ ] **Step 5:** Commit: "Load provider digest and search index; backfill five releases".

### Task 4: Live CMS FHIR client

**Files:**
- Create: `frontend/src/lib/cms-fhir.ts`, `frontend/tests/lib/cms-fhir.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const CMS_FHIR = 'https://directory.cms.gov/fhir';
  export type CmsRecord =
    | { checked: false; fetched_at: string; reason: 'timeout' | 'http_error' | 'network' }
    | { checked: true; found: false; fetched_at: string }
    | { checked: true; found: true; fetched_at: string; kind: 'individual' | 'organization';
        resource: Record<string, unknown>; roles: Record<string, unknown>[];
        organizations: Record<string, unknown>[]; locations: Record<string, unknown>[];
        endpoints: Record<string, unknown>[]; partial: boolean };
  export async function fetchCmsRecord(npi: string, kindHint?: 'individual' | 'organization', fetchImpl?: typeof fetch): Promise<CmsRecord>;
  export async function searchCmsPractitioners(q: { family: string; given?: string; state?: string }, fetchImpl?: typeof fetch): Promise<{ checked: boolean; npis: string[] }>;
  ```
- Round 1, in parallel: `GET /Practitioner/Practitioner-<NPI>` and `GET /PractitionerRole?practitioner=<NPI>&_count=200`. If the Practitioner answers 404 and the hint is not `individual`, try `GET /Organization?identifier=<NPI>`.
- Round 2, in parallel: every distinct referenced Organization, Location and Endpoint, read by id, capped at 25 reads.
- Timeouts and cache: each call times out at 4,000 ms. Results are cached 6 h per NPI, capped at 5,000 entries, and only `checked: true` results are cached.
- `partial: true` when a round-2 read failed. The record still renders, and the failed pieces are listed as not checked.
- Before writing code, measure `Organization?identifier=` against one organization NPI with curl. Pin the identifier form that returns the record in a comment with the date.

- [ ] **Step 1: Write the failing tests** with a mocked `fetchImpl`:
  - `reads practitioner and roles in parallel`: both round-1 URLs are requested before any round-2 URL resolves.
  - `404 is found:false, 500 is checked:false`.
  - `timeout is checked:false reason timeout` (fake timers).
  - `round-2 failure sets partial`.
  - `unchecked results are not cached; checked results are`.
  - `invalid NPI never fetches` (`fetchCmsRecord('123')` throws `TypeError`; callers validate first).
- [ ] **Step 2:** Run `npx vitest run tests/lib/cms-fhir.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** per the interface.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: "Live CMS FHIR client for provider profiles".

### Task 5: Exclusions index loader and digest lookup

**Files:**
- Create: `frontend/src/lib/exclusions-index.ts`, `frontend/src/lib/provider-digest.ts`, `frontend/tests/lib/exclusions-index.test.ts`, `frontend/tests/lib/provider-digest.test.ts`
- Modify: `frontend/src/lib/rate-limit.ts` (add `'provider/profile': 1` to `ROUTE_COST`, commented with the measured bytes from Step 4)

**Interfaces:**
- Produces:
  ```ts
  // exclusions-index.ts
  export type ExclusionHit = { source: 'leie' | 'sam'; date: string; excl_type: string | null; sam_first: string | null; sam_last: string | null; sam_agency: string | null };
  export type ExclusionLookup = { checked: false } | { checked: true; hits: ExclusionHit[]; generated_at: string };
  export function createExclusionsLoader(opts: { base: string; fetchText: (url: string) => Promise<string>; now?: () => number; ttlMs?: number }): () => Promise<{ byNpi: Map<string, ExclusionHit[]>; generated_at: string; stale: boolean }>;
  export async function lookupExclusions(npi: string): Promise<ExclusionLookup>;
  // provider-digest.ts
  export const PROFILE_MAX_BYTES = 1_000_000_000;
  export interface DigestRow { /* Task 2 schema, JSON columns parsed, release_date as 'YYYY-MM-DD' */ }
  export type DigestLookup = { checked: false } | { checked: true; rows: DigestRow[] }; // oldest first
  export function digestSql(project: string, dataset: string): string;
  export async function lookupDigest(npi: string): Promise<DigestLookup>;
  ```
- The exclusions loader copies `createOrgIndexLoader` (shared in-flight promise, 6 h TTL, serve stale on refresh failure). It refuses an index whose JSON sidecar reports `leie_rows === 0`: the lookup returns `{checked: false}`.
- `lookupDigest` caches 24 h per NPI and never throws.

- [ ] **Step 1: Write the failing tests:**
  - `exclusions: hit, miss, fetch failure is checked:false, zero-row sidecar is checked:false`.
  - `digestSql filters on npi and selects from provider_npi_digest` (string contains `WHERE npi = @npi` and `ORDER BY release_date`).
  - `lookupDigest passes maximumBytesBilled PROFILE_MAX_BYTES` (mock `queryBigQuery`).
  - `lookupDigest error is checked:false`.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3: Implement** per the interfaces.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then dry-run `digestSql` against BigQuery with `bq query --dry_run` for one synthetic NPI, and write the measured bytes into the `ROUTE_COST` comment.
- [ ] **Step 5:** Commit: "Exclusions index loader and digest lookup".

### Task 6: Release history diff

**Files:**
- Create: `frontend/src/lib/provider-history.ts`, `frontend/tests/lib/provider-history.test.ts`

**Interfaces:**
- Consumes: `DigestRow` (Task 5).
- Produces:
  ```ts
  export type HistoryField = 'name' | 'address' | 'affiliation' | 'specialty' | 'active' | 'new_patients' | 'medicare_group';
  export interface HistoryChange { field: HistoryField; change: 'added' | 'removed' | 'changed'; before: string | null; after: string | null }
  export interface HistoryEntry { from_release: string; to_release: string; changes: HistoryChange[] }
  export interface History { releases: string[]; first_seen: string; entries: HistoryEntry[]; absent_from: string[] }
  export function buildHistory(rows: DigestRow[], archivedReleases: readonly string[]): History;
  ```
- `absent_from` lists archived releases with no row for the NPI. A gap reads as "not in this release", never as a change.
- Comparison is order-insensitive for sets (addresses, affiliations, taxonomy codes) and order-sensitive for names, because name order is the defect the project documented.

- [ ] **Step 1: Write the failing tests:**
  - `name order swap is a change`.
  - `address set reorder is not a change`.
  - `affiliation added and removed`.
  - `gap release listed in absent_from, not as removal and re-adding`.
  - `single release yields no entries`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `buildHistory`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Release-to-release provider history".

### Task 7: Record check and fix-it links

**Files:**
- Create: `frontend/src/lib/fix-links.ts`, `frontend/src/lib/record-check.ts`, `frontend/tests/lib/record-check.test.ts`, `frontend/tests/lib/fix-links.test.ts`

**Interfaces:**
- Consumes: `CmsRecord` (Task 4), `NppesDetail` and `crossCheck` (`src/lib/nppes-crosscheck.ts`), `ExclusionLookup` and `DigestRow` (Task 5), `samNameMatches` logic (reuse or extract from `src/lib/roster.ts`), and the endpoint results from `endpointsFor` (`src/lib/roster.ts`) over `OrgIndex`.
- Produces:
  ```ts
  export type FixTarget = 'nppes' | 'pecos' | 'cms_npd' | 'state_board' | 'oig' | 'sam' | 'organization' | 'practice';
  export const FIX_LINKS: Record<FixTarget, { label: string; url: string | null; checked_on: string }>;
  export type Fact = 'identity' | 'name' | 'practice_location' | 'specialty' | 'license' | 'exclusions' | 'medicare' | 'reachable' | 'new_patients';
  export type Verdict = 'ok' | 'problem' | 'review' | 'not_checked' | 'not_stated' | 'none_found';
  export interface SourceRef { name: string; as_of: string | null; url: string | null }
  export interface CheckRow { fact: Fact; verdict: Verdict; summary: string; detail: string | null; sources: SourceRef[]; fix_at: FixTarget[] }
  export interface RecordCheck { kind: 'individual' | 'organization'; rows: CheckRow[]; checked_at: string }
  export interface RecordCheckInput { npi: string; kind: 'individual' | 'organization'; cms: CmsRecord; nppes: NppesDetail; exclusions: ExclusionLookup; digestLatest: DigestRow | null; reach: { tier: 'deterministic' | 'inferred' | 'none'; source: string } | { checked: false }; now: string }
  export function buildRecordCheck(input: RecordCheckInput): RecordCheck;
  ```
- Rows and verdict rules follow the spec's record-check table exactly:
  - Organizations get `identity`, `name`, `practice_location`, `exclusions` and `reachable` only.
  - `fix_at` order follows the spec. For example, the name row is `['nppes','cms_npd']`.
  - A SAM hit is `review` unless the SAM name matches NPPES, the same rule as `samNameMatches`.
  - Medicare compares the CMS `base-ext-cms_medicare_enrollment` extension with `digestLatest.medicare_groups_json`.
  - Practice location compares state and ZIP5 across CMS addresses, NPPES practice location and Medicare groups.
  - License compares the CMS qualification license states with the NPPES taxonomy license states, and is `not_checked` when either side has none.
  - `new_patients` is `not_stated` when no record carries the extension.
- `FIX_LINKS`: every URL must be the system's own public page, confirmed with `curl -sI` returning 200 or a redirect to the same host on the day you write it, and recorded in `checked_on`. Where no stable public URL exists (CMS NPD Manage My Record if the directory site gives none, a single state-board URL), set `url: null`; the label names the system. Never guess a URL.

- [ ] **Step 1: Write the failing tests:**
  - One test per fact for each verdict it can take, including `'not_checked'`, using synthetic fixtures.
  - `positive control: every row is not_checked when every source is unchecked` (no `ok` anywhere).
  - `organization rows omit individual-only facts`.
  - `former name shown is problem with fix_at nppes then cms_npd`.
  - `SAM hit without NPPES name match is review`.
  - `fix links are https or null and have a checked_on date`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `fix-links.ts` (after the curl checks) and `buildRecordCheck`. Verdict wording lives in one map in `record-check.ts`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Record check verdicts and fix-it-at links".

### Task 8: The profile builder

**Files:**
- Create: `frontend/src/lib/provider-profile.ts`, `frontend/tests/lib/provider-profile.test.ts`

**Interfaces:**
- Consumes: Tasks 4 to 7, `fetchNppesDetail`, `getSuppressedNpis`, `isValidNpi`, and the shared `OrgIndex` loader used by `lookup_organization`.
- Produces:
  ```ts
  export interface ProviderProfile {
    npi: string; kind: 'individual' | 'organization';
    record_source: { kind: 'live'; fetched_at: string } | { kind: 'archive'; release: string; reason: string };
    cms: CmsRecord; nppes: NppesDetail; exclusions: ExclusionLookup;
    digest: DigestLookup; history: History | null; record_check: RecordCheck;
    endpoints: { url: string; source: string; tier: string }[];
    parity_gaps: string[]; // spec "Parity gap" fields not shown
    cms_page_url: string;  // https://directory.cms.gov/provider/<NPI> (individual) or the organization equivalent
  }
  export type ProfileOutcome = { status: 'invalid' } | { status: 'suppressed' } | { status: 'not_found' } | { status: 'ok'; profile: ProviderProfile };
  export async function getProviderProfile(npi: string, deps?: Partial<ProfileDeps>): Promise<ProfileOutcome>;
  ```
- Order of work:
  1. Validate, then check suppression. Return before any outbound call on either.
  2. In one `Promise.all`: CMS, NPPES, digest, exclusions, org index.
  3. Decide the kind from CMS, else NPPES enumeration type, else the digest.
  4. Decide `not_found` only when CMS, NPPES and the digest all checked and found nothing. Otherwise return a profile, with unchecked sources stated.
  5. With CMS unchecked or not found, build the record from the newest digest row, with `record_source.kind = 'archive'`.
- `ProfileDeps` holds injectable fetchers for all five sources. Production defaults are the real ones.

- [ ] **Step 1: Write the failing tests** (all deps mocked):
  - `invalid and suppressed make no outbound calls` (every dep is a spy asserted uncalled).
  - `falls back to digest when CMS is unchecked`: `record_source.kind === 'archive'`, and the release equals the newest row's.
  - `renders NPPES-only provider`.
  - `404 only when every source checked and found nothing`.
  - `unchecked sources do not 404`.
  - `organization kind from NPPES NPI-2`.
  - `cms_page_url uses the NPI`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** `getProviderProfile`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "getProviderProfile: one builder for page, API and MCP".

### Task 9: `/provider/<NPI>` page, verify sheet, crawl controls

**Files:**
- Create: `frontend/src/app/provider/[npi]/page.tsx`, `frontend/src/app/provider/[npi]/verify/page.tsx`, `frontend/src/components/provider/{ProfileHeader,RecordCheckTable,HistoryList,FixList,ParityNote}.tsx`, `frontend/tests/app/provider-page.test.tsx`, `frontend/tests/lib/rate-limit-headers.test.ts`
- Modify: `frontend/src/lib/rate-limit.ts` (add `identifyFromHeaders(h: Headers, path: string): Promise<Caller>`, which `identify(req)` delegates to, and `enforceRateLimitFromHeaders(h: Headers, path: string, opts: LimitOptions): Promise<LimitResult>`), `frontend/src/app/robots.ts` (add `'/provider/'` to `disallow`), `frontend/next.config.js` (`headers()`: `X-Robots-Tag: noindex, nofollow` on `/provider/:path*`; `redirects()`: `/npd` with `has: [{ type: 'query', key: 'npi' }]` to `/provider/:npi`, permanent false), `frontend/src/app/npi/[npi]/page.tsx` (link to `/provider/<npi>`)

**Interfaces:**
- Consumes: `getProviderProfile` (Task 8).
- The page has `dynamic = 'force-dynamic'`, `metadata.robots = { index: false, follow: false }`, and calls `enforceRateLimitFromHeaders(headers(), '/provider', { shape: 'provider/profile' })` first. When refused, it renders a plain "Too many lookups from this address; try again in N seconds" view and calls nothing else. `invalid`, `suppressed` and `not_found` call `notFound()`.
- Page order follows the spec's "Page order" block:
  - The header shows name, plain-language specialty (NUCC display text from the existing taxonomy data the site already uses), active practice location, phone and NPI.
  - New patients reads "as stated" or "not stated in any federal file".
  - The record check comes next, with Verify sheet and Print actions.
  - Then practices and affiliations (CMS roles and Medicare groups, each labelled by source), then locations, licenses, credentials, languages and telehealth.
  - Then history, then a fix list showing only failed rows, then the existing `DataSources` panel.
- The archive fallback banner reads "Showing the CMS record as of <release>; the live record could not be read at <time>."
- `ParityNote` renders `profile.parity_gaps` with the sentence "CMS's site shows this from data it does not publish" and a link to `cms_page_url`.
- The verify sheet renders the record check plus the full record in print CSS, stamped with `checked_at`, with a link to `/api/npd/search?npi=<NPI>` for JSON.

- [ ] **Step 1: Write the failing tests:**
  - `rate limited page makes no outbound calls`: mock `enforceRateLimitFromHeaders` to refuse, and assert `getProviderProfile` is uncalled.
  - `noindex metadata present`.
  - `robots disallows /provider/`.
  - `next.config sets X-Robots-Tag on /provider/:path* and redirects /npd?npi=`.
  - `archive banner shows release date`.
  - `identifyFromHeaders matches identify for the same headers`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** the route, components and config. Use the design tokens and `.eyebrow`, `.lede` and `.measure` from `globals.css`.
- [ ] **Step 4:** Run the tests, then `npm run lint` and `npx tsc --noEmit`. Expected: clean. Run `npm run dev`, open `/provider/<a real NPI you choose locally>` and an organization NPI, and check that the page reads in the spec's order. Do not commit the NPI.
- [ ] **Step 5:** Commit: "/provider/<NPI> profile page, verify sheet, crawl controls".

### Task 10: API and MCP use the same builder

**Files:**
- Modify: `frontend/src/app/api/npd/search/route.ts` (the `?npi=` branch returns `{ type: 'provider_profile', data: ProviderProfile }` from `getProviderProfile`, delete the old `getProviderProfile` and its warehouse queries, and charge shape `provider/profile`), `frontend/src/lib/mcp-server.ts` (`lookup_npi` returns `{ npi, kind, record_source, record_check, history_summary, endpoints, profile_url: 'https://ainpi.dev/provider/<NPI>' }`)
- Test: `frontend/tests/api/npd-search-profile.test.ts`, extend the existing MCP tool tests

**Interfaces:**
- Consumes: `getProviderProfile`, `ProviderProfile`.
- Contract change: the profile JSON shape changes. Note it in `/developer` under the live `/api/npd/*` routes, which carry no stability promise, unlike `/api/v1`.

- [ ] **Step 1: Write the failing tests:**
  - `search?npi returns the builder output unchanged`.
  - `suppressed NPI returns data null with the same status as today`.
  - `lookup_npi returns record_check and profile_url`.
  - `lookup_npi for an unknown NPI says not found only when all sources checked`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the full suite with `npm run test`. Expected: pass, apart from the 14 known failures that read `public/` in a sparse clone, if you work in one.
- [ ] **Step 5:** Commit: "Search API and lookup_npi return the provider profile".

### Task 11: Search

**Files:**
- Create: `frontend/src/lib/provider-search.ts`, `frontend/tests/lib/provider-search.test.ts`
- Modify: `frontend/src/app/api/npd/search/route.ts` (non-NPI practitioner and organization branches), `frontend/src/app/npd/page.tsx` (form and results), `frontend/src/lib/rate-limit.ts` (`'npd/search:index'` cost from the measured dry run)

**Interfaces:**
- Produces:
  ```ts
  export const SEARCH_MAX_BYTES = 5_000_000_000;
  export interface SearchQuery { q?: string; npi?: string; type: 'individual' | 'organization' | 'all'; family?: string; given?: string; gender?: string; specialty?: string; credential?: string; city?: string; state?: string; zip?: string; exact?: boolean; newPatients?: boolean; near?: { lat: number; lng: number; miles: number }; limit: number }
  export interface SearchHit { npi: string; kind: 'individual' | 'organization'; display_name: string; specialty: string | null; city: string | null; state: string | null; new_patients: boolean | null; badges: ('excluded' | 'not_in_current_cms_file')[]; source: 'cms_live' | 'index'; profile_url: string }
  export function parseOneBox(q: string): Partial<SearchQuery>; // NPI, "last, first", "first last", "name state", ZIP, city state
  export function searchIndexSql(q: SearchQuery, project: string, dataset: string): { sql: string; params: Record<string, unknown> };
  export async function searchProviders(q: SearchQuery): Promise<{ hits: SearchHit[]; sources: { cms_live: 'checked' | 'not_checked' | 'not_used'; index: 'checked' | 'not_checked' | 'not_used' } }>;
  ```
- Routing:
  - An NPI opens the profile directly.
  - Family name with a state goes to `searchCmsPractitioners` first. On `checked: false`, or when it returns nothing, fall back to the index.
  - Everything else uses `practitioner_search`, always with `state` or `zip5`/`near` required for name-only queries, so the cluster filter applies. A name with no geography is refused with a message asking for a state.
- Typo tolerance: `family_norm = @f OR family_soundex = SOUNDEX(@f)`, exact first.
- `exact: true` disables the soundex branch.
- Near-me reuses the box prefilter approach of `/api/npd/geo-search` on `lat`/`lng`.
- Badges: `excluded` comes from the exclusions index at query time; `not_in_current_cms_file` comes from `in_current_release = false`.
- Every hit is filtered through `getSuppressedNpis()`, and organization hits through `getOrgSuppressedNpis()`.

- [ ] **Step 1: Write the failing tests:**
  - `parseOneBox` cases (NPI, "DOE, JANE", "Jane Doe PA", "15213", "Pittsburgh PA").
  - `name without geography is refused`.
  - `index SQL filters on state or zip and passes SEARCH_MAX_BYTES`.
  - `exact disables soundex`.
  - `CMS live first for family+state, index when CMS unchecked`.
  - `suppressed NPIs removed from hits`.
  - `badges set from exclusions and in_current_release`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** the library, wire the route, and rebuild the `/npd` form:
  - One box first, then an "All fields" disclosure with every CMS field (individual or organization, NPI, first, last, gender, specialty, credentials, city, state, ZIP, exact match) plus new patients and near me.
  - Results link to `/provider/<NPI>`.
  - Remove the old in-page profile view. The redirect from Task 9 covers old links.
- [ ] **Step 4:** Run the tests, lint, tsc and dev check. Dry-run three representative index queries and record their bytes in `ROUTE_COST`.
- [ ] **Step 5:** Commit: "Search: one box, every CMS field, near me, badges".

### Task 12: Organization profiles

**Files:**
- Modify: `frontend/src/lib/cms-fhir.ts`, `frontend/src/lib/record-check.ts`, `frontend/src/app/provider/[npi]/page.tsx` and the components (organization variant), with their tests

**Interfaces:**
- Consumes: `kind: 'organization'` paths already typed in Tasks 4 to 8.
- The organization page shows: name, type, address, phone and NPI; the record check (identity, name, practice_location, exclusions, reachable); endpoints by tier; locations the organization manages (`Location?organization=`); practitioners whose role points at it (`PractitionerRole?organization=`, count plus the first 50, each linked, suppressed NPIs removed); and history.

- [ ] **Step 1: Write the failing tests:** `organization profile lists managed locations`, `organization practitioner list drops suppressed NPIs`, `organization record check has five rows`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the tests, lint, tsc and dev check with one organization NPI.
- [ ] **Step 5:** Commit: "Organization provider profiles".

### Task 13: Parity, cost and latency evidence; docs

**Files:**
- Create: `docs/methodology/runs/2026-12-XX-provider-lookup-parity.md`, `frontend/scripts/profile-latency.ts`
- Modify: `CLAUDE.md` (Pages: add `/provider/[npi]`; API Routes: the `?npi=` change; BigQuery: the two new tables and their cluster keys; CI table: `provider-digest-refresh.yml`), `/developer` page copy

- [ ] **Step 1:** Write `frontend/scripts/profile-latency.ts`. It calls `getProviderProfile` for N NPIs read from a local file passed as an argument (never committed), with caches cleared, and prints p50 and p95 latency plus the summed `totalBytesBilled` reported by the digest query.
- [ ] **Step 2:** Run it on 20 NPIs sampled across specialties and states, plus 3 organization NPIs. Expected: p95 under 2,000 ms. If it fails, profile the slowest source and fix it before going on.
- [ ] **Step 3: Parity check:**
  - For the same 20 individuals, open each CMS provider page in a browser and list every field it shows.
  - Mark each field as shown on `/provider/<NPI>` or covered by the parity note.
  - Write the table to the run doc by specialty and state, without NPIs or names.
  - Any field neither shown nor noted is a bug: fix it, then re-run.
- [ ] **Step 4: Cost:**
  - Multiply the measured mean bytes billed per profile by 10,000 and convert at $6.25/TB. Expected: under $1, and the spec estimate is about $0.60.
  - Do not run 10,000 real queries; that is unapproved spend.
  - Record the figure, and the backfill cost from Task 3, in the run doc.
- [ ] **Step 5:** Commit the run doc, script and doc updates: "Provider lookup: parity, latency and cost evidence".
