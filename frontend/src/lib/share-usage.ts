/**
 * share-usage: the "Archive reads" section of the weekly admin digest
 * (/api/v1/admin/weekly-report).
 *
 * The TypeScript twin of analysis/share_usage.py. Same source, same
 * thresholds, same flags; tests/lib/share-usage.test.ts reads the Python file
 * and fails if the thresholds drift apart.
 *
 * Source: system.access.audit `deltaSharingQueriedTable` events, which carry
 * the recipient and `scannedAddFileSize` (bytes of files handed to the query;
 * the consumer reads at most that), joined to
 * system.marketplace.listing_access_events for the organization behind a
 * Marketplace recipient. One SQL statement through runStatement, run alongside
 * the Marketplace funnel so it adds no warehouse wake.
 *
 * Positive control. The statement appends one row, kind = 'control', counting
 * every deltaSharingQueriedTable event in the last 30 days. It is an aggregate
 * with no GROUP BY, so it always returns exactly one row. That tells a quiet
 * week apart from a token that cannot read system.access.audit (no control
 * row, or zero over 30 days while the archive has known readers).
 *
 * Privacy: the digest names an organization (consumer_company, else the email
 * domain) and the recipient name. The SQL reads consumer_email only to take
 * its domain, and the renderers read only the named columns.
 *
 * Revoking a recipient is a decision for a person; nothing here does it.
 */
import {
  readPollConfig,
  runStatement,
  type RowsResult,
  type StatementDeps,
  type StatementQuery,
} from '@/lib/marketplace-install-poll';

/** Keep equal to analysis/share_usage.py; pinned by tests/lib/share-usage.test.ts. */
export const FLAG_GB_PER_WEEK = 500;
export const FLAG_QUERIES_PER_DAY = 100;
export const WARN_FILES_PER_MONTH = 800_000;
/** A recipient with at least this many queries and none filtered is flagged. */
export const UNFILTERED_MIN_QUERIES = 50;

export const WINDOW_DAYS = 7;
const CONTROL_DAYS = 30;
const ROW_LIMIT = 200;
const REASON_MAX = 120;

export function buildShareUsageQuery(): StatementQuery {
  const statement = `
WITH q AS (
  SELECT request_params.recipient_name AS recipient,
         request_params.recipient_authentication_type AS auth,
         event_date,
         CAST(response.result:scannedAddFileSize AS DOUBLE) AS bytes,
         CAST(response.result:numFilesScannedPostFilter AS BIGINT) AS files,
         response.result:deltaSharingPartitionFilteringAccessed = 'true' AS filtered
  FROM system.access.audit
  WHERE service_name = 'unityCatalog'
    AND action_name = 'deltaSharingQueriedTable'
    AND event_date > date_sub(current_date(), ${WINDOW_DAYS})
),
who AS (
  SELECT consumer_delta_sharing_recipient_name AS recipient,
         max(coalesce(consumer_company, element_at(split(consumer_email, '@'), 2))) AS org
  FROM system.marketplace.listing_access_events
  WHERE event_type = 'GET_DATA'
  GROUP BY 1
),
per_recipient AS (
  SELECT 'recipient'                                   AS kind,
         q.recipient                                   AS recipient,
         q.auth                                        AS auth,
         coalesce(who.org, '-')                        AS org,
         count(*)                                      AS queries,
         count(DISTINCT q.event_date)                  AS active_days,
         round(sum(q.bytes) / 1e9, 1)                  AS gb,
         coalesce(sum(q.files), 0)                     AS files,
         sum(CASE WHEN q.filtered THEN 1 ELSE 0 END)   AS filtered_queries,
         CAST(max(q.event_date) AS STRING)             AS last_seen
  FROM q LEFT JOIN who ON q.recipient = who.recipient
  GROUP BY q.recipient, q.auth, coalesce(who.org, '-')
),
control AS (
  SELECT 'control' AS kind, CAST(NULL AS STRING) AS recipient, CAST(NULL AS STRING) AS auth,
         CAST(NULL AS STRING) AS org, count(*) AS queries, 0 AS active_days,
         CAST(0 AS DOUBLE) AS gb, CAST(0 AS BIGINT) AS files, 0 AS filtered_queries,
         CAST(NULL AS STRING) AS last_seen
  FROM system.access.audit
  WHERE service_name = 'unityCatalog'
    AND action_name = 'deltaSharingQueriedTable'
    AND event_date > date_sub(current_date(), ${CONTROL_DAYS})
)
SELECT kind, recipient, auth, org, queries, active_days, gb, files, filtered_queries, last_seen
FROM (SELECT * FROM control UNION ALL SELECT * FROM per_recipient) u
ORDER BY CASE WHEN kind = 'control' THEN 0 ELSE 1 END, gb DESC
LIMIT ${ROW_LIMIT}`.trim();
  return { statement, parameters: [] };
}

export interface UsageRow {
  recipient: string;
  auth: string;
  org: string;
  queries: number;
  activeDays: number;
  gb: number;
  files: number;
  filteredQueries: number;
  lastSeen: string;
}

export interface FlaggedRow extends UsageRow {
  flags: string[];
}

export type ShareUsageSection =
  | { status: 'not_configured' }
  | { status: 'unavailable'; reason: string }
  | {
      status: 'ok';
      rows: FlaggedRow[];
      /** deltaSharingQueriedTable events in the last 30 days; null when the control row is missing. */
      control30d: number | null;
      filesWarning: string | null;
      flaggedCount: number;
    };

function num(v: string | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function int(v: string | null | undefined): number {
  return Math.trunc(num(v));
}

/** Reads only the named columns; anything else in a row is ignored. */
export function toUsageRows(rows: Record<string, string | null>[]): UsageRow[] {
  return rows
    .filter((r) => r.kind === 'recipient')
    .map((r) => ({
      recipient: r.recipient?.trim() || '(unknown recipient)',
      auth: r.auth?.trim() || '-',
      org: r.org?.trim() || '-',
      queries: int(r.queries),
      activeDays: int(r.active_days),
      gb: num(r.gb),
      files: int(r.files),
      filteredQueries: int(r.filtered_queries),
      lastSeen: r.last_seen?.trim() || '-',
    }));
}

export function toControl(rows: Record<string, string | null>[]): number | null {
  const c = rows.find((r) => r.kind === 'control');
  return c ? int(c.queries) : null;
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

/** Reasons a recipient is over the line, scaled from the window to a week. Mirrors flags_for(). */
export function flagsFor(row: UsageRow, days: number = WINDOW_DAYS): string[] {
  const out: string[] = [];
  const gbWeek = (row.gb * 7) / days;
  if (gbWeek > FLAG_GB_PER_WEEK) {
    out.push(`${fmt(gbWeek)} GB/week handed out (limit ${FLAG_GB_PER_WEEK})`);
  }
  if (row.activeDays && row.queries / row.activeDays > FLAG_QUERIES_PER_DAY) {
    out.push(`${fmt(row.queries / row.activeDays)} queries per active day (limit ${FLAG_QUERIES_PER_DAY})`);
  }
  if (row.queries >= UNFILTERED_MIN_QUERIES && row.filteredQueries === 0) {
    out.push('never filters on release_date, so every query reads every release');
  }
  return out;
}

/** Mirrors month_files_warning(). */
export function monthFilesWarning(rows: UsageRow[], days: number = WINDOW_DAYS): string | null {
  const filesMonth = (rows.reduce((t, r) => t + r.files, 0) * 30) / days;
  if (filesMonth > WARN_FILES_PER_MONTH) {
    return `~${fmt(filesMonth)} files a month handed out across all recipients, near the R2 free read tier (warn at ${fmt(WARN_FILES_PER_MONTH)})`;
  }
  return null;
}

export function shortReason(error: string): string {
  const s = error.replace(/\s+/g, ' ').trim();
  return s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1)}…` : s;
}

export interface ShareUsageDeps extends StatementDeps {
  /** Injected for tests; defaults to runStatement against the configured warehouse. */
  run?: (query: StatementQuery) => Promise<RowsResult>;
}

/** Never throws: every failure becomes `unavailable` so the digest still sends. */
export async function loadShareUsage(
  env: Record<string, string | undefined>,
  deps: ShareUsageDeps = {},
): Promise<ShareUsageSection> {
  const cfg = readPollConfig(env);
  if (!cfg) return { status: 'not_configured' };
  try {
    const query = buildShareUsageQuery();
    const got = deps.run
      ? await deps.run(query)
      : await runStatement(cfg, query, { deadlineMs: 40_000, ...deps });
    if (!got.ok) return { status: 'unavailable', reason: shortReason(got.error) };
    const usage = toUsageRows(got.rows);
    const rows = usage.map((r) => ({ ...r, flags: flagsFor(r) }));
    const filesWarning = monthFilesWarning(usage);
    const flaggedCount = rows.filter((r) => r.flags.length > 0).length;
    return { status: 'ok', rows, control30d: toControl(got.rows), filesWarning, flaggedCount };
  } catch (err) {
    return { status: 'unavailable', reason: shortReason((err as Error)?.message ?? String(err)) };
  }
}

/** The line shown when no recipient read in the window. */
export function emptyWindowMessage(control30d: number | null): string {
  if (control30d && control30d > 0) {
    return `no archive reads in the last ${WINDOW_DAYS} days (${fmt(control30d)} queries in the last ${CONTROL_DAYS})`;
  }
  return `no archive reads visible in ${CONTROL_DAYS} days: check the token can read system.access.audit`;
}

/** Short suffix for the digest subject line, or '' when nothing is over the line. */
export function subjectSuffix(s: ShareUsageSection): string {
  if (s.status !== 'ok') return '';
  const parts: string[] = [];
  if (s.flaggedCount > 0) parts.push(`${s.flaggedCount} archive reader${s.flaggedCount === 1 ? '' : 's'} flagged`);
  if (s.filesWarning) parts.push('R2 read tier warning');
  return parts.length ? ` · ${parts.join(', ')}` : '';
}

// ---------------------------------------------------------------------------
// Rendering

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const gbStr = (gb: number) => gb.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function renderShareUsageText(s: ShareUsageSection): string {
  const lines = [`ARCHIVE READS (open share, last ${WINDOW_DAYS} days)`];
  if (s.status === 'not_configured') {
    lines.push('  not configured (DATABRICKS_HOST / DATABRICKS_TOKEN / DATABRICKS_WAREHOUSE_ID unset)');
  } else if (s.status === 'unavailable') {
    lines.push(`  usage unavailable: ${s.reason}`);
  } else if (s.rows.length === 0) {
    lines.push(`  ${emptyWindowMessage(s.control30d)}`);
  } else {
    lines.push(`  ${s.flaggedCount} of ${s.rows.length} recipients over the line`);
    for (const r of s.rows) {
      lines.push(
        `  ${r.org}  ${r.recipient}  ${fmt(r.queries)} queries  ${r.activeDays} days  ${gbStr(r.gb)} GB  ${fmt(r.files)} files  ${fmt(r.filteredQueries)} filtered  last ${r.lastSeen}`,
      );
      for (const f of r.flags) lines.push(`    FLAG ${f}`);
    }
  }
  if (s.status === 'ok' && s.filesWarning) lines.push(`  WARN ${s.filesWarning}`);
  return lines.join('\n');
}

const H2 =
  'font-size: 14px; margin: 24px 0 8px 0; text-transform: uppercase; letter-spacing: 0.05em; color: #374151;';
const NUM = 'padding:6px 6px;text-align:right;font-variant-numeric:tabular-nums;';

export function renderShareUsageHtml(s: ShareUsageSection): string {
  const head = `<h2 style="${H2}">Archive reads</h2>
      <p style="margin:0 0 10px 0;font-size:12px;color:#6b7280;">Open-share queries per recipient, last ${WINDOW_DAYS} days, from system.access.audit. GB is the size of files handed out; a reader takes at most that. Flags: over ${FLAG_GB_PER_WEEK} GB a week, over ${FLAG_QUERIES_PER_DAY} queries per active day, or ${UNFILTERED_MIN_QUERIES}+ queries with none filtered on release_date. Revoking is your call.</p>`;
  const note = (text: string, color = '#6b7280') =>
    `${head}<p style="margin:0 0 24px 0;font-size:13px;color:${color};">${escHtml(text)}</p>`;
  if (s.status === 'not_configured') return note('not configured (DATABRICKS_* env vars unset)');
  if (s.status === 'unavailable') return note(`usage unavailable: ${s.reason}`, '#b45309');
  if (s.rows.length === 0) {
    const seen = (s.control30d ?? 0) > 0;
    return note(emptyWindowMessage(s.control30d), seen ? '#6b7280' : '#b45309');
  }
  const rows = s.rows
    .map((r) => {
      const flagged = r.flags.length > 0;
      const flags = flagged
        ? `<tr><td colspan="6" style="padding:0 6px 8px 6px;font-size:12px;color:#b45309;">${r.flags.map(escHtml).join('<br>')}</td></tr>`
        : '';
      return `<tr style="border-top:1px solid #f3f4f6;">
          <td style="padding:6px 6px;"><div style="font-weight:600;${flagged ? 'color:#b45309;' : ''}">${escHtml(r.org)}</div><div style="font-size:11px;color:#6b7280;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escHtml(r.recipient)}</div></td>
          <td style="${NUM}">${fmt(r.queries)}</td>
          <td style="${NUM}">${r.activeDays}</td>
          <td style="${NUM}">${gbStr(r.gb)}</td>
          <td style="${NUM}">${fmt(r.filteredQueries)}</td>
          <td style="padding:6px 6px;font-size:12px;color:#6b7280;">${escHtml(r.lastSeen)}</td>
        </tr>${flags}`;
    })
    .join('');
  const warn = s.filesWarning
    ? `<p style="margin:0 0 10px 0;font-size:13px;color:#b45309;">${escHtml(s.filesWarning)}</p>`
    : '';
  return `${head}
      <p style="margin:0 0 8px 0;font-size:13px;">${s.flaggedCount} of ${s.rows.length} recipients over the line</p>
      ${warn}
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:24px;">
        <thead><tr style="border-bottom:1px solid #e5e7eb;color:#6b7280;text-align:left;">
          <th style="padding:6px 6px;">Organization / recipient</th><th style="${NUM}">Queries</th><th style="${NUM}">Days</th><th style="${NUM}">GB</th><th style="${NUM}">Filtered</th><th style="padding:6px 6px;">Last</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
}
