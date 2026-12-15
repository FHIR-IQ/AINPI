// @vitest-environment node
/**
 * GET /api/npd/search, the provider search path and its neighbours. The search
 * library runs for real; BigQuery, CMS, the exclusions file, the removal list
 * and the limiter are mocked, so nothing here touches a network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const IND = '1234567893';
const ORG = '2000000002';

const m = vi.hoisted(() => ({
  getProviderProfile: vi.fn(),
  enforceRateLimit: vi.fn(),
  getSuppressedNpis: vi.fn(),
  getOrgSuppressedNpis: vi.fn(),
  legacyQuery: vi.fn(),
  queryBigQuery: vi.fn(),
  searchCmsPractitioners: vi.fn(),
  lookupExclusions: vi.fn(),
}));

vi.mock('@/lib/provider-profile', () => ({ getProviderProfile: m.getProviderProfile }));
vi.mock('@/lib/bigquery', () => ({ getBigQueryClient: () => ({ query: m.legacyQuery }), queryBigQuery: m.queryBigQuery }));
vi.mock('@/lib/cms-fhir', () => ({ searchCmsPractitioners: m.searchCmsPractitioners }));
vi.mock('@/lib/exclusions-index', async (orig) => ({ ...(await orig<typeof import('@/lib/exclusions-index')>()), lookupExclusions: m.lookupExclusions }));
vi.mock('@/lib/suppression', async (original) => ({
  ...(await original<typeof import('@/lib/suppression')>()),
  getSuppressedNpis: m.getSuppressedNpis,
  getOrgSuppressedNpis: m.getOrgSuppressedNpis,
}));
vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: m.enforceRateLimit,
  withRateLimitHeaders: (res: Response) => {
    res.headers.set('x-ratelimit-tier', 'anonymous');
    return res;
  },
}));

import { GET } from '@/app/api/npd/search/route';
import { lists } from '../profile-fixtures';

const row = (over: Record<string, unknown> = {}) => ({
  npi: IND, kind: 'individual', active: true, family_norm: 'DOE', given_norm: 'JANE', display_name: 'JANE DOE',
  credentials: ['MD'], taxonomy_codes: ['207Q00000X'], state: 'PA', city: 'PITTSBURGH', zip5: '15213',
  new_patients: true, in_current_release: true, ...over,
});

const call = (qs: string): Promise<Response> => GET(new NextRequest(`https://ainpi.dev/api/npd/search?${qs}`));
const shape = () => m.enforceRateLimit.mock.calls.map((c) => c[1].shape);
const indexParams = () => m.queryBigQuery.mock.calls[0][1] as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  m.enforceRateLimit.mockResolvedValue({ ok: true });
  m.getSuppressedNpis.mockResolvedValue(new Set<string>());
  m.getOrgSuppressedNpis.mockResolvedValue(new Set<string>());
  m.legacyQuery.mockResolvedValue([[]]);
  m.queryBigQuery.mockResolvedValue([row()]);
  m.searchCmsPractitioners.mockResolvedValue({ checked: true, npis: [], practitioners: [], more: false });
  m.lookupExclusions.mockResolvedValue(lists());
});

describe('provider search', () => {
  it('answers with the new shape and charges npd/search:index once', async () => {
    const res = await call('q=Jane+Doe+PA');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-ratelimit-tier')).toBe('anonymous');
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['hits', 'notes', 'query', 'sources', 'total_results', 'truncated', 'type']);
    expect(body).toMatchObject({
      type: 'provider_search',
      query: { type: 'all', text: 'Jane Doe', state: 'PA', limit: 25 },
      total_results: 1,
      truncated: { individual: false, organization: false },
      sources: {
        cms_live: 'checked', index: 'checked',
        exclusions: { leie: { status: 'checked', as_of: '2026-12-14' }, sam: { status: 'checked', as_of: '2026-12-01' } },
      },
    });
    expect(body.hits[0]).toMatchObject({ npi: IND, display_name: 'JANE DOE', profile_url: `/provider/${IND}` });
    expect(shape()).toEqual(['npd/search:index']);
    expect(m.legacyQuery).not.toHaveBeenCalled();
  });

  it('charges a near-me search as near, and a ZIP search as index even in a two-state prefix', async () => {
    await call('specialty=cardio&near_zip=15213&miles=5');
    await call('zip=20500&specialty=cardio');
    expect(shape()).toEqual(['npd/search:near', 'npd/search:index']);
  });

  it('refuses a ZIP that is not in the chosen state, uncharged', async () => {
    const res = await call('zip=15213&state=NY');
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('zip_state');
    expect(m.enforceRateLimit).not.toHaveBeenCalled();
  });

  it('caps the index query at 5 GB', async () => {
    await call('q=Jane+Doe+PA');
    expect(m.queryBigQuery.mock.calls[0][2]).toEqual({ maximumBytesBilled: 5_000_000_000 });
  });

  it('passes every field through', async () => {
    const res = await call(
      'family=Doe&given=Jane&gender=f&specialty=family+medicine&credential=MD&city=Pittsburgh&state=pa&zip=15213&exact=true&new_patients=1&near_zip=15213&miles=5&type=practitioner&limit=3',
    );
    expect((await res.json()).query).toEqual({
      type: 'individual', family: 'Doe', given: 'Jane', gender: 'female', specialty: 'family medicine', credential: 'MD',
      city: 'Pittsburgh', state: 'PA', zip: '15213', exact: true, newPatients: true, near: { zip: '15213', miles: 5 }, limit: 3,
    });
    expect(indexParams().per_kind).toBe(4);
  });

  it('name is read like the box, and a near ZIP without a distance is 10 miles', async () => {
    expect((await (await call('name=Doe,+Jane&state=PA')).json()).query).toMatchObject({ family: 'Doe', given: 'Jane', state: 'PA' });
    expect((await (await call('specialty=cardio&near_zip=15213')).json()).query.near).toEqual({ zip: '15213', miles: 10 });
  });

  it('false flags are off', async () => {
    const { query } = await (await call('family=Doe&state=PA&exact=false&new_patients=0')).json();
    expect(query.exact).toBeUndefined();
    expect(query.newPatients).toBeUndefined();
  });

  it.each([
    ['', 'empty'], ['q=', 'empty'], ['family=Doe', 'needs_place'], ['state=PA', 'needs_more'], ['family=Doe&state=ZZ', 'bad_state'],
    ['zip=123', 'bad_zip'], ['specialty=cardio&near_zip=15213&miles=80', 'bad_miles'], ['specialty=cardio&near_zip=15213&miles=far', 'bad_miles'],
    ['family=Doe&state=PA&miles=5', 'bad_miles'], ['specialty=zzzz&state=PA', 'unknown_specialty'], ['family=Doe&state=PA&type=person', 'bad_type'],
    ['family=Doe&state=PA&exact=maybe', 'bad_flag'], ['q=Jane+Doe&name=Jane+Roe&state=PA', 'two_names'],
  ])('refuses %j with a 400, code %s, uncharged and with no source read', async (qs, code) => {
    const res = await call(qs);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe(code);
    expect(body.error).toMatch(/\.$/);
    expect(body.error).not.toContain('—');
    expect(Object.keys(body).sort()).toEqual(['code', 'error']);
    for (const f of [m.enforceRateLimit, m.queryBigQuery, m.legacyQuery, m.searchCmsPractitioners, m.getSuppressedNpis]) {
      expect(f).not.toHaveBeenCalled();
    }
  });

  it('all sources down is a 503, never an empty result', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.queryBigQuery.mockRejectedValue(new Error('quota exceeded'));
    m.searchCmsPractitioners.mockResolvedValue({ checked: false, npis: [], practitioners: [], more: false });
    for (const qs of ['q=Jane+Doe+PA', 'specialty=cardio&state=PA']) {
      const res = await call(qs);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error).toMatch(/could not be checked/);
      expect(body.hits).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('quota');
    }
    spy.mockRestore();
  });

  it('one source down still answers, and says so', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.queryBigQuery.mockRejectedValue(new Error('quota exceeded'));
    const res = await call('q=Jane+Doe+PA');
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect((await res.json()).sources).toMatchObject({ cms_live: 'checked', index: 'not_checked' });
  });

  it('an unreadable removal list fails the search', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.getSuppressedNpis.mockRejectedValue(new Error('list unreadable'));
    const res = await call('q=Jane+Doe+PA');
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect((await res.json()).hits).toBeUndefined();
    expect(m.queryBigQuery).not.toHaveBeenCalled();
  });

  it('a refused quota is passed on and nothing runs', async () => {
    m.enforceRateLimit.mockResolvedValue({ ok: false, response: new Response(null, { status: 429 }) });
    expect((await call('q=Jane+Doe+PA')).status).toBe(429);
    expect(m.queryBigQuery).not.toHaveBeenCalled();
  });
});

describe('an NPI in the box', () => {
  it('returns the profile exactly as ?npi= does, charged the same', async () => {
    m.getProviderProfile.mockResolvedValue({ status: 'ok', profile: { npi: IND } });
    const a = await (await call(`npi=${IND}`)).json();
    for (const qs of [`q=${IND}`, `q=+${IND}+`, `name=${IND}`]) expect(await (await call(qs)).json()).toEqual(a);
    expect(shape()).toEqual(Array(4).fill('provider/profile'));
    expect(m.getProviderProfile).toHaveBeenLastCalledWith(IND);
    expect(m.queryBigQuery).not.toHaveBeenCalled();
  });
});

describe('paths that keep the old answer', () => {
  it('org= returns the old shape', async () => {
    m.legacyQuery.mockResolvedValue([[{ id: 'x', npi: ORG, name: 'Example Clinic' }]]);
    const body = await (await call('org=Example+Clinic&type=organization&state=pa')).json();
    expect(body).toMatchObject({
      type: 'search', total_results: 1, source: 'cms_npd',
      query: { org: 'Example Clinic', state: 'PA', type: 'organization', limit: 20 },
      data: { organizations: [{ npi: ORG, name: 'Example Clinic' }] },
    });
    expect(shape()).toEqual(['npd/search:org-only']);
    expect(m.queryBigQuery).not.toHaveBeenCalled();
  });

  it('org= reads organizations and endpoints, and keeps empty practitioner and location lists', async () => {
    m.legacyQuery.mockResolvedValue([[{ id: 'x', npi: ORG, name: 'Example Clinic' }]]);
    const body = await (await call('org=Example+Clinic&state=PA')).json();
    expect(body.data.practitioners).toEqual([]);
    expect(body.data.organizations).toHaveLength(1);
    const sql = m.legacyQuery.mock.calls.map((c) => (c[0] as { query: string }).query);
    expect(sql.map((s) => /FROM \S+\.(\w+)/.exec(s)![1])).toEqual(['organization', 'endpoint']);
    expect(body.data.locations).toEqual([]);
    expect(shape()).toEqual(['npd/search:org']);
    m.legacyQuery.mockClear();
    expect((await (await call('org=Example+Clinic&state=PA&type=location')).json()).data).toEqual({ locations: [] });
    expect(m.legacyQuery).not.toHaveBeenCalled();
    expect((await (await call('org=Example+Clinic&state=PA&type=practitioner')).json()).data).toEqual({ practitioners: [] });
  });

  it('org= never reads the resource JSON, and says nothing about aliases', async () => {
    const body = await (await call('org=Example+Clinic&state=PA')).json();
    for (const [o] of m.legacyQuery.mock.calls) expect((o as { query: string }).query).not.toContain('resource');
    const [{ query, params }] = m.legacyQuery.mock.calls[0] as [{ query: string; params: Record<string, string> }];
    expect(query).toContain('LOWER(_name) LIKE LOWER(@orgName) AND _state = @state');
    expect(params).toEqual({ orgName: '%Example Clinic%', state: 'PA' });
    expect(body.search_scope_notes).toEqual([]);
  });

  it('npi= with type practitioner reads one NPI on the cluster key', async () => {
    m.legacyQuery.mockResolvedValue([[{ npi: IND, family_name: 'DOE' }]]);
    const body = await (await call(`npi=${IND}&type=practitioner&state=PA&name=Doe`)).json();
    expect(body.data.practitioners).toEqual([{ npi: IND, family_name: 'DOE' }]);
    const { query, params } = m.legacyQuery.mock.calls[0][0] as { query: string; params: Record<string, string> };
    expect(query).toContain('_npi = @npi');
    expect(params).toEqual({ npi: IND });
  });

  it.each([
    ['type=location&state=PA', 'npd/search:geo', 'locations'],
    ['type=location&name=Example', 'npd/search:name', 'locations'],
    ['type=endpoint&name=Example', 'npd/search:name', 'endpoints'],
    [`npi=${IND}&type=practitioner`, 'npd/search:npi', 'practitioners'],
    [`npi=${IND}&type=individual`, 'npd/search:npi', 'practitioners'],
    [`npi=${ORG}&type=organization`, 'npd/search:npi', 'organizations'],
  ])('%s', async (qs, charged, key) => {
    const body = await (await call(qs)).json();
    expect(body.type).toBe('search');
    expect(Object.keys(body.data)).toEqual([key]);
    expect(shape()).toEqual([charged]);
    expect(m.queryBigQuery).not.toHaveBeenCalled();
  });

  it('a location search with nothing to search for is still a 400', async () => {
    expect((await call('type=location')).status).toBe(400);
  });
});
