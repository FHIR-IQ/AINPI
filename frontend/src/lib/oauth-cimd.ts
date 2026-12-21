/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-
 * document-03; MCP authorization spec 2025-11-25). A client may use an https
 * URL as its client_id instead of calling POST /api/oauth/register; AINPI
 * reads the client's name and redirect URIs from the JSON document at that
 * URL. Hosted clients such as claude.ai send every user from a few shared IP
 * addresses, so per-IP registration limits block them; a document needs no
 * registration at all.
 *
 * This is the first place an unauthenticated request makes AINPI fetch an
 * address the caller chose, so it is fenced on every side, reusing the fences
 * of endpoint-capabilities.ts:
 *
 * - The URL's form is checked first, with no lookup and no fetch
 *   (`clientIdUrlRefusal`): urlRefusal (https, no user or password, default
 *   port, no IP literal or local host name, no query or fragment), a path
 *   other than "/", no dot segments, and the string exactly as the WHATWG
 *   parser would write it, because the draft forbids normalizing before the
 *   comparison with the document's client_id.
 * - The host must resolve to public addresses only, checked before the fetch
 *   and again at connect time by the pinned undici Agent.
 * - One GET, Accept: application/json, no credentials, redirects never
 *   followed, one CIMD_FETCH_MS deadline over headers and body, and the body
 *   cut at CIMD_MAX_BYTES.
 * - Uncached fetches are limited per IP and in total (CIMD_IP_PER_MINUTE,
 *   CIMD_IP_PER_DAY, CIMD_ALL_PER_MINUTE). Bucket ids hold the IP or nothing,
 *   never the client_id or its host.
 *
 * What is kept: valid documents, as the client's name and redirect URIs, in
 * module memory per server instance, for max-age clamped to CIMD_MIN_TTL_MS
 * .. CIMD_MAX_TTL_MS. Nothing is written to the database; a code or token
 * stores the client_id URL as text, as it stores a registered id.
 */
import { withDeadline } from '@/lib/deadline';
import {
  cappedText,
  isPrivateAddress,
  urlRefusal,
  type Pinned,
  type ProbeDeps,
} from '@/lib/endpoint-capabilities';
import { parseRegistration } from '@/lib/oauth';

/** The draft's recommended cap on a document. */
export const CIMD_MAX_BYTES = 5 * 1024;
/** One deadline for the DNS check, the response headers and the body. */
export const CIMD_FETCH_MS = 5000;
export const CIMD_MIN_TTL_MS = 5 * 60_000;
export const CIMD_MAX_TTL_MS = 24 * 60 * 60_000;
/**
 * After a fetch fails, the same URL is not fetched again for this long. The
 * failure itself is not cached (the draft forbids caching errors and invalid
 * documents); this is the refetch limit the draft allows in section 6.2.
 */
export const CIMD_RETRY_AFTER_FAILURE_MS = 60_000;
/** Longest client_id URL read. */
export const CIMD_MAX_URL_LENGTH = 512;

/**
 * Refuse a document that lists any loopback redirect URI (http://localhost,
 * 127.0.0.1, [::1]). Off by the owner's decision of 2026-12-21, so Claude
 * Code (whose document lists only loopback URIs) can sign in. The risk the
 * MCP authorization spec names ("Localhost Redirect URI Risks") stands: any
 * program on the user's computer can listen on a loopback port and present a
 * well-known client's document as its own, so the consent page shows a
 * warning whenever a document client's sign-in returns to a loopback address
 * (isLoopbackRedirectUri). Registered clients may use loopback redirects
 * either way. Setting this to true refuses those documents again.
 */
export const CIMD_REFUSE_LOOPBACK_REDIRECTS = false;

/** Uncached document fetches per IP a minute. A sign-in needs one or two. */
export const CIMD_IP_PER_MINUTE = 10;
/** Uncached document fetches per IP a UTC day. */
export const CIMD_IP_PER_DAY = 100;
/** Uncached document fetches a minute, all callers together. */
export const CIMD_ALL_PER_MINUTE = 60;

const CACHE_MAX = 500;
const FAILURE_MAX = 2000;
const USER_AGENT = 'AINPI-OAuth/1.0 (+https://ainpi.dev/developer#mcp)';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const UUID = /^[0-9a-f-]{36}$/i;

/** True for an http redirect URI on localhost, 127.0.0.1 or [::1]. */
export function isLoopbackRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

/** A client_id that names a document rather than a registered client. */
export function isUrlClientId(clientId: string): boolean {
  return !UUID.test(clientId) && /^[a-z][a-z0-9+.-]*:/i.test(clientId);
}

/** Why this client_id may not be fetched, or null. Pure: no lookup, no fetch. */
export function clientIdUrlRefusal(raw: string): string | null {
  if (raw.length > CIMD_MAX_URL_LENGTH) return 'too_long';
  const form = urlRefusal(raw);
  if (form) return form;
  const u = new URL(raw);
  if (u.pathname === '/' || u.pathname === '') return 'no_path';
  // The parser resolves ".", "..", "%2e" segments, an explicit :443 and an
  // upper-case host; any of those makes its output differ from the input.
  if (u.href !== raw) return 'not_canonical';
  if (u.pathname.split('/').some((s) => s === '.' || s === '..')) return 'not_canonical';
  return null;
}

export interface DocumentClient {
  clientName: string;
  redirectUris: string[];
}

export type DocumentCheck = { ok: true; client: DocumentClient } | { ok: false; reason: string };

const SHARED_SECRET = /^client_secret_/;

function authMethodRefusal(doc: Record<string, unknown>): boolean {
  const one = doc.token_endpoint_auth_method;
  const many = doc.token_endpoint_auth_methods_supported;
  if (many !== undefined) {
    if (!Array.isArray(many) || !many.every((m) => typeof m === 'string')) return true;
    if (many.some((m) => SHARED_SECRET.test(m)) || !many.includes('none')) return true;
    if (one !== undefined && (typeof one !== 'string' || !many.includes(one) || SHARED_SECRET.test(one))) return true;
    return false;
  }
  // Absent means none (draft section 5), never RFC 7591's client_secret_basic.
  return one !== undefined && one !== 'none';
}

/** Validate a fetched document against the URL it was fetched from. */
export function parseClientDocument(url: string, body: string, opts: { refuseLoopback?: boolean } = {}): DocumentCheck {
  const refuseLoopback = opts.refuseLoopback ?? CIMD_REFUSE_LOOPBACK_REDIRECTS;
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, reason: 'not_an_object' };
  const d = doc as Record<string, unknown>;
  // A document with no client_id string is invalid, not a mismatch: only a
  // document that names another client revokes that client's sign-ins
  // (onClientIdMismatch), so an error page or an empty object served at the
  // URL must not read as one.
  if (typeof d.client_id !== 'string') return { ok: false, reason: 'missing_client_id' };
  // Simple string comparison, no normalization (draft section 3).
  if (d.client_id !== url) return { ok: false, reason: 'client_id_mismatch' };
  if ('client_secret' in d || 'client_secret_expires_at' in d) return { ok: false, reason: 'client_secret' };
  if (authMethodRefusal(d)) return { ok: false, reason: 'auth_method' };
  if (d.jwks !== undefined && d.jwks_uri !== undefined) return { ok: false, reason: 'invalid_client_metadata' };
  if (d.response_types !== undefined && (!Array.isArray(d.response_types) || !d.response_types.includes('code'))) {
    return { ok: false, reason: 'invalid_client_metadata' };
  }
  // The same rules as registration: 1 to 10 redirect URIs, each passing
  // validRedirectUri; grant_types, if given, includes authorization_code;
  // client_name cleaned and cut to 100 characters.
  const reg = parseRegistration(d);
  if (!reg.ok) return { ok: false, reason: reg.error };
  if (refuseLoopback && reg.value.redirectUris.some(isLoopbackRedirectUri)) {
    return { ok: false, reason: 'loopback_redirect_uri' };
  }
  // The MCP spec lists client_name as required in a document.
  if (!reg.value.clientName) return { ok: false, reason: 'missing_client_name' };
  return { ok: true, client: { clientName: reg.value.clientName, redirectUris: reg.value.redirectUris } };
}

/** How long to keep a valid document: max-age, clamped. */
export function cacheTtlMs(cacheControl: string | null): number {
  const m = /(?:^|[,\s])max-age\s*=\s*"?(\d+)"?/i.exec(cacheControl ?? '');
  const ms = m ? Number(m[1]) * 1000 : 0;
  return Math.min(CIMD_MAX_TTL_MS, Math.max(CIMD_MIN_TTL_MS, Number.isFinite(ms) ? ms : 0));
}

export type FetchOutcome =
  | { ok: true; body: string; cacheControl: string | null }
  /** transient: the network, a timeout or a 5xx; anything else is terminal. */
  | { ok: false; reason: string; transient: boolean };

/** Fetch one document. The caller has checked the URL's form. Never throws. */
export async function fetchClientDocument(url: string, deps: ProbeDeps): Promise<FetchOutcome> {
  const started = Date.now();
  const left = () => Math.max(1, CIMD_FETCH_MS - (Date.now() - started));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CIMD_FETCH_MS);
  let pinned: Pinned | null = null;
  const timeout: FetchOutcome = { ok: false, reason: 'timeout', transient: true };
  try {
    let addresses: string[];
    try {
      addresses = await withDeadline(() => deps.resolveHost(new URL(url).hostname), left());
    } catch {
      return ctl.signal.aborted || Date.now() - started >= CIMD_FETCH_MS ? timeout : { ok: false, reason: 'host_does_not_resolve', transient: true };
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) return { ok: false, reason: 'host_not_public', transient: false };
    pinned = deps.pin ? deps.pin() : null;
    const dispatcher = pinned?.dispatcher;
    const read = async (): Promise<FetchOutcome> => {
      let res: Response;
      try {
        res = await deps.fetch(url, {
          method: 'GET',
          redirect: 'manual',
          signal: ctl.signal,
          cache: 'no-store',
          credentials: 'omit',
          headers: { accept: 'application/json', 'user-agent': USER_AGENT },
          ...(dispatcher ? { dispatcher } : {}),
        });
      } catch (err) {
        if (ctl.signal.aborted) return timeout;
        const code = (err as { cause?: { code?: string } } | null)?.cause?.code;
        return code === 'EAI_REFUSED' ? { ok: false, reason: 'host_not_public', transient: false } : { ok: false, reason: 'unreachable', transient: true };
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        if (res.status >= 300 && res.status < 400) return { ok: false, reason: 'redirect', transient: false };
        return { ok: false, reason: `http_${res.status}`, transient: res.status >= 500 || res.status === 429 };
      }
      let body: string | null;
      try {
        body = await cappedText(res, CIMD_MAX_BYTES);
      } catch {
        return ctl.signal.aborted ? timeout : { ok: false, reason: 'unreadable', transient: true };
      }
      if (body === null) return { ok: false, reason: 'too_large', transient: false };
      return { ok: true, body, cacheControl: res.headers.get('cache-control') };
    };
    // The deadline covers the body as well: a server that sends headers and
    // then trickles the body is cut off at the same CIMD_FETCH_MS.
    return await withDeadline(read, left()).catch(() => timeout);
  } finally {
    clearTimeout(timer);
    ctl.abort();
    if (pinned) await pinned.close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Resolver: cache, refetch limit, fetch limit
// ---------------------------------------------------------------------------

export interface CimdDeps {
  probe: ProbeDeps;
  /** Atomic increment-and-read (rate-limit.ts bump); null when the counter cannot be reached (allow). */
  bump(id: string, units: number, ttlMs: number): Promise<number | null>;
  now(): number;
  refuseLoopback?: boolean;
  /**
   * Called once when a fetched document names a client_id string other than
   * its own URL (a terminal failure), so the client's existing sign-ins can be
   * ended (draft section 6.1). Not called for a document with no client_id, on
   * a transient failure or for a fetch refused by the limits. A rejection is
   * swallowed: the lookup fails either way.
   */
  onClientIdMismatch?(url: string): Promise<unknown>;
}

export interface CimdClient extends DocumentClient {
  id: string;
  /** The client_id's host, shown on the consent page beside the self-declared name. */
  metadataHost: string;
}

export type CimdLookup =
  | { ok: true; client: CimdClient }
  /** busy: refused by the fetch limit or a recent failure; nothing is wrong with the client as far as AINPI knows. */
  | { ok: false; busy: boolean; reason: string; description: string };

export interface CimdResolver {
  resolve(url: string, ip: string): Promise<CimdLookup>;
  clear(): void;
}

export function cimdIpMinuteBucket(ip: string, minute: number) {
  return `oauth:cimd:ip:${ip}:m:${minute}`;
}
export function cimdIpDayBucket(ip: string, day: number) {
  return `oauth:cimd:ip:${ip}:d:${day}`;
}
export function cimdAllMinuteBucket(minute: number) {
  return `oauth:cimd:all:m:${minute}`;
}

const over = (n: number | null, cap: number) => n !== null && n > cap;

function explain(reason: string, host: string): string {
  switch (reason) {
    case 'loopback_redirect_uri':
      return `The application's client metadata document at ${host} lists a loopback (localhost) redirect address. AINPI does not accept those in a client metadata document, because any program on the computer could receive the sign-in.`;
    case 'client_id_mismatch':
      return `The client metadata document at ${host} does not name its own address as its client_id.`;
    case 'missing_client_id':
      return `The client metadata document at ${host} has no client_id.`;
    case 'client_secret':
    case 'auth_method':
      return `The client metadata document at ${host} asks for a client secret. AINPI signs in public clients only.`;
    case 'redirect':
      return `The client metadata document at ${host} redirects. AINPI does not follow redirects for these documents.`;
    case 'too_large':
      return `The client metadata document at ${host} is larger than ${CIMD_MAX_BYTES} bytes.`;
    case 'timeout':
    case 'unreachable':
    case 'host_does_not_resolve':
      return `AINPI could not read the client metadata document at ${host}. Try again in a minute.`;
    case 'host_not_public':
      return `The client metadata document address (${host}) is not on the public internet.`;
    default:
      return `AINPI could not use the client metadata document at ${host} (${reason}).`;
  }
}

export function createCimdResolver(deps: CimdDeps): CimdResolver {
  /** Valid documents. Kept past their time to live (up to CIMD_MAX_TTL_MS from the fetch) only to serve through a transient failure or a limit refusal. */
  const held = new Map<string, { client: DocumentClient; fetchedAt: number; freshUntil: number }>();
  /** URL -> time it may be fetched again. Separate from `held`, so junk URLs cannot push a good document out. */
  const backoff = new Map<string, number>();
  const inflight = new Map<string, Promise<CimdLookup>>();

  const remember = <V>(m: Map<string, V>, k: string, v: V, max: number) => {
    m.delete(k);
    if (m.size >= max) {
      const oldest = m.keys().next().value;
      if (oldest !== undefined) m.delete(oldest);
    }
    m.set(k, v);
  };

  const found = (url: string, host: string, client: DocumentClient): CimdLookup => ({
    ok: true,
    client: { id: url, clientName: client.clientName, redirectUris: client.redirectUris, metadataHost: host },
  });

  /** A held document still within CIMD_MAX_TTL_MS of its fetch, for serving through a failure. */
  const stale = (url: string, now: number) => {
    const h = held.get(url);
    if (!h) return null;
    if (now - h.fetchedAt >= CIMD_MAX_TTL_MS) {
      held.delete(url);
      return null;
    }
    return h.client;
  };

  async function allowed(ip: string, now: number): Promise<boolean> {
    const minute = Math.floor(now / 60_000);
    const day = Math.floor(now / 86_400_000);
    if (over(await deps.bump(cimdIpMinuteBucket(ip, minute), 1, 120_000), CIMD_IP_PER_MINUTE)) return false;
    if (over(await deps.bump(cimdIpDayBucket(ip, day), 1, 172_800_000), CIMD_IP_PER_DAY)) return false;
    if (over(await deps.bump(cimdAllMinuteBucket(minute), 1, 120_000), CIMD_ALL_PER_MINUTE)) return false;
    return true;
  }

  async function fetchAndCheck(url: string, host: string): Promise<CimdLookup> {
    const out = await fetchClientDocument(url, deps.probe);
    const now = deps.now();
    const fail = (reason: string, transient: boolean): CimdLookup => {
      remember(backoff, url, now + CIMD_RETRY_AFTER_FAILURE_MS, FAILURE_MAX);
      if (transient) {
        const s = stale(url, now);
        if (s) return found(url, host, s);
      } else {
        held.delete(url);
      }
      return { ok: false, busy: false, reason, description: explain(reason, host) };
    };
    if (!out.ok) return fail(out.reason, out.transient);
    const check = parseClientDocument(url, out.body, { refuseLoopback: deps.refuseLoopback });
    if (!check.ok) {
      if (check.reason === 'client_id_mismatch' && deps.onClientIdMismatch) {
        await deps.onClientIdMismatch(url).catch(() => {});
      }
      return fail(check.reason, false);
    }
    backoff.delete(url);
    remember(held, url, { client: check.client, fetchedAt: now, freshUntil: now + cacheTtlMs(out.cacheControl) }, CACHE_MAX);
    return found(url, host, check.client);
  }

  async function resolve(url: string, ip: string): Promise<CimdLookup> {
    const refused = clientIdUrlRefusal(url);
    if (refused) {
      return {
        ok: false,
        busy: false,
        reason: refused,
        description: `The application's client_id is not an address AINPI will read (${refused}).`,
      };
    }
    const host = new URL(url).host;
    const now = deps.now();
    const h = held.get(url);
    if (h && now < h.freshUntil) return found(url, host, h.client);
    if (h && now - h.fetchedAt >= CIMD_MAX_TTL_MS) held.delete(url);
    const until = backoff.get(url);
    if (until !== undefined && now < until) {
      const s = stale(url, now);
      if (s) return found(url, host, s);
      return {
        ok: false,
        busy: true,
        reason: 'recent_failure',
        description: `AINPI could not use the client metadata document at ${host} a moment ago. Try again in a minute.`,
      };
    }
    const running = inflight.get(url);
    if (running) return running;
    if (!(await allowed(ip, now))) {
      const s = stale(url, now);
      if (s) return found(url, host, s);
      return {
        ok: false,
        busy: true,
        reason: 'fetch_limit',
        description: 'Too many sign-in requests right now. Try again in a minute.',
      };
    }
    const again = inflight.get(url);
    if (again) return again;
    const p = fetchAndCheck(url, host).finally(() => inflight.delete(url));
    inflight.set(url, p);
    return p;
  }

  return {
    resolve,
    clear: () => {
      held.clear();
      backoff.clear();
      inflight.clear();
    },
  };
}
