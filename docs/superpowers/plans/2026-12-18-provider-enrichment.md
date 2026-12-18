# Provider Enrichment on R2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Phase 1 context on `/provider/<npi>` (hospital affiliations with hospital facts, Medicare patient counts without dollars, county rural and shortage-area context, hospital facts for hospital organizations) at no per-request cost, and cap the BigQuery profile reads with a daily ceiling.

**Architecture:** A Python build downloads the public files, writes private gzip JSON files (one per NPI bucket, plus a hospital table, a ZIP-to-area table and a manifest) and uploads them to a private Cloudflare R2 bucket. The profile reads one bucket file per NPI with a SigV4-signed GET (no BigQuery) and holds the small tables in memory. Separately, the digest lookup refuses to run a BigQuery query once a daily count of uncached lookups passes a ceiling.

**Tech Stack:** Python 3.12 (stdlib csv/gzip/json, curl for downloads, boto3 for upload only), Next.js 14 / TypeScript, Vitest, pytest, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-17-search-front-door-and-profile-story-design.md` (branch `search-profile-design`, PR #248), Part 4 and Part 3. **Amended by Gene on 2026-12-18:** the enrichment lives in a private R2 bucket, not in a BigQuery table, because a second BigQuery table doubles the 10 MB minimum per profile; and a daily ceiling on uncached profile lookups is added. Everything else in Part 4 stands.

## Global Constraints

- No BigQuery anywhere in the enrichment build or read. The only BigQuery read on a profile stays the existing digest query.
- R2 bucket `ainpi-enrichment` is private. Nothing in it is ever served publicly or committed to git (it holds per-NPI rows, suppressed NPIs included, which is allowed only because it is never published).
- Object layout under the bucket, exactly:
  - `enrichment/current.json` → `{"build": "<build id>"}`, written last.
  - `enrichment/<build>/manifest.json`, written after every data file of that build.
  - `enrichment/<build>/npi/<bucket>.json.gz` for every bucket 0..3899 (written even when empty, `{}`), bucket = `int(npi) % 3900`.
  - `enrichment/<build>/hospitals.json.gz`, `enrichment/<build>/zip-area.json.gz`.
- Build id format `YYYYMMDDTHHMMZ` (UTC).
- Env (Vercel, read side): `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RO_KEY_ID`, `R2_ENRICH_RO_SECRET`. Env (GitHub, write side): `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RW_KEY_ID`, `R2_ENRICH_RW_SECRET`. Never print or log a key, a secret, or a signed URL.
- Three states on every section: found, none found (source healthy, NPI or ZIP absent), not checked (source missing from the manifest, or the read failed or timed out). A failed read must never read as "none found".
- When the four read-side env vars are not all set, enrichment is `{ configured: false }` and no Context section or nav group renders.
- Absence copy, verbatim apart from placeholders:
  - Hospitals: `No hospital affiliation in Medicare's facility affiliation file (<Month YYYY>).`
  - Medicare patients: `Not in Medicare's <year> by-provider file. CMS leaves out clinicians with fewer than 11 Medicare patients and those who did not bill Medicare that year, so this does not mean the clinician sees no Medicare patients.`
  - Area, no county: `No county could be matched to <ZIP>.`; no ZIP on the shown address: `No ZIP code on the address shown, so no county could be matched.`
  - Shortage, none: `Not in a geographic shortage area for <discipline> (HRSA, <YYYY-MM-DD>).`
- Shortage, whole county: `<County> is a geographic shortage area for <discipline> (HRSA, <YYYY-MM-DD>).`; part: `Part of <County> is a geographic shortage area for <discipline> (HRSA, <YYYY-MM-DD>). This page does not check whether this address is in that part.` Disciplines: `primary care`, `mental health`, `dental care`.
- Area uses the ZIP of the address the profile header shows. Never a different address.
- No payment dollars from the Medicare file anywhere (no `Tot_Sbmtd_Chrg`, `*_Alowd_Amt`, `*_Pymt_Amt`, `*_Stdzd_Amt` in any output).
- Individuals in the hospital ownership files appear as a count only, never by name; the build never keeps their name columns.
- Downloads via `curl` (never urllib). CMS files use `User-Agent: ainpi-research/1.0 (+https://ainpi.dev)`. HRSA answers 403 to that UA, so HRSA downloads send no custom UA (curl's default). CMS URLs are resolved from the catalogs at run time, never hardcoded: provider-data metastore items `27ea-46a8` (Facility Affiliation) and `xubh-q36u` (Hospital General Information); `https://data.cms.gov/data.json` titles `Medicare Physician & Other Practitioners - by Provider : <date>` (newest date wins; never the "by Provider and Service" titles), `Hospital All Owners`, `Hospital Enrollments`. HRSA: `https://data.hrsa.gov/DataDownload/DD_Files/BCD_HPSA_FCT_DET_{PC,MH,DH}.csv`. RUCC: `ERS_RUCC` from `analysis/pa_rural_health.py`. ZIP to county: `analysis/zip_county.py`.
- CSV reading: utf-8-sig, falling back to latin-1 for the whole file (decide before yielding rows; never yield rows from a partial utf-8 pass).
- Positive control: the build raises before writing anything if any source loads fewer rows than its floor (`FLOORS`, 90% of the first measured load, with the measurement date in a comment).
- Copy rules: no em dashes, no marketing words, never "verified", "accurate", "score" (a "risk score" label is CMS's own field name and is allowed only as "Average risk score (CMS HCC)"), never imply CMS made or reviewed the page.
- Synthetic NPIs only in tests (`1234567893`, `2000000002`, and other check-digit-valid made-up values).
- Daily ceiling: env `PROFILE_QUERY_DAILY_CEILING`, default `3000`, counts BigQuery digest queries actually run (cache hits do not count) in `rate_limit_buckets` id `profile-bq:d:<YYYY-MM-DD>`. Over the ceiling, the digest lookup returns `{ checked: false }` and one admin alert is sent per UTC day. If the counter cannot be read, the query is allowed.

## Review Focus

1. A source that downloads but is truncated or empty must raise in the build, never publish "none found" for millions of NPIs (floor test per source).
2. An R2 read that fails, times out or returns 403/404 must give "not checked" for that section, and a missing bucket file (404) for one NPI bucket must too, while a present bucket file without the NPI is "none found".
3. A ZIP+4 or a ZIP with leading zeros (`02134`) must match; a ZIP split across counties below 75% shows the share sentence; Connecticut ZIPs whose 2010 county has no 2023 RUCC row show the county with rurality "not matched", not a crash.
4. Hospital rating `Not Available` and Medicare dual counts left blank by CMS must read as "not published", never 0.
5. A suppressed NPI still 404s on the profile with enrichment configured, and enrichment is never fetched for it.

---

### Task 1: Enrichment build core (pure Python, offline tests)

**Files:**
- Create: `analysis/build_provider_enrichment.py`
- Test: `analysis/tests/test_build_provider_enrichment.py`

**Interfaces:**
- Produces (pure functions, no network):
  - `read_csv_rows(path: Path) -> list[dict]` (utf-8-sig, whole-file fallback to latin-1).
  - `parse_affiliations(rows) -> dict[str, list[str]]` NPI → sorted unique CCNs where `facility_type == "Hospital"` (columns `NPI`, `facility_type`, `Facility Affiliations Certification Number`).
  - `parse_hospitals(rows) -> dict[str, dict]` CCN (`Facility ID`) → `{"name","city","state","type","ownership","rating"}` from `Facility Name`, `City/Town`, `State`, `Hospital Type`, `Hospital Ownership`, `Hospital overall rating` (`"Not Available"` or blank → `None`).
  - `parse_medicare(rows) -> dict[str, dict]` `Rndrng_NPI` → `{"benes": int, "services": int, "avg_age": int|None, "dual_pct": float|None, "risk": float|None}` from `Tot_Benes`, `Tot_Srvcs` (int of float), `Bene_Avg_Age`, `Bene_Dual_Cnt`/`Bene_Ndual_Cnt` (share = dual/(dual+ndual)×100 rounded to 1 decimal, `None` if either blank), `Bene_Avg_Risk_Scre`. Reads no dollar column.
  - `parse_hpsa(rows) -> tuple[dict[str, str], str]` county FIPS (`Common State County FIPS Code`, zero-padded to 5) → `"whole"|"part"`, plus the data date (max `Data Warehouse Record Create Date`, as `YYYY-MM-DD`). Counts only `Designation Type` in {`HPSA Geographic`, `HPSA Geographic High Needs`} and `HPSA Status` in {`Designated`, `Proposed For Withdrawal`}; `HPSA Component Type Description == "Single County"` → whole, otherwise part; whole wins over part.
  - `parse_rucc(rows) -> dict[str, dict]` FIPS → `{"county","state","rucc": int,"text": str}` from the long-format RUCC CSV (`FIPS`, `State`, `County_Name`, `Attribute` in {`RUCC_2023`,`Description`}, `Value`).
  - `parse_ownership(crosswalk_rows, owner_rows, enrollment_rows) -> tuple[dict[str, list[str]], dict[str, dict]]` → (org NPI → CCNs from `findings/hospital-ownership-crosswalk.csv`; CCN → `{"owners":[{"name","role","pct"}], "individual_owners": int}`). Organization owners from the crosswalk (`owner`, `owner_role`, `percentage`); individuals counted from the Hospital All Owners rows with `TYPE - OWNER == "I"` (distinct `ASSOCIATE ID - OWNER` per `ENROLLMENT ID`; these include officers and directors, not only equity owners), mapped to CCN through Hospital Enrollments (`ENROLLMENT ID` → `CCN`). Never read or keep an individual's name columns.
  - `zip_areas(zc: ZipCounty-like, rucc: dict, hpsa: dict[str, dict[str,str]]) -> dict[str, dict]` ZIP → `{"fips","county","state","share","rucc","rucc_text","hpsa": {"primary_care","mental_health","dental"}}`; hpsa value `"whole"|"part"|"none"`; county/state from RUCC when present else `None`; `rucc`/`rucc_text` `None` when the FIPS has no RUCC row.
  - `shard_rows(aff, medicare, own) -> dict[int, dict[str, dict]]` bucket → `{npi: {"aff": [...], "mc": {...}, "own": [...]}}` with keys present only when non-empty; every bucket 0..3899 present.
  - `check_floors(counts: dict[str, int], floors: dict[str, int]) -> None` raises `RuntimeError` naming each short source.
  - `write_build(out_dir: Path, build: str, shards, hospitals, areas, manifest) -> None` writes the layout from Global Constraints (gzip, compact JSON, keys sorted), manifest last.
  - Constants: `NPI_BUCKETS = 3900` (assert equal to `publish_provider_digest.NPI_BUCKETS` in a test), `FLOORS: dict[str, int]` (placeholder zeros until Task 2 measures; Task 2 replaces them).

- [ ] **Step 1: Write failing tests** in `analysis/tests/test_build_provider_enrichment.py` (style: `analysis/tests/test_pa_system_endpoint_gap.py`, tiny in-test fixtures, no network). One test per function, plus:
  - `test_affiliations_keep_hospitals_only`: a `Skilled Nursing Facility` row is dropped; duplicates collapse; order sorted.
  - `test_medicare_never_reads_dollars`: a row whose dollar columns hold `999999` produces a dict with exactly the five keys above; blank `Bene_Dual_Cnt` → `dual_pct is None`.
  - `test_hospital_rating_not_available_is_none`.
  - `test_hpsa_whole_beats_part_and_ignores_withdrawn_and_facility_types`: rows for one FIPS with Census Tract (Designated) and Single County (Designated) → `whole`; a Withdrawn Single County elsewhere → absent; an `HPSA Population` row → ignored.
  - `test_zip_areas_low_share_and_missing_rucc`: ZIP mapped at 60.0% keeps `share == 60.0`; a FIPS absent from RUCC gives `rucc is None`; a FIPS absent from all HPSA maps gives `"none"` for each discipline.
  - `test_every_bucket_written` (via `write_build` into `tmp_path`): 3900 shard files exist, an empty bucket decodes to `{}`, manifest exists, and its mtime is not earlier than every shard's.
  - `test_floors_raise_naming_source`: `check_floors({"medicare_by_provider": 10}, {"medicare_by_provider": 100})` raises with `medicare_by_provider` in the message.
  - `test_latin1_fallback_whole_file`: a file with a latin-1 byte on its last line yields each row exactly once.
- [ ] **Step 2:** `python3 -m pytest analysis/tests/test_build_provider_enrichment.py -q` → FAIL (module missing).
- [ ] **Step 3:** Implement the functions. No module-level network or BigQuery import.
- [ ] **Step 4:** Same command → PASS; then `python3 -m pytest analysis/tests/ -q` → PASS.
- [ ] **Step 5:** Commit `Enrichment build: parse and shard the public files (offline)`.

### Task 2: Downloads, CLI, R2 upload, workflow, measured floors

**Files:**
- Modify: `analysis/build_provider_enrichment.py`
- Create: `.github/workflows/provider-enrichment-refresh.yml`
- Test: `analysis/tests/test_build_provider_enrichment.py`

**Interfaces:**
- Consumes: Task 1 functions.
- Produces:
  - `resolve_sources() -> dict[str, dict]` key → `{"url","as_of"}` for `facility_affiliation`, `hospital_general`, `medicare_by_provider` (also `"year"` from the title date), `hospital_owners`, `hospital_enrollments` (CMS catalogs, curl; data.json titles carry a date suffix, `Hospital All Owners : 2026-11-01`, so pick the newest dated title per base name, as for Medicare), plus fixed HRSA and RUCC URLs.
  - `pick_medicare_title(titles: list[str]) -> str` newest `Medicare Physician & Other Practitioners - by Provider : <YYYY-MM-DD>`; rejects "and Service".
  - CLI: `python3 analysis/build_provider_enrichment.py --out <dir> [--upload]`. Without `--upload` it downloads to `analysis/data/enrichment/raw/` (gitignored), builds into `--out`, prints per-source row counts and file sizes. With `--upload` it uploads with boto3 (imported inside the function) to `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`: data files, then manifest, then `enrichment/current.json`; then re-reads `current.json` and the manifest and checks the build id and row counts. Keeps the newest 3 builds, deletes older `enrichment/<build>/` prefixes after the pointer moves.
  - Manifest `sources` keys: `facility_affiliation`, `hospital_general`, `medicare_by_provider`, `rucc`, `hpsa`, `zip_county`, `hospital_ownership`, each `{"as_of": "YYYY-MM-DD", "rows": int, "url": str}` (+ `"year"` for Medicare and RUCC).
- [ ] **Step 1: Failing tests:** `test_pick_medicare_title` (newest by-provider date wins; a newer "by Provider and Service" title is ignored); `test_upload_order` with a fake client recording `put_object` keys: every data key precedes `manifest.json`, which precedes `enrichment/current.json`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Measure (controller runs this, free, no cloud write):** `python3 analysis/build_provider_enrichment.py --out /private/tmp/.../enrich-out`. Record each source's row count; set `FLOORS` to `int(0.9 * count)` with `# measured 2026-12-18`; record total size of `npi/` and the largest shard. Confirm `TYPE - OWNER` values on the real file (expect `I` and `O`).
- [ ] **Step 6:** Workflow `provider-enrichment-refresh.yml`: `workflow_dispatch` only, concurrency group `provider-enrichment-refresh`, ubuntu-latest, timeout 60, Python 3.12, `pip install boto3`, run with `--upload`, env from secrets `R2_ACCOUNT_ID`, `R2_ENRICH_BUCKET`, `R2_ENRICH_RW_KEY_ID`, `R2_ENRICH_RW_SECRET`. No GCP auth step. Fail the job if any secret is missing.
- [ ] **Step 7:** Commit `Enrichment build: downloads, R2 upload, refresh workflow, measured floors`.

### Task 3: R2 reader (TypeScript)

**Files:**
- Create: `frontend/src/lib/r2-sign.ts`, `frontend/src/lib/provider-enrichment.ts`
- Test: `frontend/tests/lib/r2-sign.test.ts`, `frontend/tests/lib/provider-enrichment.test.ts`

**Interfaces:**
- Produces:
  - `signS3Get(o: { host: string; path: string; region: string; accessKeyId: string; secretAccessKey: string; date: Date; payloadHash?: string; headers?: Record<string,string> }): Record<string,string>` returns the request headers including `Authorization`, `x-amz-date`, `x-amz-content-sha256` (default `UNSIGNED-PAYLOAD`). Node `crypto` only, no new dependency.
  - Types:
    ```ts
    export type EnrichmentSourceKey = 'facility_affiliation' | 'hospital_general' | 'medicare_by_provider' | 'rucc' | 'hpsa' | 'zip_county' | 'hospital_ownership';
    export interface EnrichmentSource { as_of: string; rows: number; url: string; year?: number }
    export interface Hospital { ccn: string; name: string | null; city: string | null; state: string | null; type: string | null; ownership: string | null; rating: string | null }
    export interface HospitalFacts extends Hospital { owners: { name: string; role: string; pct: string | null }[]; individual_owners: number }
    export interface MedicareStats { benes: number; services: number; avg_age: number | null; dual_pct: number | null; risk: number | null }
    export interface Area { zip: string; fips: string; county: string | null; state: string | null; share: number; rucc: number | null; rucc_text: string | null; hpsa: Record<'primary_care' | 'mental_health' | 'dental', 'whole' | 'part' | 'none'> | null }
    export type EnrichmentLookup =
      | { configured: false }
      | { configured: true; checked: false }
      | { configured: true; checked: true; build: string; sources: Partial<Record<EnrichmentSourceKey, EnrichmentSource>>;
          hospitals: Hospital[]; medicare: MedicareStats | null; hospital_facts: HospitalFacts[]; areas: Record<string, Area | null> };
    ```
    `hpsa: null` on an Area means the HPSA source is missing from the manifest.
  - `createEnrichmentReader(o: { env: Record<string,string|undefined>; fetch: typeof fetch; now?: () => number }): (npi: string, zips: string[]) => Promise<EnrichmentLookup>`; default export `lookupEnrichment` wired to `process.env` and global fetch.
  - Behaviour: `current.json` and manifest cached 1 h; `hospitals.json.gz` and `zip-area.json.gz` cached 6 h; bucket files in an LRU of 500 for 24 h; a failed first load remembered 60 s; every fetch aborts at 8 s; gzip decoded with `zlib.gunzipSync`. A 404 on a bucket file is `checked: false`. ZIPs normalised to the first 5 digits; `areas[zip]` is `null` when the ZIP has no row. Errors are logged as `provider enrichment read failed` with no NPI, URL or key.
- [ ] **Step 1: Failing tests.** `r2-sign`: AWS's documented S3 GET Object example (host `examplebucket.s3.amazonaws.com`, path `/test.txt`, extra signed header `range: bytes=0-9`, signed headers `host;range;x-amz-content-sha256;x-amz-date`, region `us-east-1`, date `20130524T000000Z`, key id `AKIAIOSFODNN7EXAMPLE`, secret `wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`, payload hash of the empty string) gives signature `f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41`. `provider-enrichment` (fake fetch serving gzip fixtures): unconfigured env → `{configured:false}` and no fetch; found; NPI absent from a present bucket file → `hospitals: []`, `medicare: null`; bucket 404 → `checked:false`; manifest without `medicare_by_provider` → `sources.medicare_by_provider` undefined; fetch rejection → `checked:false` and a second call within 60 s makes no fetch; ZIP `02134-1234` → key `02134`; second lookup in the same bucket makes no new bucket fetch.
- [ ] **Step 2:** `cd frontend && npx vitest run tests/lib/r2-sign.test.ts tests/lib/provider-enrichment.test.ts` → FAIL. **Step 3:** Implement. **Step 4:** → PASS. **Step 5:** Commit `Profile: read enrichment from a private R2 bucket`.

### Task 4: Profile wiring and the daily ceiling

**Files:**
- Create: `frontend/src/lib/profile-ceiling.ts`
- Modify: `frontend/src/lib/provider-profile.ts`, `frontend/src/lib/provider-digest.ts`, `frontend/src/lib/provider-view.ts`, `frontend/src/lib/admin-email.ts`
- Test: `frontend/tests/lib/profile-ceiling.test.ts`, `frontend/tests/lib/provider-profile.test.ts`, `frontend/tests/lib/provider-digest.test.ts`

**Interfaces:**
- Consumes: `lookupEnrichment`, `EnrichmentLookup` (Task 3).
- Produces:
  - `createProfileCeiling(o: { bump: (id: string, units: number, ttlMs: number) => Promise<number | null>; ceiling: number; now: () => Date; alert: (ceiling: number) => Promise<void> }): () => Promise<boolean>`; default `allowProfileQuery` uses `bump` from `rate-limit.ts`, `PROFILE_QUERY_DAILY_CEILING` (default 3000), TTL 26 h, and `sendProfileQueryCeilingAlert(ceiling)` (new in `admin-email.ts`, `sendOnce` tag `profile-query-ceiling`, subject `[AINPI admin] Profile lookup daily ceiling reached`, text naming the env var, saying profiles still load but their release history reads "not checked" until 00:00 UTC). Returns true when `bump` returns `null` or a value `<= ceiling`; alerts only on the first value above it (`=== ceiling + 1`).
  - `provider-digest.ts`: the BigQuery query runs only after `allowProfileQuery()` is true; otherwise `{ checked: false }` (not cached). Cache hits and in-flight joins never call it.
  - `ProfileDeps.lookupEnrichment: (npi: string, zips: string[]) => Promise<EnrichmentLookup>`; `ProviderProfile.enrichment: EnrichmentLookup`.
  - `getProviderProfile`: enrichment starts after the removal check (a suppressed NPI never reaches it) and after CMS, NPPES and the digest settle, with the ZIPs from `candidateZips(cms, nppes, digest)` (every CMS address, NPPES practice and mailing address, the newest digest row's `zip5`, deduplicated, first five digits); `LIMIT_MS.enrichment = 4000`, settling to `{ configured: true, checked: false }` (or `{configured:false}` when unconfigured).
  - `ProfileView.header.zip: string | null`, the ZIP of the same address as `city`/`state` (`null` whenever `place_source` is null).
- [ ] **Step 1: Failing tests:** ceiling allows up to N, refuses N+1, alerts exactly once across N+1..N+5, allows when `bump` returns null; digest does not query or count on a cache hit and returns `checked:false` without a query when refused; a suppressed NPI with enrichment deps never calls `lookupEnrichment`; a profile passes the header's ZIP among `zips`; header `zip` is null for a mail-only address.
- [ ] **Step 2:** Run the three test files → FAIL. **Step 3:** Implement. **Step 4:** → PASS, then `npx vitest run` and `npx tsc --noEmit -p .` clean. **Step 5:** Commit `Profile: enrichment on the profile, daily ceiling on digest queries`.

### Task 5: Context sections, nav group, summary clause

**Files:**
- Create: `frontend/src/components/provider/ContextSections.tsx`, `frontend/src/lib/enrichment-view.ts`
- Modify: `frontend/src/components/provider/ProviderRecordView.tsx`, `frontend/src/lib/profile-summary.ts`
- Test: `frontend/tests/lib/enrichment-view.test.ts`, `frontend/tests/components/context-sections.test.tsx`, `frontend/tests/lib/profile-summary.test.ts`

**Interfaces:**
- Consumes: `ProviderProfile.enrichment`, `ProfileView.header.zip`.
- Produces: `enrichmentView(profile, view): EnrichmentView | null` (null when `configured: false`), a pure function giving per-section `{ state: 'found'|'none'|'not_checked', lines: string[], source: string }` for `hospitals`, `medicare`, `area` (both kinds) and `hospital_facts` (organizations; `null`, meaning not rendered, unless the NPI has `own` CCNs). Dates: `<Month YYYY>` from a source's `as_of` (`December 2026`).
- Copy (exact; placeholders in angle brackets):
  - Hospitals found: one line per hospital `<Name>, <City>, <ST>. <Hospital type>; <ownership>; overall rating <n> of 5.` (`no overall rating published` when rating null; a CCN not in the hospital table: `CCN <ccn>, not in Hospital General Information.`). Source: `Medicare facility affiliation file, <Month YYYY>; Hospital General Information, <Month YYYY>.`
  - Medicare found, label/value rows: `Medicare patients (<year>)`, `Services billed`, `Average patient age`, `Share also on Medicaid` (`Not published` when null), `Average risk score (CMS HCC)` with the note `1.0 is the Medicare average.` Source: `Medicare Physician & Other Practitioners, by Provider, <year>. CMS publishes about two years behind.`
  - Area found: `For the address shown at the top of this page, ZIP <zip>.`; `County: <County>, <ST>.`; when share < 75: `ZIP <zip> spans more than one county; about <share>% of its residents live in <County>.`; `Rural or metro: <RUCC text> (USDA Rural-Urban Continuum Code <n>, 2023).` or `Rural or metro: not matched for this county.`; then the three shortage sentences from Global Constraints. Source: `Census 2010 ZIP-to-county file; USDA ERS Rural-Urban Continuum Codes 2023; HRSA shortage areas, <YYYY-MM-DD>.`
  - Hospital facts: per hospital the hospital line above, then `Owners that are organizations: <Name> (<role>, <pct>%); …` (first 10, then `and N more`), then `and 1 individual listed with an ownership or control role` / `and N individuals listed with an ownership or control role` when > 0. Source: `Hospital General Information, <Month YYYY>; CMS hospital ownership files, <Month YYYY>.`
  - Not checked (any section): `<Source name> could not be read just now.`
- Section ids and nav (group `Context`, placed after `On the CMS record`): individuals `hospitals-title` "Hospitals", `medicare-title` "Medicare patients", `area-title` "Area"; organizations `hospital-facts-title` "Hospital facts" (only when rendered), `area-title` "Area".
- Summary: for individuals, when hospitals are found, sentence 1 gains `, affiliated with <N> hospital(s) per Medicare's facility affiliation file (<Month YYYY>)` before its final period (`1 hospital`, `2 hospitals`). Nothing is added when hospitals are none or not checked.
- [ ] **Step 1: Failing tests** for each copy line above (found, none, not checked per section), the 75% share boundary (75.0 shows no share sentence, 74.9 does), rating null, dual null, the summary clause for 0/1/2 hospitals and not checked, nav group absent when unconfigured and present with the right links when configured, no forbidden word in any rendered Context text (`verified`, `accurate`, a bare `score` not preceded by `risk`), and no `$` in the Medicare section.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with the design-system tokens (paper, ink, hairlines, 2-3px radii, `.eyebrow`); same section frame as the existing profile sections. **Step 4:** → PASS, full vitest and tsc clean. **Step 5:** Commit `Profile: Context sections for hospitals, Medicare patients and area`.

### Task 6: /data-sources and documentation

**Files:**
- Modify: `frontend/src/app/data-sources/page.tsx`, `CLAUDE.md`
- Create: `docs/methodology/runs/2026-12-18-provider-enrichment.md`
- Test: `frontend/tests/app/data-sources.test.tsx` (create if absent)

- [ ] **Step 1: Failing test**: the page lists, each with `ainpiStatus: 'ingested'`: Medicare Facility Affiliation, Hospital General Information, Medicare Physician & Other Practitioners by Provider, USDA ERS Rural-Urban Continuum Codes, HRSA Health Professional Shortage Areas, Census ZCTA-to-county relationship file, CMS Doctors and Clinicians national file, PECOS enrollment files; the Medicare utilization entry no longer says out of scope; Open Payments is `limited` with a note naming `analysis/claims_sources/open_payments.py` and saying it is not shown on profiles.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Edit the arrays (primary-source URLs, `Public domain` licence, cadence, `mappedTo` naming the profile section). **Step 4:** → PASS.
- [ ] **Step 5:** CLAUDE.md: one paragraph under the `/provider/[npi]` bullet (R2 layout, env names, three states, refresh workflow, cost $0 per request, the daily ceiling and its env var). Run doc with the measured row counts, sizes, floors and the 10 MB-per-table measurement that led to R2 (10,485,760 vs 20,971,520 bytes billed).
- [ ] **Step 6:** Commit `Data sources and docs for profile enrichment`.

### Controller steps after Task 6 (cloud, approved by Gene 2026-12-18)

1. Gene creates in the Cloudflare dashboard: bucket `ainpi-enrichment` (private), an R2 API token with Object Read & Write on that bucket only, and one with Object Read only on that bucket. Gene sets the GitHub secrets and Vercel env (production and preview) or places them in `.env.production` for the controller to set without printing them.
2. Run `provider-enrichment-refresh.yml`; confirm `current.json` and the manifest read back.
3. Merge only after a preview deployment shows the Context sections on one individual and one hospital organization.
