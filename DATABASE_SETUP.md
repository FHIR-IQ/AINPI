# Database Setup

AINPI uses two databases:

- **Supabase Postgres** (via Prisma): pre-aggregated NPD metrics, subscribers, API keys, rate-limit counters, removal requests and the other app tables.
- **Google BigQuery**: the CMS NPD warehouse. It holds one release at a time; `CURRENT_RELEASE` in `analysis/release.py` names it (2026-10-07 at the time of writing). Earlier and later releases are kept in the Databricks archive, not in BigQuery.

This guide covers both.

---

## 1. Supabase (app database)

Active project: `hspqvcoinujtfodreqaf` in region `aws-1-us-east-2`.

### 1.1 Get connection strings

From the Supabase dashboard, open **Project Settings, Database, Connection string**:

```text
# Pooler (runtime):
postgresql://postgres.hspqvcoinujtfodreqaf:[PASSWORD]@aws-1-us-east-2.pooler.supabase.com:6543/postgres?pgbouncer=true

# Direct (migrations):
postgresql://postgres.hspqvcoinujtfodreqaf:[PASSWORD]@aws-1-us-east-2.pooler.supabase.com:5432/postgres
```

### 1.2 Add to `frontend/.env.local`

```bash
POSTGRES_PRISMA_URL="postgresql://postgres.hspqvcoinujtfodreqaf:...@aws-1-us-east-2.pooler.supabase.com:6543/postgres?pgbouncer=true"
POSTGRES_URL_NON_POOLING="postgresql://postgres.hspqvcoinujtfodreqaf:...@aws-1-us-east-2.pooler.supabase.com:5432/postgres"
NEXT_PUBLIC_SUPABASE_URL="https://hspqvcoinujtfodreqaf.supabase.co"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."
```

### 1.3 Create the tables

The schema lives in `frontend/prisma/schema.prisma`, but not every table in it may be created with `prisma db push`.

**Tables that hold contact details, keys or removal requests come from SQL files**, run by hand in the Supabase SQL editor. Each file turns on row-level security and grants the Supabase API roles nothing, which `db push` does not do:

| File | Tables |
| --- | --- |
| `frontend/prisma/sql/npi_suppressions.sql` | `npi_suppressions` and its two login roles |
| `frontend/prisma/sql/npd_mcp_participants.sql` | `npd_mcp_participants` |
| `frontend/prisma/sql/interaction_reports.sql` | `interaction_reports` |
| `frontend/prisma/sql/roster_oauth.sql` | `roster_verifications` and the OAuth tables |
| `frontend/prisma/sql/trial_signups.sql` | `trial_signups`, `api_keys.expires_at` |
| `frontend/prisma/sql/watch.sql` | the five `watch_*` tables |
| `frontend/prisma/sql/revoke_api_role_grants.sql` | revokes API-role grants on every app table |

Every file is safe to re-run. Read its header before running it: some must run before a deploy, and `npi_suppressions.sql` needs two passwords filled in that are never saved back to the file.

On a new project the order is:

1. `npm run db:push` creates every table in the schema, including the ones above, without their protections. Prisma reads `.env`, not `.env.local`.
2. Run every SQL file above in the SQL editor. Each one repairs its tables in place.
3. Run `revoke_api_role_grants.sql` last.

```bash
cd frontend
cp .env.local .env
npm run db:push
```

Any later `db:push` must be followed by steps 2 and 3 again. For local development against an existing project, `npm run db:generate` builds the Prisma client and touches no database.

The NPD metrics tables (`NpdDataQualitySummary`, `NpdStateMetrics`, `NpdSpecialtyMetrics`, `NpdEndpointMetrics`, `NpdIngestionLog`) are filled by `npm run bq:sync` (section 2.4).

---

## 2. BigQuery (NPD data warehouse)

Project: `thematic-fort-453901-t7`, dataset: `cms_npd`, location: `US`. Every query runs under a `maximum_bytes_billed` cap (see "GCP cost controls" in `CLAUDE.md`).

### 2.1 Install and authenticate gcloud

```bash
brew install --cask google-cloud-sdk
export PATH="/opt/homebrew/share/google-cloud-sdk/bin:$PATH"
gcloud auth application-default login
gcloud config set project thematic-fort-453901-t7
```

Also install `zstd` for decompressing the NDJSON files:

```bash
brew install zstd
```

### 2.2 Create the dataset and tables

```bash
cd frontend
npm run bq:setup
```

Creates the 6 tables (`practitioner`, `organization`, `location`, `endpoint`, `practitioner_role`, `organization_affiliation`) using the `resource:JSON + _* flat fields` pattern, plus 5 analytics views.

### 2.3 Load a CMS NPD release

From the repository root:

```bash
python3 analysis/fast_ingest_ndh.py --print-manifest-only   # resolve the current files from CMS's manifest
python3 analysis/release_snapshot.py --release <outgoing>   # before replacing a loaded release
python3 analysis/fast_ingest_ndh.py                         # download and load
```

`fast_ingest_ndh.py` reads CMS's `manifest.json`, loads each resource into a clustered staging table and swaps it over the live table, so a failed load leaves the previous release in place. Bump `CURRENT_RELEASE` in `analysis/release.py` and `frontend/src/lib/release.ts` in the same commit as a reload. The older `npm run bq:ingest` (streaming inserts, hardcoded file names) is deprecated.

### 2.4 Sync pre-aggregated metrics to Supabase

```bash
npm run bq:sync
```

Runs BigQuery aggregation queries for `CURRENT_RELEASE` (override with `NPD_RELEASE_DATE`) and upserts the results into the NPD metrics tables. The dashboard at `/data-quality` reads from these tables.

---

## 3. Production environment variables (Vercel)

All variables from `frontend/.env.local` must be set in Vercel. For BigQuery in production:

```text
GCP_PROJECT_ID=thematic-fort-453901-t7
BQ_DATASET_ID=cms_npd
GCP_SERVICE_ACCOUNT_KEY=<single-line JSON with bigquery.dataViewer + jobUser roles>
```

To create the service account key:

```bash
gcloud iam service-accounts create ainpi-bigquery --display-name="AINPI BigQuery Access"
gcloud projects add-iam-policy-binding thematic-fort-453901-t7 \
  --member="serviceAccount:ainpi-bigquery@thematic-fort-453901-t7.iam.gserviceaccount.com" \
  --role="roles/bigquery.dataViewer"
gcloud projects add-iam-policy-binding thematic-fort-453901-t7 \
  --member="serviceAccount:ainpi-bigquery@thematic-fort-453901-t7.iam.gserviceaccount.com" \
  --role="roles/bigquery.jobUser"
gcloud iam service-accounts keys create /tmp/ainpi-bq-key.json \
  --iam-account=ainpi-bigquery@thematic-fort-453901-t7.iam.gserviceaccount.com
cat /tmp/ainpi-bq-key.json | tr -d '\n' | vercel env add GCP_SERVICE_ACCOUNT_KEY production
rm /tmp/ainpi-bq-key.json
```

In local development `GCP_SERVICE_ACCOUNT_KEY` is unset and the BigQuery client falls back to `gcloud auth application-default login` credentials. Never commit a key file.

---

## 4. Verifying the setup

Check per-table row counts after a load, not the loader's exit code. For a release already measured, compare them with the table under "Known data quality baseline" in `CLAUDE.md`; for a new release, add its counts there and explain any large change against the previous release.

---

## 5. Troubleshooting

**Prisma: `Can't reach database server`**
Supabase paused the project after inactivity. Open the project in the dashboard and click Resume.

**Prisma: `Environment variable not found`**
Run `cp .env.local .env` before any Prisma command.

**BigQuery: `Unrecognized name: <column>`**
The schema changed (for example `_managing_org_name` became `_managing_org_id`). Re-run `npm run bq:setup` and `scripts/recreate-views.ts`. A new flattened column also needs `ALTER TABLE ... ADD COLUMN` before the next load, because `bq load` drops unknown keys without an error.

**Vercel function: `Search failed: ... Unclosed identifier literal`**
Do not use backticks in SQL strings; Vercel's webpack build corrupts escaped backticks. Use plain `project.dataset.table` references, which BigQuery accepts even with hyphens.

**`SELECT DISTINCT` over a JSON column fails**
Cast to string with `TO_JSON_STRING(column)` or extract scalars with `JSON_EXTRACT_SCALAR(column, '$.path')`.
