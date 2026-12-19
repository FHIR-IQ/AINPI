/**
 * Presentation helpers for the provider profile: the fact chips, the source
 * line of each record-check row, the release timeline and the agent panel.
 * Pure, and they add no field to the profile, so the CSV and JSON downloads
 * keep their shape.
 */
import type { CheckRow, Fact, RecordCheck, SourceRef } from '@/lib/record-check';
import type { History, HistoryField } from '@/lib/provider-history';
import { badgeFor, FACT_LABEL } from '@/lib/record-check-labels';

/** The anchor id of one record-check row. */
export const checkRowId = (fact: Fact): string => `check-${fact}`;

export interface FactChip {
  fact: Fact;
  /** "Exclusions: Problem". The verdict is written out, never only coloured. */
  text: string;
  verdict: CheckRow['verdict'];
  href: string;
}

const CHIP_VERDICTS = new Set<CheckRow['verdict']>(['problem', 'review', 'not_checked']);

/** One chip per row that is Problem, Review or Not checked, in the record check's own order. */
export function factChips(check: RecordCheck): FactChip[] {
  return check.rows
    .filter((r) => CHIP_VERDICTS.has(r.verdict))
    .map((r) => ({ fact: r.fact, text: `${FACT_LABEL[r.fact]}: ${badgeFor(r).label}`, verdict: r.verdict, href: `#${checkRowId(r.fact)}` }));
}

/**
 * One source and its own date, as the row prints it. The date is the
 * source's, never the time the page was built: `as_of` when known, else the
 * CMS release it was joined to, else said to be unknown.
 */
export function sourceLabel(s: SourceRef): string {
  const when = s.as_of ? `as of ${s.as_of}` : s.joined_to ? `joined to CMS release ${s.joined_to}` : 'date not available';
  return `${s.name}, ${when}`;
}

// ---- release timeline ------------------------------------------------------

const FIELD_NAME: Record<HistoryField, string> = {
  name: 'name',
  address: 'address',
  affiliation: 'practice affiliation',
  specialty: 'specialty',
  active: 'active status',
  new_patients: 'accepting new patients',
  medicare_group: 'Medicare group',
};

export interface TimelineLine {
  /** `2026-05-08` for the first release, `2026-05-08 to 2026-08-20` for a pair. */
  when: string;
  text: string;
  from_release: string | null;
  to_release: string;
}

const listWords = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * First seen, then one line per release pair naming the fields that changed.
 * A pair that skips an archived release says which one the NPI was not in, so
 * the line is not read as two consecutive releases.
 */
export function releaseTimeline(history: History): TimelineLine[] {
  if (!history.first_seen) return [];
  const out: TimelineLine[] = [{ when: history.first_seen, text: 'First seen in this release.', from_release: null, to_release: history.first_seen }];
  for (const e of history.entries) {
    const fields = [...new Set(e.changes.map((c) => c.field))].map((f) => FIELD_NAME[f]);
    const skipped = history.absent_from.filter((d) => d > e.from_release && d < e.to_release);
    const gap = skipped.length ? ` Not in the ${listWords(skipped)} ${skipped.length === 1 ? 'release' : 'releases'} between them.` : '';
    const changed = fields.length ? `Changed: ${listWords(fields)}.` : 'No change recorded.';
    out.push({ when: `${e.from_release} to ${e.to_release}`, text: `${changed}${gap}`, from_release: e.from_release, to_release: e.to_release });
  }
  return out;
}

// ---- agent panel -----------------------------------------------------------

export const MCP_ADDRESS = 'https://ainpi.dev/api/mcp';

/** The tools the panel names. Each one is registered in `src/lib/mcp-server.ts`. */
export const AGENT_TOOLS: Record<'individual' | 'organization', string[]> = {
  individual: ['lookup_npi'],
  organization: ['lookup_npi', 'lookup_organization'],
};

export function agentPrompt(npi: string, kind: 'individual' | 'organization'): string {
  return kind === 'organization'
    ? `Use the AINPI tools to check organization NPI ${npi} for exclusions and endpoints.`
    : `Use the AINPI tools to check NPI ${npi} for exclusions and endpoints.`;
}
