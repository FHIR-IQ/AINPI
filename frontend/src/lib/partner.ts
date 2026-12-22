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
 *
 * An approval is one database transaction. A new key is created inactive and
 * switched on only in that transaction, after its email was accepted, so a
 * failure at any point leaves the application pending and no working key that
 * nobody holds.
 */
import { KEY_LABEL_PREFIX } from '@/lib/interaction-report-store';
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
  if (b.acceptTerms !== true) return no('Please accept what partners agree to.');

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

/** Sent to an unverified address, so it repeats nothing the form was given. */
export function ackEmail(to: string): Email {
  return {
    to,
    subject: 'Your AINPI partner application',
    text: [
      `Hello,`,
      ``,
      `We received a partner application from this address. We review each one by hand and`,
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
  `Partner limits: 3,000 units a minute and 100,000 units a day, and up to 200 NPIs per roster`,
  `verification. The key has no end date and keeps working when the daily spend ceiling pauses`,
  `anonymous and self-serve traffic.`,
  ``,
];
const CONTACT_FACTS = [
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
      ...CONTACT_FACTS,
    ].join('\n'),
  };
}

/** The applicant's key already has partner access or more, so nothing about it changes. */
export function keptEmail(a: Contact): Email {
  return {
    to: a.email,
    subject: 'Your AINPI partner application',
    text: [
      `Hello ${a.contactName},`,
      ``,
      `The partner application for ${a.organization} is approved. Your existing AINPI key already has`,
      `partner access, so the key and its limits stay as they are.`,
      ``,
      ...CONTACT_FACTS,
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
      ...CONTACT_FACTS,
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
  label: string;
  organization: string | null;
  contactEmail: string | null;
}
export interface PartnerSignupRow {
  id: string;
  apiKeyId: string | null;
  revokedAt: Date | null;
}

type Where = Record<string, unknown>;
type UpdateMany = (args: { where: Where; data: Record<string, unknown> }) => Promise<{ count: number }>;

export interface PartnerTx {
  partnerApplication: { updateMany: UpdateMany };
  trialSignup: { updateMany: UpdateMany };
  apiKey: { updateMany: UpdateMany };
}
export interface PartnerDb {
  $transaction<T>(fn: (tx: PartnerTx) => Promise<T>): Promise<T>;
  partnerApplication: {
    findUnique(args: { where: { id: string } }): Promise<PartnerApplicationRow | null>;
    findMany(args: { where: Where }): Promise<PartnerApplicationRow[]>;
    updateMany: UpdateMany;
  };
  trialSignup: { findUnique(args: { where: { emailNorm: string } }): Promise<PartnerSignupRow | null> };
  apiKey: {
    findMany(args: { where: Where }): Promise<PartnerKeyRow[]>;
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
}

/** What a key raised to a paid tier looks like: no end date, no custom cap. Shared with scripts/trial.ts convert. */
export function raisedKey(tier: string, notes: string) {
  return { tier, expiresAt: null, dailyUnitCap: null, active: true, revokedAt: null, notes };
}

export interface ApproveOptions {
  /** Act on this key instead of the ones found for the application's address. */
  keyId?: string;
  /** Issue a new key whatever the address holds, for someone who lost theirs. */
  fresh?: boolean;
}
/** The keys found for an address. `recorded` are the ids a sign-up or an approved application points at. */
export interface Holding {
  signup: PartnerSignupRow | null;
  keys: PartnerKeyRow[];
  recorded: string[];
}
export type Plan =
  | { kind: 'move' | 'keep'; key: PartnerKeyRow }
  | { kind: 'issue'; replaces: PartnerKeyRow[] }
  | { kind: 'refuse'; reason: string };

const RANK = ['trial', 'developer', 'free', 'partner', 'enterprise'];
const usable = (k: PartnerKeyRow) => k.active && !k.revokedAt;

/** What approving would do. A key stopped by hand is never restarted here. */
export function planApproval(h: Holding, o: ApproveOptions, now: Date): Plan {
  if (o.keyId && !h.keys.length) return { kind: 'refuse', reason: `No key with id ${o.keyId}.` };
  const live = h.keys
    .filter((k) => keyIsLive({ ...k }, now.getTime()))
    .sort((a, b) => RANK.indexOf(b.tier) - RANK.indexOf(a.tier) || b.createdAt.getTime() - a.createdAt.getTime());
  if (o.fresh) {
    if (live[0]?.tier === 'enterprise') {
      return { kind: 'refuse', reason: `This address holds an enterprise key (${live[0].id}). Replace it by hand, so its tier is kept.` };
    }
    return { kind: 'issue', replaces: h.keys.filter(usable) };
  }
  // A replaced key is never left recorded, so a recorded key that is stopped was stopped by hand.
  const stopped = h.keys.find((k) => (o.keyId || h.recorded.includes(k.id)) && !usable(k));
  if (stopped || (h.signup?.revokedAt && !o.keyId)) {
    return { kind: 'refuse', reason: 'A key for this address was revoked by hand. Check why; pass --new to issue a new key anyway.' };
  }
  const key = live[0];
  if (!key && o.keyId) {
    return { kind: 'refuse', reason: `Key ${o.keyId} has lapsed. Run without --key to see what this address holds, or pass --new.` };
  }
  if (!key) return { kind: 'issue', replaces: h.keys.filter(usable) };
  return { kind: RANK.indexOf(key.tier) < RANK.indexOf(PARTNER_TIER) ? 'move' : 'keep', key };
}

export async function loadApproval(id: string, o: ApproveOptions, now: Date, db: PartnerDb) {
  const app = await db.partnerApplication.findUnique({ where: { id } });
  if (!app) return null;
  const signup = await db.trialSignup.findUnique({ where: { emailNorm: app.emailNorm } });
  const earlier = await db.partnerApplication.findMany({ where: { emailNorm: app.emailNorm, apiKeyId: { not: null } } });
  const recorded = [signup?.apiKeyId, ...earlier.map((e) => e.apiKeyId)].filter((x): x is string => Boolean(x));
  const found = await db.apiKey.findMany({
    where: o.keyId
      ? { id: o.keyId }
      : { OR: [{ id: { in: recorded } }, { contactEmail: { equals: app.email, mode: 'insensitive' } }] },
  });
  // A working-group key names its holder in interaction reports; it is not an access key to raise or replace.
  // The address is compared again here: an insensitive match is ILIKE, where _ and % in an address are wildcards.
  const own = (k: PartnerKeyRow) =>
    k.id === o.keyId || recorded.includes(k.id) || k.contactEmail?.toLowerCase() === app.email.toLowerCase();
  const keys = found.filter((k) => own(k) && !k.label.startsWith(KEY_LABEL_PREFIX));
  const plan: Plan =
    app.status === 'pending'
      ? planApproval({ signup, keys, recorded }, o, now)
      : { kind: 'refuse', reason: `This application is already ${app.status}.` };
  return { app, signup, keys, plan };
}

export type ApproveOutcome =
  | { kind: 'moved' | 'kept' | 'issued'; keyId: string; emailed: boolean }
  | { kind: 'send-failed' }
  | { kind: 'not-activated'; keyId: string; certain: boolean }
  | { kind: 'refused'; reason: string };

class Changed extends Error {}

/**
 * Two runs at once: the second transaction finds the application no longer
 * pending and changes nothing; a key it emailed was never switched on.
 */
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
  const notes = `Partner application ${id}.`;

  const approve = async (tx: PartnerTx, apiKeyId: string) => {
    const r = await tx.partnerApplication.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'approved', reviewedAt: now, apiKeyId },
    });
    if (r.count !== 1) throw new Changed();
  };

  if (plan.kind !== 'issue') {
    const { key } = plan;
    try {
      await db.$transaction(async (tx) => {
        await approve(tx, key.id);
        // Only while it is still in force, so a key revoked since the read stays revoked.
        const inForce = { id: key.id, active: true, revokedAt: null };
        const r = await tx.apiKey.updateMany({
          where: inForce,
          data: plan.kind === 'move' ? raisedKey(PARTNER_TIER, notes) : { active: true },
        });
        if (r.count !== 1) throw new Changed();
        // Ends the self-serve emails about this key.
        await tx.trialSignup.updateMany({ where: { apiKeyId: key.id }, data: { convertedAt: now } });
      });
    } catch (e) {
      if (e instanceof Changed) return { kind: 'refused', reason: 'The application or its key changed meanwhile; nothing was done.' };
      throw e;
    }
    // The key already works for its holder, so a failed email undoes nothing.
    const emailed = await send(plan.kind === 'move' ? movedEmail(app) : keptEmail(app)).catch(() => false);
    return { kind: plan.kind === 'move' ? 'moved' : 'kept', keyId: key.id, emailed };
  }

  const k = newKey();
  const { id: keyId } = await db.apiKey.create({
    data: {
      keyHash: k.keyHash, keyPrefix: k.keyPrefix, label: `${PARTNER_LABEL_PREFIX}${id}`, tier: PARTNER_TIER,
      organization: app.organization, contactEmail: app.email, active: false, notes: `${notes} Not delivered yet.`,
    },
  });
  if (!(await send(newPartnerKeyEmail(app, k.plaintext)).catch(() => false))) return { kind: 'send-failed' };
  const old = plan.replaces.map((x) => x.id);
  try {
    await db.$transaction(async (tx) => {
      await approve(tx, keyId);
      await tx.apiKey.updateMany({ where: { id: keyId }, data: raisedKey(PARTNER_TIER, notes) });
      if (old.length) {
        await tx.apiKey.updateMany({ where: { id: { in: old } }, data: { active: false, revokedAt: now } });
      }
      // Point every record of this address at the key now in force.
      await tx.partnerApplication.updateMany({
        where: { emailNorm: app.emailNorm, apiKeyId: { not: null } },
        data: { apiKeyId: keyId },
      });
      if (signup) {
        await tx.trialSignup.updateMany({
          where: { id: signup.id },
          data: { apiKeyId: keyId, convertedAt: now, revokedAt: null },
        });
      }
    });
  } catch {
    // The commit may have landed with only its reply lost, so read back before saying it failed.
    try {
      const after = await db.partnerApplication.findUnique({ where: { id } });
      if (after?.status !== 'approved' || after.apiKeyId !== keyId) return { kind: 'not-activated', keyId, certain: true };
    } catch {
      return { kind: 'not-activated', keyId, certain: false };
    }
  }
  return { kind: 'issued', keyId, emailed: true };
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
