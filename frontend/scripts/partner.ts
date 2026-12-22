/**
 * Review partner applications (/access#partner). Every change is a dry run
 * unless --confirm is passed. The admin alert for each application carries
 * its commands.
 *
 *   npx tsx scripts/partner.ts list [--all]
 *   npx tsx scripts/partner.ts approve <id> [--key <api-key-id> | --new] [--confirm]
 *   npx tsx scripts/partner.ts decline <id> [--notify] [--confirm]
 *
 * approve: a working self-serve key on the applicant's address moves to the
 * partner tier (same key). With no working key, a new partner key is emailed
 * and switched on once the email is accepted; if anything fails before that,
 * the application stays pending and the key never works. --key acts on another
 * key. --new issues a new key even when there is one, for someone who lost
 * theirs; every key it replaces stops working, and so do the sign-ins made
 * with them. decline emails only with --notify. Keys are never printed.
 *
 * Required env (frontend/.env.local copied to .env): POSTGRES_PRISMA_URL,
 * RESEND_API_KEY. Optional: RESEND_FROM_ADDRESS, ADMIN_EMAIL (reply-to).
 */
import { PrismaClient } from '@prisma/client';
import { Resend } from 'resend';

import {
  approveApplication, declineApplication, loadApproval, type ApproveOptions, type PartnerDb,
} from '../src/lib/partner';
import { CONTACT_EMAIL, type Email } from '../src/lib/trial';

const prisma = new PrismaClient();
const db = prisma as unknown as PartnerDb;
const flag = (name: string) => process.argv.includes(`--${name}`);
const day = (d: Date) => d.toISOString().slice(0, 10);

async function send(e: Email): Promise<boolean> {
  const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: process.env.RESEND_FROM_ADDRESS || 'AINPI <reports@ainpi.dev>',
    to: e.to,
    replyTo: process.env.ADMIN_EMAIL || CONTACT_EMAIL,
    subject: e.subject,
    text: e.text,
  });
  if (error) console.error(`Email failed: ${error.name}`);
  return !error;
}

function die(msg: string, code = 1): never {
  console.error(msg);
  process.exit(code);
}

async function main() {
  const [cmd, id] = process.argv.slice(2);
  if (cmd === 'list') {
    const rows = await prisma.partnerApplication.findMany({
      where: flag('all') ? {} : { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    if (!rows.length) return console.log(flag('all') ? 'No applications yet.' : 'Nothing waiting for review.');
    for (const r of rows) {
      console.log(`${r.id}  ${r.status.padEnd(8)}  ${day(r.createdAt)}  ${r.organization} (${r.orgType}): ${r.contactName} <${r.email}>`);
    }
    return;
  }
  if ((cmd !== 'approve' && cmd !== 'decline') || !id || id.startsWith('--')) {
    die('Usage: list [--all] | approve <id> [--key <api-key-id> | --new] | decline <id> [--notify]  (add --confirm)', 2);
  }
  const confirm = flag('confirm');
  if (confirm && (cmd === 'approve' || flag('notify')) && !process.env.RESEND_API_KEY) {
    die('RESEND_API_KEY is not set; nothing changed.');
  }

  if (cmd === 'decline') {
    if (!confirm) {
      const a = (await db.partnerApplication.findUnique({ where: { id } })) ?? die(`No application with id ${id}.`);
      return console.log(`Dry run. ${a.organization} is ${a.status}. --confirm declines it${flag('notify') ? ` and emails ${a.email}` : ' without an email. The page promises a reply: add --notify, or write to them yourself'}.`);
    }
    const r = await declineApplication(id, flag('notify'), new Date(), db, send);
    if (r.kind === 'refused') die(r.reason);
    const mail = !flag('notify') ? '' : r.emailed ? ' The applicant was emailed.' : ' The email to the applicant failed.';
    return console.log(`Declined.${mail}`);
  }

  const k = process.argv.indexOf('--key');
  const o: ApproveOptions = { fresh: flag('new'), keyId: k === -1 ? undefined : process.argv[k + 1] };
  if (k !== -1 && (!o.keyId || o.keyId.startsWith('--'))) die('--key needs an API key id.', 2);
  if (o.fresh && o.keyId) die('Use --key or --new, not both.', 2);
  if (!confirm) {
    const { app, keys, plan } = (await loadApproval(id, o, new Date(), db)) ?? die(`No application with id ${id}.`);
    console.log(`${app.organization}: ${app.contactName} <${app.email}>, ${app.status}`);
    for (const x of keys) {
      console.log(`Key found: ${x.keyPrefix}… tier ${x.tier}, ${x.revokedAt || !x.active ? 'stopped' : 'not stopped'}, id ${x.id}`);
    }
    if (plan.kind === 'refuse') die(plan.reason);
    if (plan.kind === 'issue') {
      for (const old of plan.replaces) console.log(`Replaces and stops: ${old.keyPrefix}… (tier ${old.tier}, id ${old.id})`);
      return console.log(`Dry run. --confirm emails a new partner key to ${app.email}.`);
    }
    const { key } = plan;
    return console.log(
      `Dry run. Key ${key.keyPrefix}…, tier ${key.tier}, held by ${key.organization ?? '?'} <${key.contactEmail ?? '?'}>. ` +
        (plan.kind === 'move'
          ? '--confirm moves it to partner and emails the applicant.'
          : 'It already has partner access or more; --confirm records the approval and emails the applicant.'),
    );
  }
  const r = await approveApplication(id, o, new Date(), db, send);
  if (r.kind === 'refused') die(r.reason);
  if (r.kind === 'send-failed') {
    die('The email could not be sent. No key was switched on and the application is still pending; run this again.');
  }
  if (r.kind === 'not-activated' && !r.certain) {
    die(`The email went out, but the database stopped answering, so it is not known whether its key (id ${r.keyId}) works. Run list --all: if the application is approved, the key works; if it is pending, run approve again and tell the applicant to ignore the first key.`);
  }
  if (r.kind === 'not-activated') {
    die(`The email went out, but the key in it (id ${r.keyId}) could not be switched on, and nothing else changed. Run this again: it emails a new key. Tell the applicant to ignore the first.`);
  }
  console.log(
    `Approved. ${r.kind === 'issued' ? 'A new partner key was emailed' : 'The existing key has partner access'} (key id ${r.keyId}).` +
      (r.emailed ? '' : ' The email to the applicant failed, so tell them yourself.'),
  );
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.name : 'error');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
