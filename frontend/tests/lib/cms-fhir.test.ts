import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  CMS_FHIR,
  clearCmsCache,
  fetchCmsRecord,
  resourceNpis,
  searchCmsPractitioners,
} from '@/lib/cms-fhir';

const IND = '1234567893';
const ORG = '1245319599';

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const notFound = () =>
  json({ resourceType: 'OperationOutcome', issue: [{ code: 'not-found' }] }, 404);

const practitioner = { resourceType: 'Practitioner', id: IND };
const bundle = (resources: unknown[], next = false) => ({
  resourceType: 'Bundle',
  entry: resources.map((resource) => ({ resource })),
  link: next ? [{ relation: 'next', url: 'x' }] : undefined,
});
const role = (extra: Record<string, unknown> = {}) => ({
  resourceType: 'PractitionerRole',
  practitioner: { reference: `Practitioner/${IND}` },
  organization: { reference: `Organization/${ORG}` },
  location: [{ reference: 'Location/loc-1' }],
  ...extra,
});

type Handler = (url: string) => Promise<Response>;
function mock(handler: Handler) {
  const calls: string[] = [];
  const impl = ((url: string) => {
    calls.push(url.replace(CMS_FHIR, ''));
    return handler(url.replace(CMS_FHIR, ''));
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const happy: Handler = (u) => {
  if (u.startsWith('/Practitioner/')) return json(practitioner);
  if (u.startsWith('/PractitionerRole?')) return json(bundle([role()]));
  if (u.startsWith('/Organization/')) return json({ resourceType: 'Organization', id: ORG });
  if (u.startsWith('/Location/')) return json({ resourceType: 'Location', id: 'loc-1' });
  return notFound();
};

beforeEach(() => clearCmsCache());
afterEach(() => vi.useRealTimers());

describe('fetchCmsRecord', () => {
  it('reads practitioner and roles in parallel', async () => {
    let release: (r: Response) => void = () => undefined;
    const gate = new Promise<Response>((r) => (release = r));
    const { impl, calls } = mock((u) => {
      if (u.startsWith('/Practitioner/')) return gate;
      if (u.startsWith('/PractitionerRole?')) return json(bundle([role()]));
      return happy(u);
    });
    const p = fetchCmsRecord(IND, undefined, impl);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    // Both round-1 reads are out before the practitioner answers; no round 2 yet.
    expect(calls).toEqual([
      `/Practitioner/Practitioner-${IND}`,
      `/PractitionerRole?practitioner=${IND}&_count=200`,
    ]);
    release(await json(practitioner));
    const rec = await p;
    expect(rec.checked && rec.found && rec.kind).toBe('individual');
    if (rec.checked && rec.found) {
      expect(rec.roles).toHaveLength(1);
      expect(rec.organizations).toHaveLength(1);
      expect(rec.locations).toHaveLength(1);
      expect(rec.partial).toBe(false);
    }
  });

  it('404 is found:false, 500 is checked:false', async () => {
    const nf = mock((u) => (u.startsWith('/Practitioner/') ? notFound() : u.startsWith('/PractitionerRole') ? json(bundle([])) : json(bundle([]))));
    expect(await fetchCmsRecord(IND, 'individual', nf.impl)).toMatchObject({ checked: true, found: false });
    clearCmsCache();
    const err = mock(() => json({}, 500));
    expect(await fetchCmsRecord(IND, undefined, err.impl)).toMatchObject({
      checked: false,
      reason: 'http_error',
    });
  });

  it('410 is not found; unparseable 200 and OperationOutcome 200 are http_error', async () => {
    const gone = mock((u) => (u.startsWith('/Practitioner/') ? json({}, 410) : json(bundle([]))));
    expect(await fetchCmsRecord(IND, 'individual', gone.impl)).toMatchObject({ checked: true, found: false });
    clearCmsCache();
    const junk = mock(() => Promise.resolve(new Response('<html>', { status: 200 })));
    expect(await fetchCmsRecord(IND, undefined, junk.impl)).toMatchObject({ checked: false, reason: 'http_error' });
    clearCmsCache();
    const oo = mock(() => json({ resourceType: 'OperationOutcome', issue: [] }));
    expect(await fetchCmsRecord(IND, undefined, oo.impl)).toMatchObject({ checked: false, reason: 'http_error' });
  });

  it('network failure is checked:false reason network', async () => {
    const { impl } = mock(() => Promise.reject(new TypeError('fetch failed')));
    expect(await fetchCmsRecord(IND, undefined, impl)).toMatchObject({ checked: false, reason: 'network' });
  });

  it('timeout is checked:false reason timeout', async () => {
    vi.useFakeTimers();
    const { impl } = mock(() => new Promise<Response>(() => undefined));
    const p = fetchCmsRecord(IND, undefined, impl);
    await vi.advanceTimersByTimeAsync(4001);
    expect(await p).toMatchObject({ checked: false, reason: 'timeout' });
  });

  it('round-2 failure sets partial and keeps the record', async () => {
    const { impl } = mock((u) => (u.startsWith('/Location/') ? json({}, 500) : happy(u)));
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(rec).toMatchObject({ checked: true, found: true, partial: true });
    if (rec.checked && rec.found) {
      expect(rec.locations).toEqual([]);
      expect(rec.organizations).toHaveLength(1);
    }
  });

  it('role search failure is found with roles [] and partial, cached briefly', async () => {
    vi.useFakeTimers();
    const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json({}, 500) : happy(u)));
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(rec).toMatchObject({ checked: true, found: true, roles: [], partial: true });
    await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Practitioner/'))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
    await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Practitioner/'))).toHaveLength(2);
  });

  it('a role bundle with a next link is partial', async () => {
    const { impl } = mock((u) => (u.startsWith('/PractitionerRole?') ? json(bundle([role()], true)) : happy(u)));
    expect(await fetchCmsRecord(IND, undefined, impl)).toMatchObject({ found: true, partial: true });
  });

  it('more than 25 distinct references reads 25 and is partial', async () => {
    const roles = Array.from({ length: 30 }, (_, i) =>
      role({ organization: undefined, location: [{ reference: `Location/l${i}` }] }),
    );
    const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json(bundle(roles)) : u.startsWith('/Location/') ? json({ resourceType: 'Location' }) : happy(u)));
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Location/'))).toHaveLength(25);
    expect(rec).toMatchObject({ found: true, partial: true });
  });

  it('distinct references are read once, including role endpoints', async () => {
    const roles = [role({ endpoint: [{ reference: 'Endpoint/e1' }] }), role({ endpoint: [{ reference: 'Endpoint/e1' }] })];
    const { impl, calls } = mock((u) =>
      u.startsWith('/PractitionerRole?') ? json(bundle(roles)) : u.startsWith('/Endpoint/') ? json({ resourceType: 'Endpoint', id: 'e1' }) : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Endpoint/'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('/Organization/'))).toHaveLength(1);
    if (rec.checked && rec.found) expect(rec.endpoints).toHaveLength(1);
  });

  it('falls back to Organization?identifier= when the practitioner is 404', async () => {
    const orgRes = {
      resourceType: 'Organization',
      id: ORG,
      identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: ORG }],
      endpoint: [{ reference: 'Endpoint/e9' }],
    };
    const { impl, calls } = mock((u) =>
      u.startsWith('/Practitioner/') ? notFound()
      : u.startsWith('/PractitionerRole?') ? json(bundle([]))
      : u.startsWith('/Organization?') ? json(bundle([orgRes]))
      : u.startsWith('/Endpoint/') ? json({ resourceType: 'Endpoint', id: 'e9' })
      : notFound(),
    );
    const rec = await fetchCmsRecord(ORG, undefined, impl);
    expect(calls).toContain(`/Organization?identifier=${ORG}`);
    expect(rec).toMatchObject({ checked: true, found: true, kind: 'organization', roles: [], partial: false });
    if (rec.checked && rec.found) expect(rec.endpoints).toHaveLength(1);
  });

  it('kindHint organization skips the practitioner read; individual hint does not fall back', async () => {
    const org = mock((u) => (u.startsWith('/Organization?') ? json(bundle([])) : notFound()));
    expect(await fetchCmsRecord(ORG, 'organization', org.impl)).toMatchObject({ checked: true, found: false });
    expect(org.calls).toEqual([`/Organization?identifier=${ORG}`]);
    clearCmsCache();
    const ind = mock((u) => (u.startsWith('/Practitioner/') ? notFound() : json(bundle([]))));
    await fetchCmsRecord(ORG, 'individual', ind.impl);
    expect(ind.calls.some((c) => c.startsWith('/Organization?'))).toBe(false);
  });

  it('an organization search result with a different NPI is not a match', async () => {
    const other = { resourceType: 'Organization', identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: '1234567893' }] };
    const { impl } = mock(() => json(bundle([other])));
    expect(await fetchCmsRecord(ORG, 'organization', impl)).toMatchObject({ checked: true, found: false });
  });

  it('unchecked results are not cached; checked results are', async () => {
    let fail = true;
    const { impl, calls } = mock((u) => (fail && u.startsWith('/Practitioner/') ? json({}, 500) : happy(u)));
    expect((await fetchCmsRecord(IND, undefined, impl)).checked).toBe(false);
    fail = false;
    expect((await fetchCmsRecord(IND, undefined, impl)).checked).toBe(true);
    const before = calls.length;
    expect((await fetchCmsRecord(IND, undefined, impl)).checked).toBe(true);
    expect(calls.length).toBe(before);
  });

  it('checked results expire after 6 hours', async () => {
    vi.useFakeTimers();
    const { impl, calls } = mock(happy);
    await fetchCmsRecord(IND, undefined, impl);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 + 1);
    await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Practitioner/'))).toHaveLength(2);
  });

  it('invalid NPI never fetches', async () => {
    const { impl, calls } = mock(happy);
    await expect(fetchCmsRecord('123', undefined, impl)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });
});

describe('searchCmsPractitioners', () => {
  const pr = (npi: string, system = 'http://hl7.org/fhir/sid/us-npi') => ({
    resourceType: 'Practitioner',
    identifier: [{ system, value: npi }],
  });

  it('returns NPIs under either NPI system URL and sends the filters', async () => {
    const { impl, calls } = mock(() =>
      json(bundle([pr(IND), pr(ORG, 'http://terminology.hl7.org/NamingSystem/npi'), pr(IND)])),
    );
    const out = await searchCmsPractitioners({ family: 'Test', given: 'Pat', state: 'PA' }, impl);
    expect(out).toEqual({ checked: true, npis: [IND, ORG] });
    expect(calls[0]).toContain('family=Test');
    expect(calls[0]).toContain('given=Pat');
    expect(calls[0]).toContain('address-state=PA');
  });

  it('never throws: failures are checked:false', async () => {
    const down = mock(() => Promise.reject(new Error('boom')));
    expect(await searchCmsPractitioners({ family: 'X' }, down.impl)).toEqual({ checked: false, npis: [] });
    const err = mock(() => json({}, 503));
    expect(await searchCmsPractitioners({ family: 'X' }, err.impl)).toEqual({ checked: false, npis: [] });
  });
});

describe('resourceNpis', () => {
  it('accepts a type-coded NPI with another system', () => {
    expect(
      resourceNpis({ identifier: [{ system: 'urn:x', value: IND, type: { coding: [{ code: 'NPI' }] } }, { system: 'urn:x', value: ORG }] }),
    ).toEqual([IND]);
  });
});

describe('fetch options', () => {
  it('every call, round 1, round 2 and search, passes cache no-store', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const impl = ((url: string, init?: RequestInit) => {
      inits.push(init);
      const u = url.replace(CMS_FHIR, '');
      if (u.startsWith('/Practitioner?')) return json(bundle([]));
      return happy(u);
    }) as unknown as typeof fetch;
    await fetchCmsRecord(IND, undefined, impl);
    await searchCmsPractitioners({ family: 'Test' }, impl);
    // practitioner + roles + organization + location + search
    expect(inits).toHaveLength(5);
    for (const init of inits) expect(init?.cache).toBe('no-store');
  });
});
