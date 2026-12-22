/**
 * Partner applications (/access#partner): validation, the review actions and
 * their emails. I/O is injected (db, send) so the route, scripts/partner.ts
 * and the tests share one implementation.
 *
 * An application grants nothing. Gene reviews it and runs
 * scripts/partner.ts approve, which moves the applicant's self-serve key to
 * the partner tier (same key) or issues a new partner key by email. The
 * application's address is not verified, but a key only ever goes to that
 * address, and a move only ever raises the key its holder already has.
 */
import { keyIsLive, type KeyRow } from '@/lib/key-liveness';
import { looksLikeEmail } from '@/lib/email-shape';
import { ORG_TYPES } from '@/data/npd-mcp';
import { DATA_WANTED, VOLUMES } from '@/data/partner-access';
import {
  CONTACT_EMAIL, LINKISH, MAX_CONTACT_NAME, MAX_EMAIL, MAX_ORGANIZATION, MAX_ROLE, MAX_USE_CASE, newKey,
  type Email, type Send,
} from '@/lib/trial';

export const PARTNER_TIER = 'partner';
export const PARTNER_LABEL_PREFIX = 'partner:';
/** Days after which a pending application is reported as overdue (about 5 business days). */
export const REVIEW_DAYS = 7;
const SITE = 'https://ainpi.dev';
const SELF_SERVE = ['trial', 'developer'];

export interface PartnerApplicationInput {
  organization: string;
  orgType: string;
  contactName: string;
  email: string;
  role: string | null;
  useCase: string;
  volume: string;
  dataWanted: string[];
  listPublicly: boolean;
}

export type ApplicationResult = { ok: true; value: PartnerApplicationInput } | { ok: false; error: string };

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
/** One line: the emails repeat these, so a line break could add text to them. */
function line(v: unknown): string {
  return text(v).replace(/\s+/g, ' ');
}
const has = (list: readonly { code: string }[], code: string) => list.some((x) => x.code === code);

export function parseApplication(body: unknown): ApplicationResult {
  const no = (error: string): ApplicationResult => ({ ok: false, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return no('Please fill in the form and try again.');
  const b = body as Record<string, unknown>;

  const organization = line(b.organization).slice(0, MAX_ORGANIZATION);
  if (!organization) return no("Please enter your organization's name.");
  const orgType = text(b.orgType);
  if (!has(ORG_TYPES, orgType)) return no('Please choose your organization type.');
  const contactName = line(b.contactName).slice(0, MAX_CONTACT_NAME);
  if (!contactName) return no('Please enter your name.');
  if (LINKISH.test(organization) || LINKISH.test(contactName)) {
    return no('Please enter the organization and your name without links.');
  }
  const email = text(b.email);
  if (email.length > MAX_EMAIL || !looksLikeEmail(email)) return no('Please enter a valid email address.');
  const useCase = text(b.useCase).slice(0, MAX_USE_CASE);
  if (!useCase) return no('Please say what you want to build or answer.');
  const volume = text(b.volume);
  if (!has(VOLUMES, volume)) return no('Please choose the volume you expect.');
  const wanted: unknown[] = Array.isArray(b.dataWanted) ? b.dataWanted : [];
  const dataWanted = DATA_WANTED.map((d) => d.code as string).filter((c) => wanted.includes(c));
  if (!dataWanted.length) return no('Please choose at least one kind of access.');
  if (b.acceptTerms !== true) return no('Please confirm you have read what partners agree to.');

  return {
    ok: true,
    value: {
      organization, orgType, contactName, email, role: line(b.role).slice(0, MAX_ROLE) || null, useCase, volume, dataWanted,
      listPublicly: b.listPublicly === true,
    },
  };
}

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------

type Contact = { organization: string; contactName: string; email: string };

export function ackEmail(a: Contact): Email {
  return {
    to: a.email,
    subject: 'Your AINPI partner application',
    text: [
      `Hello ${a.contactName},`,
      ``,
      `We received the partner application for ${a.organization}. We review each one by hand and`,
      `reply within 5 business days. We may ask for a short call first.`,
      ``,
      `You can start now with a free developer key: ${SITE}/access#developer-key`,
      `If we approve the application, a working developer key on this address becomes a partner key.`,
      ``,
      `Reply to this email to add anything. If you did not send this application, you can ignore it.`,
    ].join('\n'),
  };
}

// Limits are pinned to TIERS.partner and BATCH_LIMITS.partner by tests/lib/partner.test.ts.
const PARTNER_FACTS = [
  `Partner limits: 3,000 a minute and 100,000 units a day, and up to 200 NPIs per roster`,
  `verification. The key has no end date and keeps working when the daily spend ceiling pauses`,
  `anonymous and self-serve traffic.`,
  ``,
  `Your contact is Eugene Vestel, ${CONTACT_EMAIL}. Reply to this email with any question.`,
  ``,
  `AINPI is independent research on public data. Check a result at the primary source before`,
  `acting on it for a named provider, and do not present AINPI results as CMS's.`,
  `Docs and limits: ${SITE}/developer`,
];

export function movedEmail(a: Contact): Email {
  return {
    to: a.email,
    subject: 'Your AINPI key is now a partner key',
    text: [
      `Hello ${a.contactName},`,
      ``,
      `The partner application for ${a.organization} is approved. Your existing AINPI key now has`,
      `partner limits. The key itself has not changed, so there is nothing to update on your side.`,
      ``,
      ...PARTNER_FACTS,
    ].join('\n'),
  };
}

export function newPartnerKeyEmail(a: Contact, key: string): Email {
  return {
    to: a.email,
    subject: 'Your AINPI partner key',
    text: [
      `Hello ${a.contactName},`,
      ``,
      `The partner application for ${a.organization} is approved. Here is your partner key. Keep it`,
      `private: all use of it counts against your quota.`,
      ``,
      `  ${key}`,
      ``,
      `Send it as X-API-Key: <key> or Authorization: Bearer <key>. In Claude or another assistant,`,
      `add ${SITE}/api/account/mcp and paste the key on AINPI's sign-in page.`,
      ``,
      ...PARTNER_FACTS,
    ].join('\n'),
  };
}

export function declinedEmail(a: Contact): Email {
  return {
    to: a.email,
    subject: 'Your AINPI partner application',
    text: [
      `Hello ${a.contactName},`,
      ``,
      `Thank you for the partner application for ${a.organization}. We are not able to take it on`,
      `at this time.`,
      ``,
      `The free developer key at ${SITE}/access and the published data under ${SITE}/api/v1/ stay`,
      `open to you. Reply to this email with any question.`,
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Review (scripts/partner.ts)
// ---------------------------------------------------------------------------

export interface PartnerApplicationRow extends Contact {
  id: string;
  emailNorm: string;
  status: string;
  apiKeyId: string | null;
}
export interface PartnerKeyRow extends KeyRow {
  keyPrefix: string;
  organization: string | null;
  contactEmail: string | null;
}
export interface PartnerSignupRow {
  id: string;
  apiKeyId: string | null;
  revokedAt: Date | null;
}

type Update = (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;

/** The two writes shared with scripts/trial.ts convert. */
export interface MoveDb {
  apiKey: { update: Update };
  trialSignup: { update: Update };
}
export interface PartnerDb {
  partnerApplication: {
    findUnique(args: { where: { id: string } }): Promise<PartnerApplicationRow | null>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  };
  trialSignup: {
    update: Update;
    findUnique(args: { where: { emailNorm: string } }): Promise<PartnerSignupRow | null>;
  };
  apiKey: {
    update: Update;
    findUnique(args: { where: { id: string } }): Promise<PartnerKeyRow | null>;
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
}

/** Raise an existing key to `tier`: same secret, no end date, no custom cap, no more self-serve emails. */
export async function moveKeyToTier(
  db: MoveDb,
  a: { keyId: string; signupId: string | null; tier: string; notes: string },
  now: Date,
): Promise<void> {
  await db.apiKey.update({
    where: { id: a.keyId },
    data: { tier: a.tier, expiresAt: null, dailyUnitCap: null, active: true, revokedAt: null, notes: a.notes },
  });
  if (a.signupId) await db.trialSignup.update({ where: { id: a.signupId }, data: { convertedAt: now } });
}

export interface ApproveOptions {
  /** Act on this key instead of the one held by the application's address. */
  keyId?: string;
  /** Issue a new key whatever the address holds, for someone who lost theirs. */
  fresh?: boolean;
}
export type Plan =
  | { kind: 'move' | 'keep'; key: PartnerKeyRow }
  | { kind: 'issue'; replaces: PartnerKeyRow | null }
  | { kind: 'refuse'; reason: string };

/** What approving would do. A key stopped by hand is never restarted here. */
export function planApproval(
  signup: PartnerSignupRow | null,
  key: PartnerKeyRow | null,
  o: ApproveOptions,
  now: Date,
): Plan {
  if (o.keyId && !key) return { kind: 'refuse', reason: `No key with id ${o.keyId}.` };
  if (o.fresh) return { kind: 'issue', replaces: key };
  if ((signup?.revokedAt && !o.keyId) || (key && (key.revokedAt || !key.active))) {
    return {
      kind: 'refuse',
      reason: 'The key on record was revoked by hand. Check why; pass --new to issue a new key anyway.',
    };
  }
  if (!key || !keyIsLive({ ...key }, now.getTime())) return { kind: 'issue', replaces: key };
  return { kind: SELF_SERVE.includes(key.tier) || key.tier === 'free' ? 'move' : 'keep', key };
}

export async function loadApproval(id: string, o: ApproveOptions, now: Date, db: PartnerDb) {
  const app = await db.partnerApplication.findUnique({ where: { id } });
  if (!app) return null;
  const signup = await db.trialSignup.findUnique({ where: { emailNorm: app.emailNorm } });
  const keyId = o.keyId ?? signup?.apiKeyId;
  const key = keyId ? await db.apiKey.findUnique({ where: { id: keyId } }) : null;
  const plan: Plan =
    app.status === 'pending'
      ? planApproval(signup, key, o, now)
      : { kind: 'refuse', reason: `This application is already ${app.status}.` };
  return { app, signup, plan };
}

export type ApproveOutcome =
  | { kind: 'moved' | 'kept' | 'issued'; keyId: string; emailed: boolean }
  | { kind: 'send-failed' }
  | { kind: 'refused'; reason: string };

export async function approveApplication(
  id: string,
  o: ApproveOptions,
  now: Date,
  db: PartnerDb,
  send: Send,
): Promise<ApproveOutcome> {
  const loaded = await loadApproval(id, o, now, db);
  if (!loaded) return { kind: 'refused', reason: `No application with id ${id}.` };
  const { app, signup, plan } = loaded;
  if (plan.kind === 'refuse') return { kind: 'refused', reason: plan.reason };

  // Claim it first, so two runs at once cannot both issue a key.
  const claim = await db.partnerApplication.updateMany({
    where: { id, status: 'pending' },
    data: { status: 'approved', reviewedAt: now },
  });
  if (claim.count !== 1) return { kind: 'refused', reason: 'Another run reviewed this application first.' };
  const setKey = (apiKeyId: string) => db.partnerApplication.updateMany({ where: { id }, data: { apiKeyId } });
  const reopen = () =>
    db.partnerApplication.updateMany({ where: { id }, data: { status: 'pending', reviewedAt: null, apiKeyId: null } });

  if (plan.kind !== 'issue') {
    try {
      if (plan.kind === 'move') {
        const signupId = signup?.apiKeyId === plan.key.id ? signup.id : null;
        await moveKeyToTier(db, { keyId: plan.key.id, signupId, tier: PARTNER_TIER, notes: `Partner application ${id}.` }, now);
      }
      await setKey(plan.key.id);
    } catch (e) {
      await reopen().catch(() => {});
      throw e;
    }
    // The key already works for its holder, so a failed email undoes nothing.
    const emailed = await send(movedEmail(app)).catch(() => false);
    return { kind: plan.kind === 'move' ? 'moved' : 'kept', keyId: plan.key.id, emailed };
  }

  const k = newKey();
  let keyId: string | null = null;
  let sent = false;
  try {
    const row = await db.apiKey.create({
      data: {
        keyHash: k.keyHash, keyPrefix: k.keyPrefix, label: `${PARTNER_LABEL_PREFIX}${id}`, tier: PARTNER_TIER,
        organization: app.organization, contactEmail: app.email, notes: `Partner application ${id}.`,
      },
    });
    keyId = row.id;
    await setKey(keyId);
    sent = await send(newPartnerKeyEmail(app, k.plaintext)).catch(() => false);
  } catch (e) {
    if (keyId) await stop(db, keyId, now).catch(() => {});
    await reopen().catch(() => {});
    throw e;
  }
  if (!sent) {
    // Nobody holds the new key: stop it and leave the application to retry.
    await stop(db, keyId, now);
    await reopen();
    return { kind: 'send-failed' };
  }
  // Only now that the new key is delivered does anything it replaces change.
  if (signup) await db.trialSignup.update({ where: { id: signup.id }, data: { apiKeyId: keyId, convertedAt: now } });
  if (plan.replaces && SELF_SERVE.includes(plan.replaces.tier)) await stop(db, plan.replaces.id, now);
  return { kind: 'issued', keyId, emailed: true };
}

function stop(db: { apiKey: { update: Update } }, id: string, now: Date) {
  return db.apiKey.update({ where: { id }, data: { active: false, revokedAt: now } });
}

export async function declineApplication(
  id: string,
  notify: boolean,
  now: Date,
  db: PartnerDb,
  send: Send,
): Promise<{ kind: 'declined'; emailed: boolean } | { kind: 'refused'; reason: string }> {
  const app = await db.partnerApplication.findUnique({ where: { id } });
  if (!app) return { kind: 'refused', reason: `No application with id ${id}.` };
  const r = await db.partnerApplication.updateMany({
    where: { id, status: 'pending' },
    data: { status: 'declined', reviewedAt: now },
  });
  if (r.count !== 1) return { kind: 'refused', reason: `This application is already ${app.status}.` };
  return { kind: 'declined', emailed: notify ? await send(declinedEmail(app)).catch(() => false) : false };
}

// ---------------------------------------------------------------------------
// Weekly admin digest: counts only
// ---------------------------------------------------------------------------

export interface PartnerCountsDb {
  partnerApplication: { count(args: { where: Record<string, unknown> }): Promise<number> };
}
export type PartnerCounts =
  | { status: 'ok'; received: number; pending: number; overdue: number }
  | { status: 'unavailable'; reason: string };

export async function loadPartnerCounts(db: PartnerCountsDb, now: Date): Promise<PartnerCounts> {
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  try {
    const [received, pending, overdue] = await Promise.all([
      db.partnerApplication.count({ where: { createdAt: { gte: ago(7) } } }),
      db.partnerApplication.count({ where: { status: 'pending' } }),
      db.partnerApplication.count({ where: { status: 'pending', createdAt: { lt: ago(REVIEW_DAYS) } } }),
    ]);
    return { status: 'ok', received, pending, overdue };
  } catch (err) {
    // The code only: a database message can echo values.
    const code = (err as { code?: unknown } | null)?.code;
    return { status: 'unavailable', reason: typeof code === 'string' ? code : 'read failed' };
  }
}

export function renderPartnerText(c: PartnerCounts): string {
  if (c.status !== 'ok') return `PARTNER APPLICATIONS\n  unavailable: ${c.reason}`;
  return [
    'PARTNER APPLICATIONS (counts only)',
    `  Received, last 7 days:            ${c.received}`,
    `  Waiting for review:               ${c.pending}`,
    `  ...for more than ${REVIEW_DAYS} days:          ${c.overdue}`,
  ].join('\n');
}

export function renderPartnerHtml(c: PartnerCounts): string {
  const h = '<h2 style="font-size: 14px; margin: 24px 0 8px 0; text-transform: uppercase; letter-spacing: 0.05em; color: #374151;">Partner applications</h2>';
  if (c.status !== 'ok') return `${h}<p style="font-size:13px;color:#6b7280;">Unavailable.</p>`;
  return `${h}<p style="font-size:14px;">${c.received} received in the last 7 days. ${c.pending} waiting for review, ${c.overdue} for more than ${REVIEW_DAYS} days. List them with <code>npx tsx scripts/partner.ts list</code>.</p>`;
}
