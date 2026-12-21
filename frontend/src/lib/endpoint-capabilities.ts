/**
 * A live read of what one FHIR endpoint says about itself: its
 * CapabilityStatement (`<base>/metadata`) and its SMART configuration
 * (`<base>/.well-known/smart-configuration`). Backs the
 * get_endpoint_capabilities MCP tool.
 *
 * This is the one place AINPI fetches an address that came from someone
 * else's data, so it is fenced on every side:
 *
 * - Only an address already in AINPI's endpoint index is read. The caller
 *   checks that (`OrgIndex.knownUrls`) before calling `probe`; this module
 *   never sees any other.
 * - The index is third-party content too (providers self-attest the CMS
 *   record, vendors publish their own lists), so the address must also pass
 *   `urlRefusal`: https only, no user or password, no IP-literal or local
 *   host name, default port, no query or fragment. Its host must resolve to
 *   public addresses only: `resolveHost` checks first, as a fast refusal, and
 *   the connection itself goes through an undici `Agent` whose `lookup`
 *   (`createGuardedLookup`) refuses any non-public address at connect time,
 *   so a host that changes its DNS answer between the check and the connect
 *   still cannot reach a private address.
 * - Two GETs and nothing else. No caller credential is ever sent (plain
 *   fetch, never the MCP caller's key). Redirects are not followed except to
 *   the same host over https, at most twice.
 * - DNS and both reads share one `PROBE_MS` deadline (an AbortController,
 *   as withDeadline does not cancel), and each body stops at `MAX_BYTES`.
 * - What is kept is a few fields, each cut to a fixed length, because the
 *   text goes into an agent's context.
 * - Answers are cached for six hours and failures for ten minutes, in module
 *   scope, bounded in size, so a caller cannot make AINPI hammer a host.
 *
 * Three states, as everywhere: a part is found, none (the server answered 404
 * or 410: it does not publish it) or not_checked with a reason. A blocked,
 * failed, late or unreadable read is not_checked, never none.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { withDeadline } from '@/lib/deadline';
import { normalizeUrl } from '@/lib/org-lookup';

export const PROBE_MS = 5000;
export const MAX_BYTES = 512 * 1024;
export const ANSWER_TTL_MS = 6 * 60 * 60 * 1000;
export const FAILURE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 2000;
const MAX_REDIRECTS = 2;
const USER_AGENT = 'AINPI-EndpointCheck/1.0 (+https://ainpi.dev/developer)';

export type PartStatus = 'found' | 'none' | 'not_checked';

export interface ProbePart {
  status: PartStatus;
  /** Why not_checked or none; null when found. */
  reason: string | null;
  /** The HTTP status of the last response, when there was one. */
  http_status: number | null;
}

export interface MetadataPart extends ProbePart {
  fhir_version: string | null;
  software: { name: string | null; version: string | null } | null;
  /** CapabilityStatement.rest[].security.service codes (or text), e.g. SMART-on-FHIR. */
  security_services: string[];
}

export interface SmartPart extends ProbePart {
  capabilities: string[];
}

export interface Capabilities {
  /** The base URL read, normalized. */
  url: string;
  /** When AINPI read it. */
  checked_at: string;
  metadata: MetadataPart;
  smart_configuration: SmartPart;
}

// ---------------------------------------------------------------------------
// Address rules
// ---------------------------------------------------------------------------

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet', '.corp'];

/**
 * Why this address may not be read, or null when its form is acceptable.
 * Pure: no lookup, no fetch.
 */
export function urlRefusal(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'not_a_url';
  }
  if (u.protocol !== 'https:') return 'not_https';
  if (u.username || u.password) return 'credentials_in_url';
  if (u.port && u.port !== '443') return 'non_default_port';
  if (u.search || u.hash || raw.includes('?') || raw.includes('#')) return 'query_or_fragment';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.startsWith('[') || host.includes(':') || IPV4.test(host)) return 'ip_literal_host';
  if (!host.includes('.') || host === 'localhost' || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return 'local_host_name';
  }
  return null;
}

/** True for an address that is not on the public internet. */
export function isPrivateAddress(ip: string): boolean {
  const a = ip.toLowerCase();
  if (IPV4.test(a)) {
    const [p, q] = a.split('.').map(Number);
    return (
      p === 0 || p === 10 || p === 127 || p >= 224 ||
      (p === 100 && q >= 64 && q <= 127) ||
      (p === 169 && q === 254) ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 192 && q === 0) ||
      (p === 198 && (q === 18 || q === 19))
    );
  }
  const h = expandIpv6(a);
  // Anything that is neither IPv4 nor readable IPv6 is refused.
  if (!h) return true;
  const [h0, h1, h2, h3, , h5, h6, h7] = h;
  const zero = (n: number) => h.slice(0, n).every((x) => x === 0);
  if (zero(5) && h5 === 0xffff) return isPrivateAddress(`${h6 >> 8}.${h6 & 255}.${h7 >> 8}.${h7 & 255}`); // ::ffff:0:0/96
  return (
    zero(6) || //                                      ::/96: unspecified, loopback, IPv4-compatible
    (h0 === 0x64 && h1 === 0xff9b) || //                64:ff9b::/96 NAT64
    (h0 === 0x100 && h1 === 0 && h2 === 0 && h3 === 0) || // 100::/64 discard
    h0 === 0x2002 || //                                 2002::/16 6to4
    (h0 === 0x2001 && h1 === 0) || //                   2001::/32 Teredo
    (h0 & 0xfe00) === 0xfc00 || //                      fc00::/7 unique local
    (h0 & 0xffc0) === 0xfe80 || //                      fe80::/10 link-local
    (h0 & 0xffc0) === 0xfec0 || //                      fec0::/10 site-local
    (h0 & 0xff00) === 0xff00 //                         ff00::/8 multicast
  );
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. Accepts a dotted IPv4 tail and drops a zone id. */
export function expandIpv6(text: string): number[] | null {
  let a = text.replace(/%.*$/, '').replace(/^\[|\]$/g, '');
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (tail) {
    const q = tail[1].split('.').map(Number);
    if (q.some((n) => n > 255)) return null;
    a = a.slice(0, -tail[1].length) + `${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(':') : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < (halves.length === 2 ? 1 : 0)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type ProbeInit = RequestInit & { dispatcher?: unknown };

/** A per-probe connection pool that pins DNS, and how to shut it. */
export interface Pinned {
  dispatcher: unknown;
  close: () => Promise<void>;
}

export interface ProbeDeps {
  fetch: (url: string, init: ProbeInit) => Promise<Response>;
  /** Every address the host name resolves to. Throws when it does not resolve. The fast refusal. */
  resolveHost: (host: string) => Promise<string[]>;
  now: () => number;
  /** A dispatcher whose DNS lookup refuses non-public addresses at connect time; null in tests that stub fetch. */
  pin?: () => Pinned | null;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
type BaseLookup = (host: string, options: LookupOptions & { all: true }, cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/**
 * A `lookup` for net.connect that resolves every address and refuses the
 * connection when any is not public. Answers in both callback shapes: an
 * array when the caller asked for `all`, else one address and its family.
 */
export function createGuardedLookup(base: BaseLookup = dnsLookup as unknown as BaseLookup) {
  return (hostname: string, options: LookupOptions | number | undefined, callback: LookupCallback): void => {
    const opts: LookupOptions = typeof options === 'object' && options ? options : {};
    base(hostname, { family: opts.family, hints: opts.hints, all: true }, (err, addresses) => {
      if (err) return callback(err, opts.all ? [] : '', 0);
      const list = addresses ?? [];
      if (list.length === 0 || list.some((a) => isPrivateAddress(a.address))) {
        const refused: NodeJS.ErrnoException = Object.assign(new Error(`${hostname} resolves to an address that is not public`), {
          code: 'EAI_REFUSED',
        });
        return callback(refused, opts.all ? [] : '', 0);
      }
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

/** An undici Agent for one probe, connecting only through the guarded lookup. */
export function pinnedAgent(lookup = createGuardedLookup()): Pinned {
  const agent = new Agent({ connect: { lookup: lookup as never } });
  return { dispatcher: agent, close: () => agent.destroy().catch(() => {}) };
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const { lookup } = await import('node:dns/promises');
  const all = await lookup(host, { all: true, verbatim: true });
  return all.map((a) => a.address);
}

export const defaultProbeDeps: ProbeDeps = {
  // undici's own fetch, so the undici Agent below is the dispatcher it uses.
  fetch: (url, init) => undiciFetch(url, init as never) as unknown as Promise<Response>,
  resolveHost: defaultResolveHost,
  now: Date.now,
  pin: () => pinnedAgent(),
};

type Read =
  | { ok: true; status: number; body: string }
  | { ok: false; status: number | null; reason: string };

/**
 * Body text, or null once it passes `maxBytes` (MAX_BYTES unless given).
 * Also used by the OAuth client metadata document fetch (oauth-cimd.ts).
 */
export async function cappedText(res: Response, maxBytes: number = MAX_BYTES): Promise<string | null> {
  if (Number(res.headers.get('content-length')) > maxBytes) return null;
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function readOne(url: string, accept: string, deps: ProbeDeps, signal: AbortSignal, dispatcher: unknown): Promise<Read> {
  let target = url;
  const host = new URL(url).host;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = await deps.fetch(target, {
        method: 'GET',
        redirect: 'manual',
        signal,
        cache: 'no-store',
        headers: { accept, 'user-agent': USER_AGENT },
        ...(dispatcher ? { dispatcher } : {}),
      });
    } catch (err) {
      if (signal.aborted) return { ok: false, status: null, reason: 'timeout' };
      // undici wraps a connect-time refusal from the guarded lookup in `cause`.
      const code = (err as { cause?: { code?: string } } | null)?.cause?.code;
      return { ok: false, status: null, reason: code === 'EAI_REFUSED' ? 'host_not_public' : 'unreachable' };
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) return { ok: false, status: res.status, reason: 'redirect_without_location' };
      let next: URL;
      try {
        next = new URL(loc, target);
      } catch {
        return { ok: false, status: res.status, reason: 'redirect_unreadable' };
      }
      if (next.protocol !== 'https:' || next.host !== host || next.username || next.password) {
        return { ok: false, status: res.status, reason: 'redirect_other_host' };
      }
      target = next.toString();
      continue;
    }
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, reason: 'not_published' };
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: res.status, reason: `http_${res.status}` };
    }
    let body: string | null;
    try {
      body = await cappedText(res);
    } catch {
      return { ok: false, status: 200, reason: signal.aborted ? 'timeout' : 'unreadable' };
    }
    if (body === null) return { ok: false, status: 200, reason: 'too_large' };
    return { ok: true, status: 200, body };
  }
  return { ok: false, status: null, reason: 'too_many_redirects' };
}

const clip = (v: unknown, n: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null;

function strings(list: unknown[], max: number, len: number): string[] {
  const out: string[] = [];
  for (const v of list) {
    const s = clip(v, len);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function emptyMetadata(status: PartStatus, reason: string | null, http: number | null): MetadataPart {
  return { status, reason, http_status: http, fhir_version: null, software: null, security_services: [] };
}

export function parseMetadata(r: Read): MetadataPart {
  if (!r.ok) return emptyMetadata(r.reason === 'not_published' ? 'none' : 'not_checked', r.reason, r.status);
  let doc: Record<string, unknown>;
  try {
    doc = asObject(JSON.parse(r.body));
  } catch {
    return emptyMetadata('not_checked', 'unreadable', r.status);
  }
  if (doc.resourceType !== 'CapabilityStatement') {
    return emptyMetadata('not_checked', 'not_a_capability_statement', r.status);
  }
  const software = asObject(doc.software);
  const services: unknown[] = [];
  for (const rest of asArray(doc.rest)) {
    for (const svc of asArray(asObject(asObject(rest).security).service)) {
      const s = asObject(svc);
      const codes = asArray(s.coding).map((c) => asObject(c).code);
      services.push(...(codes.length ? codes : [s.text]));
    }
  }
  return {
    status: 'found',
    reason: null,
    http_status: r.status,
    fhir_version: clip(doc.fhirVersion, 20),
    software: Object.keys(software).length
      ? { name: clip(software.name, 100), version: clip(software.version, 50) }
      : null,
    security_services: strings(services, 10, 60),
  };
}

export function parseSmart(r: Read): SmartPart {
  const empty = (status: PartStatus, reason: string | null): SmartPart => ({
    status, reason, http_status: r.status, capabilities: [],
  });
  if (!r.ok) return empty(r.reason === 'not_published' ? 'none' : 'not_checked', r.reason);
  let doc: unknown;
  try {
    doc = JSON.parse(r.body);
  } catch {
    return empty('not_checked', 'unreadable');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return empty('not_checked', 'unreadable');
  return { ...empty('found', null), capabilities: strings(asArray(asObject(doc).capabilities), 30, 60) };
}

function notChecked(url: string, reason: string, now: number): Capabilities {
  return {
    url,
    checked_at: new Date(now).toISOString(),
    metadata: emptyMetadata('not_checked', reason, null),
    smart_configuration: { status: 'not_checked', reason, http_status: null, capabilities: [] },
  };
}

/** Read one base URL. The caller has already checked it is in AINPI's index. Never throws. */
export async function readCapabilities(base: string, deps: ProbeDeps = defaultProbeDeps): Promise<Capabilities> {
  const url = normalizeUrl(base) ?? base;
  const refused = urlRefusal(url);
  if (refused) return notChecked(url, refused, deps.now());
  const host = new URL(url).hostname;
  // One deadline for the DNS check and both reads together.
  const started = Date.now();
  const left = () => Math.max(1, PROBE_MS - (Date.now() - started));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PROBE_MS);
  let pinned: Pinned | null = null;
  try {
    let addresses: string[];
    try {
      addresses = await withDeadline(() => deps.resolveHost(host), left());
    } catch {
      return notChecked(url, ctl.signal.aborted || Date.now() - started >= PROBE_MS ? 'timeout' : 'host_does_not_resolve', deps.now());
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      return notChecked(url, 'host_not_public', deps.now());
    }
    pinned = deps.pin ? deps.pin() : null;
    const dispatcher = pinned?.dispatcher;
    const both = Promise.all([
      readOne(`${url}/metadata`, 'application/fhir+json, application/json', deps, ctl.signal, dispatcher),
      readOne(`${url}/.well-known/smart-configuration`, 'application/json', deps, ctl.signal, dispatcher),
    ]);
    const [meta, smart] = await withDeadline(() => both, left() + 250).catch(
      () => [
        { ok: false, status: null, reason: 'timeout' },
        { ok: false, status: null, reason: 'timeout' },
      ] as Read[],
    );
    return {
      url,
      checked_at: new Date(deps.now()).toISOString(),
      metadata: parseMetadata(meta),
      smart_configuration: parseSmart(smart),
    };
  } finally {
    clearTimeout(timer);
    ctl.abort();
    if (pinned) await pinned.close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

const answered = (c: Capabilities) => c.metadata.status !== 'not_checked' && c.smart_configuration.status !== 'not_checked';

export interface CapabilityCache {
  /** A cached reading still inside its time to live, or null. */
  get(url: string): Capabilities | null;
  /** Read (or join a read in progress) and cache the outcome. */
  probe(url: string): Promise<Capabilities>;
  clear(): void;
}

export function createCapabilityCache(deps: ProbeDeps = defaultProbeDeps): CapabilityCache {
  const store = new Map<string, { at: number; value: Capabilities }>();
  const inflight = new Map<string, Promise<Capabilities>>();
  const key = (url: string) => normalizeUrl(url) ?? url;

  function get(url: string): Capabilities | null {
    const hit = store.get(key(url));
    if (!hit) return null;
    const ttl = answered(hit.value) ? ANSWER_TTL_MS : FAILURE_TTL_MS;
    if (deps.now() - hit.at >= ttl) {
      store.delete(key(url));
      return null;
    }
    return hit.value;
  }

  function probe(url: string): Promise<Capabilities> {
    const k = key(url);
    const cached = get(k);
    if (cached) return Promise.resolve(cached);
    const running = inflight.get(k);
    if (running) return running;
    const p = readCapabilities(k, deps)
      .then((value) => {
        if (store.size >= CACHE_MAX) {
          const oldest = store.keys().next().value;
          if (oldest !== undefined) store.delete(oldest);
        }
        store.set(k, { at: deps.now(), value });
        return value;
      })
      .finally(() => inflight.delete(k));
    inflight.set(k, p);
    return p;
  }

  return { get, probe, clear: () => store.clear() };
}

/** The module-scope cache the MCP tool uses. */
export const capabilityCache = createCapabilityCache();
