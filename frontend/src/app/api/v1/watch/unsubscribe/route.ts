/**
 * GET or POST /api/v1/watch/unsubscribe?t=<token>: one click deletes the
 * address, every watch and every queued change. POST serves the
 * List-Unsubscribe-Post one-click header (RFC 8058).
 *
 * Works even when WATCH_ENABLED is unset: a person who signed up must always
 * be able to leave.
 */
import { NextRequest } from 'next/server';

import { prismaWatchDb } from '@/lib/watch-store';
import { watchSecret } from '@/lib/watch';
import { unsubscribeWatch } from '@/lib/watch-run';
import { watchPage } from '@/lib/watch-page';

export const dynamic = 'force-dynamic';

async function handle(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('t') ?? '';
  try {
    const r = await unsubscribeWatch(token, { db: prismaWatchDb(), secret: watchSecret() });
    if (r === 'done') return watchPage(200, 'Done. Your address and every NPI it watched have been deleted. You will get no more watch emails.');
    return watchPage(404, 'This link is not valid, or the address was already deleted.');
  } catch (err) {
    console.error('[watch] unsubscribe failed:', err instanceof Error ? err.name : 'unknown');
    return watchPage(503, 'Something went wrong. Please open the link again later.');
  }
}

export const GET = handle;
export const POST = handle;
