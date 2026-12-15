import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  CMS_FHIR,
  cachedCmsRecord,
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

// ---- an organization, its people and its locations ----
const ORG_ID = `Organization-${ORG}`;
const P2 = '1234567802';
const orgRes = (extra: Record<string, unknown> = {}) => ({
  resourceType: 'Organization',
  id: ORG_ID,
  identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: ORG }],
  endpoint: [{ reference: 'Endpoint/e9' }],
  ...extra,
});
const person = (npi: string, family: string, extra: Record<string, unknown> = {}) => ({
  resourceType: 'Practitioner',
  id: npi,
  identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: npi }],
  name: [{ use: 'official', family, given: ['PAT', 'Q'] }],
  ...extra,
});
const staffRole = (id: string, extra: Record<string, unknown> = {}) => ({
  resourceType: 'PractitionerRole',
  active: true,
  practitioner: { reference: `Practitioner/${id}` },
  organization: { reference: `Organization/${ORG_ID}` },
  ...extra,
});
const spec = (code: string, display?: string) => [{ coding: [{ system: 'http://nucc.org/provider-taxonomy', code, display }] }];
const ROLES_PAGE = `/PractitionerRole?organization=${ORG_ID}&_count=100&_include=PractitionerRole:practitioner`;
const ROLES_COUNT = `/PractitionerRole?organization=${ORG_ID}&_summary=count`;
const LOCS_PAGE = `/Location?organization=${ORG_ID}&_count=100`;
const LOCS_COUNT = `/Location?organization=${ORG_ID}&_summary=count`;
function orgApi(o: {
  org?: Record<string, unknown>;
  roles?: () => Promise<Response>;
  locations?: () => Promise<Response>;
  rolesTotal?: () => Promise<Response>;
  locationsTotal?: () => Promise<Response>;
}): Handler {
  return (u) => {
    if (u.startsWith('/Organization?identifier=')) return json(bundle([o.org ?? orgRes()]));
    if (u.startsWith('/PractitionerRole?practitioner=')) return json(bundle([]));
    if (u === ROLES_COUNT) return (o.rolesTotal ?? (() => json({ resourceType: 'Bundle', total: 658 })))();
    if (u === LOCS_COUNT) return (o.locationsTotal ?? (() => json({ resourceType: 'Bundle', total: 293 })))();
    if (u === ROLES_PAGE) return (o.roles ?? (() => json(bundle([]))))();
    if (u === LOCS_PAGE) return (o.locations ?? (() => json(bundle([]))))();
    return notFound();
  };
}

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
    if (rec.checked && rec.found && rec.kind === 'individual') {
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
    if (rec.checked && rec.found && rec.kind === 'individual') {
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
    if (rec.checked && rec.found && rec.kind === 'individual') {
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
    if (rec.checked && rec.found && rec.kind === 'individual') expect(rec.locations.map((l) => l.id)).toEqual(['loc-1']);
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
    if (rec.checked && rec.found && rec.kind === 'individual') expect(rec.locations).toHaveLength(100);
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
    if (rec.checked && rec.found && rec.kind === 'individual') expect(rec.endpoints).toHaveLength(10);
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
    if (rec.checked && rec.found && rec.kind === 'individual') {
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
    const { impl, calls } = mock(orgApi({}));
    const rec = await fetchCmsRecord(ORG, undefined, impl);
    expect(calls).toContain(`/Organization?identifier=${ORG}`);
    expect(rec).toMatchObject({ checked: true, found: true, kind: 'organization', partial: false });
  });

  it('kindHint organization skips the practitioner read; individual hint does not fall back', async () => {
    const org = mock((u) => (u.startsWith('/Organization?') ? json(bundle([])) : notFound()));
    expect(await fetchCmsRecord(ORG, 'organization', org.impl)).toMatchObject({ checked: true, found: false });
    expect(org.calls[0]).toBe(`/Organization?identifier=${ORG}`);
    clearCmsCache();
    const found = mock(orgApi({}));
    await fetchCmsRecord(ORG, 'organization', found.impl);
    expect(found.calls.some((c) => c.startsWith('/Practitioner/'))).toBe(false);
    clearCmsCache();
    const ind = mock((u) => (u.startsWith('/Practitioner/') ? notFound() : json(bundle([]))));
    await fetchCmsRecord(ORG, 'individual', ind.impl);
    expect(ind.calls.some((c) => c.startsWith('/Organization?'))).toBe(false);
  });

  it('an organization search that finds nothing reads the practitioner before saying not found', async () => {
    const { impl, calls } = mock((u) => (u.startsWith('/Organization?identifier=') ? json(bundle([])) : happy(u)));
    expect(await fetchCmsRecord(IND, 'organization', impl)).toMatchObject({ checked: true, found: true, kind: 'individual' });
    expect(calls.slice(0, 2)).toEqual([`/Organization?identifier=${IND}`, `/Practitioner/Practitioner-${IND}`]);
    clearCmsCache();
    // Not found needs both answers: a practitioner read that failed leaves the NPI unchecked.
    const down = mock((u) => (u.startsWith('/Organization?identifier=') ? json(bundle([])) : json({}, 500)));
    expect(await fetchCmsRecord(IND, 'organization', down.impl)).toMatchObject({ checked: false, reason: 'http_error' });
  });

  describe('what was read of a person', () => {
    const readInd = async (handler: Handler) => {
      const rec = await fetchCmsRecord(IND, undefined, mock(handler).impl);
      if (!(rec.checked && rec.found && rec.kind === 'individual')) throw new Error('expected a person');
      return { roles: rec.roles_read, locations: rec.locations_read, partial: rec.partial };
    };
    const roles = (r: () => Promise<Response>): Handler => (u) => (u.startsWith('/PractitionerRole?') ? r() : happy(u));
    const two = role({ location: [{ reference: 'Location/loc-1' }, { reference: 'Location/loc-2' }] });

    it('whole lists are whole, also when there are none', async () => {
      expect(await readInd(happy)).toEqual({ roles: 'whole', locations: 'whole', partial: false });
      clearCmsCache();
      expect(await readInd(roles(() => json(bundle([]))))).toEqual({ roles: 'whole', locations: 'whole', partial: false });
    });

    it('a failed role search leaves roles and locations unread', async () => {
      expect(await readInd(roles(() => json({}, 500)))).toEqual({ roles: 'unread', locations: 'unread', partial: true });
    });

    it('a 200 that is not a list of roles is a failed search', async () => {
      expect(await readInd(roles(() => json({ message: 'ok' })))).toEqual({ roles: 'unread', locations: 'unread', partial: true });
    });

    it('a longer role list is read in part, and so are its locations', async () => {
      expect(await readInd(roles(() => json(bundle([role(), ORG_RES, LOC_RES], true))))).toEqual({ roles: 'part', locations: 'part', partial: true });
    });

    it('a failed location batch leaves the locations read in part, or unread when none came', async () => {
      const noBatch = (list: unknown[]): Handler => (u) =>
        u.startsWith('/Location?') ? json({}, 500) : u.startsWith('/PractitionerRole?') ? json(bundle(list)) : happy(u);
      expect(await readInd(noBatch([two, ORG_RES, LOC_RES]))).toEqual({ roles: 'whole', locations: 'part', partial: true });
      clearCmsCache();
      expect(await readInd(noBatch([two, ORG_RES]))).toEqual({ roles: 'whole', locations: 'unread', partial: true });
    });

    it('a location id that could not be requested counts as missing; a missing organization does not', async () => {
      const bad = role({ location: [{ reference: 'Location/loc-1' }, { reference: 'Location/a b' }] });
      expect((await readInd(roles(() => json(bundle([bad, ORG_RES, LOC_RES]))))).locations).toBe('part');
      clearCmsCache();
      const noOrg: Handler = (u) => (u.startsWith('/Organization?_id=') ? json({}, 500) : roles(() => json(bundle([role(), LOC_RES])))(u));
      expect(await readInd(noOrg)).toEqual({ roles: 'whole', locations: 'whole', partial: true });
    });

    it('the limit passing after the main record leaves both unread', async () => {
      vi.useFakeTimers();
      const p = readInd(roles(() => new Promise<Response>(() => undefined)));
      await vi.advanceTimersByTimeAsync(8000);
      expect(await p).toEqual({ roles: 'unread', locations: 'unread', partial: true });
    });
  });

  describe('one cache entry for one NPI', () => {
    it('a call without a hint reuses what a hinted call read, and the other way round', async () => {
      const a = mock(orgApi({ roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')], true)) }));
      const hinted = await fetchCmsRecord(ORG, 'organization', a.impl);
      const n = a.calls.length;
      expect(await fetchCmsRecord(ORG, undefined, a.impl)).toBe(hinted);
      expect(cachedCmsRecord(ORG)).toBe(hinted);
      expect(a.calls).toHaveLength(n);
      clearCmsCache();
      expect(cachedCmsRecord(ORG)).toBeUndefined();
      const plain = await fetchCmsRecord(ORG, undefined, a.impl);
      expect(await fetchCmsRecord(ORG, 'organization', a.impl)).toBe(plain);
    });

    it('a longer list read without its count is kept only briefly, so the count can follow', async () => {
      vi.useFakeTimers();
      const { impl } = mock(orgApi({ roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')], true)) }));
      expect(await fetchCmsRecord(ORG, undefined, impl)).toMatchObject({ staff: { total: null }, partial: false });
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
      expect(await fetchCmsRecord(ORG, 'organization', impl)).toMatchObject({ staff: { total: 658 } });
    });

    it('a person-only lookup that finds nothing does not answer for the NPI', async () => {
      await fetchCmsRecord(ORG, 'individual', mock(() => notFound()).impl);
      expect(cachedCmsRecord(ORG)).toBeUndefined();
    });
  });

  describe('several organizations for one NPI', () => {
    const npiId = (value: string) => ({ system: 'http://hl7.org/fhir/sid/us-npi', value });
    const named = (id: string, name: string, npis: string[]) => ({ resourceType: 'Organization', id, name, identifier: npis.map(npiId) });
    const group = named('a1b2c3d4-0000-4000-8000-000000000001', 'GROUP', [ORG, '2000000010', '2000000028']);
    const pair = named('a1b2c3d4-0000-4000-8000-000000000002', 'PAIR', [ORG, '2000000010']);
    const pick = async (orgs: unknown[]) => {
      clearCmsCache();
      const rec = await fetchCmsRecord(ORG, 'organization', mock((u) => (u.startsWith('/Organization?identifier=') ? json(bundle(orgs)) : json(bundle([])))).impl);
      return rec.checked && rec.found ? rec.resource.name : null;
    };
    it.each([ORG, `Organization-${ORG}`])('takes the one whose id is %s, wherever it is listed', async (id) => {
      expect(await pick([group, pair, named(id, 'OWN', [ORG, '2000000010', '2000000028', '2000000036'])])).toBe('OWN');
    });
    it('else the one that lists the fewest NPIs, else the first', async () => {
      expect(await pick([group, pair])).toBe('PAIR');
      expect(await pick([pair, { ...pair, name: 'SECOND' }])).toBe('PAIR');
    });
  });

  it('an organization search result with a different NPI is not a match', async () => {
    const other = { resourceType: 'Organization', identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: '1234567893' }] };
    const { impl } = mock((u) => (u.startsWith('/Practitioner/') ? notFound() : json(bundle([other]))));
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

  describe('an organization record', () => {
    const read = async (handler: Handler, hint: 'organization' | 'none' = 'organization') => {
      const m = mock(handler);
      const rec = await fetchCmsRecord(ORG, hint === 'none' ? undefined : hint, m.impl);
      if (!(rec.checked && rec.found && rec.kind === 'organization')) throw new Error('expected an organization');
      return { rec, calls: m.calls };
    };

    it('whole lists take three reads: no count, and no endpoint read', async () => {
      const { rec, calls } = await read(orgApi({
        roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')])),
        locations: () => json(bundle([LOC_RES])),
      }));
      expect(calls[0]).toBe(`/Organization?identifier=${ORG}`);
      expect([...calls].sort()).toEqual([`/Organization?identifier=${ORG}`, ROLES_PAGE, LOCS_PAGE].sort());
      expect(rec.staff).toMatchObject({ checked: true, complete: true, total: 1 });
      expect(rec.locations).toEqual({ checked: true, complete: true, total: 1, items: [LOC_RES] });
      expect(rec.partial).toBe(false);
    });

    it('longer lists take five reads, with the totals CMS counts, and are not partial', async () => {
      const { rec, calls } = await read(orgApi({
        roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')], true)),
        locations: () => json(bundle([LOC_RES], true)),
      }));
      expect(calls).toHaveLength(5);
      expect(calls).toContain(ROLES_COUNT);
      expect(calls).toContain(LOCS_COUNT);
      expect(rec.staff).toMatchObject({ checked: true, complete: false, total: 658 });
      expect(rec.locations).toMatchObject({ checked: true, complete: false, total: 293 });
      expect(rec.partial).toBe(false);
    });

    it('without a kind hint two reads go to the practitioner, so the counts are left out', async () => {
      const { rec, calls } = await read(orgApi({
        roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')], true)),
        locations: () => json(bundle([LOC_RES], true)),
      }), 'none');
      expect(calls).toHaveLength(5);
      expect(rec.staff).toMatchObject({ checked: true, complete: false, total: null });
      expect(rec.locations).toMatchObject({ checked: true, complete: false, total: null });
      expect(rec.partial).toBe(false);
    });

    it('people are distinct by NPI, active before inactive, with the specialty of their active roles', async () => {
      const { rec } = await read(orgApi({
        roles: () => json(bundle([
          staffRole(P2, { active: false, specialty: spec('363L00000X', 'Nurse Practitioner') }),
          staffRole(IND, { active: false, specialty: spec('207R00000X') }),
          staffRole(`Practitioner-${IND}`, { specialty: spec('207Q00000X', 'Family Medicine') }),
          staffRole(IND, { specialty: spec('207Q00000X', 'Family Medicine') }),
          person(IND, 'DOE'),
          person(P2, 'ROE'),
        ])),
      }));
      expect(rec.staff.total).toBe(2);
      expect(rec.staff.items.map(({ npi, name, active, specialties }) => ({ npi, name, active, specialties }))).toEqual([
        { npi: IND, name: 'PAT Q DOE', active: true, specialties: [{ code: '207Q00000X', display: 'Family Medicine' }] },
        { npi: P2, name: 'PAT Q ROE', active: false, specialties: [{ code: '363L00000X', display: 'Nurse Practitioner' }] },
      ]);
    });

    it('a person without an NPI is kept without one; a person CMS did not return is known by the reference', async () => {
      const { rec } = await read(orgApi({
        roles: () => json(bundle([
          staffRole('uuid-1'),
          staffRole(IND),
          { resourceType: 'PractitionerRole', active: true },
          { resourceType: 'Practitioner', id: 'uuid-1', name: [{ family: 'ROE', given: ['SAM'] }] },
        ])),
      }));
      expect(rec.staff.items.map((p) => [p.npi, p.name])).toEqual([[null, 'SAM ROE'], [IND, null]]);
      expect(rec.staff.total).toBe(2);
    });

    it('a role whose person CMS did not return and no NPI identifies leaves the list incomplete, and is not listed', async () => {
      for (const ref of [{ reference: 'Practitioner/uuid-9' }, { reference: 'Practitioner/uuid-9', display: 'Sam Roe' }, { display: 'Sam Roe' }]) {
        clearCmsCache();
        const { rec } = await read(orgApi({ roles: () => json(bundle([staffRole(IND), person(IND, 'DOE'), staffRole('x', { practitioner: ref })])) }));
        expect(rec.staff).toMatchObject({ checked: true, complete: false, total: null });
        expect(rec.staff.items.map((p) => p.npi)).toEqual([IND]);
        expect(rec.partial).toBe(true);
      }
      // A reference that carries the NPI itself identifies the person.
      clearCmsCache();
      const byNumber = { identifier: { system: 'http://hl7.org/fhir/sid/us-npi', value: P2 }, display: 'Sam Roe' };
      const { rec } = await read(orgApi({ roles: () => json(bundle([staffRole('x', { practitioner: byNumber })])) }));
      expect(rec.staff).toMatchObject({ complete: true, total: 1 });
      expect(rec.staff.items[0]).toMatchObject({ npi: P2, name: 'Sam Roe' });
    });

    it('a 200 that is not a list is a list that was not read, and no proof that the organization is missing', async () => {
      const { rec } = await read(orgApi({ roles: () => json({}), locations: () => json({ resourceType: 'Location' }) }));
      expect(rec.staff).toEqual({ checked: false, complete: false, total: null, items: [] });
      expect(rec.locations).toEqual({ checked: false, complete: false, total: null, items: [] });
      expect(rec.partial).toBe(true);
      clearCmsCache();
      expect(await fetchCmsRecord(ORG, 'organization', mock(() => json({})).impl)).toMatchObject({ checked: false, reason: 'http_error' });
    });

    it('every NPI-shaped number on the role or the person is kept for the removal check', async () => {
      const { rec } = await read(orgApi({
        roles: () => json(bundle([
          staffRole('uuid-1', { identifier: [{ value: '2000000010' }] }),
          { resourceType: 'Practitioner', id: 'uuid-1', identifier: [{ system: 'urn:x', value: `NPI ${IND}` }, { system: 'urn:x', value: Number(P2) }], name: [{ family: 'ROE' }] },
        ])),
      }));
      expect([...(rec.staff.items[0].npis_on_record ?? [])].sort()).toEqual([P2, IND, '2000000010'].sort());
    });

    it('a failed list is not checked, the other list stands, and the record is kept only briefly', async () => {
      vi.useFakeTimers();
      const m = mock(orgApi({ roles: () => json({}, 500), locations: () => json(bundle([LOC_RES])) }));
      const rec = await fetchCmsRecord(ORG, 'organization', m.impl);
      expect(rec).toMatchObject({
        found: true, partial: true,
        staff: { checked: false, complete: false, total: null, items: [] },
        locations: { checked: true, complete: true, total: 1 },
      });
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
      await fetchCmsRecord(ORG, 'organization', m.impl);
      expect(m.calls.filter((c) => c === ROLES_PAGE)).toHaveLength(2);
    });

    it('a failed count leaves the total unknown and the list in place', async () => {
      const { rec } = await read(orgApi({
        roles: () => json(bundle([staffRole(IND), person(IND, 'DOE')], true)),
        rolesTotal: () => json({}, 500),
      }));
      expect(rec.staff).toMatchObject({ checked: true, complete: false, total: null });
      expect(rec.staff.items).toHaveLength(1);
      expect(rec.partial).toBe(true);
    });

    it('a record with no usable id reads no list', async () => {
      const { rec, calls } = await read(orgApi({ org: orgRes({ id: 'bad id&x=1' }) }));
      expect(calls).toHaveLength(1);
      expect(rec.staff.checked).toBe(false);
      expect(rec.locations.checked).toBe(false);
      expect(rec.partial).toBe(true);
    });

    it('past the 8 second limit the organization stands and its lists are not checked', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0);
      let n = 0;
      const slow = () => new Promise<Response>((resolve) => setTimeout(() => resolve(json({}, 429)), 3900));
      const { impl, calls } = mock((u) => {
        if (u.startsWith('/Organization?')) return n++ === 0 ? slow() : json(bundle([orgRes()]));
        return slow();
      });
      let rec: unknown;
      void fetchCmsRecord(ORG, 'organization', impl).then((r) => (rec = r));
      await vi.advanceTimersByTimeAsync(8000);
      expect(rec).toMatchObject({ found: true, kind: 'organization', partial: true, staff: { checked: false }, locations: { checked: false } });
      // Only the two mocked answers still pending; no limit or retry of ours.
      const before = calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toHaveLength(before);
      expect(vi.getTimerCount()).toBe(0);
      vi.restoreAllMocks();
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

  it('a 200 that is not a list of people is a search that was not answered, never "no matches"', async () => {
    const none = { checked: false, npis: [], practitioners: [], more: false };
    for (const body of [{}, { resourceType: 'CapabilityStatement' }]) {
      expect(await searchCmsPractitioners({ family: 'X' }, mock(() => json(body)).impl)).toEqual(none);
    }
    expect(await searchCmsPractitioners({ family: 'X' }, mock(() => json(bundle([]))).impl)).toMatchObject({ checked: true, npis: [] });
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
        taxonomy_codes: ['207Q00000X'], credentials: ['MD'], active: true, npis_on_record: [IND],
      },
    ]);
    expect(out.more).toBe(false);
  });

  it('carries every NPI on the record, however it is marked, so a removal of any of them can be applied', async () => {
    const other = { ...full, id: '1234567810', identifier: [...full.identifier, { value: '1234567802', assigner: { display: 'CMS' } }] };
    const { impl } = mock(() => json(bundle([other])));
    const [hit] = (await searchCmsPractitioners({ family: 'Doe', state: 'PA' }, impl)).practitioners;
    expect(hit.npi).toBe(IND);
    expect([...hit.npis_on_record].sort()).toEqual([IND, '1234567802', '1234567810'].sort());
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
      { npi: IND, display_name: '', family: null, given: null, city: null, state: null, zip5: null, taxonomy_codes: [], credentials: [], active: null, npis_on_record: [IND] },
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
