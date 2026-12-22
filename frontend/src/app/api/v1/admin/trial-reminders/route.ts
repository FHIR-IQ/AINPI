/**
 * GET /api/v1/admin/trial-reminders: daily cron (frontend/vercel.json).
 * Auth: `Authorization: Bearer ${CRON_SECRET}`, as the other admin crons.
 *
 * Old 14-day trial keys: a reminder once fewer than REMINDER_DAYS_BEFORE days
 * remain, and a notice once the key has expired. Developer keys (no end
 * date): a reminder within LAPSE_REMINDER_DAYS_BEFORE days of a lapse for
 * inactivity, re-armed if the key is used again, and a notice after it
 * lapses (lapseAction in src/lib/trial.ts). Each send is claimed first with
 * a conditional update (the column is still null), and released if the send
 * fails, so overlapping runs cannot double-send and a failed send is retried
 * on the next run. At most MAX_SENDS emails a run, all kinds together. The
 * trial queries compare expiresAt, which a developer row's null never
 * satisfies, so the two kinds cannot mix.
 */
import { NextRequest, NextResponse } from 'next/server';

import { prisma } from '@/lib/prisma';
import { sendTrialEmail } from '@/lib/admin-email';
import { lapseAt } from '@/lib/key-liveness';
import {
  REMINDER_DAYS_BEFORE,
  endedEmail,
  lapseAction,
  lapseReminderEmail,
  lapsedEmail,
  reminderEmail,
} from '@/lib/trial';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_SENDS = 50;
/** Developer-key rows read a run: PAGE * MAX_PAGES. */
const PAGE = 500;
const MAX_PAGES = 20;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return (req.headers.get('authorization') || '') === `Bearer ${secret}`;
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const now = new Date();
  const soon = new Date(now.getTime() + REMINDER_DAYS_BEFORE * 86_400_000);
  let reminded = 0;
  let ended = 0;
  let lapseReminded = 0;
  let lapsed = 0;
  let failed = 0;

  try {
    const due = await prisma.trialSignup.findMany({
      where: { convertedAt: null, revokedAt: null, reminderSentAt: null, expiresAt: { gt: now, lte: soon } },
      orderBy: { expiresAt: 'asc' },
      take: MAX_SENDS,
    });
    for (const t of due) {
      const claim = await prisma.trialSignup.updateMany({
        where: { id: t.id, reminderSentAt: null },
        data: { reminderSentAt: now },
      });
      if (claim.count !== 1) continue;
      if (await sendTrialEmail(reminderEmail(t.contactName, t.organization, t.email, t.expiresAt as Date))) reminded++;
      else {
        failed++;
        // A failed release must not abort the run; worst case this email is skipped.
        await prisma.trialSignup.update({ where: { id: t.id }, data: { reminderSentAt: null } }).catch(() => {});
      }
    }

    const over = await prisma.trialSignup.findMany({
      where: { convertedAt: null, revokedAt: null, endedSentAt: null, expiresAt: { lte: now } },
      orderBy: { expiresAt: 'asc' },
      take: Math.max(0, MAX_SENDS - due.length),
    });
    for (const t of over) {
      const claim = await prisma.trialSignup.updateMany({
        where: { id: t.id, endedSentAt: null },
        data: { endedSentAt: now },
      });
      if (claim.count !== 1) continue;
      if (await sendTrialEmail(endedEmail(t.contactName, t.organization, t.email))) ended++;
      else {
        failed++;
        await prisma.trialSignup.update({ where: { id: t.id }, data: { endedSentAt: null } }).catch(() => {});
      }
    }

    // Developer keys (no end date): a notice before a lapse for inactivity and
    // one after it. Rows are read in pages and matched to their keys, since
    // last use lives on api_keys and Prisma has no relation between the two.
    let sends = reminded + ended + failed;
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES && sends < MAX_SENDS; page++) {
      const rows = await prisma.trialSignup.findMany({
        // Page by id rather than a Prisma cursor: a row claimed as lapsed on
        // this run leaves the filter, and a cursor plus skip would then drop
        // the next row.
        where: {
          expiresAt: null,
          revokedAt: null,
          convertedAt: null,
          lapsedSentAt: null,
          apiKeyId: { not: null },
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      const keys = await prisma.apiKey.findMany({
        where: { id: { in: rows.map((r) => r.apiKeyId as string) } },
        select: { id: true, tier: true, active: true, revokedAt: true, expiresAt: true, createdAt: true, lastUsedAt: true },
      });
      const byId = new Map(keys.map((k) => [k.id, k]));
      for (const t of rows) {
        if (sends >= MAX_SENDS) break;
        const key = byId.get(t.apiKeyId as string) ?? null;
        const action = lapseAction(key, t, now);
        if (!action || !key) continue;
        if (action === 'rearm') {
          await prisma.trialSignup
            .updateMany({ where: { id: t.id, lapseReminderSentAt: { not: null } }, data: { lapseReminderSentAt: null } })
            .catch(() => {});
          continue;
        }
        const field = action === 'remind' ? 'lapseReminderSentAt' : 'lapsedSentAt';
        const claim = await prisma.trialSignup.updateMany({ where: { id: t.id, [field]: null }, data: { [field]: now } });
        if (claim.count !== 1) continue;
        sends++;
        const email =
          action === 'remind'
            ? lapseReminderEmail(t.contactName, t.organization, t.email, lapseAt(key))
            : lapsedEmail(t.contactName, t.organization, t.email);
        if (await sendTrialEmail(email)) {
          if (action === 'remind') lapseReminded++;
          else lapsed++;
        } else {
          failed++;
          await prisma.trialSignup.update({ where: { id: t.id }, data: { [field]: null } }).catch(() => {});
        }
      }
      if (rows.length < PAGE) break;
    }
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : 'error';
    console.error('[trial-reminders] failed:', code);
    return NextResponse.json({ ok: false, reminded, ended, lapseReminded, lapsed, failed, error: code }, { status: 500 });
  }
  return NextResponse.json({ ok: true, reminded, ended, lapseReminded, lapsed, failed });
}
