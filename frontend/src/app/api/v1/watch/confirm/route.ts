/**
 * /api/v1/watch/confirm?t=<token>: the link in the confirmation email.
 *
 * GET shows a page with one Confirm button and changes nothing, so a mail
 * scanner that follows the link cannot start a watch. The button POSTs back
 * here, and the POST starts the watch (double opt-in). Answers are short
 * plain pages, never a redirect. 503 when the removal list cannot be read.
 */
import { NextRequest } from 'next/server';

import { DISABLED_SENTENCE, isWatchEnabled } from '@/lib/watch';
import { confirmDeps } from '@/lib/watch-deps';
import { confirmWatch, type ConfirmOutcome } from '@/lib/watch-run';
import { selfAction, watchPage } from '@/lib/watch-page';

export const dynamic = 'force-dynamic';

const PATH = '/api/v1/watch/confirm';

const SAY: Record<ConfirmOutcome, [number, string]> = {
  confirmed: [200, 'Your watch has started. We email you only when something we check has changed. Every alert has a link to stop.'],
  already: [200, 'This watch is already confirmed. Nothing else to do.'],
  invalid: [404, 'This link is not valid. It may have been replaced by a newer email, or the request was deleted.'],
  expired: [410, 'This link has expired. Please sign up again on ainpi.dev/watch.'],
  full: [503, 'Watch alerts are full for now, so this watch could not start. Please try again later.'],
  empty: [200, 'None of these NPIs can be watched, so nothing was stored.'],
};

const UNAVAILABLE = 'Watch alerts are not available just now. Please open the link again later.';

export async function GET(req: NextRequest) {
  if (!isWatchEnabled()) return watchPage(404, DISABLED_SENTENCE);
  const token = req.nextUrl.searchParams.get('t') ?? '';
  if (!token || token.length > 200) return watchPage(404, SAY.invalid[1]);
  return watchPage(200, 'Press the button to start watching these NPIs.', { action: selfAction(PATH, token), button: 'Confirm' });
}

export async function POST(req: NextRequest) {
  if (!isWatchEnabled()) return watchPage(404, DISABLED_SENTENCE);
  const token = req.nextUrl.searchParams.get('t') ?? '';
  try {
    const deps = await confirmDeps();
    if (!deps) return watchPage(503, UNAVAILABLE);
    const [status, text] = SAY[await confirmWatch(token, deps)];
    return watchPage(status, text);
  } catch (err) {
    console.error('[watch] confirm failed:', err instanceof Error ? err.name : 'unknown');
    return watchPage(503, UNAVAILABLE);
  }
}
