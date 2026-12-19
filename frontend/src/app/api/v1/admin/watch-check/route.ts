/**
 * GET /api/v1/admin/watch-check: daily Vercel cron (frontend/vercel.json).
 *
 * Returns {skipped:"not enabled"} unless WATCH_ENABLED=1. Otherwise runs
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

import { isWatchEnabled, watchSecret } from '@/lib/watch';
import { checkDeps } from '@/lib/watch-deps';
import { runWatchCheck } from '@/lib/watch-run';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function authorize(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return (req.headers.get('authorization') || '') === `Bearer ${secret}`;
}

export async function GET(req: NextRequest) {
  if (!authorize(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isWatchEnabled()) return NextResponse.json({ skipped: 'not enabled' });
  const secret = watchSecret();
  if (!secret) return NextResponse.json({ skipped: 'no secret' });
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
