/**
 * POST /api/v1/partners/apply: partner application from /access#partner.
 *
 * Order: per-IP limit (5/min, 20/UTC day; allowed if the counter is down),
 * body cap (16 KB, 413), honeypot (same 200, nothing stored), validation, one
 * stored row, then the admin alert and one acknowledgement email. A repeat is
 * another row and the same answer. An application grants nothing until it is
 * reviewed with scripts/partner.ts. Touches no paid service, so it is not in
 * ROUTE_COST.
 *
 * The response waits for both emails: the alert is how an application gets
 * noticed, and work left running after a response can be dropped.
 */
import { NextRequest, NextResponse } from 'next/server';

import { prisma } from '@/lib/prisma';
import { bump, clientIp } from '@/lib/rate-limit';
import { sendPartnerApplicationAlert, sendTrialEmail } from '@/lib/admin-email';
import { ackEmail, parseApplication } from '@/lib/partner';
import { CONTACT_EMAIL, normalizeEmail } from '@/lib/trial';
import { addressKey } from '@/lib/watch';

export const dynamic = 'force-dynamic';

const PER_MINUTE = 5;
const PER_DAY = 20;
const ACKS_PER_DAY = 50;
const MAX_BODY_BYTES = 16_384;
const TWO_DAYS = 172_800_000;

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

/** One acknowledgement per address and ACKS_PER_DAY in all, per UTC day. No counter, no email. */
async function mayAcknowledge(emailNorm: string, day: number): Promise<boolean> {
  const secret = process.env.WATCH_SECRET || process.env.CRON_SECRET || '';
  if ((await bump(`partner:mailto:${addressKey(emailNorm, secret)}:d:${day}`, 1, TWO_DAYS)) !== 1) return false;
  const all = await bump(`partner:ack:d:${day}`, 1, TWO_DAYS);
  return all !== null && all <= ACKS_PER_DAY;
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const now = Date.now();
  const day = Math.floor(now / 86_400_000);
  const perMinute = await bump(`partner:ip:${ip}:m:${Math.floor(now / 60_000)}`, 1, 120_000);
  const perDay = await bump(`partner:ip:${ip}:d:${day}`, 1, TWO_DAYS);
  if ((perMinute !== null && perMinute > PER_MINUTE) || (perDay !== null && perDay > PER_DAY)) {
    return fail(429, 'Too many submissions. Please try again later.');
  }

  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) {
    return fail(413, 'Please shorten your answers and try again.');
  }
  let body: unknown;
  try {
    // Measured too, because content-length can be absent.
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return fail(413, 'Please shorten your answers and try again.');
    body = JSON.parse(raw);
  } catch {
    return fail(400, 'Please fill in the form and try again.');
  }
  const trap = (body as Record<string, unknown> | null)?.website;
  if (typeof trap === 'string' && trap.trim() !== '') return NextResponse.json({ ok: true });

  const parsed = parseApplication(body);
  if (!parsed.ok) return fail(400, parsed.error);
  const v = parsed.value;
  const emailNorm = normalizeEmail(v.email);

  let id: string;
  try {
    const row = await prisma.partnerApplication.create({
      data: {
        ...v,
        emailNorm,
        ipAddress: ip === 'unknown' ? null : ip,
        userAgent: req.headers.get('user-agent')?.slice(0, 500) || null,
      },
      select: { id: true },
    });
    id = row.id;
  } catch (err) {
    // The code only: a database message can echo the submitted values.
    console.error('[partner] persist failed:', (err as { code?: string } | null)?.code ?? 'unknown');
    return fail(503, `Applications are not open just now. Please email ${CONTACT_EMAIL} instead.`);
  }

  const results = await Promise.allSettled([
    sendPartnerApplicationAlert({ id, ...v }),
    mayAcknowledge(emailNorm, day).then((ok) => (ok ? sendTrialEmail(ackEmail(v.email)) : true)),
  ]);
  if (results.some((r) => r.status === 'rejected')) {
    console.error('[partner] an email failed after the application was stored');
  }
  return NextResponse.json({ ok: true });
}
