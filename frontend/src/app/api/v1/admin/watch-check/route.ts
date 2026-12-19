/**
 * GET /api/v1/admin/watch-check: daily Vercel cron (frontend/vercel.json).
 *
 * Returns {skipped:"not enabled", expired} unless WATCH_ENABLED=1, after
 * deleting unconfirmed sign-ups past 7 days (which every authorized run does).
 * Otherwise runs
 * runWatchCheck() in src/lib/watch-run.ts: expire unconfirmed sign-ups,
 * read the removal list (skip the run if it cannot be read), drop removed
 * NPIs, check up to NPIS_PER_RUN watched NPIs least recently checked first
 * against the cheap sources (exclusions index, enrichment shard on R2, live
 * NPPES, and the BigQuery digest only once per NPI per new release, under the
 * shared daily profile ceiling), queue the changes, then send at most one
 * email per address per UTC day, claiming each send first.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`. The response is counts only.
 */
import { NextRequest, NextResponse } from 'next/server';

import { UNCONFIRMED_TTL_DAYS, isWatchEnabled, watchSecret } from '@/lib/watch';
import { checkDeps } from '@/lib/watch-deps';
import { runWatchCheck } from '@/lib/watch-run';
import { prismaWatchDb } from '@/lib/watch-store';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function authorize(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return (req.headers.get('authorization') || '') === `Bearer ${secret}`;
}

/**
 * Deletes unconfirmed sign-ups past their 7 days on a run that does nothing
 * else (watch off, or no secret), so the promise in docs/privacy.md holds
 * while watch is switched off. Null when the tables cannot be read (for
 * example, never created): nothing to expire.
 */
async function expireOnly(): Promise<number | null> {
  try {
    const c = await prismaWatchDb().cleanup(new Date(Date.now() - UNCONFIRMED_TTL_DAYS * 86_400_000));
    return c.expired;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  if (!authorize(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isWatchEnabled()) return NextResponse.json({ skipped: 'not enabled', expired: await expireOnly() });
  const secret = watchSecret();
  if (!secret) return NextResponse.json({ skipped: 'no secret', expired: await expireOnly() });
  try {
    const summary = await runWatchCheck(checkDeps(secret));
    // Counts only. `read` is the positive control: a source at 0 was not compared at all.
    console.log('[watch] check', JSON.stringify(summary));
    return NextResponse.json(summary);
  } catch (err) {
    console.error('[watch] check failed:', err instanceof Error ? err.name : 'unknown');
    return NextResponse.json({ error: 'check failed' }, { status: 500 });
  }
}
