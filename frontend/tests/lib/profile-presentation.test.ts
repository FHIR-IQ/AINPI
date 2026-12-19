import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS, agentPrompt, checkRowId, factChips, MCP_ADDRESS, releaseTimeline, sourceLabel } from '@/lib/profile-presentation';
import type { CheckRow, RecordCheck } from '@/lib/record-check';
import type { History } from '@/lib/provider-history';

const rowOf = (fact: CheckRow['fact'], verdict: CheckRow['verdict']): CheckRow => ({
  fact, verdict, summary: 's', detail: null, sources: [], fix_at: [],
});
const check = (rows: CheckRow[]): RecordCheck => ({ kind: 'individual', rows, checked_at: '2026-12-15T12:00:00.000Z' });

describe('factChips', () => {
  it('one chip per Problem, Review and Not checked row, in order, linked to its row', () => {
    const chips = factChips(check([
      rowOf('identity', 'ok'), rowOf('name', 'review'), rowOf('exclusions', 'problem'),
      rowOf('reachable', 'not_checked'), rowOf('license', 'none_found'), rowOf('new_patients', 'not_stated'),
    ]));
    expect(chips.map((c) => [c.text, c.href])).toEqual([
      ['Name: Review', '#check-name'],
      ['Exclusions: Problem', '#check-exclusions'],
      ['Reachable electronically: Not checked', '#check-reachable'],
    ]);
  });

  it('nothing to show when every row is settled', () => {
    expect(factChips(check([rowOf('identity', 'ok'), rowOf('license', 'none_found'), rowOf('new_patients', 'not_stated')]))).toEqual([]);
  });

  it('the anchor id matches the chip href', () => {
    expect(`#${checkRowId('exclusions')}`).toBe('#check-exclusions');
  });
});

describe('sourceLabel', () => {
  it('uses the source date, then the joined release, else says it is not available', () => {
    expect(sourceLabel({ name: 'OIG LEIE', as_of: '2026-12-14', url: null })).toBe('OIG LEIE, as of 2026-12-14');
    expect(sourceLabel({ name: 'CMS Doctors and Clinicians file', as_of: null, url: null, joined_to: '2026-12-10' }))
      .toBe('CMS Doctors and Clinicians file, joined to CMS release 2026-12-10');
    expect(sourceLabel({ name: 'NPPES registry', as_of: null, url: null })).toBe('NPPES registry, date not available');
  });
});

describe('releaseTimeline', () => {
  const change = (field: 'address' | 'specialty') => ({ field, change: 'added' as const, before: null, after: 'x', directory_wide_pct: null });
  it('first seen, then one line per pair with the fields that changed, named by date', () => {
    const h: History = {
      releases: ['2026-08-20', '2026-10-07', '2026-12-10'], first_seen: '2026-08-20', absent_from: ['2026-05-08', '2026-11-03'],
      entries: [
        { from_release: '2026-08-20', to_release: '2026-10-07', changes: [change('address'), change('specialty'), change('address')] },
        { from_release: '2026-10-07', to_release: '2026-12-10', changes: [] },
      ],
    };
    expect(releaseTimeline(h).map((l) => `${l.when}: ${l.text}`)).toEqual([
      '2026-08-20: First seen in this release.',
      '2026-08-20 to 2026-10-07: Changed: address and specialty.',
      '2026-10-07 to 2026-12-10: No change recorded. Not in the 2026-11-03 release between them.',
    ]);
  });

  it('a single release is first seen only', () => {
    expect(releaseTimeline({ releases: ['2026-12-10'], first_seen: '2026-12-10', absent_from: [], entries: [] })).toHaveLength(1);
  });

  it('nothing for an empty history', () => {
    expect(releaseTimeline({ releases: [], first_seen: '', absent_from: [], entries: [] })).toEqual([]);
  });
});

describe('agent panel', () => {
  it('names only tools registered in the MCP server', () => {
    const server = readFileSync(join(__dirname, '../../src/lib/mcp-server.ts'), 'utf8');
    for (const t of [...AGENT_TOOLS.individual, ...AGENT_TOOLS.organization]) expect(server).toContain(`'${t}'`);
  });

  it('puts the NPI in the example prompt and uses the public address', () => {
    expect(agentPrompt('1234567893', 'individual')).toBe('Use the AINPI tools to check NPI 1234567893 for exclusions and endpoints.');
    expect(agentPrompt('2000000002', 'organization')).toContain('organization NPI 2000000002');
    expect(MCP_ADDRESS).toBe('https://ainpi.dev/api/mcp');
  });
});
