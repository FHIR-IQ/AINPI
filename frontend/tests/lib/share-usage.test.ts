import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  FLAG_GB_PER_WEEK,
  FLAG_QUERIES_PER_DAY,
  WARN_FILES_PER_MONTH,
  buildShareUsageQuery,
  emptyWindowMessage,
  flagsFor,
  loadShareUsage,
  monthFilesWarning,
  renderShareUsageHtml,
  renderShareUsageText,
  subjectSuffix,
  toControl,
  toUsageRows,
  type UsageRow,
} from '@/lib/share-usage';

const ENV = {
  DATABRICKS_HOST: 'dbc.example.com',
  DATABRICKS_TOKEN: 'tok',
  DATABRICKS_WAREHOUSE_ID: 'wh',
};

const row = (over: Partial<UsageRow> = {}): UsageRow => ({
  recipient: 'r1',
  auth: 'TOKEN',
  org: 'example.com',
  queries: 10,
  activeDays: 2,
  gb: 5,
  files: 100,
  filteredQueries: 10,
  lastSeen: '2026-12-10',
  ...over,
});

const raw = (kind: string, over: Record<string, string | null> = {}) => ({
  kind,
  recipient: 'marketplace_recipient_abc',
  auth: 'TOKEN',
  org: 'example.com',
  queries: '10',
  active_days: '2',
  gb: '5.0',
  files: '100',
  filtered_queries: '10',
  last_seen: '2026-12-10',
  ...over,
});

describe('thresholds match analysis/share_usage.py', () => {
  const py = readFileSync(path.resolve(__dirname, '../../../analysis/share_usage.py'), 'utf8');
  const pyConst = (name: string) => {
    const m = py.match(new RegExp(`^${name}\\s*=\\s*([\\d_]+)`, 'm'));
    expect(m, `${name} not found in share_usage.py`).not.toBeNull();
    return Number(m![1].replace(/_/g, ''));
  };
  it.each([
    ['FLAG_GB_PER_WEEK', FLAG_GB_PER_WEEK],
    ['FLAG_QUERIES_PER_DAY', FLAG_QUERIES_PER_DAY],
    ['WARN_FILES_PER_MONTH', WARN_FILES_PER_MONTH],
  ])('%s', (name, value) => {
    expect(pyConst(name)).toBe(value);
  });
  it('unfiltered threshold of 50 queries', () => {
    expect(py).toMatch(/row\["queries"\] >= 50 and row\["filtered_queries"\] == 0/);
  });
});

describe('buildShareUsageQuery', () => {
  const { statement } = buildShareUsageQuery();
  it('reads the audit and marketplace tables and carries a control row', () => {
    expect(statement).toContain("action_name = 'deltaSharingQueriedTable'");
    expect(statement).toContain('system.marketplace.listing_access_events');
    expect(statement).toContain("'control' AS kind");
    expect(statement).toContain('date_sub(current_date(), 30)');
  });
  it('never selects a consumer email column', () => {
    expect(statement).not.toMatch(/consumer_email\s+AS|,\s*consumer_email\s*,|SELECT\s+consumer_email/i);
    expect(statement).toContain("element_at(split(consumer_email, '@'), 2)");
  });
});

describe('flagsFor', () => {
  it('flags nothing for a light, filtered reader', () => {
    expect(flagsFor(row())).toEqual([]);
  });
  it('flags volume over 500 GB a week', () => {
    expect(flagsFor(row({ gb: 600 }))[0]).toMatch(/600 GB\/week/);
  });
  it('flags query rate over 100 per active day', () => {
    expect(flagsFor(row({ queries: 450, activeDays: 3, filteredQueries: 450 }))[0]).toMatch(/150 queries per active day/);
  });
  it('flags 50+ queries with none filtered', () => {
    expect(flagsFor(row({ queries: 50, filteredQueries: 0 }))).toEqual([
      'never filters on release_date, so every query reads every release',
    ]);
    expect(flagsFor(row({ queries: 49, filteredQueries: 0 }))).toEqual([]);
  });
  it('scales gb to a week from the window', () => {
    expect(flagsFor(row({ gb: 1000 }), 14)).toEqual([]);
    expect(flagsFor(row({ gb: 1001 }), 14)).toHaveLength(1);
  });
});

describe('monthFilesWarning', () => {
  it('warns when monthly files cross the R2 line', () => {
    expect(monthFilesWarning([row({ files: 100_000 })])).toBeNull();
    expect(monthFilesWarning([row({ files: 200_000 })])).toMatch(/R2 free read tier/);
  });
});

describe('row parsing', () => {
  it('splits recipients from the control row and ignores extra columns', () => {
    const rows = [raw('control', { queries: '1234' }), raw('recipient', { consumer_email: 'a@b.com' } as never)];
    expect(toControl(rows)).toBe(1234);
    const u = toUsageRows(rows);
    expect(u).toHaveLength(1);
    expect(JSON.stringify(u)).not.toContain('a@b.com');
  });
  it('reads a missing control row as null', () => {
    expect(toControl([raw('recipient')])).toBeNull();
  });
});

describe('loadShareUsage', () => {
  it('is not_configured without Databricks env', async () => {
    expect(await loadShareUsage({})).toEqual({ status: 'not_configured' });
  });
  it('reports unavailable instead of throwing', async () => {
    const run = vi.fn().mockResolvedValue({ ok: false, error: 'PERMISSION_DENIED: system.access.audit' });
    const s = await loadShareUsage(ENV, { run });
    expect(s).toEqual({ status: 'unavailable', reason: 'PERMISSION_DENIED: system.access.audit' });
    const t = await loadShareUsage(ENV, { run: vi.fn().mockRejectedValue(new Error('boom')) });
    expect(t).toEqual({ status: 'unavailable', reason: 'boom' });
  });
  it('flags and counts heavy readers', async () => {
    const run = vi.fn().mockResolvedValue({
      ok: true,
      rows: [
        raw('control', { queries: '3000' }),
        raw('recipient', { recipient: 'heavy', org: 'bigco.com', queries: '1400', active_days: '7', gb: '2000', files: '35000', filtered_queries: '0' }),
        raw('recipient', { recipient: 'light' }),
      ],
    });
    const s = await loadShareUsage(ENV, { run });
    expect(s.status).toBe('ok');
    if (s.status !== 'ok') return;
    expect(s.flaggedCount).toBe(1);
    expect(s.control30d).toBe(3000);
    expect(s.rows[0].flags).toHaveLength(3);
    expect(subjectSuffix(s)).toBe(' · 1 archive reader flagged');
    expect(renderShareUsageText(s)).toContain('FLAG never filters on release_date');
    expect(renderShareUsageHtml(s)).toContain('bigco.com');
  });
});

describe('empty window and subject', () => {
  it('tells a quiet week from a token that sees nothing', () => {
    expect(emptyWindowMessage(42)).toMatch(/no archive reads in the last 7 days \(42 queries in the last 30\)/);
    expect(emptyWindowMessage(0)).toMatch(/check the token can read system.access.audit/);
    expect(emptyWindowMessage(null)).toMatch(/check the token/);
  });
  it('adds nothing to the subject when nothing is flagged or not ok', () => {
    expect(subjectSuffix({ status: 'ok', rows: [], control30d: 5, filesWarning: null, flaggedCount: 0 })).toBe('');
    expect(subjectSuffix({ status: 'unavailable', reason: 'x' })).toBe('');
  });
  it('escapes html in organization names', () => {
    const html = renderShareUsageHtml({
      status: 'ok',
      rows: [{ ...row({ org: '<b>x</b>' }), flags: [] }],
      control30d: 1,
      filesWarning: null,
      flaggedCount: 0,
    });
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});
