/**
 * Measure how long a provider profile takes and what its BigQuery query bills.
 *
 *   npx tsx --env-file=<env file> scripts/profile-latency.ts <sample.json>
 *   npx tsx --env-file=<env file> scripts/profile-latency.ts <sample.json> --first 3
 *
 * The sample file is `[{ "npi", "kind", "specialty", "state" }]`. It holds real
 * NPIs, so keep it outside the repository. The output names a row by its
 * position, specialty and state, never by NPI.
 *
 * Cold means: every NPI is looked up once in the process, so the CMS, NPPES and
 * digest caches never hold it. The endpoint indexes are loaded before the first
 * lookup, as on a server that has already answered one. `--first N` skips that
 * and measures only row N, as a visitor to a new server instance sees it.
 *
 * BigQuery's result cache is turned off for this run only. It answers a repeated
 * query for 24 hours, so a second run on the same sample would look faster than
 * a visitor's first lookup is.
 *
 * Cost: one digest query per NPI (10 MB billed at least). Lookups are 5 s apart
 * because CMS answers 429 after about 18 reads in a burst.
 *
 * Needs POSTGRES_PRISMA_URL, for the removal list: without the table no NPI is
 * looked up. BigQuery uses Application Default Credentials.
 */
import { readFileSync } from 'node:fs';

import type { BigQuery } from '@google-cloud/bigquery';

import { getBigQueryClient } from '../src/lib/bigquery';
import { fetchCmsRecord } from '../src/lib/cms-fhir';
import { lookupExclusions } from '../src/lib/exclusions-index';
import { fetchNppesDetail } from '../src/lib/nppes-crosscheck';
import { loadOrgIndex } from '../src/lib/org-index';
import { lookupDigest } from '../src/lib/provider-digest';
import { getProviderProfile, type ProfileDeps } from '../src/lib/provider-profile';
import { getSuppressionState } from '../src/lib/suppression';

interface Sample {
  npi: string;
  kind: 'individual' | 'organization';
  specialty: string;
  state: string;
}
interface Span {
  start: number;
  ms: number;
}
interface Measured {
  sample: Sample;
  ms: number;
  spans: Record<string, Span>;
  billed: number;
  fromCache: boolean;
}

const PAUSE_MS = 5000;
const USD_PER_TIB = 6.25;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Nearest rank: the smallest value with at least p percent of the values at or below it. */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

interface JobRef {
  projectId?: string;
  jobId?: string;
  location?: string;
}

/** Run every query without the result cache, and remember its job, so its billed bytes can be read afterwards. */
function recordJobs(client: BigQuery): JobRef[] {
  const jobs: JobRef[] = [];
  const query = client.query.bind(client) as unknown as (...args: unknown[]) => Promise<unknown[]>;
  (client as unknown as { query: typeof query }).query = async (options, ...rest) => {
    const uncached = typeof options === 'object' ? { ...options, useQueryCache: false } : { query: options, useQueryCache: false };
    const out = await query(uncached, ...rest);
    jobs.push((out[2] as { jobReference?: JobRef } | undefined)?.jobReference ?? {});
    return out;
  };
  return jobs;
}

async function billedBytes(client: BigQuery, job: JobRef): Promise<{ billed: number; fromCache: boolean }> {
  if (!job.jobId) throw new Error('BigQuery returned no job id, so the billed bytes are unknown');
  const [meta] = await client.job(job.jobId, { location: job.location }).getMetadata();
  const stats = meta.statistics?.query;
  if (stats?.totalBytesBilled === undefined) throw new Error('the job has no totalBytesBilled');
  return { billed: Number(stats.totalBytesBilled), fromCache: stats.cacheHit === true };
}

async function measure(row: number, sample: Sample, client: BigQuery, jobs: JobRef[]): Promise<Measured> {
  const spans: Record<string, Span> = {};
  const t0 = performance.now();
  const timed = async <T>(name: string, call: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    try {
      return await call();
    } finally {
      spans[name] = { start: start - t0, ms: performance.now() - start };
    }
  };
  const deps: Partial<ProfileDeps> = {
    // Stricter than the product: a removal table that cannot be read stops the run here.
    getSuppressedNpis: () =>
      timed('removal list', async () => {
        const state = await getSuppressionState();
        if (state.dbRows === null) throw new Error('the removal table could not be read; nothing was looked up');
        return state.set;
      }),
    fetchNppes: (npi) => timed('NPPES', () => fetchNppesDetail(npi)),
    fetchCms: (npi, kind) => timed('CMS', () => fetchCmsRecord(npi, kind)),
    lookupDigest: (npi) => timed('digest', () => lookupDigest(npi)),
    lookupExclusions: (npi) => timed('exclusions', () => lookupExclusions(npi)),
    loadOrgIndex: () => timed('endpoint index', loadOrgIndex),
  };
  jobs.length = 0;
  const outcome = await getProviderProfile(sample.npi, deps);
  const ms = performance.now() - t0;
  if (outcome.status !== 'ok') throw new Error(`row ${row}: the outcome is ${outcome.status}`);
  if (jobs.length !== 1) throw new Error(`row ${row}: ${jobs.length} BigQuery queries, expected 1`);
  const { billed, fromCache } = await billedBytes(client, jobs[0]);

  const { cms, nppes, digest, exclusions, kind } = outcome.profile;
  const unread = [
    !cms.checked && 'CMS',
    cms.checked && cms.found && cms.partial && 'CMS in part',
    !nppes.checked && 'NPPES',
    !digest.checked && 'digest',
    !exclusions.checked && 'exclusions',
  ].filter(Boolean);
  const size =
    cms.checked && cms.found
      ? cms.kind === 'individual'
        ? `${cms.roles.length} roles, ${cms.locations.length} locations`
        : `${cms.staff.total ?? '?'} people, ${cms.locations.total ?? '?'} locations`
      : 'no live record';
  const times = Object.entries(spans)
    .map(([name, s]) => `${name} ${Math.round(s.ms)}${s.start > 100 ? ` (from ${Math.round(s.start)})` : ''}`)
    .join(', ');
  console.log(
    `${row}. ${kind}, ${sample.specialty}, ${sample.state}: ${Math.round(ms)} ms; ${times}; ` +
      `${size}; ${billed.toLocaleString('en-US')} bytes billed${fromCache ? ' (cached result)' : ''}; ` +
      `not read: ${unread.join(', ') || 'none'}`,
  );
  return { sample, ms, spans, billed, fromCache };
}

function summarize(label: string, rows: Measured[]): void {
  if (!rows.length) return;
  const line = (name: string, ms: number[]) =>
    `${name}: p50 ${Math.round(percentile(ms, 50))} ms, p95 ${Math.round(percentile(ms, 95))} ms, max ${Math.round(Math.max(...ms))} ms`;
  console.log(`\n${line(`${label} (${rows.length})`, rows.map((r) => r.ms))}`);
  const slowest: Record<string, number> = {};
  for (const r of rows) {
    const name = Object.entries(r.spans).sort((a, b) => b[1].ms - a[1].ms)[0][0];
    slowest[name] = (slowest[name] ?? 0) + 1;
  }
  console.log(`  slowest source: ${Object.entries(slowest).map(([k, n]) => `${k} in ${n}`).join(', ')}`);
  // A source counts only in the rows that called it.
  for (const name of new Set(rows.flatMap((r) => Object.keys(r.spans)))) {
    const ms = rows.flatMap((r) => (r.spans[name] ? [r.spans[name].ms] : []));
    console.log(`  ${line(ms.length < rows.length ? `${name} (called in ${ms.length})` : name, ms)}`);
  }
  const hits = rows.filter((r) => r.fromCache).length;
  console.log(
    `  digest queries answered from the BigQuery result cache: ${hits} of ${rows.length}${hits ? '. The p95 above is optimistic' : ''}`,
  );
}

/** The row being measured, or 0 before the first. */
let current = 0;

async function main() {
  const file = process.argv[2];
  const at = process.argv.indexOf('--first');
  const first = at === -1 ? null : Number(process.argv[at + 1]);
  if (!file) throw new Error('usage: profile-latency.ts <sample.json> [--first N]');
  const samples = JSON.parse(readFileSync(file, 'utf8')) as Sample[];
  if (new Set(samples.map((s) => s.npi)).size !== samples.length) {
    throw new Error('the sample repeats an NPI, so its second lookup would not be cold');
  }
  if (first !== null && !samples[first - 1]) throw new Error('--first names a row the sample does not have');

  const client = getBigQueryClient();
  const jobs = recordJobs(client);

  if (first !== null) {
    console.log('First lookup of a new process:');
    current = first;
    await measure(first, samples[first - 1], client, jobs);
    return;
  }

  const t = performance.now();
  await loadOrgIndex();
  console.log(`Endpoint indexes loaded in ${Math.round(performance.now() - t)} ms, before the lookups.`);
  const rows: Measured[] = [];
  for (const [i, sample] of samples.entries()) {
    await pause(PAUSE_MS);
    current = i + 1;
    rows.push(await measure(i + 1, sample, client, jobs));
  }
  summarize('Individuals', rows.filter((r) => r.sample.kind === 'individual'));
  summarize('Organizations', rows.filter((r) => r.sample.kind === 'organization'));

  // BigQuery answers a repeated query from its own cache for 24 hours and bills nothing for it.
  const paid = rows.filter((r) => !r.fromCache);
  if (!paid.length) {
    console.log('\nEvery query was answered from the BigQuery result cache, so there is no cost to report.');
    return;
  }
  const sum = paid.reduce((n, r) => n + r.billed, 0);
  const mean = sum / paid.length;
  console.log(
    `\nBigQuery: ${paid.length} queries, ${sum.toLocaleString('en-US')} bytes billed, mean ${Math.round(mean).toLocaleString('en-US')}, ` +
      `$${((mean * 10_000 * USD_PER_TIB) / 2 ** 40).toFixed(3)} per 10,000 profiles at $${USD_PER_TIB} per TiB`,
  );
}

main()
  .then(() => process.exit(0))
  .catch(() => {
    // Never the error's own text: it can carry a URL with an NPI.
    console.error(current ? `Stopped at row ${current}: the lookup or its BigQuery job failed.` : 'Stopped before the first lookup: check the arguments, the sample file and the credentials.');
    process.exit(1);
  });
