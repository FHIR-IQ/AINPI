/**
 * The provider tools of the AINPI MCP server (spec 2026-12-18 Part C):
 * search_practitioners, check_exclusions, find_clinical_endpoints,
 * get_endpoint_capabilities, get_record_issues and
 * check_payer_directory_listing, plus check_medicare_enrollment. Registered in src/lib/mcp-server.ts, which
 * supplies the I/O; everything here takes its sources as arguments so it can
 * be tested without a network.
 *
 * Rules every answer keeps:
 * - Each source is `found`, `none` or `not_checked`, the last with a reason.
 *   A failed, late, refused or too-old read is `not_checked`, never `none`.
 * - Each source names itself, a URL and its own date (`as_of`): the date of a
 *   list, a release, or the moment a live source was read. Never the time a
 *   file was built.
 * - Every answer carries INDEPENDENT_RESEARCH. Wording describes what a list
 *   holds ("listed in", "not in"); it never vouches for a provider.
 * - A removed NPI is screened before any outbound call and answers exactly as
 *   an NPI that no source holds.
 */
import type { Capabilities } from '@/lib/endpoint-capabilities';
import { EXCLUSIONS_MAX_AGE_DAYS, type ExclusionHit, type ExclusionLookup } from '@/lib/exclusions-index';
import { EXCLUSION_SEARCH, FIX_LINKS, type FixTarget } from '@/lib/fix-links';
import { NAME_SEARCH_COUNT, type PayerQuery, type PayerQueryResult } from '@/lib/payer-directories';
import type { ProviderProfile } from '@/lib/provider-profile';
import { REACH_SOURCE_NAME, REACH_WORDS, type CheckRow } from '@/lib/record-check';
import type { SearchHit } from '@/lib/provider-search';
import { samNameMatches, type NppesResult } from '@/lib/roster';
import { isValidNpi } from '@/lib/suppression';
import { withDeadline } from '@/lib/deadline';
import { ENROLLMENT_NOTES, enrollmentAnswers, enrollmentNotLookedUp } from '@/lib/enrollment-answer';
import type { EnrollmentBatch, EnrollmentBatchOptions } from '@/lib/provider-enrichment';

export const BASE = 'https://ainpi.dev';

export const INDEPENDENT_RESEARCH =
  'Independent research by AINPI from public sources. Not produced, reviewed or endorsed by CMS, HHS, ' +
  'OIG, GSA or any payer. A listing describes what a source holds on its date; it is not a statement ' +
  'about a provider. Check any listing at the primary source before acting on it.';

export type TriState = 'found' | 'none' | 'not_checked';

export interface SourceState {
  source: string;
  source_url: string | null;
  /** The source's own date: a list date, a release, or when a live source was read. */
  as_of: string | null;
  status: TriState;
  /** Why not_checked (or a qualifier on none); null otherwise. */
  reason: string | null;
}

export type ToolResult = { isError?: boolean; content: { type: 'text'; text: string }[] };

export function json(value: unknown, isError = false): ToolResult {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] };
}

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// search_practitioners
// ---------------------------------------------------------------------------

export interface PractitionerSearchArgs {
  q?: string;
  family?: string;
  given?: string;
  specialty?: string;
  credential?: string;
  gender?: string;
  city?: string;
  state?: string;
  zip?: string;
  near_zip?: string;
  miles?: number;
  new_patients?: boolean;
  limit?: number;
}

/** The /api/npd/search query for a practitioner search; always type=individual. */
export function practitionerSearchUrl(a: PractitionerSearchArgs): string {
  const qs = new URLSearchParams({ type: 'individual' });
  const set = (k: string, v: string | number | boolean | undefined) => {
    if (v === undefined || v === '') return;
    qs.set(k, String(v));
  };
  set('q', a.q?.trim());
  set('family', a.family?.trim());
  set('given', a.given?.trim());
  set('specialty', a.specialty?.trim());
  set('credential', a.credential?.trim());
  set('gender', a.gender?.trim());
  set('city', a.city?.trim());
  set('state', a.state?.trim().toUpperCase());
  set('zip', a.zip?.trim());
  set('near_zip', a.near_zip?.trim());
  set('miles', a.miles);
  if (a.new_patients) set('new_patients', 'true');
  set('limit', a.limit);
  return `${BASE}/api/npd/search?${qs}`;
}

/** An NPI typed into a search box makes the route answer with a profile instead; send it to lookup_npi. */
export function npiInSearch(a: PractitionerSearchArgs): string | null {
  for (const v of [a.q, a.family, a.given]) {
    const m = /(?:^|\D)(\d{10})(?:\D|$)/.exec(v ?? '');
    if (m) return m[1];
  }
  return null;
}

/** The provider_search answer of /api/npd/search, typed from the route's own hit shape. */
export interface SearchBody {
  type?: string;
  query?: unknown;
  total_results?: number;
  hits?: SearchHit[];
  truncated?: { individual?: boolean };
  sources?: {
    cms_live?: 'checked' | 'not_checked' | 'not_used';
    index?: 'checked' | 'not_checked' | 'not_used';
    exclusions?: Record<'leie' | 'sam', { status: string; as_of: string | null }>;
  };
  notes?: string[];
}

function searchSource(
  state: 'checked' | 'not_checked' | 'not_used' | undefined,
  hits: number,
  base: Omit<SourceState, 'status' | 'reason'>,
): SourceState {
  if (state === 'checked') return { ...base, status: hits > 0 ? 'found' : 'none', reason: null };
  if (state === 'not_used') return { ...base, status: 'not_checked', reason: 'not_used_for_this_query' };
  return { ...base, status: 'not_checked', reason: 'source_unavailable' };
}

export function mapPractitionerSearch(body: SearchBody, ctx: { now: number; indexRelease: string | null }) {
  const hits = (body.hits ?? []).filter((h) => h.kind === 'individual');
  const fromIndex = hits.filter((h) => h.source === 'index').length;
  const fromLive = hits.filter((h) => h.source === 'cms_live').length;
  const lists = body.sources?.exclusions;
  const listState = (k: 'leie' | 'sam', name: string, url: string): SourceState => {
    const s = lists?.[k];
    const base = { source: `${name} (used to label hits)`, source_url: url, as_of: s?.as_of ?? null };
    // A hit is a hit, in an old copy too; only this list's own hits count for it.
    const held = (h: SearchHit) => h.excluded_by ?? [];
    if (hits.some((h) => held(h).includes(k))) return { ...base, status: 'found', reason: null };
    if (k === 'sam' && hits.some((h) => held(h).includes('sam_review'))) {
      return { ...base, status: 'found', reason: 'sam_name_differs_needs_review' };
    }
    if (!s || s.status === 'not_checked') return { ...base, status: 'not_checked', reason: 'list_unavailable' };
    if (s.status === 'not_used') return { ...base, status: 'not_checked', reason: 'no_hits_to_label' };
    if (s.status === 'old_copy') return { ...base, status: 'not_checked', reason: 'copy_too_old' };
    return { ...base, status: 'none', reason: null };
  };
  return {
    query: body.query ?? null,
    total_results: typeof body.total_results === 'number' ? body.total_results : hits.length,
    truncated: body.truncated?.individual ?? false,
    hits: hits.map((h) => ({
      npi: h.npi,
      name: h.display_name,
      specialty: h.specialty ?? null,
      credentials: h.credentials ?? [],
      city: h.city ?? null,
      state: h.state ?? null,
      new_patients: h.new_patients ?? null,
      active: h.active ?? null,
      approx_miles: h.approx_miles ?? null,
      labels: h.badges ?? [],
      exclusion_lists: h.excluded_by ?? [],
      source: h.source,
      profile_url: `${BASE}/provider/${h.npi}`,
    })),
    sources: [
      searchSource(body.sources?.index, fromIndex, {
        source: 'AINPI provider index, built from the CMS National Provider Directory bulk file',
        source_url: 'https://directory.cms.gov/',
        as_of: ctx.indexRelease,
      }),
      searchSource(body.sources?.cms_live, fromLive, {
        source: 'CMS National Provider Directory FHIR API, read live',
        source_url: 'https://directory.cms.gov/fhir',
        as_of: today(ctx.now),
      }),
      listState('leie', 'OIG LEIE', EXCLUSION_SEARCH.leie.url),
      listState('sam', 'SAM exclusions', EXCLUSION_SEARCH.sam.url),
    ],
    notes: body.notes ?? [],
    disclaimer: INDEPENDENT_RESEARCH,
  };
}


// ---------------------------------------------------------------------------
// check_exclusions
// ---------------------------------------------------------------------------

export const EXCLUSIONS_BATCH_MAX = 25;

export interface ExclusionsDeps {
  getSuppressed: () => Promise<Set<string>>;
  lookup: (npi: string) => Promise<ExclusionLookup>;
  /** Live NPPES, for the SAM name rule only. Never throws; a miss is { checked: false }. */
  fetchNppes: (npis: string[]) => Promise<Map<string, NppesResult>>;
}

export type ParsedBatch =
  | { ok: true; valid: string[]; invalid: string[]; duplicates: number }
  | { ok: false; error: string };

/** Distinct 10-digit NPIs; a bad check digit is reported back, anything else fails the call. */
export function parseNpiBatch(input: string[], max = EXCLUSIONS_BATCH_MAX): ParsedBatch {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  let duplicates = 0;
  for (const raw of input) {
    const npi: string = String(raw).trim();
    if (!/^\d{10}$/.test(npi)) return { ok: false, error: `"${npi.slice(0, 20)}" is not a 10-digit NPI.` };
    if (seen.has(npi)) {
      duplicates++;
      continue;
    }
    seen.add(npi);
    (isValidNpi(npi) ? valid : invalid).push(npi);
  }
  if (seen.size === 0) return { ok: false, error: 'Send at least one NPI.' };
  if (seen.size > max) return { ok: false, error: `Up to ${max} distinct NPIs per call.` };
  return { ok: true, valid, invalid, duplicates };
}

const LIST_NAME = { leie: 'OIG LEIE', sam: 'SAM exclusions' } as const;

interface ListAnswer {
  status: TriState;
  reason: string | null;
  as_of: string | null;
  summary: string;
  entries: Record<string, unknown>[];
}

function listAnswer(
  list: ExclusionHit['source'],
  ex: ExclusionLookup,
  hits: ExclusionHit[],
  nppes: NppesResult | undefined,
): ListAnswer {
  const name = LIST_NAME[list];
  if (!ex.checked) {
    return { status: 'not_checked', reason: 'list_unavailable', as_of: null, summary: `${name} could not be read just now.`, entries: [] };
  }
  const src = ex.sources[list];
  const dated = src.as_of ? `${name} dated ${src.as_of}` : `${name} (our copy has no date)`;
  if (hits.length) {
    const entries = hits.map((h) => {
      if (list === 'leie') return { listed_on: h.date || null, exclusion_type: h.excl_type };
      const match = samNameMatches(
        { active_date: h.date, name: h.sam_name, first_name: h.sam_first, last_name: h.sam_last, agency: h.sam_agency },
        nppes ?? { checked: false },
      );
      return {
        listed_on: h.date || null,
        name_on_list: [h.sam_first, h.sam_last].filter(Boolean).join(' ') || h.sam_name,
        agency: h.sam_agency,
        name_matches_nppes: match,
        needs_review: match !== true,
      };
    });
    // A hit in an old copy is still a hit; the date says how old.
    return { status: 'found', reason: null, as_of: src.as_of, summary: `This NPI is listed in ${dated}.`, entries };
  }
  if (!src.current) {
    return {
      status: 'not_checked',
      reason: src.as_of ? 'copy_too_old' : 'copy_undated',
      as_of: src.as_of,
      summary:
        `${name} was not checked: our copy ${src.as_of ? `is from ${src.as_of}` : 'has no date'}, and a copy ` +
        `more than ${EXCLUSIONS_MAX_AGE_DAYS} days old does not count.`,
      entries: [],
    };
  }
  return { status: 'none', reason: null, as_of: src.as_of, summary: `This NPI is not in ${dated}.`, entries: [] };
}

export async function checkExclusions(npis: string[], deps: ExclusionsDeps, now: number) {
  const parsed = parseNpiBatch(npis);
  if (!parsed.ok) return { error: parsed.error };
  const suppressed = await deps.getSuppressed();
  // A removed NPI is never looked up, and its answer says so: not_checked on
  // both lists, the same flags verify_roster gives it, never "not listed".
  const removed = parsed.valid.filter((n) => suppressed.has(n));
  const lookups = await Promise.all(
    parsed.valid.filter((n) => !suppressed.has(n)).map(async (npi) => [npi, await deps.lookup(npi)] as const),
  );
  const anyRead = lookups.find(([, l]) => l.checked)?.[1] as Extract<ExclusionLookup, { checked: true }> | undefined;
  const withSam = lookups.filter(([, l]) => l.checked && l.hits.some((h) => h.source === 'sam')).map(([n]) => n);
  const nppes = withSam.length ? await deps.fetchNppes(withSam) : new Map<string, NppesResult>();

  const results = lookups.map(([npi, ex]) => {
    const hits = ex.checked ? ex.hits : [];
    return {
      npi,
      leie: listAnswer('leie', ex, hits.filter((h) => h.source === 'leie'), undefined),
      sam: listAnswer('sam', ex, hits.filter((h) => h.source === 'sam'), nppes.get(npi)),
    };
  });
  for (const npi of removed) {
    results.push({ npi, leie: notLookedUp('leie'), sam: notLookedUp('sam') });
  }
  for (const npi of parsed.invalid) {
    results.push({ npi, leie: invalidList(), sam: invalidList() });
  }
  // Answers in the order the NPIs were sent, so a removed one is not told apart by its place.
  const at = (n: string) => npis.findIndex((x) => String(x).trim() === n);
  results.sort((x, y) => at(x.npi) - at(y.npi));
  const dates = anyRead?.sources;
  return {
    checked_at: new Date(now).toISOString(),
    sources: [
      { source: 'OIG LEIE (List of Excluded Individuals/Entities), AINPI copy', source_url: EXCLUSION_SEARCH.leie.url, as_of: dates?.leie.as_of ?? null },
      { source: 'SAM.gov exclusions extract, AINPI copy', source_url: EXCLUSION_SEARCH.sam.url, as_of: dates?.sam.as_of ?? null },
      ...(withSam.length ? [{ source: 'NPPES NPI Registry, read live for the SAM name rule', source_url: 'https://npiregistry.cms.hhs.gov/', as_of: today(now) }] : []),
    ],
    rules: [
      'Matched on NPI only. Most entries in both lists carry no NPI, so also search both lists by name at the links given.',
      `A copy more than ${EXCLUSIONS_MAX_AGE_DAYS} days old, or with no date, does not count as a check when it holds no match; a match in it still counts.`,
      'A SAM entry is needs_review unless its name matches the NPPES record for the NPI (individuals: last name and first initial; organizations: the name). The NPI field in SAM has carried NPIs that belong to someone else.',
    ],
    search_by_name: [EXCLUSION_SEARCH.leie, EXCLUSION_SEARCH.sam],
    duplicates_ignored: parsed.duplicates,
    results,
    disclaimer: INDEPENDENT_RESEARCH,
  };
}

function notLookedUp(list: ExclusionHit['source']): ListAnswer {
  return {
    status: 'not_checked',
    reason: 'not_looked_up',
    as_of: null,
    summary: `This NPI was not looked up in ${LIST_NAME[list]}. Search the list by name at the link given.`,
    entries: [],
  };
}

function invalidList(): ListAnswer {
  return { status: 'not_checked', reason: 'invalid_npi', as_of: null, summary: 'Not a valid NPI (the check digit is wrong), so it was not looked up.', entries: [] };
}

// ---------------------------------------------------------------------------
// From a profile: find_clinical_endpoints, get_record_issues
// ---------------------------------------------------------------------------

const ENDPOINT_SOURCE: Record<string, string> = {
  ndh: 'CMS National Provider Directory',
  vendor_file: "EHR vendor's published endpoint list (the vendor's claim, not CMS data)",
};

function rowSources(row: CheckRow | undefined) {
  return (row?.sources ?? []).map((s) => ({ name: s.name, as_of: s.as_of, url: s.url }));
}

export function mapClinicalEndpoints(p: ProviderProfile) {
  const reach = p.record_check.rows.find((r) => r.fact === 'reachable');
  const resolved = reach?.sources.find((s) => s.name === REACH_SOURCE_NAME);
  const cmsDay = p.cms.checked ? p.cms.fetched_at.slice(0, 10) : null;

  let fhir: SourceState;
  const fhirBase = {
    source: 'AINPI endpoint resolution: the CMS record, the CMS endpoint crosswalk and EHR vendor endpoint lists',
    source_url: `${BASE}/developer#mcp`,
    as_of: resolved?.as_of ?? null,
  };
  if (p.endpoints.length) fhir = { ...fhirBase, status: 'found', reason: null };
  else if (p.affiliations_withheld) fhir = { ...fhirBase, status: 'not_checked', reason: 'affiliations_withheld' };
  else if (!reach || reach.verdict === 'not_checked') fhir = { ...fhirBase, status: 'not_checked', reason: 'not_checked' };
  else if (reach.verdict === 'none_found' || reach.summary === REACH_WORDS.direct) {
    fhir = { ...fhirBase, status: 'none', reason: null };
  } else fhir = { ...fhirBase, status: 'not_checked', reason: 'fhir_not_checked' };

  const direct: SourceState = {
    source: 'Direct secure messaging addresses on the CMS National Provider Directory record',
    source_url: p.cms_page_url,
    as_of: cmsDay,
    ...(p.direct_addresses.length
      ? { status: 'found' as const, reason: null }
      : !p.cms.checked
        ? { status: 'not_checked' as const, reason: 'cms_record_unavailable' }
        : p.addresses_unread
          ? { status: 'not_checked' as const, reason: 'addresses_not_read' }
          : reach?.verdict === 'not_checked'
          // The record may name addresses that were not read; do not call that none.
          ? { status: 'not_checked' as const, reason: 'addresses_possibly_unread' }
          : { status: 'none' as const, reason: null }),
  };

  return {
    npi: p.npi,
    kind: p.kind,
    fhir_endpoints: p.endpoints.map((e) => ({
      url: e.url,
      tier: e.tier,
      tier_meaning:
        e.tier === 'deterministic'
          ? 'A source names this provider or its organization for this URL.'
          : 'Inferred: the URL comes through a list naming many providers, so it may not serve this one.',
      source: ENDPOINT_SOURCE[e.source] ?? e.source,
    })),
    direct_addresses: p.direct_addresses,
    sources: [fhir, direct],
    summary: reach?.summary ?? null,
    profile_url: `${BASE}/provider/${p.npi}`,
    disclaimer: INDEPENDENT_RESEARCH,
  };
}

const ISSUE_VERDICTS = new Set(['problem', 'review', 'not_checked']);

export function fixTargets(targets: FixTarget[]) {
  return targets.map((t) => ({ where: t, label: FIX_LINKS[t]?.label ?? t, url: FIX_LINKS[t]?.url ?? null }));
}

export function mapRecordIssues(p: ProviderProfile) {
  const issues = p.record_check.rows.filter((r) => ISSUE_VERDICTS.has(r.verdict));
  const flagged = issues.filter((r) => r.verdict !== 'not_checked').length;
  const unchecked = issues.length - flagged;
  return {
    npi: p.npi,
    kind: p.kind,
    status: (flagged ? 'found' : unchecked ? 'not_checked' : 'none') as TriState,
    rows_compared: p.record_check.rows.length,
    issues: issues.map((r) => ({
      fact: r.fact,
      verdict: r.verdict,
      summary: r.summary,
      detail: r.detail,
      sources: rowSources(r),
      fix_at: fixTargets(r.fix_at),
      ...(r.links ? { search_by_name: r.links } : {}),
    })),
    record_source: p.record_source,
    checked_at: p.record_check.checked_at,
    note:
      'A row is listed when the sources disagree (problem), need a person to look (review), or could not be ' +
      'read (not_checked). Rows where the sources agree, or state nothing, are left out. This compares public ' +
      'sources; it is not a CMS judgment.',
    profile_url: `${BASE}/provider/${p.npi}`,
    disclaimer: INDEPENDENT_RESEARCH,
  };
}

// ---------------------------------------------------------------------------
// get_endpoint_capabilities
// ---------------------------------------------------------------------------

export function mapCapabilities(c: Capabilities, how: 'live' | 'cached') {
  const day = c.checked_at.slice(0, 10);
  const part = (name: string, path: string, p: { status: TriState; reason: string | null }): SourceState => ({
    source: `${name}, read by AINPI from the endpoint`,
    source_url: `${c.url}${path}`,
    as_of: day,
    status: p.status,
    reason: p.reason,
  });
  return {
    url: c.url,
    read: how,
    checked_at: c.checked_at,
    fhir_version: c.metadata.fhir_version,
    software: c.metadata.software,
    security_services: c.metadata.security_services,
    smart_capabilities: c.smart_configuration.capabilities,
    sources: [
      part('CapabilityStatement', '/metadata', c.metadata),
      part('SMART configuration', '/.well-known/smart-configuration', c.smart_configuration),
    ],
    disclaimer: INDEPENDENT_RESEARCH,
  };
}

export function capabilitiesNotChecked(url: string, reason: string, message: string) {
  const part = (name: string, path: string): SourceState => ({
    source: `${name}, read by AINPI from the endpoint`,
    source_url: reason === 'not_in_index' || reason === 'refused_address' ? null : `${url}${path}`,
    as_of: null,
    status: 'not_checked',
    reason,
  });
  return {
    url,
    read: 'none',
    message,
    sources: [part('CapabilityStatement', '/metadata'), part('SMART configuration', '/.well-known/smart-configuration')],
    disclaimer: INDEPENDENT_RESEARCH,
  };
}

// ---------------------------------------------------------------------------
// check_payer_directory_listing
// ---------------------------------------------------------------------------

export const PAYERS = [
  { id: 'humana', name: 'Humana', plans: 'Commercial and Medicare Advantage', by: 'npi' },
  { id: 'uhc', name: 'UnitedHealthcare (Optum FLEX)', plans: 'UHC commercial, Medicare Advantage, UHC Community Plan, OptumRx', by: 'npi' },
  { id: 'molina', name: 'Molina Healthcare', plans: 'Medicaid in several states', by: 'npi' },
  { id: 'cigna', name: 'Cigna', plans: 'Commercial and Medicare/Medicaid managed care', by: 'name' },
] as const;

/** Per payer, both NPI searches together (each fetch stops at 10 s on its own). */
export const PAYER_MS = 20_000;

export interface PayerDeps {
  query: (payerId: string, q: PayerQuery) => Promise<PayerQueryResult>;
  bases: Record<string, string>;
}

/** Family and given name for Cigna's name search, from the profile's NPPES record. */
function nppesName(p: ProviderProfile): { family: string; given: string } | null {
  const n = p.nppes;
  if (!n.checked || !n.found || !n.name.last || !n.name.first) return null;
  return { family: n.name.last, given: n.name.first };
}

type State = { status: TriState; reason: string | null };

function payerState(r: PayerQueryResult, npi: string, by: 'npi' | 'name'): State {
  if (r.status === 'skipped') return { status: 'not_checked', reason: 'npi_search_unsupported' };
  if (r.status === 'error') {
    const m = r.errorMessage ?? '';
    return { status: 'not_checked', reason: r.httpStatus ? `http_${r.httpStatus}` : /timed out|abort/i.test(m) ? 'timeout' : 'unreadable' };
  }
  // Only a 200 search Bundle is an answer. The page reads a 404 as not found; this tool does not.
  if (r.httpStatus !== 200) return { status: 'not_checked', reason: r.httpStatus ? `http_${r.httpStatus}` : 'no_answer' };
  if (r.practitioners.some((x) => x.npi === npi)) return { status: 'found', reason: null };
  // A Bundle holding only an OperationOutcome is a warning or a refusal, not an empty result.
  if (r.outcomeOnly) return { status: 'not_checked', reason: 'operation_outcome' };
  // Practitioners came back but none carries this NPI in a form we read.
  if (r.status === 'matched') return { status: 'not_checked', reason: 'npi_not_confirmed' };
  if (by === 'name') {
    // A full page, or one with a next link, may hold the NPI on a page that was not read.
    if (r.hasNext || (r.returnedCount ?? 0) >= NAME_SEARCH_COUNT) return { status: 'not_checked', reason: 'name_search_truncated' };
    return { status: 'none', reason: 'searched_by_nppes_name_then_npi' };
  }
  return { status: 'none', reason: null };
}

/** A late answer (our deadline or the fetch's own abort) is a timeout; anything else thrown is unreachable. */
function thrownState(err: unknown): State {
  const e = err as { name?: string; message?: string } | null;
  const late = e?.name === 'AbortError' || e?.name === 'TimeoutError' || /no answer in|abort|timed out/i.test(e?.message ?? '');
  return { status: 'not_checked', reason: late ? 'timeout' : 'unreachable' };
}

/**
 * One payer. An NPI search that finds nothing under the us-npi system is asked
 * again with the bare NPI before it counts as not listed, because some
 * directories file the NPI under another system URL.
 */
async function searchPayer(payerId: string, by: 'npi' | 'name', q: PayerQuery, npi: string, deps: PayerDeps): Promise<State> {
  const first = payerState(await deps.query(payerId, q), npi, by);
  if (by !== 'npi' || first.status !== 'none') return first;
  const second = payerState(await deps.query(payerId, { ...q, bareIdentifier: true }), npi, by);
  return second.status === 'none' ? { status: 'none', reason: 'searched_with_and_without_npi_system' } : second;
}

const LISTING: Record<TriState, string> = { found: 'listed', none: 'not_listed', not_checked: 'not_checked' };

export async function checkPayerListings(p: ProviderProfile, deps: PayerDeps, now: number) {
  const day = today(now);
  const name = nppesName(p);
  const results = await Promise.all(
    PAYERS.map(async (payer) => {
      const base = { payer: payer.id, name: payer.name, plans: payer.plans, source_url: deps.bases[payer.id] ?? null, as_of: day };
      const out = (s: { status: TriState; reason: string | null }) => ({ ...base, ...s, listing: LISTING[s.status] });
      if (p.kind !== 'individual') return out({ status: 'not_checked', reason: 'organization_npi_not_searched' });
      let q: PayerQuery;
      if (payer.by === 'name') {
        if (!name) return out({ status: 'not_checked', reason: 'no_nppes_name_for_name_search' });
        q = { type: 'name', family: name.family, given: name.given, requireNpi: p.npi };
      } else q = { type: 'npi', npi: p.npi };
      try {
        return out(await withDeadline(() => searchPayer(payer.id, payer.by, q, p.npi, deps), PAYER_MS));
      } catch (err) {
        return out(thrownState(err));
      }
    }),
  );
  return {
    npi: p.npi,
    kind: p.kind,
    checked_at: new Date(now).toISOString(),
    results,
    notes: [
      "Each payer's public FHIR provider directory (CMS-9115-F) was searched live for a Practitioner carrying this NPI. " +
        'An NPI search that finds nothing is asked again with the bare NPI (no system URL) before it reads as not listed. ' +
        'Cigna does not search by NPI, so it is searched by the NPPES family and given name and then filtered on the NPI; ' +
        `a different name there reads as not listed, and a page of ${NAME_SEARCH_COUNT} or more names, or one with a next ` +
        'page, that does not hold the NPI reads as not checked.',
      'listed means the directory returned a practitioner record carrying this NPI. It says nothing about which plans, ' +
        'networks or locations the payer attaches to it. not_listed means the directory answered and returned no such record; ' +
        'a directory can mark the NPI in a way this search does not read. not_checked means no answer was obtained.',
      'Organization NPIs are not searched: only Practitioner records are.',
    ],
    disclaimer: INDEPENDENT_RESEARCH,
  };
}


// ---------------------------------------------------------------------------
// check_medicare_enrollment
// ---------------------------------------------------------------------------

/** The read's own budget; the deadline around it adds a second so the budget, not the race, ends it. */
export const ENROLLMENT_TOOL_MS = 6_000;

export interface EnrollmentDeps {
  getSuppressed: () => Promise<Set<string>>;
  /** The batch enrollment reader (provider-enrichment.ts). */
  read: (npis: string[], opts: EnrollmentBatchOptions) => Promise<EnrollmentBatch>;
}

/**
 * One NPI's Medicare enrollment facts, file by file. A removed NPI is never
 * looked up, and its answer says so: every file not_checked with reason
 * not_looked_up, as check_exclusions answers it, never "not on the file".
 * Nothing is read from R2 for it. Any failed, unconfigured or late read makes
 * every file not_checked.
 */
export async function checkMedicareEnrollment(npi: string, deps: EnrollmentDeps, now: number) {
  // Fails closed: a removal list that cannot be read is a tool error, before any read.
  const removed = (await deps.getSuppressed()).has(npi);
  const out = (build: string | null, files: ReturnType<typeof enrollmentAnswers>) => ({
    npi,
    checked_at: new Date(now).toISOString(),
    build,
    files,
    notes: ENROLLMENT_NOTES,
    profile_url: `${BASE}/provider/${npi}`,
    disclaimer: INDEPENDENT_RESEARCH,
  });
  if (removed) return out(null, enrollmentNotLookedUp());
  let batch: EnrollmentBatch;
  try {
    batch = await withDeadline(() => deps.read([npi], { budgetMs: ENROLLMENT_TOOL_MS }), ENROLLMENT_TOOL_MS + 1_000);
  } catch {
    batch = { configured: true, checked: false };
  }
  const read = batch.configured && batch.checked ? batch : null;
  return out(read?.build ?? null, enrollmentAnswers(read?.facts.get(npi) ?? null, read?.sources ?? {}));
}
