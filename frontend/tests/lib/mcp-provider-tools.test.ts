// @vitest-environment node
/**
 * Rules of the six provider tools (src/lib/mcp-provider-tools.ts), with every
 * source injected. Synthetic check-digit-valid NPIs only.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  INDEPENDENT_RESEARCH,
  capabilitiesNotChecked,
  checkExclusions,
  checkPayerListings,
  mapCapabilities,
  mapClinicalEndpoints,
  mapPractitionerSearch,
  mapRecordIssues,
  npiInSearch,
  parseNpiBatch,
  practitionerSearchUrl,
  type ExclusionsDeps,
  type PayerDeps,
  checkMedicareEnrollment,
  ENROLLMENT_TOOL_MS,
} from '@/lib/mcp-provider-tools';
import type { ExclusionHit, ExclusionLookup } from '@/lib/exclusions-index';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { NppesResult } from '@/lib/roster';
import type { PayerQuery, PayerQueryResult } from '@/lib/payer-directories';
import type { SearchHit } from '@/lib/provider-search';
import { buildProfile, cmsOrg, cmsPerson, direct, fhirAt, npiId, refs, role, screenDown } from '../profile-fixtures';

const hit = (over: Partial<SearchHit>): SearchHit => ({
  npi: A, kind: 'individual', display_name: 'JANE ROE', specialty: null, city: null, state: null, new_patients: null,
  badges: [], source: 'index', profile_url: '', active: null, credentials: [], approx_miles: null, matched_other_name: false, excluded_by: [],
  ...over,
});

const A = '1234567893';
const B = '1111111112';
const C = '2222222228';
const NOW = Date.parse('2026-12-18T12:00:00Z');
const FORBIDDEN = /\b(verified|clear|eligible|in network|in-network|covered)\b/i;

const current = { leie: { as_of: '2026-12-01', current: true }, sam: { as_of: '2026-12-17', current: true } };
const lists = (sources = current, byNpi: Record<string, ExclusionHit[]> = {}) =>
  vi.fn(async (npi: string): Promise<ExclusionLookup> => ({
    checked: true,
    hits: byNpi[npi] ?? [],
    generated_at: '2026-12-18T00:00:00Z',
    sources,
  }));

const samHit = (first: string, last: string): ExclusionHit => ({
  source: 'sam', date: '2020-01-01', excl_type: null, sam_first: first, sam_last: last, sam_agency: 'HHS', sam_name: null,
});
const leieHit: ExclusionHit = {
  source: 'leie', date: '2019-05-20', excl_type: '1128a1', sam_first: null, sam_last: null, sam_agency: null, sam_name: null,
};

function exDeps(over: Partial<ExclusionsDeps> = {}): ExclusionsDeps {
  return {
    getSuppressed: async () => new Set<string>(),
    lookup: lists(),
    fetchNppes: vi.fn(async () => new Map<string, NppesResult>()),
    ...over,
  };
}

describe('parseNpiBatch', () => {
  it('dedupes, separates bad check digits, and refuses malformed input', () => {
    expect(parseNpiBatch([A, A, '1234567890'])).toEqual({ ok: true, valid: [A], invalid: ['1234567890'], duplicates: 1 });
    expect(parseNpiBatch(['12345'])).toMatchObject({ ok: false });
    expect(parseNpiBatch([])).toMatchObject({ ok: false });
    expect(parseNpiBatch([A, B, C], 2)).toMatchObject({ ok: false });
  });
});

describe('checkExclusions', () => {
  it('found, none and stale-copy not_checked, each with the date of the list', async () => {
    const lookup = lists(
      { leie: { as_of: '2026-12-01', current: true }, sam: { as_of: '2026-04-30', current: false } },
      { [A]: [leieHit] },
    );
    const out = await checkExclusions([A, B], exDeps({ lookup }), NOW);
    if ('error' in out) throw new Error(out.error);
    const a = out.results.find((r) => r.npi === A)!;
    const b = out.results.find((r) => r.npi === B)!;
    expect(a.leie).toMatchObject({ status: 'found', as_of: '2026-12-01' });
    expect(a.leie.entries[0]).toEqual({ listed_on: '2019-05-20', exclusion_type: '1128a1' });
    expect(b.leie).toMatchObject({ status: 'none', as_of: '2026-12-01', reason: null });
    // An old copy with no match is not a check.
    expect(b.sam).toMatchObject({ status: 'not_checked', reason: 'copy_too_old', as_of: '2026-04-30' });
    expect(out.sources.map((s) => s.as_of)).toEqual(['2026-12-01', '2026-04-30']);
    expect(out.disclaimer).toBe(INDEPENDENT_RESEARCH);
    expect(out.search_by_name).toHaveLength(2);
  });

  it('an unreadable index is not_checked, never none', async () => {
    const out = await checkExclusions([A], exDeps({ lookup: vi.fn(async () => ({ checked: false }) as ExclusionLookup) }), NOW);
    if ('error' in out) throw new Error(out.error);
    expect(out.results[0].leie).toMatchObject({ status: 'not_checked', reason: 'list_unavailable' });
    expect(out.results[0].sam).toMatchObject({ status: 'not_checked', reason: 'list_unavailable' });
  });

  it('applies the SAM name rule from live NPPES, read only for NPIs with a SAM match', async () => {
    const fetchNppes = vi.fn(async (npis: string[]) => new Map<string, NppesResult>(npis.map((n) => [n, {
      checked: true, found: true, enumeration_type: 'NPI-1', status: 'A', name: 'JANE ROE', last_name: 'ROE',
      first_name: 'JANE', primary_taxonomy: null, last_updated: null,
    }])));
    const lookup = lists(current, { [A]: [samHit('JANE', 'ROE')], [B]: [samHit('JOHN', 'DOE')] });
    const out = await checkExclusions([A, B, C], exDeps({ lookup, fetchNppes }), NOW);
    if ('error' in out) throw new Error(out.error);
    expect(fetchNppes).toHaveBeenCalledWith([A, B]);
    expect(out.results.find((r) => r.npi === A)!.sam.entries[0]).toMatchObject({ name_matches_nppes: true, needs_review: false });
    expect(out.results.find((r) => r.npi === B)!.sam.entries[0]).toMatchObject({ name_matches_nppes: false, needs_review: true });
  });

  it('a removed NPI is not looked up at all and reads not_checked on both lists, with the name-search links', async () => {
    const lookup = lists(current, { [A]: [leieHit, samHit('JANE', 'ROE')] });
    const fetchNppes = vi.fn(async () => new Map<string, NppesResult>());
    const removed = await checkExclusions([A], exDeps({ lookup, fetchNppes, getSuppressed: async () => new Set([A]) }), NOW);
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchNppes).not.toHaveBeenCalled();
    if ('error' in removed) throw new Error(removed.error);
    expect(removed.results[0].leie).toMatchObject({ status: 'not_checked', reason: 'not_looked_up', entries: [] });
    expect(removed.results[0].sam).toMatchObject({ status: 'not_checked', reason: 'not_looked_up', entries: [] });
    expect(removed.search_by_name).toHaveLength(2);
  });

  it('in a mixed batch the removed NPI keeps its place and only the others are looked up', async () => {
    const lookup = lists();
    const out = await checkExclusions([B, A, C], exDeps({ lookup, getSuppressed: async () => new Set([A]) }), NOW);
    if ('error' in out) throw new Error(out.error);
    expect(lookup.mock.calls.map((c) => c[0]).sort()).toEqual([B, C].sort());
    expect(out.results.map((r) => r.npi)).toEqual([B, A, C]);
    expect(out.results.map((r) => r.leie.status)).toEqual(['none', 'not_checked', 'none']);
  });

  it('a bad check digit is reported back without a lookup', async () => {
    const lookup = lists();
    const out = await checkExclusions(['1234567890'], exDeps({ lookup }), NOW);
    if ('error' in out) throw new Error(out.error);
    expect(out.results[0].leie).toMatchObject({ status: 'not_checked', reason: 'invalid_npi' });
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('search_practitioners exclusion labels (per list)', () => {
  const body = (hits: SearchHit[], leie = 'checked', sam = 'checked') => ({
    type: 'provider_search',
    hits,
    sources: {
      index: 'checked' as const,
      cms_live: 'not_used' as const,
      exclusions: { leie: { status: leie, as_of: '2026-12-01' }, sam: { status: sam, as_of: '2026-12-17' } },
    },
  });
  const states = (b: ReturnType<typeof body>) => mapPractitionerSearch(b, { now: NOW, indexRelease: '2026-12-10' }).sources.slice(2).map((x) => [x.status, x.reason]);

  it('a LEIE-only hit never names SAM, and a SAM-only hit never names LEIE', () => {
    expect(states(body([hit({ badges: ['excluded'], excluded_by: ['leie'] })]))).toEqual([['found', null], ['none', null]]);
    expect(states(body([hit({ badges: ['excluded'], excluded_by: ['sam'] })]))).toEqual([['none', null], ['found', null]]);
  });

  it('a SAM entry under another name is a SAM listing that needs review', () => {
    expect(states(body([hit({ excluded_by: ['sam_review'] })]))).toEqual([['none', null], ['found', 'sam_name_differs_needs_review']]);
  });

  it('a hit in an old copy is still a hit', () => {
    expect(states(body([hit({ badges: ['excluded'], excluded_by: ['leie'] })], 'old_copy', 'old_copy'))).toEqual([
      ['found', null],
      ['not_checked', 'copy_too_old'],
    ]);
  });

  it("returns the route's total_results and each hit's lists", () => {
    const out = mapPractitionerSearch({ ...body([hit({ excluded_by: ['leie'] })]), total_results: 40 }, { now: NOW, indexRelease: null });
    expect(out.total_results).toBe(40);
    expect(out.hits[0].exclusion_lists).toEqual(['leie']);
  });
});

describe('search_practitioners mapping', () => {
  it('builds an individual-only search URL', () => {
    const u = new URL(practitionerSearchUrl({ family: ' Roe ', state: 'pa', new_patients: true, limit: 10 }));
    expect(u.pathname).toBe('/api/npd/search');
    expect(Object.fromEntries(u.searchParams)).toEqual({ type: 'individual', family: 'Roe', state: 'PA', new_patients: 'true', limit: '10' });
  });

  it('spots an NPI typed into the search', () => {
    expect(npiInSearch({ q: `npi ${A}` })).toBe(A);
    expect(npiInSearch({ q: 'Roe 15213' })).toBeNull();
  });

  it('keeps individuals, and names every source with its state and date', () => {
    const out = mapPractitionerSearch(
      {
        type: 'provider_search',
        query: { family: 'ROE' },
        hits: [
          hit({ badges: ['excluded'], excluded_by: ['leie'] }),
          hit({ kind: 'organization', npi: B, display_name: 'ROE CLINIC' }),
        ],
        sources: {
          index: 'checked',
          cms_live: 'not_checked',
          exclusions: { leie: { status: 'checked', as_of: '2026-12-01' }, sam: { status: 'old_copy', as_of: '2026-04-30' } },
        },
      },
      { now: NOW, indexRelease: '2026-12-10' },
    );
    expect(out.hits.map((h) => h.npi)).toEqual([A]);
    expect(out.sources[0]).toMatchObject({ status: 'found', as_of: '2026-12-10' });
    expect(out.sources[1]).toMatchObject({ status: 'not_checked', reason: 'source_unavailable', as_of: '2026-12-18' });
    expect(out.sources[3]).toMatchObject({ status: 'not_checked', reason: 'copy_too_old' });
    expect(out.sources[2]).toMatchObject({ status: 'found', as_of: '2026-12-01' });
    expect(out.hits[0].labels).toEqual(['excluded']);
    expect(out.disclaimer).toBe(INDEPENDENT_RESEARCH);
  });

  it('an index that answered with nothing is none', () => {
    const out = mapPractitionerSearch({ hits: [], sources: { index: 'checked', cms_live: 'not_used' } }, { now: NOW, indexRelease: '2026-12-10' });
    expect(out.sources[0].status).toBe('none');
    expect(out.sources[1]).toMatchObject({ status: 'not_checked', reason: 'not_used_for_this_query' });
  });
});

function profile(over: Record<string, unknown> = {}): ProviderProfile {
  return {
    npi: A,
    kind: 'individual',
    record_source: { kind: 'live', fetched_at: '2026-12-18T11:00:00Z' },
    cms: { checked: true, fetched_at: '2026-12-18T11:00:00Z' },
    cms_page_url: 'https://directory.cms.gov/provider/x',
    nppes: { checked: true, found: true, name: { first: 'JANE', last: 'ROE' } },
    affiliations_withheld: false,
    endpoints: [],
    direct_addresses: [],
    record_check: {
      kind: 'individual',
      checked_at: '2026-12-18T11:00:00Z',
      rows: [
        { fact: 'identity', verdict: 'ok', summary: 'ok', detail: null, sources: [], fix_at: [] },
        { fact: 'reachable', verdict: 'none_found', summary: 'No FHIR endpoint was found.', detail: null,
          sources: [{ name: 'AINPI endpoint resolution', as_of: '2026-10-07', url: null }], fix_at: ['cms_npd'] },
      ],
    },
    ...over,
  } as unknown as ProviderProfile;
}

describe('find_clinical_endpoints mapping', () => {
  it('found endpoints keep their tier and source', () => {
    const out = mapClinicalEndpoints(profile({
      endpoints: [{ url: 'https://fhir.example.org/r4', source: 'vendor_file', tier: 'inferred' }],
    }));
    expect(out.sources[0]).toMatchObject({ status: 'found', as_of: '2026-10-07' });
    expect(out.fhir_endpoints[0].tier).toBe('inferred');
    expect(out.fhir_endpoints[0].source).toMatch(/vendor's claim/);
  });

  it('none only when the reachable row says nothing was found', () => {
    const out = mapClinicalEndpoints(profile());
    expect(out.sources[0]).toMatchObject({ status: 'none' });
    expect(out.sources[1]).toMatchObject({ status: 'none', as_of: '2026-12-18' });
  });

  it('withheld affiliations or an unread reachable row are not_checked, never none', () => {
    expect(mapClinicalEndpoints(profile({ affiliations_withheld: true })).sources[0]).toMatchObject({ status: 'not_checked', reason: 'affiliations_withheld' });
    const unread = profile();
    unread.record_check.rows[1] = { ...unread.record_check.rows[1], verdict: 'not_checked', summary: 'Could not be read.' };
    const out = mapClinicalEndpoints(unread);
    expect(out.sources[0]).toMatchObject({ status: 'not_checked' });
    expect(out.sources[1]).toMatchObject({ status: 'not_checked', reason: 'addresses_possibly_unread' });
    const noCms = mapClinicalEndpoints(profile({ cms: { checked: false } }));
    expect(noCms.sources[1]).toMatchObject({ status: 'not_checked', reason: 'cms_record_unavailable', as_of: null });
  });
});

describe('mappers on profiles built by the real profile builder', () => {
  const CLINIC = { resourceType: 'Organization', id: '2000000002', name: 'SHOWN CLINIC', identifier: [npiId('2000000002')] };
  const withDirect = () =>
    cmsPerson({ roles: [role('2000000002', { endpoint: refs('Endpoint', 'e1') })], organizations: [CLINIC], endpoints: [direct('e1', 'jane.example@direct.example')] });

  it('no endpoint anywhere: FHIR none, Direct none', async () => {
    const out = mapClinicalEndpoints(await buildProfile(cmsPerson()));
    expect(out.sources.map((s) => s.status)).toEqual(['none', 'none']);
  });

  it('a Direct address and no FHIR endpoint: FHIR none, Direct found', async () => {
    const out = mapClinicalEndpoints(await buildProfile(withDirect()));
    expect(out.sources.map((s) => s.status)).toEqual(['none', 'found']);
    expect(out.direct_addresses).toHaveLength(1);
  });

  it('a FHIR endpoint through the organization: found, with its tier', async () => {
    const out = mapClinicalEndpoints(await buildProfile(withDirect(), fhirAt('https://fhir.example/r4')));
    expect(out.sources[0].status).toBe('found');
    expect(out.fhir_endpoints[0]).toMatchObject({ url: 'https://fhir.example/r4' });
  });

  it('an organization whose CMS record references endpoints that were not read: Direct not_checked, beside a FHIR hit', async () => {
    const org = cmsOrg({}, { endpoint: refs('Endpoint', 'e9') });
    const p = await buildProfile(org, fhirAt('https://fhir.example/r4'));
    expect(p.addresses_unread).toBe(true);
    const out = mapClinicalEndpoints(p);
    expect(out.sources[0]).toMatchObject({ status: 'found' });
    expect(out.sources[1]).toMatchObject({ status: 'not_checked', reason: 'addresses_not_read' });
  });

  it('the removal list unreadable: FHIR not_checked, never none', async () => {
    const out = mapClinicalEndpoints(await buildProfile(withDirect(), screenDown));
    expect(out.sources[0]).toMatchObject({ status: 'not_checked' });
  });

  it('record issues from a real record check carry where to fix each', async () => {
    const out = mapRecordIssues(await buildProfile(cmsPerson()));
    expect(['found', 'none', 'not_checked']).toContain(out.status);
    for (const i of out.issues) expect(['problem', 'review', 'not_checked']).toContain(i.verdict);
    expect(out.rows_compared).toBeGreaterThan(5);
  });
});

describe('get_record_issues mapping', () => {
  it('lists problem, review and not_checked rows with where to fix them', () => {
    const p = profile();
    p.record_check.rows.push(
      { fact: 'license', verdict: 'problem', summary: 'Expired', detail: null, sources: [], fix_at: ['state_board'] },
      { fact: 'exclusions', verdict: 'not_checked', summary: 'Not read', detail: null, sources: [], fix_at: [] },
    );
    const out = mapRecordIssues(p);
    expect(out.status).toBe('found');
    expect(out.issues.map((i) => i.fact)).toEqual(['license', 'exclusions']);
    expect(out.issues[0].fix_at[0]).toMatchObject({ where: 'state_board', label: 'Your state licensing board' });
  });

  it('only unread rows is not_checked; nothing to attend to is none', () => {
    const p = profile();
    p.record_check.rows.push({ fact: 'medicare', verdict: 'not_checked', summary: 'x', detail: null, sources: [], fix_at: [] });
    expect(mapRecordIssues(p).status).toBe('not_checked');
    expect(mapRecordIssues(profile()).status).toBe('none');
  });
});

describe('get_endpoint_capabilities mapping', () => {
  it('names both documents with the day they were read', () => {
    const out = mapCapabilities({
      url: 'https://fhir.example.org/r4',
      checked_at: '2026-12-18T12:00:00.000Z',
      metadata: { status: 'found', reason: null, http_status: 200, fhir_version: '4.0.1', software: null, security_services: [] },
      smart_configuration: { status: 'none', reason: 'not_published', http_status: 404, capabilities: [] },
    }, 'cached');
    expect(out.read).toBe('cached');
    expect(out.sources[0]).toMatchObject({ status: 'found', as_of: '2026-12-18', source_url: 'https://fhir.example.org/r4/metadata' });
    expect(out.sources[1]).toMatchObject({ status: 'none', reason: 'not_published' });
  });

  it('a refused or unindexed address names no URL to read', () => {
    const out = capabilitiesNotChecked('https://x.example/r4', 'not_in_index', 'm');
    expect(out.sources.every((s) => s.status === 'not_checked' && s.source_url === null)).toBe(true);
  });
});

describe('checkPayerListings', () => {
  const bases = { humana: 'https://h.example', uhc: 'https://u.example', molina: 'https://m.example', cigna: 'https://c.example' };
  const res = (r: Partial<PayerQueryResult>): PayerQueryResult => ({ practitioners: [], status: 'not_found', httpStatus: 200, ...r });

  it('reports each payer separately; an error or timeout is not_checked, never not_listed', async () => {
    const query = vi.fn(async (id: string): Promise<PayerQueryResult> => {
      if (id === 'humana') return res({ status: 'matched', practitioners: [{ npi: A } as never] });
      if (id === 'uhc') return res({ status: 'not_found' });
      if (id === 'molina') return res({ status: 'error', httpStatus: 503, errorMessage: 'x' });
      throw new Error('socket hang up');
    });
    const out = await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW);
    const by = Object.fromEntries(out.results.map((r) => [r.payer, r]));
    expect(by.humana).toMatchObject({ status: 'found', listing: 'listed', as_of: '2026-12-18' });
    expect(by.uhc).toMatchObject({ status: 'none', listing: 'not_listed', reason: 'searched_with_and_without_npi_system' });
    expect(query).toHaveBeenCalledWith('uhc', { type: 'npi', npi: A, bareIdentifier: true });
    expect(by.molina).toMatchObject({ status: 'not_checked', reason: 'http_503', listing: 'not_checked' });
    expect(by.cigna).toMatchObject({ status: 'not_checked', reason: 'unreachable', listing: 'not_checked' });
    expect(query).toHaveBeenCalledWith('cigna', { type: 'name', family: 'ROE', given: 'JANE', requireNpi: A });
    expect(query).toHaveBeenCalledWith('humana', { type: 'npi', npi: A });
  });

  it('a 404 from a payer is not_checked here, and a record for another NPI is not a listing', async () => {
    const query = vi.fn(async (id: string): Promise<PayerQueryResult> =>
      id === 'humana' ? res({ status: 'not_found', httpStatus: 404 }) : res({ status: 'matched', practitioners: [{ npi: B } as never] }));
    const out = await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW);
    const by = Object.fromEntries(out.results.map((r) => [r.payer, r]));
    expect(by.humana).toMatchObject({ status: 'not_checked', reason: 'http_404' });
    expect(by.uhc).toMatchObject({ status: 'not_checked', reason: 'npi_not_confirmed' });
  });

  it('an organization NPI calls no payer', async () => {
    const query = vi.fn();
    const out = await checkPayerListings(profile({ kind: 'organization' }), { query, bases } as PayerDeps, NOW);
    expect(query).not.toHaveBeenCalled();
    expect(out.results.every((r) => r.reason === 'organization_npi_not_searched')).toBe(true);
  });

  it('no NPPES name means Cigna is not searched', async () => {
    const query = vi.fn(async () => res({}));
    const out = await checkPayerListings(profile({ nppes: { checked: false } }), { query, bases } as PayerDeps, NOW);
    expect(out.results.find((r) => r.payer === 'cigna')).toMatchObject({ status: 'not_checked', reason: 'no_nppes_name_for_name_search' });
    // Three NPI payers, each asked again with the bare NPI after finding nothing.
    expect(query).toHaveBeenCalledTimes(6);
  });

  it('a payer that finds the NPI only under another system is listed', async () => {
    const query = vi.fn(async (_id: string, q: PayerQuery): Promise<PayerQueryResult> =>
      q.bareIdentifier ? res({ status: 'matched', practitioners: [{ npi: A } as never] }) : res({}));
    const out = await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW);
    expect(out.results.find((r) => r.payer === 'humana')).toMatchObject({ status: 'found', listing: 'listed' });
  });

  it('a retry that fails is not_checked, never not_listed', async () => {
    const query = vi.fn(async (_id: string, q: PayerQuery): Promise<PayerQueryResult> =>
      q.bareIdentifier ? res({ status: 'error', httpStatus: 500 }) : res({}));
    const out = await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW);
    expect(out.results.find((r) => r.payer === 'humana')).toMatchObject({ status: 'not_checked', reason: 'http_500' });
  });

  it('Cigna: a full page or a next link with no match is truncated, not not_listed', async () => {
    const cigna = async (r: Partial<PayerQueryResult>) => {
      const query = vi.fn(async (id: string) => (id === 'cigna' ? res(r) : res({ status: 'matched', practitioners: [{ npi: A } as never] })));
      return (await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW)).results.find((x) => x.payer === 'cigna');
    };
    expect(await cigna({ returnedCount: 10, hasNext: false })).toMatchObject({ status: 'not_checked', reason: 'name_search_truncated' });
    expect(await cigna({ returnedCount: 2, hasNext: true })).toMatchObject({ status: 'not_checked', reason: 'name_search_truncated' });
    expect(await cigna({ returnedCount: 3, hasNext: false })).toMatchObject({ status: 'none', listing: 'not_listed' });
  });

  it('a Bundle with only an OperationOutcome is not_checked', async () => {
    const query = vi.fn(async () => res({ outcomeOnly: true, returnedCount: 0 }));
    const out = await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW);
    expect(out.results.every((r) => r.status === 'not_checked' && r.reason === 'operation_outcome')).toBe(true);
  });

  it('a timeout is told apart from a network failure', async () => {
    const run = async (err: Error) => {
      const query = vi.fn(async () => { throw err; });
      return (await checkPayerListings(profile(), { query, bases } as PayerDeps, NOW)).results[0].reason;
    };
    expect(await run(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))).toBe('timeout');
    expect(await run(new Error('no answer in 20000 ms'))).toBe('timeout');
    expect(await run(new TypeError('fetch failed'))).toBe('unreachable');
  });
});

describe('wording', () => {
  it('no answer vouches for a provider', async () => {
    const texts = [
      INDEPENDENT_RESEARCH,
      JSON.stringify(await checkExclusions([A], exDeps(), NOW)),
      JSON.stringify(mapRecordIssues(profile())),
      JSON.stringify(mapClinicalEndpoints(profile())),
      JSON.stringify(await checkPayerListings(profile(), { query: async () => res0(), bases: {} }, NOW)),
    ];
    for (const t of texts) expect(t).not.toMatch(FORBIDDEN);
    expect(INDEPENDENT_RESEARCH).toMatch(/Not produced, reviewed or endorsed by CMS, HHS/);
  });
});

function res0(): PayerQueryResult {
  return { practitioners: [], status: 'not_found', httpStatus: 200 };
}

describe('checkMedicareEnrollment', () => {
  const NPI = '1234567893';

  it('a read that never answers ends at its deadline with every file not_checked', async () => {
    vi.useFakeTimers();
    try {
      const p = checkMedicareEnrollment(NPI, { getSuppressed: async () => new Set(), read: () => new Promise(() => {}) }, 0);
      await vi.advanceTimersByTimeAsync(ENROLLMENT_TOOL_MS + 1_100);
      const out = await p;
      expect(out.files).toHaveLength(6);
      for (const f of out.files) expect(f).toMatchObject({ status: 'not_checked', reason: 'source_unavailable' });
      expect(out.build).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a removal list that cannot be read is an error, before any read', async () => {
    const read = vi.fn();
    await expect(checkMedicareEnrollment(NPI, { getSuppressed: async () => { throw new Error('db down'); }, read }, 0)).rejects.toThrow('db down');
    expect(read).not.toHaveBeenCalled();
  });

  it('a removed NPI is never read, and every file is not looked up', async () => {
    const read = vi.fn(async () => ({ configured: true as const, checked: false as const }));
    const out = await checkMedicareEnrollment(NPI, { getSuppressed: async () => new Set([NPI]), read }, 0);
    expect(read).not.toHaveBeenCalled();
    expect(out.build).toBeNull();
    for (const f of out.files) expect(f).toMatchObject({ status: 'not_checked', reason: 'not_looked_up', as_of: null, file_url: null });
  });
});
