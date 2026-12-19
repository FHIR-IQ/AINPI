// @vitest-environment node
/**
 * The endpoint capability reader behind get_endpoint_capabilities. Every
 * network call goes through injected deps, so nothing here leaves the process.
 */
import { describe, expect, it, vi } from 'vitest';
import { fetch as undiciFetch } from 'undici';
import type { LookupAddress } from 'node:dns';
import {
  ANSWER_TTL_MS,
  createGuardedLookup,
  expandIpv6,
  pinnedAgent,
  PROBE_MS,
  FAILURE_TTL_MS,
  MAX_BYTES,
  createCapabilityCache,
  isPrivateAddress,
  readCapabilities,
  urlRefusal,
  type ProbeDeps,
} from '@/lib/endpoint-capabilities';

const BASE = 'https://fhir.example.org/r4';
const CAPABILITY = {
  resourceType: 'CapabilityStatement',
  fhirVersion: '4.0.1',
  software: { name: 'Example FHIR Server', version: '2.3' },
  rest: [{ security: { service: [{ coding: [{ code: 'SMART-on-FHIR' }] }] } }],
};
const SMART = { capabilities: ['launch-ehr', 'client-public', 'launch-ehr'] };

function deps(over: Partial<ProbeDeps> & { routes?: Record<string, () => Response> } = {}) {
  const routes = over.routes ?? {
    [`${BASE}/metadata`]: () => Response.json(CAPABILITY),
    [`${BASE}/.well-known/smart-configuration`]: () => Response.json(SMART),
  };
  const fetchMock = vi.fn(async (url: string | URL | Request, _init?: RequestInit & { dispatcher?: unknown }) => {
    const r = routes[String(url)];
    if (!r) throw new Error(`unexpected fetch ${String(url)}`);
    return r();
  });
  const d: ProbeDeps = {
    fetch: (over.fetch ?? fetchMock) as typeof fetch,
    resolveHost: over.resolveHost ?? (async () => ['93.184.216.34']),
    now: over.now ?? (() => Date.parse('2026-12-18T12:00:00Z')),
  };
  return { d, fetchMock };
}

describe('urlRefusal', () => {
  it.each([
    ['http://fhir.example.org/r4', 'not_https'],
    ['https://user:pw@fhir.example.org/r4', 'credentials_in_url'],
    ['https://fhir.example.org:8443/r4', 'non_default_port'],
    ['https://fhir.example.org/r4?x=1', 'query_or_fragment'],
    ['https://fhir.example.org/r4#a', 'query_or_fragment'],
    ['https://10.0.0.5/r4', 'ip_literal_host'],
    ['https://169.254.169.254/latest', 'ip_literal_host'],
    ['https://[::1]/r4', 'ip_literal_host'],
    ['https://localhost/r4', 'local_host_name'],
    ['https://intranet/r4', 'local_host_name'],
    ['https://db.internal/r4', 'local_host_name'],
    ['file:///etc/passwd', 'not_https'],
    ['not a url', 'not_a_url'],
  ])('refuses %s (%s)', (url, reason) => {
    expect(urlRefusal(url)).toBe(reason);
  });

  it('accepts an https base URL on a public name', () => {
    expect(urlRefusal(BASE)).toBeNull();
  });
});

describe('isPrivateAddress', () => {
  it.each([
    '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fd00::1', 'fe80::1', 'fec0::1', 'ff02::1', '::ffff:10.0.0.1', '::ffff:a00:1', '0:0:0:0:0:ffff:7f00:1', '64:ff9b::a00:1',
    // 6to4, Teredo, the discard prefix, IPv4-compatible
    '2002:a00:1::1', '2002::', '2001:0:4136:e378::1', '2001::1', '100::', '100::1', '100:0:0:0:1:2:3:4', '::a00:1', '::10.0.0.1', '::8.8.8.8',
    'not-an-address',
  ])(
    '%s is not public',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '2001:db9::1', '2001:4860:4860::8888', '100:1::1', '::ffff:8.8.8.8'])(
    '%s is public',
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );

  it('expands IPv6 text, with a dotted tail and a zone id', () => {
    expect(expandIpv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandIpv6('fe80::1%en0')).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    expect(expandIpv6('::ffff:10.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0a00, 0x0001]);
    expect(expandIpv6('1::2::3')).toBeNull();
    expect(expandIpv6('12345::')).toBeNull();
  });
});

describe('DNS pinned at connect time', () => {
  const base = (answer: LookupAddress[]) =>
    vi.fn((_h: string, _o: unknown, cb: (e: NodeJS.ErrnoException | null, a: LookupAddress[]) => void) => cb(null, answer));

  it('refuses a non-public answer in both callback shapes', () => {
    const lookup = createGuardedLookup(base([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.9', family: 4 }]));
    const one = vi.fn();
    const all = vi.fn();
    lookup('fhir.example.org', { all: false }, one);
    lookup('fhir.example.org', { all: true }, all);
    expect(one.mock.calls[0][0]).toMatchObject({ code: 'EAI_REFUSED' });
    expect(all.mock.calls[0][0]).toMatchObject({ code: 'EAI_REFUSED' });
    expect(all.mock.calls[0][1]).toEqual([]);
  });

  it('passes a public answer in both callback shapes', () => {
    const lookup = createGuardedLookup(base([{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1111', family: 6 }]));
    const one = vi.fn();
    const all = vi.fn();
    lookup('fhir.example.org', 0, one);
    lookup('fhir.example.org', { all: true }, all);
    expect(one).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    expect(all.mock.calls[0][1]).toHaveLength(2);
  });

  it('a host that resolves to a private address at connect time is never connected to', async () => {
    // The pre-check said public; the connect-time answer is loopback (a DNS rebinding).
    const pin = pinnedAgent(createGuardedLookup(base([{ address: '127.0.0.1', family: 4 }])));
    try {
      const err = await undiciFetch('https://fhir.example.org/r4/metadata', { dispatcher: pin.dispatcher as never }).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as { cause?: { code?: string } }).cause?.code).toBe('EAI_REFUSED');
    } finally {
      await pin.close();
    }
  });

  it('a probe passes its pinned dispatcher to every read and closes it after', async () => {
    const { d, fetchMock } = deps();
    const close = vi.fn(async () => {});
    const dispatcher = { pinned: true };
    d.pin = () => ({ dispatcher, close });
    await readCapabilities(BASE, d);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) expect(init?.dispatcher).toBe(dispatcher);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('a connect-time refusal reads as host_not_public', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'EAI_REFUSED' } });
    const { d } = deps({ fetch: vi.fn(async () => { throw refused; }) as never });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata).toMatchObject({ status: 'not_checked', reason: 'host_not_public' });
  });
});

describe('one deadline for DNS and the reads', () => {
  it('slow DNS leaves less time for the reads, and the whole probe ends near PROBE_MS', async () => {
    vi.useFakeTimers();
    try {
      const { d } = deps({
        resolveHost: () => new Promise((r) => setTimeout(() => r(['93.184.216.34']), PROBE_MS - 1000)),
        fetch: vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, rej) => {
          init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })) as never,
      });
      let done = false;
      const p = readCapabilities(BASE, d).then((c) => { done = true; return c; });
      await vi.advanceTimersByTimeAsync(PROBE_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(300);
      expect(done).toBe(true);
      expect((await p).metadata.reason).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('DNS that never answers ends as a timeout at PROBE_MS', async () => {
    vi.useFakeTimers();
    try {
      const { d, fetchMock } = deps({ resolveHost: () => new Promise(() => {}) });
      const p = readCapabilities(BASE, d);
      await vi.advanceTimersByTimeAsync(PROBE_MS + 10);
      expect((await p).metadata.reason).toBe('timeout');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('readCapabilities', () => {
  it('reads both documents and keeps only the reduced fields', async () => {
    const { d, fetchMock } = deps();
    const c = await readCapabilities(BASE, d);
    expect(c.metadata).toMatchObject({
      status: 'found',
      fhir_version: '4.0.1',
      software: { name: 'Example FHIR Server', version: '2.3' },
      security_services: ['SMART-on-FHIR'],
    });
    expect(c.smart_configuration).toMatchObject({ status: 'found', capabilities: ['launch-ehr', 'client-public'] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.redirect).toBe('manual');
      expect(init?.method).toBe('GET');
    }
  });

  it('never fetches when the host resolves to a private address', async () => {
    const { d, fetchMock } = deps({ resolveHost: async () => ['93.184.216.34', '10.0.0.7'] });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata).toMatchObject({ status: 'not_checked', reason: 'host_not_public' });
    expect(c.smart_configuration).toMatchObject({ status: 'not_checked', reason: 'host_not_public' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never fetches a refused address, even when called directly', async () => {
    const { d, fetchMock } = deps();
    const resolve = vi.fn(async () => ['93.184.216.34']);
    d.resolveHost = resolve;
    const c = await readCapabilities('https://127.0.0.1/r4', d);
    expect(c.metadata.reason).toBe('ip_literal_host');
    expect(resolve).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a host that does not resolve is not_checked', async () => {
    const { d, fetchMock } = deps({ resolveHost: async () => { throw new Error('ENOTFOUND'); } });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata.reason).toBe('host_does_not_resolve');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a 404 means the endpoint does not publish the document (none); a 500 is not_checked', async () => {
    const { d } = deps({
      routes: {
        [`${BASE}/metadata`]: () => new Response('x', { status: 500 }),
        [`${BASE}/.well-known/smart-configuration`]: () => new Response('x', { status: 404 }),
      },
    });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata).toMatchObject({ status: 'not_checked', reason: 'http_500', http_status: 500 });
    expect(c.smart_configuration).toMatchObject({ status: 'none', reason: 'not_published', http_status: 404 });
  });

  it('follows a redirect on the same host and refuses one to another host without fetching it', async () => {
    const { d, fetchMock } = deps({
      routes: {
        [`${BASE}/metadata`]: () => new Response(null, { status: 302, headers: { location: '/r4/metadata/v2' } }),
        'https://fhir.example.org/r4/metadata/v2': () => Response.json(CAPABILITY),
        [`${BASE}/.well-known/smart-configuration`]: () =>
          new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } }),
      },
    });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata.status).toBe('found');
    expect(c.smart_configuration).toMatchObject({ status: 'not_checked', reason: 'redirect_other_host' });
    expect(fetchMock.mock.calls.map((x) => String(x[0]))).not.toContain('https://169.254.169.254/latest/meta-data');
  });

  it('refuses a redirect to plain http on the same host', async () => {
    const { d } = deps({
      routes: {
        [`${BASE}/metadata`]: () => new Response(null, { status: 301, headers: { location: 'http://fhir.example.org/r4/metadata' } }),
        [`${BASE}/.well-known/smart-configuration`]: () => Response.json(SMART),
      },
    });
    expect((await readCapabilities(BASE, d)).metadata.reason).toBe('redirect_other_host');
  });

  it('stops reading past the size cap', async () => {
    const big = 'x'.repeat(MAX_BYTES + 10);
    const { d } = deps({
      routes: {
        [`${BASE}/metadata`]: () => new Response(big, { status: 200 }),
        [`${BASE}/.well-known/smart-configuration`]: () =>
          new Response('{}', { status: 200, headers: { 'content-length': String(MAX_BYTES + 1) } }),
      },
    });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata).toMatchObject({ status: 'not_checked', reason: 'too_large' });
    expect(c.smart_configuration).toMatchObject({ status: 'not_checked', reason: 'too_large' });
  });

  it('a document that is not a CapabilityStatement is not_checked, and a failed fetch is unreachable', async () => {
    const { d } = deps({
      routes: {
        [`${BASE}/metadata`]: () => Response.json({ resourceType: 'OperationOutcome' }),
        [`${BASE}/.well-known/smart-configuration`]: () => { throw new Error('ECONNRESET'); },
      },
    });
    const c = await readCapabilities(BASE, d);
    expect(c.metadata.reason).toBe('not_a_capability_statement');
    expect(c.smart_configuration).toMatchObject({ status: 'not_checked', reason: 'unreachable' });
  });
});

describe('createCapabilityCache', () => {
  it('reads once, then serves the kept reading until it expires', async () => {
    let t = Date.parse('2026-12-18T12:00:00Z');
    const { d, fetchMock } = deps({ now: () => t });
    const cache = createCapabilityCache(d);
    expect(cache.get(BASE)).toBeNull();
    await Promise.all([cache.probe(BASE), cache.probe(`${BASE}/`)]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cache.get(BASE)?.metadata.status).toBe('found');
    t += ANSWER_TTL_MS - 1;
    expect(cache.get(BASE)).not.toBeNull();
    t += 2;
    expect(cache.get(BASE)).toBeNull();
  });

  it('keeps a failed reading for a shorter time', async () => {
    let t = Date.parse('2026-12-18T12:00:00Z');
    const { d } = deps({ now: () => t, resolveHost: async () => { throw new Error('ENOTFOUND'); } });
    const cache = createCapabilityCache(d);
    await cache.probe(BASE);
    expect(cache.get(BASE)).not.toBeNull();
    t += FAILURE_TTL_MS;
    expect(cache.get(BASE)).toBeNull();
  });
});
