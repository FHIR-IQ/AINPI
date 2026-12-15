import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  CMS_FHIR,
  clearCmsCache,
  fetchCmsRecord,
  resourceNpis,
  searchCmsPractitioners,
} from '@/lib/cms-fhir';

const IND = '1234567893';
const ORG = '2000000002';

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

const ORG_RES = { resourceType: 'Organization', id: ORG };
const LOC_RES = { resourceType: 'Location', id: 'loc-1' };
const idsOf = (u: string) => decodeURIComponent(/_id=([^&]*)/.exec(u)?.[1] ?? '').split(',').filter(Boolean);

const happy: Handler = (u) => {
  if (u.startsWith('/Practitioner/')) return json(practitioner);
  if (u.startsWith('/PractitionerRole?')) {
    return json(bundle(u.includes('_include=') ? [role(), ORG_RES, LOC_RES] : [role()]));
  }
  if (u.startsWith('/Organization?_id=')) {
    return json(bundle(idsOf(u).map((id) => ({ resourceType: 'Organization', id }))));
  }
  if (u.startsWith('/Location?_id=')) {
    return json(bundle(idsOf(u).map((id) => ({ resourceType: 'Location', id }))));
  }
  return notFound();
};
const ROLE_URL = (npi: string) =>
  `/PractitionerRole?practitioner=${npi}&_count=200&_include=PractitionerRole:organization&_include=PractitionerRole:location`;

beforeEach(() => clearCmsCache());
afterEach(() => vi.useRealTimers());

describe('fetchCmsRecord', () => {
  it('reads practitioner and roles in parallel', async () => {
    let release: (r: Response) => void = () => undefined;
    const gate = new Promise<Response>((r) => (release = r));
    const { impl, calls } = mock((u) => {
      if (u.startsWith('/Practitioner/')) return gate;
      return happy(u);
    });
    const p = fetchCmsRecord(IND, undefined, impl);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    // Both round-1 reads are out before the practitioner answers.
    expect(calls).toEqual([`/Practitioner/Practitioner-${IND}`, ROLE_URL(IND)]);
    release(await json(practitioner));
    const rec = await p;
    expect(rec.checked && rec.found && rec.kind).toBe('individual');
    if (rec.checked && rec.found) {
      expect(rec.roles).toHaveLength(1);
      expect(rec.organizations).toHaveLength(1);
      expect(rec.locations).toHaveLength(1);
      expect(rec.partial).toBe(false);
    }
    // Included organization and location satisfy every reference: nothing else is read.
    expect(calls).toHaveLength(2);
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

  it('a failed batched read sets partial and keeps the record', async () => {
    const { impl } = mock((u) =>
      u.startsWith('/Location?') ? json({}, 500)
      : u.startsWith('/PractitionerRole?') ? json(bundle([role(), ORG_RES]))
      : happy(u),
    );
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

  it('a missing location triggers exactly one batched call', async () => {
    const roles = [role({ location: [{ reference: 'Location/loc-1' }, { reference: 'Location/loc-2' }] })];
    const { impl, calls } = mock((u) =>
      u.startsWith('/PractitionerRole?') ? json(bundle([...roles, ORG_RES, LOC_RES])) : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Location'))).toEqual(['/Location?_id=loc-2&_count=100']);
    expect(calls.filter((c) => c.startsWith('/Organization'))).toEqual([]);
    expect(calls).toHaveLength(3);
    if (rec.checked && rec.found) {
      expect(rec.locations.map((l) => l.id)).toEqual(['loc-1', 'loc-2']);
      expect(rec.partial).toBe(false);
    }
  });

  it('a referenced resource the server omits leaves partial true', async () => {
    const roles = [role({ location: [{ reference: 'Location/loc-1' }, { reference: 'Location/loc-2' }] })];
    const { impl } = mock((u) =>
      u.startsWith('/PractitionerRole?') ? json(bundle([...roles, ORG_RES, LOC_RES]))
      : u.startsWith('/Location?') ? json(bundle([]))
      : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(rec).toMatchObject({ found: true, partial: true });
    if (rec.checked && rec.found) expect(rec.locations.map((l) => l.id)).toEqual(['loc-1']);
  });

  it('more ids than two batches of 50 reads two batches and is partial', async () => {
    const roles = Array.from({ length: 120 }, (_, i) =>
      role({ organization: undefined, location: [{ reference: `Location/l${i}` }] }),
    );
    const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json(bundle(roles)) : happy(u)));
    const rec = await fetchCmsRecord(IND, undefined, impl);
    const batches = calls.filter((c) => c.startsWith('/Location?_id='));
    expect(batches).toHaveLength(2);
    expect(idsOf(batches[0])).toHaveLength(50);
    expect(idsOf(batches[1])).toHaveLength(50);
    expect(rec).toMatchObject({ found: true, partial: true });
    if (rec.checked && rec.found) expect(rec.locations).toHaveLength(100);
  });

  it('endpoints are read individually, deduplicated, capped at 10 and partial beyond', async () => {
    const eps = Array.from({ length: 12 }, (_, i) => ({ reference: `Endpoint/e${i}` }));
    const roles = [role({ endpoint: eps }), role({ endpoint: [{ reference: 'Endpoint/e0' }] })];
    const { impl, calls } = mock((u) =>
      u.startsWith('/PractitionerRole?') ? json(bundle([...roles, ORG_RES, LOC_RES]))
      : u.startsWith('/Endpoint/') ? json({ resourceType: 'Endpoint', id: decodeURIComponent(u.split('/')[2]) })
      : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Endpoint/'))).toHaveLength(10);
    expect(rec).toMatchObject({ found: true, partial: true });
    if (rec.checked && rec.found) expect(rec.endpoints).toHaveLength(10);
  });

  it('a few endpoints are all read and not partial', async () => {
    const roles = [role({ endpoint: [{ reference: 'Endpoint/e1' }] }), role({ endpoint: [{ reference: 'Endpoint/e1' }] })];
    const { impl, calls } = mock((u) =>
      u.startsWith('/PractitionerRole?') ? json(bundle([...roles, ORG_RES, LOC_RES]))
      : u.startsWith('/Endpoint/') ? json({ resourceType: 'Endpoint', id: 'e1' })
      : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.filter((c) => c.startsWith('/Endpoint/'))).toEqual(['/Endpoint/e1']);
    expect(rec).toMatchObject({ found: true, partial: false });
  });

  it('included resources nobody references are dropped', async () => {
    const { impl } = mock((u) =>
      u.startsWith('/PractitionerRole?')
        ? json(bundle([role(), ORG_RES, LOC_RES, { resourceType: 'Organization', id: 'stray' }, { resourceType: 'Location', id: 'stray-loc' }]))
        : happy(u),
    );
    const rec = await fetchCmsRecord(IND, undefined, impl);
    if (rec.checked && rec.found) {
      expect(rec.organizations.map((o) => o.id)).toEqual([ORG]);
      expect(rec.locations.map((l) => l.id)).toEqual(['loc-1']);
    } else throw new Error('expected a record');
  });

  it('an id with unsafe characters is not requested and makes the record partial', async () => {
    const roles = [role({ location: [{ reference: 'Location/loc-1' }, { reference: 'Location/bad id&x=1' }] })];
    const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json(bundle([...roles, ORG_RES, LOC_RES])) : happy(u)));
    const rec = await fetchCmsRecord(IND, undefined, impl);
    expect(calls.some((c) => c.includes('bad'))).toBe(false);
    expect(rec).toMatchObject({ found: true, partial: true });
  });

  it('ids are URL-encoded in batched reads', async () => {
    const roles = [role({ organization: undefined, location: [{ reference: 'Location/a.b-C' }, { reference: 'Location/d' }] })];
    const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json(bundle(roles)) : happy(u)));
    await fetchCmsRecord(IND, undefined, impl);
    expect(calls).toContain('/Location?_id=a.b-C,d&_count=100');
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

  describe('429 retry and include fallback', () => {
    it('429 then 200 succeeds and is not partial', async () => {
      vi.useFakeTimers();
      let n = 0;
      const { impl, calls } = mock((u) => {
        if (u.startsWith('/PractitionerRole?') && n++ === 0) return json({}, 429);
        return happy(u);
      });
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(800);
      const rec = await p;
      expect(rec).toMatchObject({ checked: true, found: true, partial: false });
      expect(calls.filter((c) => c.startsWith('/PractitionerRole?'))).toHaveLength(2);
    });

    it('the retry waits at least 500 ms and no more than 750 ms', async () => {
      vi.useFakeTimers();
      let n = 0;
      const { impl, calls } = mock((u) => (u.startsWith('/Practitioner/') && n++ === 0 ? json({}, 429) : happy(u)));
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(499);
      expect(calls.filter((c) => c.startsWith('/Practitioner/'))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(252);
      expect(calls.filter((c) => c.startsWith('/Practitioner/'))).toHaveLength(2);
      expect((await p).checked).toBe(true);
    });

    it('429 twice on the role search is partial with no roles; no third try', async () => {
      vi.useFakeTimers();
      const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json({}, 429) : happy(u)));
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toMatchObject({ checked: true, found: true, roles: [], partial: true });
      expect(calls.filter((c) => c.startsWith('/PractitionerRole?'))).toHaveLength(2);
    });

    it('429 twice on the practitioner read is unchecked', async () => {
      vi.useFakeTimers();
      const { impl } = mock((u) => (u.startsWith('/Practitioner/') ? json({}, 429) : happy(u)));
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toMatchObject({ checked: false, reason: 'http_error' });
    });

    it('429 twice on a batched read leaves partial', async () => {
      vi.useFakeTimers();
      const { impl } = mock((u) =>
        u.startsWith('/Location?') ? json({}, 429)
        : u.startsWith('/PractitionerRole?') ? json(bundle([role(), ORG_RES]))
        : happy(u),
      );
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toMatchObject({ found: true, partial: true });
    });

    it('500 is not retried', async () => {
      const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json({}, 500) : happy(u)));
      await fetchCmsRecord(IND, undefined, impl);
      expect(calls.filter((c) => c.startsWith('/PractitionerRole?'))).toHaveLength(1);
    });

    it('the 4 s limit applies to each attempt', async () => {
      vi.useFakeTimers();
      let n = 0;
      const { impl } = mock((u) => {
        if (u.startsWith('/Practitioner/')) {
          return n++ === 0 ? json({}, 429) : new Promise<Response>(() => undefined);
        }
        return happy(u);
      });
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(750 + 4001);
      expect(await p).toMatchObject({ checked: false, reason: 'timeout' });
    });

    it('400 on the includes falls back to the plain search and batched reads', async () => {
      const { impl, calls } = mock((u) => (u.includes('_include=') ? json({}, 400) : happy(u)));
      const rec = await fetchCmsRecord(IND, undefined, impl);
      const roleCalls = calls.filter((c) => c.startsWith('/PractitionerRole?'));
      expect(roleCalls).toEqual([ROLE_URL(IND), `/PractitionerRole?practitioner=${IND}&_count=200`]);
      expect(calls).toContain(`/Organization?_id=${ORG}&_count=100`);
      expect(calls).toContain('/Location?_id=loc-1&_count=100');
      expect(rec).toMatchObject({ found: true, partial: false });
    });

    it('5xx, timeout and 429 on the includes do not fall back', async () => {
      for (const status of [500, 503]) {
        clearCmsCache();
        const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? json({}, status) : happy(u)));
        await fetchCmsRecord(IND, undefined, impl);
        expect(calls.filter((c) => c.startsWith('/PractitionerRole?'))).toHaveLength(1);
      }
      clearCmsCache();
      vi.useFakeTimers();
      const { impl, calls } = mock((u) => (u.startsWith('/PractitionerRole?') ? new Promise<Response>(() => undefined) : happy(u)));
      const p = fetchCmsRecord(IND, undefined, impl);
      await vi.advanceTimersByTimeAsync(4001);
      await p;
      expect(calls.filter((c) => c.startsWith('/PractitionerRole?'))).toHaveLength(1);
    });
  });

  describe('one 8 second limit for the whole record', () => {
    const after = (ms: number, r: () => Promise<Response>) =>
      new Promise<Response>((resolve) => setTimeout(() => resolve(r()), ms));
    const never = () => new Promise<Response>(() => undefined);
    /** Like `mock`, and keeps each request's abort signal. */
    function mockSignals(handler: Handler) {
      const signals: AbortSignal[] = [];
      const { impl, calls } = mock(handler);
      const wrapped = ((u: string, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return impl(u, init);
      }) as unknown as typeof fetch;
      return { impl: wrapped, calls, signals };
    }
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0);
    });
    afterEach(() => vi.restoreAllMocks());

    it('a main record that was read comes back partial, and the open request is ended', async () => {
      let n = 0;
      const { impl, calls, signals } = mockSignals((u) => {
        // Refused at 3.9 s, tried again at 4.4 s: alone that could run to 8.4 s.
        if (u.startsWith('/PractitionerRole?')) return n++ === 0 ? after(3900, () => json({}, 429)) : never();
        return happy(u);
      });
      let rec: unknown;
      void fetchCmsRecord(IND, undefined, impl).then((r) => (rec = r));
      await vi.advanceTimersByTimeAsync(7999);
      expect(rec).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(rec).toMatchObject({ checked: true, found: true, partial: true, roles: [] });
      expect(signals[signals.length - 1].aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      const before = calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toHaveLength(before);
    });

    it('no main record by then is unchecked for a timeout', async () => {
      let n = 0;
      const { impl, calls, signals } = mockSignals((u) => {
        if (u.startsWith('/Practitioner/')) return n++ === 0 ? after(3900, () => json({}, 429)) : never();
        return happy(u);
      });
      let rec: unknown;
      void fetchCmsRecord(IND, undefined, impl).then((r) => (rec = r));
      await vi.advanceTimersByTimeAsync(7999);
      expect(rec).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(rec).toMatchObject({ checked: false, reason: 'timeout' });
      expect(signals[signals.length - 1].aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      const before = calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toHaveLength(before);
    });

    it('a wait before a retry ends with the limit, and the retry is not sent', async () => {
      const { impl, calls } = mockSignals((u) => {
        if (u.includes('_include=')) return after(3900, () => json({}, 400));
        if (u.startsWith('/PractitionerRole?')) return after(3800, () => json(bundle([role(), LOC_RES])));
        if (u.startsWith('/Organization?_id=')) return json({}, 429); // 7.7 s; the retry would go at 8.2 s
        return happy(u);
      });
      let rec: unknown;
      void fetchCmsRecord(IND, undefined, impl).then((r) => (rec = r));
      await vi.advanceTimersByTimeAsync(8000);
      expect(rec).toMatchObject({ found: true, partial: true, organizations: [] });
      expect((rec as { roles: unknown[]; locations: unknown[] }).roles).toHaveLength(1);
      expect((rec as { locations: unknown[] }).locations).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls.filter((c) => c.startsWith('/Organization?_id='))).toHaveLength(1);
    });

    it('the limit covers the organization search that follows a missing practitioner', async () => {
      let n = 0;
      const { impl } = mockSignals((u) => {
        if (u.startsWith('/Practitioner/')) return after(3900, notFound);
        if (u.startsWith('/Organization?')) return n++ === 0 ? after(3000, () => json({}, 429)) : never();
        return json(bundle([]));
      });
      let rec: unknown;
      void fetchCmsRecord(ORG, undefined, impl).then((r) => (rec = r));
      await vi.advanceTimersByTimeAsync(8000);
      expect(rec).toMatchObject({ checked: false, reason: 'timeout' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a quick answer leaves no timer running', async () => {
      const { impl } = mockSignals(happy);
      expect(await fetchCmsRecord(IND, undefined, impl)).toMatchObject({ found: true, partial: false });
      expect(vi.getTimerCount()).toBe(0);
    });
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
    expect(out).toMatchObject({ checked: true, npis: [IND, ORG] });
    expect(calls[0]).toContain('family=Test');
    expect(calls[0]).toContain('given=Pat');
    expect(calls[0]).toContain('address-state=PA');
  });

  it('never throws: failures are checked:false', async () => {
    const down = mock(() => Promise.reject(new Error('boom')));
    const none = { checked: false, npis: [], practitioners: [], more: false };
    expect(await searchCmsPractitioners({ family: 'X' }, down.impl)).toEqual(none);
    const err = mock(() => json({}, 503));
    expect(await searchCmsPractitioners({ family: 'X' }, err.impl)).toEqual(none);
  });

  const full = {
    ...pr(IND),
    active: true,
    name: [
      { use: 'old', family: 'Roe', given: ['Jane'] },
      { use: 'official', family: 'Doe', given: ['Jane', 'Q'] },
    ],
    address: [
      { use: 'billing', city: 'HOBOKEN', state: 'NJ', postalCode: '07030' },
      { type: 'physical', city: 'PITTSBURGH', state: 'PA', postalCode: '152131234' },
    ],
    qualification: [
      { code: { coding: [{ system: 'http://nucc.org/provider-taxonomy', code: '207Q00000X', display: 'x' }] } },
      { code: { coding: [{ system: 'https://example.org/CodeSystem/Credentials', code: 'MD' }] } },
      { code: { coding: [{ system: 'http://nucc.org/provider-taxonomy', code: '207Q00000X' }] } },
    ],
  };

  it('parses each practitioner: picked name, place in the searched state, codes, credentials, active', async () => {
    const { impl } = mock(() => json(bundle([full])));
    const out = await searchCmsPractitioners({ family: 'Doe', state: 'PA' }, impl);
    expect(out.practitioners).toEqual([
      {
        npi: IND, display_name: 'Jane Q Doe', family: 'Doe', given: 'Jane', city: 'PITTSBURGH', state: 'PA', zip5: '15213',
        taxonomy_codes: ['207Q00000X'], credentials: ['MD'], active: true,
      },
    ]);
    expect(out.more).toBe(false);
  });

  it('prefers the address in the searched state, and says when the server holds more', async () => {
    const { impl } = mock(() => json(bundle([full], true)));
    const out = await searchCmsPractitioners({ family: 'Doe', state: 'NJ' }, impl);
    expect(out.practitioners[0]).toMatchObject({ city: 'HOBOKEN', state: 'NJ', zip5: '07030' });
    expect(out.more).toBe(true);
  });

  it('an abort ends the call: the open request is cancelled and a 429 is not retried', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const hang = ((_u: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;
    const open = new AbortController();
    const p = searchCmsPractitioners({ family: 'Doe' }, hang, open.signal);
    open.abort();
    expect((await p).checked).toBe(false);
    expect(signals[0]?.aborted).toBe(true);

    vi.useFakeTimers();
    const busy = mock(() => json({}, 429));
    const waiting = new AbortController();
    const p2 = searchCmsPractitioners({ family: 'Doe' }, busy.impl, waiting.signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(1);
    waiting.abort();
    // The wait before the retry ends with the call; no timer is left running.
    expect(vi.getTimerCount()).toBe(0);
    expect((await p2).checked).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(busy.calls).toHaveLength(1);
    vi.useRealTimers();
  });

  it('a bare record parses to empty fields, not a throw', async () => {
    const { impl } = mock(() => json(bundle([{ ...pr(IND), name: 'x', address: [null], qualification: [{}, 3] }])));
    const out = await searchCmsPractitioners({ family: 'Doe', state: 'PA' }, impl);
    expect(out.practitioners).toEqual([
      { npi: IND, display_name: '', family: null, given: null, city: null, state: null, zip5: null, taxonomy_codes: [], credentials: [], active: null },
    ]);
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
  it('every call, round 1, batched read and search, passes cache no-store', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const impl = ((url: string, init?: RequestInit) => {
      inits.push(init);
      const u = url.replace(CMS_FHIR, '');
      if (u.startsWith('/Practitioner?')) return json(bundle([]));
      if (u.startsWith('/PractitionerRole?')) return json(bundle([role(), ORG_RES]));
      return happy(u);
    }) as unknown as typeof fetch;
    await fetchCmsRecord(IND, undefined, impl);
    await searchCmsPractitioners({ family: 'Test' }, impl);
    // practitioner + roles + location batch + search
    expect(inits).toHaveLength(4);
    for (const init of inits) expect(init?.cache).toBe('no-store');
  });
});
