/**
 * Rate limiting, tiering and a spend circuit breaker for every route that can
 * cost money.
 *
 * WHY THIS EXISTS
 *
 * Before this, every BigQuery-backed route carried a 100 GB per-query cap and
 * nothing else. That bounds one catastrophic query. It says nothing about
 * volume, and volume is the shape a real bill takes. Measured against the
 * 2026-08-20 warehouse with dry-run byte counts:
 *
 *   NPI lookup (hits the cluster key)     $0.0002/call    $0.24 per 1k
 *   name search (no cluster key)          $0.0025/call    $2.48 per 1k
 *   state + city search                   $0.0027/call    $2.69 per 1k
 *
 * A scraper at 10 requests/second for one hour is 36,000 calls. The GCP budget
 * alert and the kill-billing Cloud Function are a backstop, not a control:
 * billing data lags by hours, so they fire after the money is spent. This
 * fires first, in-process, before the query runs.
 *
 * THREE LAYERS, CHEAPEST FIRST
 *
 *   1. In-memory token bucket, per lambda instance. Free, no I/O, catches the
 *      burst that a single client generates. Fluid Compute reuses instances,
 *      so this survives across requests more often than not.
 *   2. Durable counter in Postgres. One atomic upsert. Catches a client that
 *      spreads its traffic across instances, which the memory layer cannot see.
 *   3. Daily spend ceiling across all callers. The breaker. When the day's
 *      estimated spend passes the ceiling, anonymous traffic is refused while
 *      issued keys keep working, because a partner paying for access should not
 *      be knocked offline by a stranger's scraper.
 *
 * COST UNITS, NOT REQUEST COUNTS
 *
 * Quota is denominated in cost units where 1 unit ~= $0.0001 of scan. An NPI
 * lookup and a state-wide search are not the same purchase and a quota that
 * counts requests prices them identically. Route handlers declare their shape;
 * the table below turns that into units.
 *
 * FAILURE POSTURE
 *
 * If Postgres is unreachable, layers 2 and 3 degrade to allow, and the request
 * proceeds under the in-memory limit alone. That is deliberate: a database
 * blip should not take the public site down. The in-memory layer still bounds
 * the blast radius, and the GCP kill function remains behind it.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import prisma from '@/lib/prisma';
import { ACCESS_PREFIX } from '@/lib/oauth';
import { keyIsLive } from '@/lib/key-liveness';
import { keyIdForAccessToken, type OAuthDb } from '@/lib/oauth-store';

// ---------------------------------------------------------------------------
// Cost model
// ---------------------------------------------------------------------------

/** 1 unit ~= $0.0001 of BigQuery scan. */
export const USD_PER_UNIT = 0.0001;

/**
 * Measured cost per call by query shape, in units.
 *
 * These come from `bq --dry_run` against the 2026-08-20 warehouse, not from
 * estimation. Re-measure after a reload: the state+city shape moved when the
 * route stopped scanning `resource` JSON and started reading the flattened
 * `_state` / `_city` columns, which cut it from 9.74 GB to 0.43 GB per call.
 */
export const ROUTE_COST: Record<string, number> = {
  'npd/search:npi': 2, //        $0.0002  clustered lookup
  'npd/search:name': 25, //      $0.0025  full column scan (locations, endpoints)
  'npd/search:geo': 27, //       $0.0027  flattened state/city (locations)
  // An org= search reads organization and endpoint, 392,354,630 bytes together
  // (22.3 units); with type=organization only the first, 174,459,072 bytes (9.9).
  // Dry runs of 2026-12-15.
  'npd/search:org': 23,
  'npd/search:org-only': 10,
  // Provider search over practitioner_search, clustered by state. Dry runs of
  // 2026-12-15 at $6.25 per TiB; they are upper bounds. One state: the largest
  // is words with every filter set in California, 300,540,053 bytes (17.1 units).
  'npd/search:index': 18,
  // Near me can touch several states: the largest is five states with every
  // filter set, 451,734,429 bytes (25.7 units).
  'npd/search:near': 28,
  // 0.26 GB measured; the box prefilter is the query, not an optimisation.
  'npd/geo-search': 17,
  'npd/state-detail': 40,
  'npd/relationships': 40,
  'npd/org-analysis': 40,
  'npd/org': 25,
  'npd/validation': 60, //       several scans in one request
  'provider-search': 30, //      BQ plus outbound payer fetches
  'mcp:static': 0, //            CDN-served JSON, costs nothing
  'mcp:lookup': 2,
  // Removal requests. No query cost. The form and the removal inbox use their
  // own limiter (src/lib/removal-limit.ts); this entry exists so the shape is
  // priced if anything ever passes it here, and it is in NON_WAREHOUSE_SHAPES.
  'privacy/remove': 100,
  // Roster verification: one capped query per batch (dry-run upper bound
  // 28.8 MB, 2026-11-22) plus live NPPES calls. Charged as units: base + per
  // NPI by the caller (src/lib/roster.ts rosterUnits), so this is the floor.
  'roster/verify': 5,
  // Provider profile digest lookup (2026-12-15). Filtering on npi alone billed
  // about 0.3 GB (300,941,312 and 314,572,800 bytes); the table is now range
  // partitioned by npi_bucket and the query filters on it. Dry-run upper bound
  // 8,416,570 and 8,427,677 bytes; real runs billed 10,485,760 (the 10 MB
  // minimum) and 0. About $0.00005 at most, so 1 unit.
  'provider/profile': 1,
  // include=cms on a profile: units per 256 KB of CMS's raw records, charged
  // after the build (profile-api.ts rawCmsUnits); this entry is the per-unit rate.
  'provider/profile:cms': 1,
  // MCP provider tools that reach no warehouse (2026-12-18). check_exclusions
  // reads the exclusions index from the CDN, cached in memory, plus live
  // NPPES for NPIs with a SAM entry: 1 unit per NPI, charged as units. The
  // payer check makes four live calls to public payer directories, and an
  // endpoint check two to the endpoint itself: priced to bound how often a
  // caller can make AINPI call third parties, not for any scan.
  'mcp:exclusions': 1,
  'mcp:payer-directory': 10,
  'mcp:endpoint-probe': 10,
  // check_medicare_enrollment (2026-12-19): the enrichment manifest and one
  // shard from Cloudflare R2, which has no egress fee. No warehouse.
  'mcp:enrollment': 1,
  default: 25,
};

/**
 * Shapes that cost no BigQuery or LLM spend. They are still rate-limited per
 * caller, but never add to the global usage_ledger, so traffic on them cannot
 * trip the daily breaker that protects the warehouse.
 */
export const NON_WAREHOUSE_SHAPES: ReadonlySet<string> = new Set([
  'privacy/remove',
  'mcp:static',
  'mcp:exclusions',
  'mcp:payer-directory',
  'mcp:endpoint-probe',
  'mcp:enrollment',
]);

// ---------------------------------------------------------------------------
// Tiers
// ---------------------------------------------------------------------------

export interface Tier {
  name: string;
  /** Cost units per minute. */
  perMinute: number;
  /** Cost units per UTC day. */
  perDay: number;
  /** Kept serving once the global breaker trips. */
  survivesBreaker: boolean;
}

export const TIERS: Record<string, Tier> = {
  // No key. Enough to browse the site and try the API by hand; not enough to
  // bulk-extract. ~370 NPI lookups/day, or ~74 state searches.
  anonymous: { name: 'anonymous', perMinute: 120, perDay: 2_000, survivesBreaker: false },
  // Free issued key. Enough to build and test an integration.
  free: { name: 'free', perMinute: 600, perDay: 20_000, survivesBreaker: false },
  // Self-serve 14-day trial (/trial until 2026-12-22, now /access). The free key's daily quota (~$2 of
  // scan) with more per-minute headroom. All trial keys together also share
  // TRIAL_POOL_UNITS a day (below), and the tier does not survive the breaker.
  trial: { name: 'trial', perMinute: 1_000, perDay: 20_000, survivesBreaker: false },
  // Self-serve developer key (/access), which replaced the trial on
  // 2026-12-22. The free key's limits; no end date, but it lapses after 90
  // days without use (src/lib/key-liveness.ts). Shares the self-serve pool
  // with trial keys, and does not survive the breaker.
  developer: { name: 'developer', perMinute: 600, perDay: 20_000, survivesBreaker: false },
  // Named partner. ~$10/day of scan at the ceiling.
  partner: { name: 'partner', perMinute: 3_000, perDay: 100_000, survivesBreaker: true },
  // Contracted. Cap lives on the key row, not here.
  enterprise: { name: 'enterprise', perMinute: 12_000, perDay: 1_000_000, survivesBreaker: true },
};

/**
 * Daily estimated spend, in units, across every caller, at which anonymous
 * traffic starts being refused. 300,000 units ~= $30.
 *
 * Deliberately above the $10/month GCP budget alert: this breaker is about
 * stopping an attack in progress, and the budget alert is about noticing a
 * trend. They are different instruments and the breaker firing on ordinary
 * traffic would be worse than useless.
 */
/**
 * All trial keys together share one daily pool, well under the breaker, so
 * abuse of self-serve trials (aliases, catch-all domains) can never trip the
 * breaker and take anonymous search down with it. 50,000 units ~= $5.
 */
export const TRIAL_POOL_UNITS = Number(process.env.TRIAL_POOL_UNITS ?? 50_000);

/** Tiers whose keys anyone can get from a form, and so share the pool above. */
export const SELF_SERVE_POOL_TIERS: readonly string[] = ['trial', 'developer'];

export const DAILY_BREAKER_UNITS = Number(
  process.env.RATE_LIMIT_DAILY_UNITS ?? 300_000,
);

// ---------------------------------------------------------------------------
// Layer 1 — in-memory
// ---------------------------------------------------------------------------

interface MemBucket {
  units: number;
  resetAt: number;
}
const mem = new Map<string, MemBucket>();
/** Bound the map so a spray of unique subjects cannot grow it without limit. */
const MEM_MAX_KEYS = 10_000;

function memConsume(subject: string, units: number, limit: number): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  let b = mem.get(subject);
  if (!b || b.resetAt <= now) {
    if (mem.size >= MEM_MAX_KEYS) {
      for (const [k, v] of mem) if (v.resetAt <= now) mem.delete(k);
      if (mem.size >= MEM_MAX_KEYS) mem.clear();
    }
    b = { units: 0, resetAt: now + windowMs };
    mem.set(subject, b);
  }
  if (b.units + units > limit) return false;
  b.units += units;
  return true;
}

// ---------------------------------------------------------------------------
// Caller identity
// ---------------------------------------------------------------------------

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface Caller {
  subject: string;
  tier: Tier;
  keyId: string | null;
  dailyUnitCap: number;
}

export function clientIpFromHeaders(h: Headers): string {
  // Vercel sets x-forwarded-for; take the first hop, which is the client.
  const fwd = h.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return h.get('x-real-ip') ?? 'unknown';
}

export function clientIp(req: NextRequest): string {
  return clientIpFromHeaders(req.headers);
}

/** Paths where an OAuth access token stands in for its API key. */
export const TOKEN_PATHS = ['/api/mcp', '/api/account/mcp', '/api/npd/search'];

export async function identify(req: NextRequest): Promise<Caller> {
  return identifyFromHeaders(req.headers, req.nextUrl.pathname);
}

/**
 * The one implementation behind `identify`. Server components have headers()
 * but no request, so they pass the headers and the path they stand for.
 */
export async function identifyFromHeaders(h: Headers, path: string): Promise<Caller> {
  const header =
    h.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    h.get('x-api-key') ??
    '';

  if (header) {
    try {
      const keyHash = await sha256Hex(header);
      // An OAuth access token (MCP sign-in) stands for the API key it was
      // issued against; the key's own state is checked below either way.
      // Audience: a token is accepted only where MCP traffic arrives (the two
      // MCP endpoints, and the search route their tools call), never on the
      // REST API, so a token leaked from a connector is not the key itself.
      const tokenAllowed = TOKEN_PATHS.some((p) => path.startsWith(p));
      const tokenKeyId =
        header.startsWith(ACCESS_PREFIX) && tokenAllowed
          ? await keyIdForAccessToken(header, prisma as unknown as OAuthDb, Date.now())
          : null;
      const row = header.startsWith(ACCESS_PREFIX)
        ? tokenKeyId
          ? await prisma.apiKey.findUnique({ where: { id: tokenKeyId } })
          : null
        : await prisma.apiKey.findUnique({ where: { keyHash } });
      // An expired trial key or a lapsed developer key is refused exactly
      // like a revoked one.
      if (keyIsLive(row, Date.now())) {
        const tier = TIERS[row.tier] ?? TIERS.free;
        // Fire and forget, because awaiting it would put a write on the hot
        // path of every authenticated request. last_used_at decides when a
        // developer key lapses; a key needs one write to land in ~90 days.
        void prisma.apiKey
          .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
          .catch(() => {});
        return {
          subject: `key:${row.id}`,
          tier,
          keyId: row.id,
          dailyUnitCap: row.dailyUnitCap ?? tier.perDay,
        };
      }
      // A presented-but-invalid key is not silently downgraded to anonymous:
      // the caller believes they are authenticated and should be told they
      // are not, rather than quietly hitting a 30x smaller quota.
      return {
        subject: `badkey:${keyHash.slice(0, 16)}`,
        tier: TIERS.anonymous,
        keyId: null,
        dailyUnitCap: 0,
      };
    } catch {
      // Database unreachable. Serve as anonymous rather than 500, but mark it,
      // so a sign-in-only surface can answer 503 instead of "invalid token"
      // (which would make an MCP client discard a good token).
      return {
        subject: `dberror:${clientIpFromHeaders(h)}`,
        tier: TIERS.anonymous,
        keyId: null,
        dailyUnitCap: TIERS.anonymous.perDay,
      };
    }
  }
  return {
    subject: `ip:${clientIpFromHeaders(h)}`,
    tier: TIERS.anonymous,
    keyId: null,
    dailyUnitCap: TIERS.anonymous.perDay,
  };
}

// ---------------------------------------------------------------------------
// Layers 2 and 3 — durable
// ---------------------------------------------------------------------------

function windowIds(subject: string) {
  const now = Date.now();
  return {
    minute: `${subject}:m:${Math.floor(now / 60_000)}`,
    day: `${subject}:d:${Math.floor(now / 86_400_000)}`,
    utcDay: new Date(now).toISOString().slice(0, 10),
  };
}

/** Atomic increment-and-read. One round trip; the returned total is the decision. */
export async function bump(id: string, units: number, ttlMs: number): Promise<number | null> {
  try {
    const expiresAt = new Date(Date.now() + ttlMs);
    const rows = await prisma.$queryRaw<{ units: number }[]>`
      INSERT INTO rate_limit_buckets (id, units, expires_at)
      VALUES (${id}, ${units}, ${expiresAt})
      ON CONFLICT (id) DO UPDATE
        SET units = rate_limit_buckets.units + ${units}
      RETURNING units
    `;
    return rows[0]?.units ?? null;
  } catch {
    return null; // degrade to allow
  }
}

/** Reads a counter without changing it. 0 when the bucket does not exist; null when the table cannot be read. */
export async function peekBucket(id: string): Promise<number | null> {
  try {
    const rows = await prisma.$queryRaw<{ units: number }[]>`
      SELECT units FROM rate_limit_buckets WHERE id = ${id} AND expires_at > ${new Date()}
    `;
    return rows[0]?.units ?? 0;
  } catch {
    return null;
  }
}

/** Rows deleted per statement, so one purge never holds a long lock on the table. */
export const PURGE_BATCH = 50_000;

/**
 * Deletes counters past their expiry. bump() sets expires_at on every insert
 * (the only insert into this table), and every bucket id carries its own
 * minute, hour or day, with an expiry past the end of it, so no later request
 * touches an expired row. Purging only stops rows piling up and keeps the ids
 * they carry from outliving their use. Run from a daily cron.
 *
 * Deletes in batches of PURGE_BATCH until a batch comes back short or the
 * deadline passes (what is left goes on the next run). Returns rows deleted,
 * or null on error (rows already deleted stay deleted).
 */
export async function purgeExpiredBuckets(
  now: Date = new Date(),
  o: { deadlineMs?: number; clock?: () => number } = {},
): Promise<number | null> {
  const clock = o.clock ?? Date.now;
  const until = clock() + (o.deadlineMs ?? 10_000);
  let total = 0;
  try {
    for (;;) {
      const n = await prisma.$executeRaw`
        DELETE FROM rate_limit_buckets
        WHERE id IN (SELECT id FROM rate_limit_buckets WHERE expires_at < ${now} LIMIT ${PURGE_BATCH})`;
      total += n;
      if (n < PURGE_BATCH || clock() >= until) return total;
    }
  } catch {
    return null;
  }
}

export async function recordSpend(
  utcDay: string,
  units: number,
  shape: string = 'default',
): Promise<number | null> {
  // Per-shape flag: spend that is not warehouse spend never reaches the ledger.
  if (NON_WAREHOUSE_SHAPES.has(shape)) return null;
  try {
    const usd = units * USD_PER_UNIT;
    const rows = await prisma.$queryRaw<{ units: number }[]>`
      INSERT INTO usage_ledger (day, units, estimated_usd, requests, updated_at)
      VALUES (${utcDay}, ${units}, ${usd}, 1, NOW())
      ON CONFLICT (day) DO UPDATE
        SET units = usage_ledger.units + ${units},
            estimated_usd = usage_ledger.estimated_usd + ${usd},
            requests = usage_ledger.requests + 1,
            updated_at = NOW()
      RETURNING units
    `;
    return rows[0]?.units ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface LimitResult {
  ok: boolean;
  /** Present when ok is false: a ready-to-return response. */
  response?: NextResponse;
  caller: Caller;
  units: number;
}

export interface LimitOptions {
  /** Key into ROUTE_COST. Unknown shapes fall back to `default`. */
  shape?: string;
  /** Override the table entirely. */
  units?: number;
}

function deny(status: number, message: string, retryAfterSec: number, caller: Caller) {
  return NextResponse.json(
    {
      error: message,
      tier: caller.tier.name,
      retry_after_seconds: retryAfterSec,
      docs: 'https://ainpi.dev/developer#rate-limits',
      // Anonymous callers are told the upgrade exists; a partner hitting their
      // own ceiling does not need to be sold to.
      ...(caller.keyId
        ? {}
        : { hint: 'Higher limits are free with an API key. See the docs link.' }),
    },
    {
      status,
      headers: {
        'retry-after': String(retryAfterSec),
        'cache-control': 'no-store',
      },
    },
  );
}

/**
 * Check and consume quota. Call at the top of a handler, before any billable
 * work. Returns `{ ok: false, response }` when the caller must be refused.
 */
export async function enforceRateLimit(
  req: NextRequest,
  opts: LimitOptions = {},
): Promise<LimitResult> {
  return enforceForCaller(await identify(req), opts);
}

/** `enforceRateLimit` for a server component, which has headers() and no request. */
export async function enforceRateLimitFromHeaders(
  h: Headers,
  path: string,
  opts: LimitOptions = {},
): Promise<LimitResult> {
  return enforceForCaller(await identifyFromHeaders(h, path), opts);
}

/**
 * The same checks for a caller already identified, e.g. an MCP tool charging
 * its own cost on top of the per-request charge the MCP route took.
 */
export async function enforceForCaller(
  caller: Caller,
  opts: LimitOptions = {},
): Promise<LimitResult> {
  const units = opts.units ?? ROUTE_COST[opts.shape ?? 'default'] ?? ROUTE_COST.default;

  // Free surfaces skip every layer: charging quota for a CDN read would make
  // the MCP server's static tools feel metered when they cost nothing.
  if (units === 0) return { ok: true, caller, units };

  if (caller.dailyUnitCap === 0) {
    return {
      ok: false,
      caller,
      units,
      response: deny(401, 'API key not recognised, revoked or expired.', 60, caller),
    };
  }

  const w = windowIds(caller.subject);

  // Layer 1
  if (!memConsume(w.minute, units, caller.tier.perMinute)) {
    return {
      ok: false,
      caller,
      units,
      response: deny(429, 'Rate limit exceeded (per minute).', 60, caller),
    };
  }

  // Layer 2
  const minuteTotal = await bump(w.minute, units, 120_000);
  if (minuteTotal !== null && minuteTotal > caller.tier.perMinute) {
    return {
      ok: false,
      caller,
      units,
      response: deny(429, 'Rate limit exceeded (per minute).', 60, caller),
    };
  }
  const dayTotal = await bump(w.day, units, 172_800_000);
  if (dayTotal !== null && dayTotal > caller.dailyUnitCap) {
    return {
      ok: false,
      caller,
      units,
      response: deny(429, 'Daily quota exhausted.', 3600, caller),
    };
  }

  // Self-serve pool: every trial and developer key together, before the
  // global ledger. The bucket keeps its old name so a deploy mid-day does
  // not reset the count.
  if (SELF_SERVE_POOL_TIERS.includes(caller.tier.name)) {
    const pool = await bump(`pool:trial:d:${w.utcDay}`, units, 172_800_000);
    if (pool !== null && pool > TRIAL_POOL_UNITS) {
      return {
        ok: false,
        caller,
        units,
        response: deny(
          503,
          'Self-serve key capacity for today is used up. It resets at 00:00 UTC. Static data under /api/v1/ is unaffected.',
          3600,
          caller,
        ),
      };
    }
  }

  // Layer 3
  const globalUnits = await recordSpend(w.utcDay, units, opts.shape ?? 'default');
  if (
    globalUnits !== null &&
    globalUnits > DAILY_BREAKER_UNITS &&
    !caller.tier.survivesBreaker
  ) {
    void prisma.usageLedger
      .update({ where: { day: w.utcDay }, data: { breakerTripped: true } })
      .catch(() => {});
    return {
      ok: false,
      caller,
      units,
      response: deny(
        503,
        'Service temporarily limited: the daily query budget for anonymous ' +
          'and trial traffic is exhausted. Static data under /api/v1/ is unaffected and ' +
          'remains free.',
        3600,
        caller,
      ),
    };
  }

  return { ok: true, caller, units };
}

/** Advertise remaining budget on successful responses. */
export function withRateLimitHeaders(res: NextResponse, r: LimitResult): NextResponse {
  res.headers.set('x-ratelimit-tier', r.caller.tier.name);
  res.headers.set('x-ratelimit-cost-units', String(r.units));
  res.headers.set('x-ratelimit-limit-day', String(r.caller.dailyUnitCap));
  return res;
}
