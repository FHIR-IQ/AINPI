/**
 * Directory Readings: the per-release results of the ndh_quality rules,
 * read from `frontend/public/api/v1/dq-results.json` at build time.
 *
 * A reading is one rule run against one archived release. This module turns
 * the live rows (those with `superseded_by` null) into a rule x release grid
 * and works out, per cell, the change from the previous release.
 *
 * Three rules this module keeps, each tested in
 * tests/lib/directory-readings.test.ts:
 *
 *  - A rule with no live row for a release is "not measured" (null). It is
 *    never 0, and it is never filled from another release.
 *  - A row whose status is `error` or `control_failed`, or that carries no
 *    value, is not trusted. Its number is not printed and it is never used as
 *    the previous reading of a change.
 *  - A change is shown only against the immediately previous release, and only
 *    when the two readings are comparable: the same rule version; the same
 *    lowest part on both sides, for a rule whose value is its lowest part
 *    (`worst=` in the detail); and, for a rule that reports records it left out
 *    of its denominator (`excluded_non_nucc`), exclusions on both sides or on
 *    neither. Otherwise the change reads "not comparable" with the reason,
 *    taken from the rows themselves.
 *
 * measures.json is read for units only. Its definition breaks belong to the
 * published measure series, not to the rule: role-specialty-agreement ran
 * definition 2 on every release, while the published 2026-05-08 point used
 * definition 1.
 *
 * Pure functions take the payloads as arguments so the tests can use
 * fixtures; `loadDirectoryReadings()` in load-directory-readings.ts reads the
 * committed files. This module has no file-system import, so components can use
 * its helpers.
 */

import { FINDINGS } from '@/data/findings';

// ---------------------------------------------------------------------------
// Source shapes
// ---------------------------------------------------------------------------

export interface DqThreshold {
  op: string;
  value: number;
  source_text?: string;
}

/** One row of dq-results.json. Only the fields this module reads. */
export interface DqRow {
  rule_id: string;
  rule_version: number;
  hypotheses: string[];
  relation: string;
  measure: string | null;
  severity: string;
  threshold: DqThreshold | null;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  status: string;
  detail: string | null;
  release_date: string;
  git_sha: string;
  run_at: string;
  engine?: string;
  superseded_by: string | null;
}

export interface DqResults {
  schema_version: number;
  generated_at: string;
  rows: DqRow[];
}

/** The parts of measures.json this module reads. */
export interface MeasuresLite {
  measures: { slug: string; unit?: string }[];
}

// ---------------------------------------------------------------------------
// Output shapes
// ---------------------------------------------------------------------------

/** How a rule's value is printed. Numerator and denominator are always shown. */
export type DisplayKind = 'percent' | 'count' | 'presence';

export interface RuleInfo {
  ruleId: string;
  title: string;
  hypotheses: string[];
  relation: string;
  severity: string;
  /** The threshold as the newest live row states it, or null for a monitor rule. */
  threshold: DqThreshold | null;
  /** "at least 99.9%", built from op and value; null when there is no threshold. */
  thresholdLabel: string | null;
  display: DisplayKind;
  /** A control on AINPI's own read of the file, not a result about the directory. */
  isControl: boolean;
  measure: string | null;
  finding: { slug: string; title: string; status: string } | null;
}

export interface Reading {
  ruleId: string;
  release: string;
  ruleVersion: number;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  status: string;
  threshold: DqThreshold | null;
  detail: string | null;
  runAt: string;
  gitSha: string;
  /** False for error, control_failed, or a row with no value. */
  trusted: boolean;
}

export interface ReleaseInfo {
  release: string;
  /** Distinct run_at values of the live rows for this release, sorted. */
  runAts: string[];
  /** Date (UTC) of the latest run_at, the "read on" date in a citation. */
  readOn: string;
  /** Distinct git_sha values of the live rows for this release. */
  gitShas: string[];
  engines: string[];
}

export interface DirectoryReadings {
  generatedAt: string;
  /** Oldest first. */
  releases: ReleaseInfo[];
  rules: RuleInfo[];
  /** cells[ruleId][release]: the live reading, or null when not measured. */
  cells: Record<string, Record<string, Reading | null>>;
}

export type Change =
  | { kind: 'first' }
  | { kind: 'not_measured' }
  | { kind: 'not_trusted'; previous: string }
  | { kind: 'previous_not_measured'; previous: string }
  | { kind: 'previous_not_trusted'; previous: string }
  | { kind: 'not_comparable'; previous: string; reason: string }
  | {
      kind: 'change';
      previous: string;
      previousReading: Reading;
      /** Difference in value (a share for percent rules). */
      valueDelta: number;
      numeratorDelta: number;
      denominatorDelta: number;
    };

// ---------------------------------------------------------------------------
// Rule titles
// ---------------------------------------------------------------------------

/**
 * The first line of each rule module's docstring in
 * ndh_quality/ndh_quality/rules/, without the licence suffix. A test reads the
 * modules and fails if these drift. role-specialty-agreement's docstring once
 * said "nine characters"; that is in the body, not the title.
 */
export const RULE_TITLES: Record<string, string> = {
  'endpoint-org-linkage': 'FHIR REST endpoints that name an organization present in the file (H50)',
  'endpoint-types-present': 'Control: both expected endpoint connection types are in the export',
  'fhir-rest-endpoint-share': 'Share of endpoints an integrator can GET (H28)',
  'npi-check-digit':
    'NPI structural validity (H9): ten digits, first digit 1 or 2, Luhn check digit',
  'organization-coded-type': 'Organization resources whose type carries a coding',
  'payer-directory-endpoints': 'FHIR REST endpoints that are payer provider directories (H49)',
  'payer-directory-path-signal':
    'FHIR REST endpoints that are payer provider directories, by URL path alone (H49)',
  'practitioner-phone-reachability': 'Active practitioners reachable by phone through FHIR (H43)',
  'role-references-resolve':
    'PractitionerRole references resolve inside the export (H6-H8, role side)',
  'role-specialty-agreement':
    'Practitioner.qualification and PractitionerRole.specialty agree (H13, definition 2)',
  'ssn-exposures': 'Social Security Numbers exposed in Practitioner resources (H27)',
  'unresolved-references':
    'Organization, location and endpoint references that point at nothing (H59)',
};

/**
 * payer-directory-path-signal shares its module with payer-directory-endpoints,
 * so it has no docstring of its own; its title is built from the class comment
 * ("URL-path signal only") and the README line. The docstring test skips it.
 */
export const TITLES_NOT_FROM_DOCSTRING = new Set(['payer-directory-path-signal']);

/** Counts read better than a share of a few in a hundred thousand. */
const COUNT_RULES = new Set([
  'ssn-exposures',
  'payer-directory-endpoints',
  'payer-directory-path-signal',
]);
const PRESENCE_RULES = new Set(['endpoint-types-present']);

const UNTRUSTED_STATUSES = new Set(['error', 'control_failed']);

// ---------------------------------------------------------------------------
// Building the grid
// ---------------------------------------------------------------------------

const RELEASE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isReleaseDate(s: string): boolean {
  return RELEASE_RE.test(s);
}

function displayFor(row: DqRow, unit: string | undefined): DisplayKind {
  if (PRESENCE_RULES.has(row.rule_id)) return 'presence';
  if (COUNT_RULES.has(row.rule_id) || unit === 'count') return 'count';
  return 'percent';
}

/** The first finding that registers any of the rule's hypotheses, in order. */
export function findingFor(
  hypotheses: string[],
): { slug: string; title: string; status: string } | null {
  for (const h of hypotheses) {
    const f = FINDINGS.find((x) => x.hypotheses.includes(h));
    if (f) return { slug: f.slug, title: f.title, status: f.status };
  }
  return null;
}

const OP_WORDS: Record<string, string> = {
  '>=': 'at least',
  '>': 'more than',
  '<=': 'at most',
  '<': 'less than',
  '==': 'exactly',
};

export function thresholdLabel(t: DqThreshold | null, display: DisplayKind): string | null {
  if (!t) return null;
  if (display === 'presence' && t.op === '==' && t.value === 1) return 'all present';
  const words = OP_WORDS[t.op] ?? t.op;
  const v = display === 'count' ? t.value.toLocaleString('en-US') : formatShare(t.value);
  return `${words} ${v}`;
}

function toReading(r: DqRow): Reading {
  const trusted =
    !UNTRUSTED_STATUSES.has(r.status) &&
    typeof r.value === 'number' &&
    Number.isFinite(r.value) &&
    typeof r.numerator === 'number' &&
    typeof r.denominator === 'number';
  return {
    ruleId: r.rule_id,
    release: r.release_date,
    ruleVersion: r.rule_version,
    numerator: r.numerator,
    denominator: r.denominator,
    value: r.value,
    status: r.status,
    threshold: r.threshold,
    detail: r.detail,
    runAt: r.run_at,
    gitSha: r.git_sha,
    trusted,
  };
}

/**
 * Which of two live rows for one cell to show. Two live rows can stand side by
 * side when a rule version is added: dq_run keeps a good row of the old version
 * beside an error row of the new one. Prefer a trusted row, then the higher
 * rule version, then the later run.
 */
export function preferReading(a: Reading, b: Reading): boolean {
  if (a.trusted !== b.trusted) return a.trusted;
  if (a.ruleVersion !== b.ruleVersion) return a.ruleVersion > b.ruleVersion;
  return a.runAt > b.runAt;
}

export function buildDirectoryReadings(
  results: DqResults,
  measures?: MeasuresLite | null,
): DirectoryReadings {
  const live = results.rows.filter(
    (r) => r.superseded_by === null || r.superseded_by === undefined,
  );

  const units: Record<string, string | undefined> = {};
  for (const m of measures?.measures ?? []) units[m.slug] = m.unit;

  const releaseSet = new Set<string>();
  for (const r of live) if (isReleaseDate(r.release_date)) releaseSet.add(r.release_date);
  // ISO dates sort lexically in date order.
  const releaseList = Array.from(releaseSet).sort();

  // Sorted by id so the table is stable across regenerations.
  const ruleIds = Array.from(new Set(live.map((r) => r.rule_id))).sort();

  const cells: Record<string, Record<string, Reading | null>> = {};
  for (const id of ruleIds) {
    cells[id] = {};
    for (const rel of releaseList) cells[id][rel] = null;
  }
  for (const r of live) {
    if (!isReleaseDate(r.release_date)) continue;
    const prev = cells[r.rule_id][r.release_date];
    const next = toReading(r);
    if (!prev || preferReading(next, prev)) cells[r.rule_id][r.release_date] = next;
  }

  const rules: RuleInfo[] = ruleIds.map((id) => {
    // Describe the rule from its newest live row.
    const rows = live
      .filter((r) => r.rule_id === id)
      .sort((a, b) => (a.release_date < b.release_date ? 1 : -1));
    const newest = rows[0];
    const unit = newest.measure ? units[newest.measure] : undefined;
    const display = displayFor(newest, unit);
    return {
      ruleId: id,
      title: RULE_TITLES[id] ?? id,
      hypotheses: newest.hypotheses ?? [],
      relation: newest.relation,
      severity: newest.severity,
      threshold: newest.threshold,
      thresholdLabel: thresholdLabel(newest.threshold, display),
      display,
      isControl: newest.relation === 'control' || newest.severity === 'pipeline',
      measure: newest.measure,
      finding: findingFor(newest.hypotheses ?? []),
    };
  });
  // Results about the directory first, controls on our own read last.
  rules.sort((a, b) => Number(a.isControl) - Number(b.isControl) || a.ruleId.localeCompare(b.ruleId));

  const releases: ReleaseInfo[] = releaseList.map((rel) => {
    const rows = live.filter((r) => r.release_date === rel);
    const runAts = Array.from(new Set(rows.map((r) => r.run_at))).sort();
    return {
      release: rel,
      runAts,
      readOn: runAts[runAts.length - 1].slice(0, 10),
      gitShas: Array.from(new Set(rows.map((r) => r.git_sha))).sort(),
      engines: Array.from(new Set(rows.map((r) => r.engine).filter(Boolean) as string[])).sort(),
    };
  });

  return { generatedAt: results.generated_at, releases, rules, cells };
}

/** The live reading for a rule and release, or null when not measured. */
export function getReading(
  dr: DirectoryReadings,
  ruleId: string,
  release: string,
): Reading | null {
  return dr.cells[ruleId]?.[release] ?? null;
}

/** The value of one `key=value` token in a rule's detail string. */
function detailToken(detail: string | null, key: string): string | null {
  const m = detail?.match(new RegExp(`(?:^|\\s)${key}=([^\\s|]+)`));
  return m ? m[1] : null;
}

/** What a payer reading's contract_basis token says, as a verb phrase. */
function contractBasisWords(basis: string, detail: string | null): string {
  if (basis === 'insurance_plan') {
    const n = Number(detailToken(detail, 'contract_ids'));
    return Number.isFinite(n) && n > 0
      ? `matched ${formatCount(n)}`
      : 'matched the IDs of its plans';
  }
  if (basis === 'no_plans_in_release') return 'had no plans to read them from';
  if (basis === 'no_contract_ids_in_addresses') return 'read none, because no address carried one';
  return 'had none to match';
}

/** Why two readings of one rule cannot be differenced, or null if they can. */
export function comparabilityBreak(prev: Reading, cur: Reading): string | null {
  if (prev.ruleVersion !== cur.ruleVersion) {
    return `the rule changed from version ${prev.ruleVersion} to version ${cur.ruleVersion}`;
  }
  const wp = detailToken(prev.detail, 'worst');
  const wc = detailToken(cur.detail, 'worst');
  if (wp && wc && wp !== wc) {
    return `the value is the lowest referring type, which was ${wp} in ${prev.release} and is ${wc} in ${cur.release}`;
  }
  const cp = detailToken(prev.detail, 'contract_basis');
  const cc = detailToken(cur.detail, 'contract_basis');
  if (cp && cc && (cp === 'insurance_plan') !== (cc === 'insurance_plan')) {
    return `only one reading matched addresses against InsurancePlan contract IDs. The ${prev.release} reading ${contractBasisWords(cp, prev.detail)}; the ${cur.release} reading ${contractBasisWords(cc, cur.detail)}`;
  }
  const xp = detailToken(prev.detail, 'excluded_non_nucc');
  const xc = detailToken(cur.detail, 'excluded_non_nucc');
  const ep = Number(xp);
  const ec = Number(xc);
  if (xp !== null && xc !== null && Number.isFinite(ep) && Number.isFinite(ec) && (ep > 0) !== (ec > 0)) {
    return `the ${prev.release} reading left ${formatCount(ep)} pairs whose role code is not a NUCC code out of its denominator, and the ${cur.release} reading left out ${formatCount(ec)}`;
  }
  return null;
}

/** The change from the immediately previous release, or why there is none. */
export function changeFromPrevious(
  dr: DirectoryReadings,
  ruleId: string,
  release: string,
): Change {
  const idx = dr.releases.findIndex((r) => r.release === release);
  const cur = getReading(dr, ruleId, release);
  if (!cur) return { kind: 'not_measured' };
  if (idx <= 0) return { kind: 'first' };
  const previous = dr.releases[idx - 1].release;
  if (!cur.trusted) return { kind: 'not_trusted', previous };
  const prev = getReading(dr, ruleId, previous);
  if (!prev) return { kind: 'previous_not_measured', previous };
  if (!prev.trusted) return { kind: 'previous_not_trusted', previous };
  const reason = comparabilityBreak(prev, cur);
  if (reason) return { kind: 'not_comparable', previous, reason };
  return {
    kind: 'change',
    previous,
    previousReading: prev,
    valueDelta: (cur.value as number) - (prev.value as number),
    numeratorDelta: (cur.numerator as number) - (prev.numerator as number),
    denominatorDelta: (cur.denominator as number) - (prev.denominator as number),
  };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * A share as a percentage, with enough decimals that a nonzero numerator never
 * prints as 0% and a numerator short of the denominator never prints as 100%.
 */
export function formatPercent(numerator: number, denominator: number): string {
  if (!(denominator > 0)) return 'n/a';
  if (numerator === 0) return '0%';
  if (numerator === denominator) return '100%';
  return formatShareStrict(numerator / denominator, numerator > 0, numerator < denominator);
}

/** A share in [0, 1] as a percentage, used for thresholds. */
export function formatShare(v: number): string {
  if (v === 0) return '0%';
  if (v === 1) return '100%';
  return formatShareStrict(v, v > 0, v < 1);
}

function formatShareStrict(v: number, aboveZero: boolean, belowOne: boolean): string {
  const p = v * 100;
  for (let d = 1; d <= 6; d++) {
    const s = p.toFixed(d);
    const n = Number(s);
    if (aboveZero && n === 0) continue;
    if (belowOne && n === 100) continue;
    return `${trimZeros(s)}%`;
  }
  if (aboveZero && Number(p.toFixed(6)) === 0) return 'under 0.000001%';
  return 'over 99.999999%';
}

function trimZeros(s: string): string {
  // Keep one decimal place ("16.9"), drop trailing zeros beyond it.
  if (!s.includes('.')) return s;
  const [i, f] = s.split('.');
  const t = f.replace(/0+$/, '');
  return t.length === 0 ? `${i}.0` : `${i}.${t}`;
}

/** The headline value of a reading, as its rule reports it. */
export function formatReadingValue(rule: RuleInfo, r: Reading): string {
  if (!r.trusted || r.numerator === null || r.denominator === null) return 'not trusted';
  if (rule.display === 'count') return formatCount(r.numerator);
  if (rule.display === 'presence') return `${formatCount(r.numerator)} of ${formatCount(r.denominator)}`;
  return formatPercent(r.numerator, r.denominator);
}

/** A signed change, in percentage points for percent rules, else a count. */
export function formatChange(rule: RuleInfo, c: Extract<Change, { kind: 'change' }>): string {
  if (rule.display === 'percent') {
    const pts = c.valueDelta * 100;
    if (c.numeratorDelta === 0 && c.denominatorDelta === 0) return 'no change';
    if (pts === 0) return 'no change in the share';
    const abs = Math.abs(pts);
    let s = abs.toFixed(2);
    if (Number(s) === 0) {
      s = abs.toFixed(4);
      if (Number(s) === 0) return `${pts > 0 ? 'up' : 'down'} less than 0.0001 percentage points`;
    }
    return `${pts > 0 ? '+' : '-'}${s} percentage points`;
  }
  if (c.numeratorDelta === 0) return 'no change';
  return `${c.numeratorDelta > 0 ? '+' : '-'}${formatCount(Math.abs(c.numeratorDelta))}`;
}

/** Plain words for a reading's status. Never "score", "grade" or "rating". */
export function statusLabel(status: string): string {
  switch (status) {
    case 'pass':
      return 'Pass';
    case 'fail':
      return 'Fail';
    case 'recorded':
      return 'Recorded';
    case 'control_failed':
      return 'Control failed, value withheld';
    case 'error':
      return 'Could not run';
    default:
      return status;
  }
}

export function changeLabel(rule: RuleInfo, c: Change): string {
  switch (c.kind) {
    case 'first':
      return 'First release read';
    case 'not_measured':
      return 'Not measured';
    case 'not_trusted':
      return 'No trusted value in this release';
    case 'previous_not_measured':
      return `Not measured in ${c.previous}`;
    case 'previous_not_trusted':
      return `No trusted value in ${c.previous}`;
    case 'not_comparable':
      return `Not comparable with ${c.previous}: ${c.reason}`;
    case 'change':
      return `${formatChange(rule, c)} since ${c.previous}`;
  }
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export interface DetailSection {
  heading: string | null;
  items: { key: string; value: string }[];
}

/**
 * Headings and keys in the rule detail strings that need plain words. The
 * unresolved-references detail labels the network references it reports but
 * does not test "not scored"; this site never uses that word.
 */
const HEADING_WORDS: Record<string, string> = {
  'not scored': 'reported, not tested',
  'resolved/present by type': 'resolved / present, by referring type',
  'present/unresolved/records': 'present / unresolved / records carrying one',
  controls: 'controls',
};
const KEY_WORDS: Record<string, string> = {
  worst: 'lowest type',
};

/**
 * Keys whose value is a word, not a number, and the words each may take. A
 * value outside its list is dropped, so free text can never reach the page
 * through one of these keys.
 */
const ENUM_VALUES: Record<string, ReadonlySet<string>> = {
  worst: new Set(['role', 'affiliation', 'endpoint']),
  contract_basis: new Set(['insurance_plan', 'no_plans_in_release', 'no_contract_ids_in_addresses']),
};

const KEY_RE = /^[a-z][a-z0-9_.]*$/;
/** A count, a decimal, a percentage, or counts joined by "/" (21111851/21140818, 13691703/5085/5594969). */
const NUMERIC_RE = /^\d+(?:\.\d+)?%?(?:\/\d+(?:\.\d+)?%?)*$/;

function withSeparators(v: string): string {
  return v.replace(/\d{4,}/g, (n) => Number(n).toLocaleString('en-US'));
}

/** One key=value token as a detail item, or null when it is not allow-listed. */
function detailItem(tok: string): { key: string; value: string } | null {
  const eq = tok.indexOf('=');
  if (eq <= 0) return null;
  const key = tok.slice(0, eq);
  const value = tok.slice(eq + 1);
  if (!KEY_RE.test(key)) return null;
  const allowed = ENUM_VALUES[key];
  if (allowed) return allowed.has(value) ? { key: KEY_WORDS[key] ?? key, value } : null;
  if (!NUMERIC_RE.test(value)) return null;
  return { key: KEY_WORDS[key] ?? key, value: withSeparators(value) };
}

/**
 * Split a trusted rule's detail string ("a=1 b=2 | heading: c=3/4") into
 * labelled sections, keeping only what is safe to publish:
 *
 *  - key=value tokens whose value is numeric, or one of the listed words for a
 *    key in ENUM_VALUES;
 *  - headings in HEADING_WORDS, shown in their plain words.
 *
 * Everything else is dropped, and so is everything from the first "(" on,
 * which is where the registry appends a note such as "(previous release not
 * measured: <exception>)". An exception message can quote an input value, so
 * no free text from a detail string reaches an indexed page. Untrusted rows get
 * no detail at all: the caller passes null for them.
 */
export function parseDetail(detail: string | null): DetailSection[] {
  if (!detail || !detail.trim()) return [];
  const paren = detail.indexOf('(');
  const body = paren >= 0 ? detail.slice(0, paren) : detail;
  const sections: DetailSection[] = [];
  for (const part of body.split(/\s+\|\s+/)) {
    let current: DetailSection = { heading: null, items: [] };
    let headingWords: string[] = [];
    const flush = () => {
      if (current.items.length) {
        const raw = headingWords.join(' ').replace(/:$/, '').trim();
        current.heading = raw ? HEADING_WORDS[raw] ?? null : null;
        sections.push(current);
      }
    };
    for (const tok of part.split(/\s+/).filter(Boolean)) {
      if (tok.indexOf('=') > 0) {
        const item = detailItem(tok);
        if (item) current.items.push(item);
      } else {
        if (current.items.length) {
          flush();
          current = { heading: null, items: [] };
          headingWords = [];
        }
        headingWords.push(tok);
      }
    }
    flush();
  }
  return sections;
}

/** The detail of a reading, for display: nothing for an untrusted row. */
export function readingDetail(r: Reading | null): DetailSection[] {
  return r && r.trusted ? parseDetail(r.detail) : [];
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export const REPO_URL = 'https://github.com/FHIR-IQ/AINPI';
export const RUN_DOC_PATH = 'docs/methodology/runs/2026-12-18-release-measures.md';
export const RUN_DOC_URL = `${REPO_URL}/blob/main/${RUN_DOC_PATH}`;
export const RAW_JSON_PATH = '/api/v1/dq-results.json';
export const SITE = 'https://ainpi.dev';
export const DESCRIPTOR =
  'AINPI: independent measurements of the CMS National Provider Directory. Not affiliated with or endorsed by CMS.';

/** Constant prefix plus a date check, so a release from the data cannot inject a URL. */
export function releaseHref(release: string): string {
  return isReleaseDate(release) ? `/readings/${release}` : '/readings';
}

/** Constant prefix plus a hex check. */
export function commitHref(sha: string): string | null {
  return /^[0-9a-f]{7,40}$/.test(sha) ? `${REPO_URL}/commit/${sha}` : null;
}

export function findingHref(slug: string): string {
  return /^[a-z0-9-]+$/.test(slug) ? `/findings/${slug}` : '/findings';
}

export function citationLine(release: string, readOn: string): string {
  return `Directory Readings, AINPI, CMS National Provider Directory release ${release}, read ${readOn}. ${SITE}${releaseHref(release)}`;
}
