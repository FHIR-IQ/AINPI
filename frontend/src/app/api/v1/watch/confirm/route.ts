/**
 * GET /api/v1/watch/confirm?t=<token>: the link in the confirmation email.
 * Starts the watch (double opt-in). Answers a short plain page, never a
 * redirect, so it reads the same whether or not /watch is open.
 */
import { NextRequest } from 'next/server';

import { DISABLED_SENTENCE, isWatchEnabled } from '@/lib/watch';
import { confirmDeps } from '@/lib/watch-deps';
import { confirmWatch, type ConfirmOutcome } from '@/lib/watch-run';
import { watchPage } from '@/lib/watch-page';

export const dynamic = 'force-dynamic';

const SAY: Record<ConfirmOutcome, [number, string]> = {
  confirmed: [200, 'Your watch has started. We check every day and email you only when something changed. Every alert has a one-click link to stop.'],
  already: [200, 'This watch is already confirmed. Nothing else to do.'],
  invalid: [404, 'This link is not valid. It may have been replaced by a newer email, or the request was deleted.'],
  expired: [410, 'This link has expired. Please sign up again on ainpi.dev/watch.'],
  full: [503, 'Watch alerts are full for now, so this watch could not start. Please try again later.'],
};

export async function GET(req: NextRequest) {
  if (!isWatchEnabled()) return watchPage(404, DISABLED_SENTENCE);
  const token = req.nextUrl.searchParams.get('t') ?? '';
  try {
    const [status, text] = SAY[await confirmWatch(token, await confirmDeps())];
    return watchPage(status, text);
  } catch (err) {
    console.error('[watch] confirm failed:', err instanceof Error ? err.name : 'unknown');
    return watchPage(503, 'Something went wrong. Please open the link again later.');
  }
}
