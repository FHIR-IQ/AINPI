/**
 * Manage self-serve keys (/access): developer keys, and the 14-day trial keys
 * issued before 2026-12-22. Every change is a dry run unless --confirm is
 * passed.
 *
 *   npx tsx scripts/trial.ts list
 *   npx tsx scripts/trial.ts extend  <signup-id> [--days 7] [--confirm]
 *   npx tsx scripts/trial.ts convert <signup-id> [--tier partner] [--confirm]
 *   npx tsx scripts/trial.ts revoke  <signup-id> [--confirm]
 *
 * extend: for a developer key, restores it (a lapsed key works again) by
 * counting today as its last use, and re-arms the lapse notices; it never
 * gives the key an end date. For a trial key, pushes its end out by --days
 * and re-arms the trial emails.
 *
 * convert: the holder became a partner or customer. Their existing key keeps
 * working (same secret, nothing to resend): it moves to the given tier
 * (partner by default), loses any end date and daily cap, and no more
 * self-serve emails go out. revoke: stops the key now; the form will not
 * issue this address another key.
 *
 * Required env (frontend/.env.local copied to .env): POSTGRES_PRISMA_URL.
 */
import { PrismaClient } from '@prisma/client';

import { DEVELOPER_TIER, keyIsLive, lapseAt } from '../src/lib/key-liveness';
import { TIERS } from '../src/lib/rate-limit';

const prisma = new PrismaClient();
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
const confirm = process.argv.includes('--confirm');
const day = (d: Date) => d.toISOString().slice(0, 10);

async function load(id: string | undefined) {
  if (!id || id.startsWith('--')) {
    console.error('A signup id is required (see `list`).');
    process.exit(2);
  }
  const t = await prisma.trialSignup.findUnique({ where: { id } });
  if (!t) {
    console.error(`No sign-up with id ${id}.`);
    process.exit(1);
  }
  if (!t.apiKeyId) {
    console.error('This sign-up has no key on record.');
    process.exit(1);
  }
  const key = await prisma.apiKey.findUnique({ where: { id: t.apiKeyId } });
  if (!key) {
    console.error('The key on record no longer exists.');
    process.exit(1);
  }
  console.log(`${t.organization}: ${t.contactName} <${t.email}>, tier ${key.tier}, ${describe(t, key)}`);
  return { t: t as typeof t & { apiKeyId: string }, key };
}

type Row = { convertedAt: Date | null; revokedAt: Date | null; expiresAt: Date | null };
type Key = Parameters<typeof keyIsLive>[0] & object;

function describe(t: Row, key: Key): string {
  if (t.convertedAt) return 'customer';
  if (t.revokedAt || key.revokedAt || !key.active) return 'revoked';
  const live = keyIsLive({ ...key }, Date.now());
  if (key.expiresAt) return live ? `trial, ends ${day(key.expiresAt)}` : `expired ${day(key.expiresAt)}`;
  if (key.tier === DEVELOPER_TIER) {
    const lapse = day(lapseAt(key));
    return live ? `developer, lapses ${lapse} if unused` : `lapsed ${lapse}`;
  }
  return 'active';
}

async function main() {
  const [cmd, id] = process.argv.slice(2);
  if (cmd === 'list') {
    const rows = await prisma.trialSignup.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    if (!rows.length) return console.log('No sign-ups yet.');
    const keys = await prisma.apiKey.findMany({
      where: { id: { in: rows.map((r) => r.apiKeyId).filter((x): x is string => Boolean(x)) } },
    });
    const byId = new Map(keys.map((k) => [k.id, k]));
    for (const r of rows) {
      const key = r.apiKeyId ? byId.get(r.apiKeyId) : undefined;
      const state = key ? describe(r, key) : 'no key';
      console.log(`${r.id}  ${state.padEnd(38)} ${r.organization.slice(0, 40).padEnd(40)} ${r.email}`);
    }
    return;
  }
  if (cmd === 'extend') {
    const { t, key } = await load(id);
    if (!t.expiresAt) {
      if (!confirm) return console.log('Dry run. --confirm counts today as the key\'s last use, so it works again for 90 days of non-use.');
      await prisma.apiKey.update({ where: { id: t.apiKeyId }, data: { lastUsedAt: new Date(), active: true, revokedAt: null } });
      await prisma.trialSignup.update({
        where: { id: t.id },
        data: { lapseReminderSentAt: null, lapsedSentAt: null, revokedAt: null },
      });
      return console.log(`Restored. The ${key.tier} key works again and lapses after 90 days without use.`);
    }
    const days = Number(arg('days'));
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      console.error('--days must be a whole number from 1 to 90 for a trial key.');
      process.exit(2);
    }
    const base = Math.max(Date.now(), t.expiresAt.getTime());
    const expiresAt = new Date(base + days * 86_400_000);
    if (!confirm) return console.log(`Dry run. --confirm moves the end to ${day(expiresAt)}.`);
    await prisma.apiKey.update({ where: { id: t.apiKeyId }, data: { expiresAt, active: true, revokedAt: null } });
    await prisma.trialSignup.update({ where: { id: t.id }, data: { expiresAt, reminderSentAt: null, endedSentAt: null, revokedAt: null } });
    return console.log(`Extended to ${day(expiresAt)}. The key works again if it had expired.`);
  }
  if (cmd === 'convert') {
    const tier = arg('tier') ?? 'partner';
    if (!TIERS[tier] || ['anonymous', 'trial', DEVELOPER_TIER].includes(tier)) {
      console.error('--tier must be free, partner or enterprise.');
      process.exit(2);
    }
    const { t } = await load(id);
    if (!confirm) return console.log(`Dry run. --confirm moves the key to tier ${tier} with no end date and stops self-serve emails.`);
    await prisma.apiKey.update({
      where: { id: t.apiKeyId },
      data: { tier, expiresAt: null, dailyUnitCap: null, active: true, revokedAt: null, notes: `Converted from self-serve sign-up ${t.id}.` },
    });
    await prisma.trialSignup.update({ where: { id: t.id }, data: { convertedAt: new Date() } });
    return console.log(`Converted. The same key now runs on tier ${tier}; nothing needs resending.`);
  }
  if (cmd === 'revoke') {
    const { t } = await load(id);
    if (!confirm) return console.log('Dry run. --confirm stops the key now.');
    await prisma.apiKey.update({ where: { id: t.apiKeyId }, data: { active: false, revokedAt: new Date() } });
    await prisma.trialSignup.update({ where: { id: t.id }, data: { revokedAt: new Date() } });
    return console.log('Revoked. No more emails go to this address, and the form will not issue it another key.');
  }
  console.error('Usage: list | extend <id> [--days N] | convert <id> [--tier partner] | revoke <id>  (add --confirm)');
  process.exit(2);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.name : 'error');
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
