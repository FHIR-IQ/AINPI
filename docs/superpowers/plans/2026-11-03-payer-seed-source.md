# CMS Payer Endpoint Seed as a Source: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load CMS's own payer endpoint seed (`ftrotter-gov/CMSPayerEndpointSeed`), measure how much of it reaches the NDH bulk release, probe its URLs for liveness, and publish both as an AINPI finding (H56) and two Databricks tables.

**Architecture:** `analysis/payer_seed.py` clones the seed at a recorded commit and flattens its `.well_known_payer.json` files into one row per (payer, plan group, endpoint). `analysis/h56_payer_seed_coverage.py` compares those rows with the 2026-10-07 NDJSON (Endpoint, InsurancePlan, Organization), probes each distinct URL with the existing curl prober, and writes the finding JSON, a per-URL CSV and two parquet files that `databricks_publish.py` loads as derived tables. Classification, probing and NDJSON streaming are imported from H49's modules, never copied.

**Tech Stack:** Python 3 (stdlib + pandas/pyarrow as `org_endpoint_table.py` already uses), curl, zstd, git; TypeScript only for the `findings.ts` registration.

**Spec:** No written spec. The design was agreed in chat on 2026-11-03 (evaluation of the seed for AINPI and Databricks). This plan states it in full; rulings made without a spec are provisional.

## Global Constraints

- The seed is CC0 (`LICENSE` in the seed repo). Republishing it is allowed; record the commit SHA and clone date on every output.
- **Never read or republish the seed's `ein` identifier system** (`https://directory.cms.gov/payer_identification_system/ein`). Same posture as `parent_organization_tin`. The flattener drops it; a test asserts no EIN value reaches any output.
- Probe with curl, never urllib (H26, H46, H49). Reuse `probe_directories()` from `analysis/h49_recheck_release.py`.
- Classification rules are imported from `analysis/payer_directory.py` and `analysis/h49_ndh_payer_endpoints.py`, never copied.
- Pinned NDH release comes from `analysis/release.py:CURRENT_RELEASE` (2026-10-07), not a literal.
- Every count that can be zero needs a positive control that tells "nothing there" from "not looking" (CLAUDE.md silent-zero rule).
- No BigQuery: the NDH side streams `frontend/data/cms-npd-<release>/0{1,3,5}-*.ndjson.zst`.
- Pre-registration before numbers. H56 is the next free hypothesis number. A peek happened on 2026-11-03 (784 payer files, 489 with an endpoint, 419 with a provider directory URL, 772 distinct directory URLs, at least 45 present in the October Endpoint file) and the registration must say so.
- Writes nothing under `frontend/public/` unless `--write` is passed.
- Databricks upload, load and share are live cloud writes: the plan prepares them; Gene runs them.
- No em dashes in any prose. Run `slop_lint.py` and the copy-reviewer on the finding text before publishing.
- New Python tests go in `analysis/tests/`, run offline in the existing `analysis` CI job (no network, no zstd files).

## Review Focus

1. A stub file (`{"is_seeded": false, "new_file": ...}`) must be skipped, not counted as a payer with no endpoints. Pinned in Task 2.
2. An endpoint value that is `null`, empty, or not an `http(s)` URL (`payer_homepage`, `ndh_meta_*` keys) must never become an endpoint row. Pinned in Task 2.
3. The same URL listed by many plans must be probed once and counted once in URL-level figures, while plan-level figures still count every plan. Pinned in Task 3.
4. URL comparison must tolerate case in scheme/host and a trailing slash, and nothing else (no path lower-casing). Pinned in Task 3 via `normalize_url`.
5. A non-production host anywhere in the hostname (`cms-mpf.optum-uhc-stage.net`, `cms-uat.healthsparq.com`) must be flagged, while `fhir.devoted.com`, `fhir-developer.bluecrossmn.com` and `api-developerportal.healthpartners.com` must not. Pinned in Task 2.

## Expert review (2026-11-03) and rulings

The first draft of this plan was checked against the seed's actual URLs and the H49 code it reuses. The rulings below override the task text where they conflict, and the tasks have been edited to match.

| # | Finding | Ruling | Task |
| --- | --- | --- | --- |
| R1 | Seed values under `davinci_pdex_provider_directory_endpoint` include developer-portal pages with a fragment (Molina `api-details#api=...`), HTML pages, `.zip` files and `/metadata` URLs. Shape by key name would send `/Practitioner?_count=1` to a web page and report it as "down". | The seed key stays as `endpoint_kind`, the stated intent. `shape` comes from the URL: `bulk` if the key is all-at-once or machine-readable, or if the path carries a contract ID, ends in `.json` or `.zip`, or matches `payer_directory._BULK`; otherwise `api`. The probe records a `response_kind` (`fhir`, `json_index`, `html`, `zip`, `blocked`, `http_error`, `unreachable`, `other`). The answer rate is reported over api-shaped URLs only; html and zip counts are separate lines. | 2, 3 |
| R2 | H49's test-host rule (`qa` or `uat` as a substring of the first label) misses `cms-mpf.optum-uhc-stage.net`. A second rule in H56 would be a second classifier. | `nonprod_host()` lives in `payer_directory.py` and H56 imports it. H49's published rule is not swapped mid-release; the H56 run prints what H49's QA/UAT count would be under the new rule, for a later dated correction if it differs. | 2 |
| R3 | One host serves many contracts (`animas-static.azureedge.net`, `safhir.io` tenants, `api.centene.com`). Eight workers against one host trips a WAF and reads as `blocked`. | H56 runs its own executor with at most 2 requests in flight per host and 8 overall. It imports only `probe_target` and `answered`. | 3 |
| R4 | `urls_in_ndh_linked_to_payer` is trivially 0 if no payer organizations were read. | `compare()` raises unless `payer_org_ids` is non-empty, alongside the endpoint and contract controls. `ndh_plans_with_endpoint` is measured from `InsurancePlan.endpoint`, not assumed. | 3 |
| R5 | The repo README says to contact Fred for access, so a successful clone with Gene's credentials does not prove it is public. | Checked: `visibility: public`, and an unauthenticated request returns 200. Outward copy may link it; it is labelled beta, so the LinkedIn draft carries a note to tell Fred before posting. | 5 |
| R6 | Work was planned on main. | Branch `payer-seed-h56`; Gene applies `qa-approved`. | all |
| R7 | `normalize_url` keeps fragments, so a dev-portal URL can never match the NDH. | Correct behaviour. The notes say that a documentation page cannot appear in an Endpoint file, so its "not in NDH" is expected. | 3 |
| R8 | `--table` choices read `ALL_TABLES`. | Task 4 asserts both names are in `ALL_TABLES`. | 4 |
| R9 | `01-Organization` is about 2 GB decompressed and only payer-typed rows are needed. | Skip lines without the substring `"pay"` before `json.loads`; `is_payer_typed` decides on the parsed rows. | 3 |
| R10 | The most useful output for CMS is the list of seed entries that are not usable as listed. | Write `payer-seed-coverage-corrections.csv`: staging or test hosts, html and zip under API keys, unreachable. Gene decides whether to file it through the seed's DataCorrections process. | 3 |

---

### Task 1: Register H56

**Files:**
- Modify: `frontend/src/data/findings.ts` (insert after the `ndh-payer-endpoint-coverage` entry)
- Modify: `CLAUDE.md` (pre-registration section: H56 line; "H57 is the next free number")

**Interfaces:**
- Produces: slug `payer-seed-coverage`, hypotheses `['H56']`, status `'pre-registered'`.

- [ ] **Step 1: Add the entry.** Fields as the neighbouring entries use them. Values to use:
  - title: `CMS payer endpoint seed: how much reaches the NDH, and how much answers`
  - nullHypothesis: `The payer endpoints CMS curates in its own seed repository reach the NDH bulk release attached to the payer organization or health plan they serve, and the provider directory endpoints among them answer an unauthenticated request.`
  - denominator: `Distinct endpoint URLs in the seed at a recorded commit, and separately the seed's Medicare Advantage contract IDs and plans. Payer files that are redirect stubs are excluded.`
  - dataSource: names `github.com/ftrotter-gov/CMSPayerEndpointSeed` (CC0, beta), the pinned NDH release's Endpoint, InsurancePlan and Organization NDJSON, and `analysis/h56_payer_seed_coverage.py`.
  - summary must state the disclosed peek with the five numbers in Global Constraints, and that the seed covers Medicare Advantage only at registration.
  - implications: one for `CMS publishing the data` (seed vs bulk link), one for `Methodology readers` (EIN not read; non-production hosts flagged, not dropped).
- [ ] **Step 2: Run** `cd frontend && npx vitest run tests/data/` → PASS.
- [ ] **Step 3: Commit** `findings: pre-register H56 payer seed coverage`.

### Task 2: Seed loader and flattener

**Files:**
- Create: `analysis/payer_seed.py`
- Create: `analysis/tests/fixtures/payer_seed/payer_index_files/medicare_advantage/...` (3 synthetic files)
- Test: `analysis/tests/test_payer_seed.py`

**Interfaces:**
- Produces:
  - `SEED_REPO = "https://github.com/ftrotter-gov/CMSPayerEndpointSeed"`
  - `fetch_seed(dest: pathlib.Path, ref: str | None = None) -> dict` → `{"commit": str, "committed_at": str, "cloned_on": str, "root": pathlib.Path}`. `git clone --depth 1` (or fetch of `ref`), into `analysis/data/payer-seed/<commit>/` (gitignored). Reads the SHA with `git rev-parse HEAD`.
  - `flatten_seed(root: pathlib.Path) -> tuple[list[dict], dict]` → (rows, counts). One row per (payer file, plan group, endpoint key with a URL). Row keys: `fpi, payer_legal_name, category, cms_contract_ids` (sorted, `;`-joined), `plan_ids` (sorted `;`-joined `value`s of `plan_identifiers`), `n_plans` (int), `endpoint_kind` (key before `#`), `endpoint_version` (after `#`, may be empty), `url`, `url_host`, `shape` (`endpoint_shape()`), `nonprod_host` (bool). `category` is the folder under `payer_index_files/`. counts: `files, stub_files, payer_files, plans, payers_with_any_endpoint, payers_with_directory`.
  - `endpoint_shape(kind: str, url: str) -> str` (R1): `"other"` unless `kind` contains `provider_directory`. Otherwise `"bulk"` if `kind` is `davinci_pdex_provider_directory_endpoint_all_at_once` or `cms_provider_directory_machine_readable_format_endpoint`, or the URL path carries a CMS contract ID, ends in `.json` or `.zip`, or matches `payer_directory._BULK`; else `"api"`.
  - `nonprod_host(host: str) -> bool` (R2), defined in `analysis/payer_directory.py`, imported here: true when any dot- or hyphen-separated label of the host equals one of `qa, uat, stage, staging, sandbox, test, dev`.
  - `SeedControlFailed(Exception)`.

- [ ] **Step 1: Write the fixtures.** Three files: (a) a full payer with an `ein` identifier, two plan groups, one group with a directory URL `https://Example-Payer.com/fhir/ProviderDirectory/`, a `null` endpoint, a `payer_homepage` and an `ndh_meta_fhir_signup_url`; (b) a stub `{"is_seeded": false, "new_file": "..."}`; (c) a payer whose only directory URL is on `https://cms-mpf.optum-uhc-stage.net/...`.
- [ ] **Step 2: Write the failing tests:**
  - `test_stub_files_are_counted_not_flattened`: counts `files == 3`, `stub_files == 1`, `payer_files == 2`.
  - `test_null_homepage_and_meta_keys_yield_no_rows`: no row has `endpoint_kind` in `{"payer_homepage", "ndh_meta_fhir_signup_url"}` and every `url` starts with `http`.
  - `test_ein_never_reaches_rows`: the fixture's EIN digits (with and without the hyphen) appear in no value of any row, and no row key contains `ein`.
  - `test_endpoint_shape`: an all-at-once key is `bulk`; a `provider_directory_endpoint` key with `https://h.com/fhir` is `api`, with `https://h.com/mpf/H1234/index.json` is `bulk`, with `https://h.com/Directory.zip` is `bulk`; `carin_bluebutton_endpoint` is `other`.
  - `test_nonprod_host`: true for `cms-mpf.optum-uhc-stage.net`, `cms-uat.healthsparq.com`, `qa.payer.com`; false for `fhir.devoted.com`, `fhir-developer.bluecrossmn.com`, `api-developerportal.healthpartners.com`, `prodtzinterop.developer.healthtranzformdev.com`.
  - `test_empty_tree_raises`: `flatten_seed` on an empty directory raises `SeedControlFailed`; so does a tree with payer files but zero URL rows.
- [ ] **Step 3: Run** `python3 -m pytest analysis/tests/test_payer_seed.py -q` → FAIL (module missing).
- [ ] **Step 4: Implement** `analysis/payer_seed.py`. Read JSON with `utf-8-sig`. The EIN rule is enforced by never reading `identifier` entries other than `fpi` and `cms_contract_id`.
- [ ] **Step 5: Run** the tests → PASS. Run `python3 -m pytest analysis/tests -q` → no regressions.
- [ ] **Step 6: Commit** `payer_seed: clone and flatten the CMS payer endpoint seed`.

### Task 3: H56 compare, probe, write

**Files:**
- Create: `analysis/h56_payer_seed_coverage.py`
- Test: `analysis/tests/test_h56_payer_seed_coverage.py`

**Interfaces:**
- Consumes: `fetch_seed`, `flatten_seed`, `SeedControlFailed` (Task 2); `stream` from `h49_recheck_release`; `probe_target`, `answered` from `payer_directory` (R3: own executor, at most 2 in flight per host, 8 overall; each probe records `response_kind` per R1); `plan_contracts` from `payer_directory`; `is_payer_typed` from `release_watch`; `normalize_url` from `org_endpoint_table`; `CURRENT_RELEASE` from `release`.
- Produces:
  - `read_ndh(release_dir: pathlib.Path) -> dict` → `{"endpoints": {normalized_url: managing_org_id_or_empty}, "contracts": {contract_id: owning_org_id}, "payer_org_ids": set[str], "payer_orgs_with_endpoint": int}` from `03-Endpoint`, `05-InsurancePlan`, `01-Organization` (`hl7-fhir-rest` endpoints only, per H28).
  - `compare(rows: list[dict], ndh: dict) -> dict` → summary with keys `distinct_urls, distinct_directory_urls, urls_in_ndh, directory_urls_in_ndh, urls_in_ndh_linked_to_payer` (in the NDH and its managingOrganization is in `payer_org_ids`), `seed_contracts, seed_contracts_in_ndh_plans, nonprod_urls, nonprod_payer_files, plans_with_directory`.
  - `url_table(rows, ndh, probes: dict | None) -> list[dict]`: one row per distinct normalized URL: `url, url_host, shape, endpoint_kinds, n_payers, n_plans, nonprod_host, in_ndh, ndh_managing_org_id, probe_url, http_status, answered, probed_on`.
  - CLI: `python3 analysis/h56_payer_seed_coverage.py [--seed-ref SHA] [--release-dir DIR] [--no-probe] [--write]`.
  - With `--write`: `frontend/public/api/v1/findings/payer-seed-coverage.json` (ApiV1Finding plus a `detail` block holding the `compare()` summary, `counts`, seed `commit`/`committed_at`/`cloned_on`, probe `by_shape`), `frontend/public/api/v1/findings/payer-seed-coverage.csv` (the `url_table`), and `analysis/data/org-endpoint/<release>/payer_seed.parquet` (Task 2 rows plus `seed_commit, release_date, in_ndh`) and `.../payer_seed_probe.parquet` (the `url_table` plus `seed_commit, release_date`).

- [ ] **Step 1: Write the failing tests** (pure functions, synthetic inputs, no network, no zstd):
  - `test_url_counted_once_across_plans`: two rows with the same URL from different payers give `distinct_urls == 1`, and `url_table` has one row with `n_payers == 2`, `n_plans` the sum.
  - `test_normalization_case_and_slash_only`: `https://API.X.com/fhir/` matches NDH `https://api.x.com/fhir`; `https://api.x.com/FHIR` does not match `https://api.x.com/fhir`.
  - `test_linked_to_payer_requires_payer_org`: a URL in the NDH whose managing org is not in `payer_org_ids` counts in `urls_in_ndh` but not in `urls_in_ndh_linked_to_payer`.
  - `test_contract_overlap`: seed contracts `H0001;H0002` against NDH contracts `{H0001: org}` give `seed_contracts == 2`, `seed_contracts_in_ndh_plans == 1`.
  - `test_probe_targets_only_api_and_bulk`: `probe_targets(rows)` returns one entry per distinct URL with `shape` in `{"api", "bulk"}`.
  - `test_response_kind`: `response_kind(200, b'{"resourceType":"Bundle"}', "application/fhir+json")` is `fhir`; an HTML body is `html`; a body starting `PK` is `zip`; 403 is `blocked`; 0 is `unreachable`; `{"provider_urls": []}` is `json_index`.
  - `test_per_host_limit`: with a fake fetch that records concurrency per host, no host ever has more than 2 in flight.
  - `test_ndh_control`: `compare` raises `SeedControlFailed` when `ndh["endpoints"]`, `ndh["contracts"]` or `ndh["payer_org_ids"]` is empty (R4).
  - `test_corrections_rows`: `corrections(url_rows)` returns the staging, html-under-api, zip-under-api and unreachable rows with a `reason`, and nothing else.
- [ ] **Step 2: Run** `python3 -m pytest analysis/tests/test_h56_payer_seed_coverage.py -q` → FAIL.
- [ ] **Step 3: Implement.** The headline names: distinct directory URLs, how many are in the NDH, how many of those are linked to a payer, contract overlap, and the probe answer rate by shape, each with its denominator. `notes` states the seed is beta and Medicare Advantage only, the commit, that EIN is not read, and that non-production hosts are flagged and probed, not dropped. Default without `--write` prints the summary and writes nothing.
- [ ] **Step 4: Run** the tests → PASS; `python3 -m pytest analysis/tests -q` → no regressions.
- [ ] **Step 5: Run it for real, dry:** `python3 analysis/h56_payer_seed_coverage.py --no-probe`. Expected: payer_files 784 and distinct directory URLs 772 at seed commit d3e8cdf, or new values with the new commit printed. Directory URLs in the NDH should be at least 45. If it is lower, stop and find out why before going further.
- [ ] **Step 6: Commit** `h56: seed-vs-NDH comparison and probe`.

### Task 4: Databricks tables

**Files:**
- Modify: `analysis/databricks_publish.py` (`DERIVED_TABLES`, `TABLE_COMMENTS`)
- Test: `analysis/tests/test_databricks_publish_payer_seed.py`

**Interfaces:**
- Consumes: the two parquet paths from Task 3 via `local_parquet(release, table)`.
- Produces: tables `payer_seed`, `payer_seed_probe` in `workspace.ainpi`, partitioned by `release_date` like the other derived tables.

- [ ] **Step 1: Write the failing tests:** both names are in `DERIVED_TABLES` and `ALL_TABLES`; `local_parquet("2026-10-07", "payer_seed")` ends with `org-endpoint/2026-10-07/payer_seed.parquet`; each has a `TABLE_COMMENTS` entry that contains `CMSPayerEndpointSeed`, `seed_commit`, and `Curated by AINPI` and contains no apostrophe.
- [ ] **Step 2: Run** → FAIL. **Step 3:** add the names and comments. Comment text must say: copied from CMS's beta seed repository at `seed_commit`, CC0; one row per payer, plan group and endpoint (`payer_seed`) or per distinct URL with its probe (`payer_seed_probe`); `in_ndh` is a normalized URL match against the same release's Endpoint resources; EIN deliberately omitted; Medicare Advantage only at first load. **Step 4:** tests PASS. **Step 5: Commit** `databricks: payer_seed and payer_seed_probe derived tables`.

### Task 5: Publish prep and docs

**Files:**
- Modify: `CLAUDE.md` (H56 bullet in the pre-registration list; hypothesis-to-slug line; contract table row for `payer-seed-coverage.csv`)
- Generated: `frontend/public/api/v1/findings/payer-seed-coverage.{json,csv}`, `frontend/public/api/v1/manifest.json`

- [ ] **Step 1: Run with probes and write:** `python3 analysis/h56_payer_seed_coverage.py --write`. Takes roughly 800 probes at 8 workers.
- [ ] **Step 2:** change the H56 entry status to `'published'`, fill in the result, run `python3 analysis/suppression.py --apply`, then `python3 analysis/build_manifest.py` and `python3 analysis/validate_contract.py` → PASS.
- [ ] **Step 3: Gates:** `slop_lint.py` on the headline, summary and notes; copy-reviewer against the JSON. Fix what they flag.
- [ ] **Step 4:** `cd frontend && npm run test` and `python3 -m pytest analysis/tests -q` → PASS.
- [ ] **Step 5: Commit** `h56: publish payer seed coverage`.
- [ ] **Step 6: Drafts, not sends.** A report page for the next update (`reports.ts` entry with `badge: 'NEW'`, demoting 2026-10-14 in the same commit; `page.tsx`; `docs/reports/<date>-update.md`), a `send-<date>-update.ts` copied from the 10-14 script with the `seenNorm` dedup, and a LinkedIn draft in `docs/drafts/`. Content: the `ndh_quality` rules and `dq-results.json`, `source-changes.json`, H56, and the corrections still owed to subscribers (10-17 directories and PA reach; 10-18 § 6220 text; FHI-84 org address restatement; CMS-4214-P comments due 2026-12-15). Both pass `slop_lint.py` and copy-reviewer. Gene sends with `--confirm` after the pages return 200 in production, and posts the LinkedIn draft himself.
- [ ] **Step 7 (Gene):** `--table` takes one table, so run it twice: `python3 analysis/databricks_publish.py --upload --load --share --table payer_seed --release 2026-10-07`, then the same with `--table payer_seed_probe`. Then verify from the consumer side that both tables are in the share.
