// @vitest-environment node
/**
 * The endpoint capability reader behind get_endpoint_capabilities. Every
 * network call goes through injected deps, so nothing here leaves the process.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_TTL_MS,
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
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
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
  it.each(['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', 'ff02::1', '::ffff:10.0.0.1', '64:ff9b::a00:1'])(
    '%s is not public',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111'])('%s is public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false));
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
    for (const [, init] of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(init.redirect).toBe('manual');
      expect(init.method).toBe('GET');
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
