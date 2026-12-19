// @vitest-environment node
/**
 * The six provider tools through the real /api/mcp route: registration,
 * unit charging, removal screening before any outbound call, and the
 * endpoint reader's refusals. Every source is mocked; global fetch is a stub
 * that records each call, so "no fetch" is checked, not assumed.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const NPI = '1234567893';
const OTHER = '1111111112';
const INDEXED = 'https://fhir.example.org/r4';
const KEY = 'ainpi_test_0000000000000000000000000000';
const KEY_HASH = createHash('sha256').update(KEY).digest('hex');

const m = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  findUnique: vi.fn(),
  suppressed: vi.fn(),
  charge: vi.fn(),
  loadOrgIndex: vi.fn(),
  lookupExclusions: vi.fn(),
  fetchNppes: vi.fn(),
  queryPayer: vi.fn(),
  capGet: vi.fn(),
  capProbe: vi.fn(),
  enrollRead: vi.fn(),
}));

vi.mock('@/lib/prisma', () => {
  const client = {
    // update must return a promise: identify() chains .catch() on it.
    apiKey: { findUnique: m.findUnique, update: vi.fn(async () => ({})) },
    usageLedger: { update: vi.fn() },
    $queryRaw: m.queryRaw,
  };
  return { default: client, prisma: client };
});
vi.mock('@/lib/suppression', async (orig) => ({
  ...(await orig<typeof import('@/lib/suppression')>()),
  getSuppressedNpis: m.suppressed,
}));
vi.mock('@/lib/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/rate-limit')>()),
  enforceForCaller: m.charge,
}));
vi.mock('@/lib/org-index', () => ({ loadOrgIndex: m.loadOrgIndex }));
vi.mock('@/lib/exclusions-index', async (orig) => ({
  ...(await orig<typeof import('@/lib/exclusions-index')>()),
  lookupExclusions: m.lookupExclusions,
}));
vi.mock('@/lib/roster-sources', async (orig) => ({
  ...(await orig<typeof import('@/lib/roster-sources')>()),
  fetchNppes: m.fetchNppes,
}));
vi.mock('@/lib/payer-directories', async (orig) => ({
  ...(await orig<typeof import('@/lib/payer-directories')>()),
  queryPayer: m.queryPayer,
}));
vi.mock('@/lib/endpoint-capabilities', async (orig) => ({
  ...(await orig<typeof import('@/lib/endpoint-capabilities')>()),
  capabilityCache: { get: m.capGet, probe: m.capProbe, clear: vi.fn() },
}));

vi.mock('@/lib/provider-enrichment', async (orig) => ({
  ...(await orig<typeof import('@/lib/provider-enrichment')>()),
  lookupEnrollmentBatch: m.enrollRead,
}));

import { POST } from '@/app/api/mcp/route';
import { gzipSync } from 'zlib';
import { createEnrichmentReader } from '@/lib/provider-enrichment';
import { ENROLLMENT_FILES } from '@/lib/enrollment-answer';

const reading = {
  url: INDEXED,
  checked_at: '2026-12-18T12:00:00.000Z',
  metadata: { status: 'found', reason: null, http_status: 200, fhir_version: '4.0.1', software: null, security_services: [] },
  smart_configuration: { status: 'none', reason: 'not_published', http_status: 404, capabilities: [] },
};

const profile = (kind = 'individual') => ({
  npi: NPI,
  kind,
  record_source: { kind: 'live', fetched_at: '2026-12-18T11:00:00Z' },
  cms: { checked: true, fetched_at: '2026-12-18T11:00:00Z' },
  cms_page_url: 'https://directory.cms.gov/x',
  nppes: { checked: true, found: true, name: { first: 'JANE', last: 'ROE' } },
  affiliations_withheld: false,
  endpoints: [{ url: 'https://other.example.org/fhir', source: 'ndh', tier: 'deterministic' }],
  direct_addresses: [],
  record_check: {
    kind,
    checked_at: '2026-12-18T11:00:00Z',
    rows: [{ fact: 'license', verdict: 'problem', summary: 'Expired', detail: null, sources: [], fix_at: ['state_board'] }],
  },
});

let fetchMock: ReturnType<typeof vi.fn>;
function stub(res: (url: string) => Response | Promise<Response>) {
  fetchMock = vi.fn(async (url: string | URL | Request) => res(String(url)));
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.queryRaw.mockRejectedValue(new Error('no database in unit tests'));
  m.findUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
    where.keyHash === KEY_HASH ? { id: 'k1', tier: 'free', active: true, revokedAt: null, dailyUnitCap: null } : null);
  m.suppressed.mockResolvedValue(new Set<string>());
  m.charge.mockImplementation(async (caller: unknown, opts: { units?: number }) => ({ ok: true, caller, units: opts.units ?? 0 }));
  m.loadOrgIndex.mockResolvedValue({ index: { knownUrls: new Set([INDEXED]), ndhByNpi: new Map(), vendorByNpi: new Map() }, stale: false });
  m.lookupExclusions.mockImplementation(async () => ({
    checked: true,
    hits: [],
    generated_at: '2026-12-18T00:00:00Z',
    sources: { leie: { as_of: '2026-12-01', current: true }, sam: { as_of: '2026-12-17', current: true } },
  }));
  m.fetchNppes.mockResolvedValue(new Map());
  m.queryPayer.mockResolvedValue({ practitioners: [], status: 'not_found', httpStatus: 200 });
  m.capGet.mockReturnValue(null);
  m.capProbe.mockResolvedValue(reading);
  m.enrollRead.mockResolvedValue({ configured: true, checked: false });
  stub(() => Response.json({ type: 'provider_profile', data: profile() }));
});

function req(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://ainpi.dev/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-forwarded-for': '203.0.113.12',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function call(name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await POST(req({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }, headers));
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  const msg = JSON.parse(line ? line.slice(6) : text);
  const r = msg.result as { isError?: boolean; content: { text: string }[] };
  let out: Record<string, unknown> = {};
  try {
    out = JSON.parse(r.content[0].text);
  } catch {
    /* plain-text tool error */
  }
  return { isError: Boolean(r.isError), text: r.content[0].text, out };
}

const keyed = { 'x-api-key': KEY };
const searchCalls = () => fetchMock.mock.calls.map((c) => String(c[0]));

describe('registration', () => {
  it('lists all seven provider tools', async () => {
    const res = await POST(req({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const tools = JSON.parse(line!.slice(6)).result.tools as { name: string; description: string; annotations?: { title?: string } }[];
    const names = tools.map((t) => t.name);
    const seven = ['search_practitioners', 'check_exclusions', 'find_clinical_endpoints', 'get_endpoint_capabilities', 'get_record_issues', 'check_payer_directory_listing', 'check_medicare_enrollment'];
    for (const n of seven) expect(names).toContain(n);
    // No description or title vouches for a provider, and each names AINPI's independence.
    for (const t of tools.filter((x) => seven.includes(x.name))) {
      expect(`${t.description} ${t.annotations?.title ?? ''}`, t.name).not.toMatch(/\b(verified|clear|eligible|in network|in-network|covered)\b/i);
      expect(t.description, t.name).toMatch(/Not produced, reviewed or endorsed by CMS, HHS/);
    }
  });
});

describe('check_exclusions', () => {
  it('charges one unit per distinct NPI and reads the lists', async () => {
    const r = await call('check_exclusions', { npis: [NPI, OTHER, NPI] });
    expect(r.isError).toBe(false);
    expect(m.charge).toHaveBeenCalledWith(expect.anything(), { shape: 'mcp:exclusions', units: 2 });
    expect((r.out.results as unknown[]).length).toBe(2);
    expect(r.out.disclaimer).toMatch(/Independent research by AINPI/);
  });

  it('a refused charge is a tool error and reads nothing', async () => {
    m.charge.mockResolvedValueOnce({ ok: false, units: 1, response: Response.json({ error: 'Daily quota reached.' }, { status: 429 }) });
    const r = await call('check_exclusions', { npis: [NPI] });
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({ httpStatus: 429, error: 'Daily quota reached.' });
    expect(m.lookupExclusions).not.toHaveBeenCalled();
  });

  it('a removed NPI is never looked up, no outbound call is made, and both lists read not_checked', async () => {
    m.suppressed.mockResolvedValue(new Set([NPI]));
    const r = await call('check_exclusions', { npis: [NPI] });
    expect(m.lookupExclusions).not.toHaveBeenCalled();
    expect(m.fetchNppes).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    const one = (r.out.results as { leie: { status: string }; sam: { status: string } }[])[0];
    expect([one.leie.status, one.sam.status]).toEqual(['not_checked', 'not_checked']);
  });
});

describe('search_practitioners', () => {
  it('searches individuals through /api/npd/search and labels sources', async () => {
    stub(() => Response.json({
      type: 'provider_search',
      hits: [{ kind: 'individual', npi: NPI, display_name: 'JANE ROE', source: 'index', badges: [] }],
      sources: { index: 'checked', cms_live: 'not_used' },
    }));
    const r = await call('search_practitioners', { family: 'Roe', state: 'PA' });
    expect(r.isError).toBe(false);
    const u = new URL(searchCalls()[0]);
    expect(u.searchParams.get('type')).toBe('individual');
    expect((r.out.hits as { npi: string }[])[0].npi).toBe(NPI);
    expect(m.charge).not.toHaveBeenCalled();
  });

  it("returns the route's total_results, and refuses miles over 50", async () => {
    stub(() => Response.json({
      type: 'provider_search',
      total_results: 37,
      hits: [{ kind: 'individual', npi: NPI, display_name: 'JANE ROE', source: 'index', badges: [], excluded_by: [] }],
      sources: { index: 'checked', cms_live: 'not_used' },
    }));
    expect((await call('search_practitioners', { family: 'Roe', state: 'PA' })).out.total_results).toBe(37);
    fetchMock.mockClear();
    const far = await call('search_practitioners', { family: 'Roe', near_zip: '15213', miles: 60 });
    expect(far.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes a refusal through with its code', async () => {
    stub(() => Response.json({ error: 'Add a state or a ZIP code.', code: 'needs_place' }, { status: 400 }));
    const r = await call('search_practitioners', { family: 'Roe' });
    expect(r.isError).toBe(true);
    expect(r.out).toMatchObject({ searched: false, code: 'needs_place' });
  });

  it('a 503 is a tool error, not an empty result', async () => {
    stub(() => new Response('{}', { status: 503 }));
    const r = await call('search_practitioners', { family: 'Roe', state: 'PA' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/not an empty result/);
  });

  it('an NPI in the query goes to lookup_npi, with no search', async () => {
    const r = await call('search_practitioners', { q: NPI });
    expect(r.out.code).toBe('npi_in_search');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('profile tools', () => {
  it.each(['find_clinical_endpoints', 'get_record_issues', 'check_payer_directory_listing'])(
    '%s: a removed NPI answers as an unknown one, with no outbound call',
    async (tool) => {
      stub(() => Response.json({ type: 'provider_profile', data: null }));
      const unknown = await call(tool, { npi: OTHER });
      m.suppressed.mockResolvedValue(new Set([NPI]));
      fetchMock.mockClear();
      const removed = await call(tool, { npi: NPI });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(m.queryPayer).not.toHaveBeenCalled();
      expect(m.charge).not.toHaveBeenCalled();
      expect({ ...removed.out, npi: 'X' }).toEqual({ ...unknown.out, npi: 'X' });
      expect(removed.out.found).toBe(false);
    },
  );

  it('get_record_issues returns the problem rows from the profile', async () => {
    const r = await call('get_record_issues', { npi: NPI });
    expect(r.out.status).toBe('found');
    expect(searchCalls()).toEqual([`https://ainpi.dev/api/npd/search?npi=${NPI}`]);
  });

  it('a failed profile read is a tool error, never not found', async () => {
    stub(() => new Response('{}', { status: 502 }));
    const r = await call('find_clinical_endpoints', { npi: NPI });
    expect(r.isError).toBe(true);
    expect(r.text).not.toMatch(/"found": false/);
  });

  it('check_payer_directory_listing charges 10 units for an individual and asks each payer', async () => {
    const r = await call('check_payer_directory_listing', { npi: NPI });
    expect(m.charge).toHaveBeenCalledWith(expect.anything(), { shape: 'mcp:payer-directory', units: 10 });
    // Three NPI payers asked twice (with and without the us-npi system), Cigna once by name.
    expect(m.queryPayer).toHaveBeenCalledTimes(7);
    expect((r.out.results as { listing: string }[]).map((x) => x.listing)).toEqual(['not_listed', 'not_listed', 'not_listed', 'not_listed']);
  });

  it('check_payer_directory_listing charges nothing and calls no payer for an organization', async () => {
    stub(() => Response.json({ type: 'provider_profile', data: profile('organization') }));
    await call('check_payer_directory_listing', { npi: NPI });
    expect(m.charge).not.toHaveBeenCalled();
    expect(m.queryPayer).not.toHaveBeenCalled();
  });
});

describe('get_endpoint_capabilities', () => {
  it.each([
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/fhir',
    'http://fhir.example.org/r4',
    'https://fhir.example.org:8443/r4',
    'https://user:pw@fhir.example.org/r4',
  ])('refuses %s without loading the index or making any fetch', async (url) => {
    const r = await call('get_endpoint_capabilities', { url }, keyed);
    expect((r.out.sources as { reason: string }[])[0].reason).toBe('refused_address');
    expect(m.loadOrgIndex).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(m.capProbe).not.toHaveBeenCalled();
    expect(m.charge).not.toHaveBeenCalled();
  });

  it('refuses a URL outside the index without any fetch, even for a keyed caller', async () => {
    const r = await call('get_endpoint_capabilities', { url: 'https://attacker.example.net/fhir' }, keyed);
    expect((r.out.sources as { status: string; reason: string }[])[0]).toMatchObject({ status: 'not_checked', reason: 'not_in_index' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(m.capProbe).not.toHaveBeenCalled();
    expect(m.charge).not.toHaveBeenCalled();
  });

  it('an anonymous caller gets not_probed and no read', async () => {
    const r = await call('get_endpoint_capabilities', { url: INDEXED });
    expect((r.out.sources as { reason: string }[])[0].reason).toBe('not_probed');
    expect(m.capProbe).not.toHaveBeenCalled();
    expect(m.charge).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an anonymous caller gets a kept reading', async () => {
    m.capGet.mockReturnValue(reading);
    const r = await call('get_endpoint_capabilities', { url: `${INDEXED}/` });
    expect(r.out).toMatchObject({ read: 'cached', fhir_version: '4.0.1' });
    expect(m.capProbe).not.toHaveBeenCalled();
  });

  it('a keyed caller is charged 10 units and the endpoint is read live', async () => {
    const r = await call('get_endpoint_capabilities', { url: INDEXED }, keyed);
    expect(m.charge).toHaveBeenCalledWith(expect.objectContaining({ keyId: 'k1' }), { shape: 'mcp:endpoint-probe', units: 10 });
    expect(m.capProbe).toHaveBeenCalledWith(INDEXED);
    expect(r.out.read).toBe('live');
  });

  it('a URL on an NPI profile but not in the index is refused: the probe reads only the index', async () => {
    const r = await call('get_endpoint_capabilities', { url: 'https://other.example.org/fhir', npi: NPI }, keyed);
    expect((r.out.sources as { reason: string }[])[0].reason).toBe('not_in_index');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(m.capProbe).not.toHaveBeenCalled();
    expect(m.charge).not.toHaveBeenCalled();
  });

  it('the description states the 404 rule and that readings are kept per server instance', async () => {
    const res = await POST(req({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const t = (JSON.parse(line!.slice(6)).result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[])
      .find((x) => x.name === 'get_endpoint_capabilities')!;
    expect(t.description).toMatch(/404 or 410 is none/);
    expect(t.description).toMatch(/server instance/);
    expect(Object.keys(t.inputSchema.properties)).toEqual(['url']);
  });

  it('an unreadable index is not_checked, and nothing is read', async () => {
    m.loadOrgIndex.mockRejectedValue(new Error('cdn down'));
    const r = await call('get_endpoint_capabilities', { url: INDEXED }, keyed);
    expect((r.out.sources as { reason: string }[])[0].reason).toBe('index_unavailable');
    expect(m.capProbe).not.toHaveBeenCalled();
  });
});

describe('check_medicare_enrollment', () => {
  // A real reader over a fake R2, so the shard paths it asks for are observable.
  const ENV = { R2_ACCOUNT_ID: 'acct', R2_ENRICH_BUCKET: 'bkt', R2_ENRICH_RO_KEY_ID: 'kid', R2_ENRICH_RO_SECRET: 'sec' };
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const sources = Object.fromEntries(ENROLLMENT_FILES.map((k) => [k, { as_of: day, rows: 1, url: `https://files.test/${k}.csv` }]));
  const objects: Record<string, Buffer> = {
    '/bkt/enrichment/current.json': Buffer.from(JSON.stringify({ build: 'b1' })),
    '/bkt/enrichment/b1/manifest.json': Buffer.from(JSON.stringify({ sources })),
    [`/bkt/enrichment/b1/npi/${Number(NPI) % 3900}.json.gz`]: gzipSync(Buffer.from(JSON.stringify({ [NPI]: { dx: '2026-11-02', ar: 1 } }))),
    [`/bkt/enrichment/b1/npi/${Number(OTHER) % 3900}.json.gz`]: gzipSync(Buffer.from(JSON.stringify({}))),
  };
  let r2Paths: string[] = [];
  function realReader() {
    r2Paths = [];
    const f = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      r2Paths.push(path);
      const v = objects[path];
      return v ? new Response(new Uint8Array(v), { status: 200 }) : new Response('', { status: 404 });
    });
    const reader = createEnrichmentReader({ env: ENV, fetch: f as unknown as typeof fetch });
    m.enrollRead.mockImplementation(reader.enrollment);
  }
  const files = (out: Record<string, unknown>) => out.files as { file: string; status: string; reason: string | null; as_of: string | null; fact: unknown }[];

  it('charges one unit and answers file by file, with dates', async () => {
    realReader();
    const r = await call('check_medicare_enrollment', { npi: NPI });
    expect(r.isError).toBe(false);
    expect(m.charge).toHaveBeenCalledWith(expect.anything(), { shape: 'mcp:enrollment', units: 1 });
    const by = Object.fromEntries(files(r.out).map((f) => [f.file, f]));
    expect(Object.keys(by)).toEqual(ENROLLMENT_FILES);
    expect(by.deactivated).toMatchObject({ status: 'found', as_of: day, fact: { on_list: true, deactivation_date: '2026-11-02' } });
    expect(by.fiss_attending).toMatchObject({ status: 'found', as_of: day });
    expect(by.order_referring).toMatchObject({ status: 'none', as_of: day, fact: { on_list: false } });
    expect(r.out.build).toBe('b1');
    expect(r.out.disclaimer).toMatch(/Not produced, reviewed or endorsed by CMS, HHS/);
    // R2 only: no request to any other host.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a removed NPI is not looked up: no R2 read at all, every file not_checked, never none', async () => {
    m.suppressed.mockResolvedValue(new Set([NPI]));
    realReader();
    const removed = await call('check_medicare_enrollment', { npi: NPI });
    expect(removed.isError).toBe(false);
    expect(m.enrollRead).not.toHaveBeenCalled();
    expect(r2Paths).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    for (const f of files(removed.out)) expect(f).toMatchObject({ status: 'not_checked', reason: 'not_looked_up', as_of: null, fact: null });
    expect(removed.out.build).toBeNull();
    // Charged like any other NPI, so the cost does not tell a removed NPI apart.
    expect(m.charge).toHaveBeenCalledWith(expect.anything(), { shape: 'mcp:enrollment', units: 1 });
  });

  it('a failed R2 read is a result with every file not_checked, never none', async () => {
    m.enrollRead.mockResolvedValue({ configured: true, checked: false });
    const r = await call('check_medicare_enrollment', { npi: NPI });
    expect(r.isError).toBe(false);
    for (const f of files(r.out)) expect(f).toMatchObject({ status: 'not_checked', reason: 'source_unavailable', as_of: null, fact: null });
    m.enrollRead.mockRejectedValue(new Error('r2 down'));
    const thrown = await call('check_medicare_enrollment', { npi: NPI });
    for (const f of files(thrown.out)) expect(f.status).toBe('not_checked');
    m.enrollRead.mockResolvedValue({ configured: false });
    const unconfigured = await call('check_medicare_enrollment', { npi: NPI });
    for (const f of files(unconfigured.out)) expect(f.status).toBe('not_checked');
  });

  it('a bad check digit is refused before any charge or read', async () => {
    const r = await call('check_medicare_enrollment', { npi: '1234567890' });
    expect(r.isError).toBe(true);
    expect(m.charge).not.toHaveBeenCalled();
    expect(m.enrollRead).not.toHaveBeenCalled();
  });

  it('a refused charge reads nothing', async () => {
    m.charge.mockResolvedValueOnce({ ok: false, units: 1, response: Response.json({ error: 'Daily quota reached.' }, { status: 429 }) });
    const r = await call('check_medicare_enrollment', { npi: NPI });
    expect(r.isError).toBe(true);
    expect(m.enrollRead).not.toHaveBeenCalled();
    expect(m.suppressed).not.toHaveBeenCalled();
  });
});
