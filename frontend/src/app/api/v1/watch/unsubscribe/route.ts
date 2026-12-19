/**
 * /api/v1/watch/unsubscribe?t=<token>: the stop link in every alert.
 *
 * GET shows a page with one button and deletes nothing, so a mail scanner
 * that follows the link cannot unsubscribe anyone. POST deletes the address,
 * every watch and every queued change; it is also the RFC 8058
 * List-Unsubscribe-Post target, which mail clients call with the token in
 * the URL.
 *
 * Works even when WATCH_ENABLED is unset: a person who signed up must always
 * be able to leave.
 */
import { NextRequest } from 'next/server';

import { prismaWatchDb } from '@/lib/watch-store';
import { watchSecret } from '@/lib/watch';
import { unsubscribeWatch } from '@/lib/watch-run';
import { selfAction, watchPage } from '@/lib/watch-page';

export const dynamic = 'force-dynamic';

const PATH = '/api/v1/watch/unsubscribe';
const INVALID = 'This link is not valid, or the address was already deleted.';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('t') ?? '';
  if (!token || token.length > 200) return watchPage(404, INVALID);
  return watchPage(200, 'Press the button to stop these emails and delete your address and every NPI it watches.', {
    action: selfAction(PATH, token),
    button: 'Stop and delete',
  });
}

export async function POST(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('t') ?? '';
  try {
    const r = await unsubscribeWatch(token, { db: prismaWatchDb(), secret: watchSecret() });
    if (r === 'done') return watchPage(200, 'Done. Your address and every NPI it watched have been deleted. You will get no more watch emails.');
    return watchPage(404, INVALID);
  } catch (err) {
    console.error('[watch] unsubscribe failed:', err instanceof Error ? err.name : 'unknown');
    return watchPage(503, 'Something went wrong. Please open the link again later.');
  }
}
