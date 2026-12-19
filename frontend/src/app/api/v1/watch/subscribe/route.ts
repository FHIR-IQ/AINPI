/**
 * POST /api/v1/watch/subscribe: ask to watch up to 25 NPIs (/watch).
 *
 * Answers 404 with a sentence unless WATCH_ENABLED=1. Order: per-IP limit
 * (3/min, 10/UTC day, `watch:` namespace), body cap (16 KB, 413), honeypot
 * (same 200, nothing stored), validation (links refused), then
 * subscribeWatch() in src/lib/watch-run.ts: NPIs removed in full force dropped
 * silently, the global gates (address cap, new-address ceiling, email cap)
 * peeked before the address is looked at, at most one automated email per
 * address per UTC day. 503 when the removal list cannot be read. The answer is the same for a new address, a pending
 * one and a confirmed one. Nothing is watched until the emailed link is
 * opened. Logs an error code only, never the address or an NPI.
 */
import { NextRequest, NextResponse } from 'next/server';

import { bump, clientIp } from '@/lib/rate-limit';
import { DISABLED_SENTENCE, isWatchEnabled, parseWatchRequest, watchSecret } from '@/lib/watch';
import { subscribeDeps } from '@/lib/watch-deps';
import { subscribeWatch } from '@/lib/watch-run';

export const dynamic = 'force-dynamic';

const PER_MINUTE = 3;
const PER_DAY = 10;
const MAX_BODY_BYTES = 16_384;

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

function errorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; name?: unknown };
    if (typeof e.code === 'string' && e.code) return e.code;
    if (typeof e.name === 'string' && e.name) return e.name;
  }
  return 'unknown';
}

export async function POST(req: NextRequest) {
  if (!isWatchEnabled()) return fail(404, DISABLED_SENTENCE);
  const secret = watchSecret();
  if (!secret) return fail(503, DISABLED_SENTENCE);

  const ip = clientIp(req);
  const now = Date.now();
  const m = await bump(`watch:ip:${ip}:m:${Math.floor(now / 60_000)}`, 1, 120_000);
  const d = await bump(`watch:ip:${ip}:d:${Math.floor(now / 86_400_000)}`, 1, 172_800_000);
  if ((m !== null && m > PER_MINUTE) || (d !== null && d > PER_DAY)) {
    return fail(429, 'Too many requests. Please try again later.');
  }

  const length = Number(req.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return fail(413, 'Please shorten the list and try again.');
  }
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return fail(400, 'Please fill in the form and try again.');
  }
  if (raw.length > MAX_BODY_BYTES) return fail(413, 'Please shorten the list and try again.');
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, 'Please fill in the form and try again.');
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const trap = (body as Record<string, unknown>).website;
    if (typeof trap === 'string' && trap.trim() !== '') return NextResponse.json({ ok: true });
  }
  const parsed = parseWatchRequest(body);
  if (!parsed.ok) return fail(400, parsed.error);

  try {
    const deps = await subscribeDeps(secret);
    // The removal list cannot be read: nothing is stored that could include a removed NPI.
    if (!deps) return fail(503, 'Watch alerts are not available just now. Please try again later.');
    const outcome = await subscribeWatch(parsed.value, deps);
    if (outcome === 'paused') return fail(503, 'New watches are paused for today. Please try again tomorrow.');
    if (outcome === 'full') return fail(503, 'Watch alerts are full for now. Please try again later.');
    if (outcome === 'send-failed') {
      return fail(503, 'We could not send the confirmation email. Please check the address and try again.');
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[watch] subscribe failed:', errorCode(err));
    return fail(503, DISABLED_SENTENCE);
  }
}
