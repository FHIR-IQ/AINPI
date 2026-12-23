import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FINDINGS } from '@/data/findings';

const API = join(process.cwd(), 'public', 'api', 'v1');

function publishedFileStatus(slug: string): string | null {
  const p = join(API, 'findings', `${slug}.json`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { status?: string }).status ?? null : null;
}

/**
 * The catalog status is typed by hand and the result files are written by the
 * analysis scripts, so the two drifted: 11 findings with published results
 * still read "pre-registered" on /findings and in the MCP tool list_findings.
 */
describe('catalog status agrees with the published result files', () => {
  it('a finding is marked published exactly when its result file says published', () => {
    const wrong = FINDINGS.filter((f) => (f.status === 'published') !== (publishedFileStatus(f.slug) === 'published'));
    expect(wrong.map((f) => `${f.slug}: ${f.status}`)).toEqual([]);
  });

  it('stats.json counts findings by the same statuses', () => {
    const { counters } = JSON.parse(readFileSync(join(API, 'stats.json'), 'utf8'));
    const count = (s: string) => FINDINGS.filter((f) => f.status === s).length;
    expect(counters.findings_published).toBe(count('published'));
    expect(counters.findings_in_progress).toBe(count('in-progress'));
    expect(counters.findings_pre_registered).toBe(count('pre-registered'));
  });
});
