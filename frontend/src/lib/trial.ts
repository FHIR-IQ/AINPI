/**
 * Self-serve API keys (/access): validation, key issue, and the emails a key
 * holder receives. I/O is injected (db, send) so the route, the reminder cron
 * and the tests share one implementation. The file and table keep the trial
 * name: the 14-day trial (2026-11-22) became the developer key on 2026-12-22.
 *
 * A developer key is on the `developer` tier (src/lib/rate-limit.ts: the free
 * key's limits). It has no end date; it lapses after 90 days without use
 * (src/lib/key-liveness.ts). Trial keys issued before the change keep their
 * 14-day end date. The data stays free and public with or without a key; a key
 * buys limits, never access to the data.
 *
 * Abuse bounds: one live key per email address (trial_signups.email_norm is
 * unique, and a row is reused only once its key has expired or lapsed); the
 * key reaches only that inbox, which is the verification; per-IP and global
 * daily ceilings in the route; and self-serve keys do not survive the global
 * spend breaker and share one daily pool, so all of them together are bounded.
 *
 * A key revoked by hand (scripts/trial.ts revoke) is never re-issued here.
 * Moving a key to a partner tier is manual: scripts/partner.ts approve for an
 * application (src/lib/partner.ts), else scripts/trial.ts convert.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { looksLikeEmail } from '@/lib/email-shape';
import { DEVELOPER_IDLE_DAYS, DEVELOPER_TIER, keyIsLive, lapseAt, type KeyRow } from '@/lib/key-liveness';

export const TRIAL_DAYS = 14;
export const REMINDER_DAYS_BEFORE = 3;
export const TRIAL_TIER = 'trial';
export { DEVELOPER_TIER };
export const TRIAL_LABEL_PREFIX = 'trial:';
export const CONTACT_EMAIL = 'gene@fhiriq.com';
const SITE = 'https://ainpi.dev';

export const MAX_ORGANIZATION = 200;
export const MAX_CONTACT_NAME = 200;
export const MAX_EMAIL = 254;
export const MAX_ROLE = 120;
export const MAX_USE_CASE = 2000;

export interface TrialInput {
  organization: string;
  contactName: string;
  email: string;
  role: string | null;
  useCase: string | null;
}

export type ParseResult = { ok: true; value: TrialInput } | { ok: false; error: string };

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * The identity used for one-trial-per-address: lowercased, `+tag` removed,
 * and for Gmail the dots too (Gmail ignores them), with googlemail.com folded
 * into gmail.com. Catch-all domains are bounded by the per-IP limits, the
 * global ceiling and the shared trial pool instead.
 */
export function normalizeEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at).split('+')[0];
  let domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

// The key email repeats the name and organization the form was given, so a
// value that looks like a link could turn our email into someone's phishing.
export const LINKISH = /:\/\/|www\.|<|>/i;

export function parseTrial(body: unknown): ParseResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Please fill in the form and try again.' };
  }
  const b = body as Record<string, unknown>;
  const organization = text(b.organization).slice(0, MAX_ORGANIZATION);
  if (!organization) return { ok: false, error: "Please enter your organization's name." };
  const contactName = text(b.contactName).slice(0, MAX_CONTACT_NAME);
  if (!contactName) return { ok: false, error: 'Please enter your name.' };
  if (LINKISH.test(organization) || LINKISH.test(contactName)) {
    return { ok: false, error: 'Please enter the organization and your name without links.' };
  }
  const email = text(b.email);
  if (!email) return { ok: false, error: 'Please enter your work email address.' };
  if (email.length > MAX_EMAIL || !looksLikeEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (b.acceptTerms !== true) {
    return { ok: false, error: 'Please confirm you have read the key terms.' };
  }
  return {
    ok: true,
    value: {
      organization,
      contactName,
      email,
      role: text(b.role).slice(0, MAX_ROLE) || null,
      useCase: text(b.useCase).slice(0, MAX_USE_CASE) || null,
    },
  };
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------

export interface Email {
  to: string;
  subject: string;
  text: string;
}

export function keyEmail(t: TrialInput, key: string): Email {
  return {
    to: t.email,
    subject: 'Your AINPI developer key',
    text: [
      `Hello ${t.contactName},`,
      ``,
      `Here is the AINPI developer key for ${t.organization}. It has no end date: it keeps`,
      `working while you use it, and lapses after ${DEVELOPER_IDLE_DAYS} days without use. Keep it private:`,
      `it is charged against your quota whoever uses it.`,
      ``,
      `  ${key}`,
      ``,
      `Send it as X-API-Key: <key> or Authorization: Bearer <key> on:`,
      `- the search API, e.g. ${SITE}/api/npd/search?org=geisinger&state=PA`,
      `- cross-source provider search, ${SITE}/api/provider-search`,
      `- the MCP server, ${SITE}/api/mcp`,
      `  (Claude Code: claude mcp add --transport http ainpi ${SITE}/api/mcp --header "Authorization: Bearer <key>")`,
      ``,
      `To use it in Claude as a connector, add ${SITE}/api/account/mcp and paste the key`,
      `when AINPI's sign-in page asks for it. A connected client counts as use.`,
      ``,
      `With the key you get 10 times the anonymous daily quota and 5 times the per-minute rate.`,
      `Docs and limits: ${SITE}/developer`,
      ``,
      `The published data under ${SITE}/api/v1/ is free and needs no key.`,
      `AINPI is research on public CMS, federal and payer-directory data: verify any number`,
      `against the primary source before acting on it.`,
      ``,
      `Reply to this email with any question, or to ask about partnering with AINPI.`,
    ].join('\n'),
  };
}

/** A live trial key just became a developer key: same key, no end date. */
export function convertedEmail(contactName: string, to: string): Email {
  return {
    to,
    subject: 'Your AINPI key no longer ends',
    text: [
      `Hello ${contactName},`,
      ``,
      `A key was requested for this address, which already has one. AINPI's 14-day trial has`,
      `become a free developer key, so your existing key now has no end date: it keeps working`,
      `while you use it, and lapses after ${DEVELOPER_IDLE_DAYS} days without use. Nothing needs to change`,
      `on your side, and no new key is sent.`,
      ``,
      `If you lost the key, reply to this email. If you did not request this, you can ignore it.`,
    ].join('\n'),
  };
}

export function alreadyEmail(contactName: string, to: string): Email {
  return {
    to,
    subject: 'Your AINPI developer key',
    text: [
      `Hello ${contactName},`,
      ``,
      `A key was requested for this address. A key was issued to this address before, so no new`,
      `one was sent. Each address holds one key at a time. If you lost it, or think this is a`,
      `mistake, reply to this email and we will sort it out. If you did not request this, you`,
      `can ignore it.`,
    ].join('\n'),
  };
}

export function reminderEmail(contactName: string, organization: string, to: string, expiresAt: Date): Email {
  return {
    to,
    subject: `Your AINPI API trial ends on ${day(expiresAt)}`,
    text: [
      `Hello ${contactName},`,
      ``,
      `The API trial key for ${organization} stops working on ${day(expiresAt)} (UTC).`,
      ``,
      `To keep the key working, reply to this email and we will set up a plan. A plan has`,
      `higher limits than the trial, keeps working when the daily spend ceiling pauses anonymous`,
      `and trial traffic, and includes direct support. If you need a few more days to finish`,
      `evaluating, reply and say so.`,
      ``,
      `The published data under ${SITE}/api/v1/ stays free with or without a key.`,
    ].join('\n'),
  };
}

export function endedEmail(contactName: string, organization: string, to: string): Email {
  return {
    to,
    subject: 'Your AINPI API trial has ended',
    text: [
      `Hello ${contactName},`,
      ``,
      `The API trial key for ${organization} has expired. Requests with it now return 401.`,
      `Anonymous access and the free published data under ${SITE}/api/v1/ keep working.`,
      ``,
      `Reply to this email to talk about a plan.`,
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Developer keys: notices before and after a lapse for inactivity
// ---------------------------------------------------------------------------

export const LAPSE_REMINDER_DAYS_BEFORE = 10;

export type LapseAction = 'remind' | 'lapsed' | 'rearm' | null;

/**
 * What the daily cron should do for one developer key's row. 'rearm' clears
 * a reminder already sent when the key has been used since, so a later lapse
 * is announced again. Only a developer key that is active, not revoked and
 * has no end date gets notices; everything else is left alone.
 */
export function lapseAction(
  key: KeyRow | null,
  row: { lapseReminderSentAt: Date | null; lapsedSentAt: Date | null },
  now: Date,
): LapseAction {
  if (!key || key.tier !== DEVELOPER_TIER || !key.active || key.revokedAt || key.expiresAt) return null;
  const at = lapseAt(key).getTime();
  if (at <= now.getTime()) return row.lapsedSentAt ? null : 'lapsed';
  if (at <= now.getTime() + LAPSE_REMINDER_DAYS_BEFORE * 86_400_000) return row.lapseReminderSentAt ? null : 'remind';
  return row.lapseReminderSentAt ? 'rearm' : null;
}

export function lapseReminderEmail(contactName: string, organization: string, to: string, lapseOn: Date): Email {
  return {
    to,
    subject: `Your AINPI developer key lapses on ${day(lapseOn)}`,
    text: [
      `Hello ${contactName},`,
      ``,
      `The AINPI developer key for ${organization} has not been used for a while. It lapses on`,
      `${day(lapseOn)} (UTC) unless it is used before then. Any request with the key, or a`,
      `connected client refreshing its sign-in, counts as use and keeps it working.`,
      ``,
      `If you no longer need it, there is nothing to do. The published data under`,
      `${SITE}/api/v1/ stays free with or without a key.`,
    ].join('\n'),
  };
}

export function lapsedEmail(contactName: string, organization: string, to: string): Email {
  return {
    to,
    subject: 'Your AINPI developer key has lapsed',
    text: [
      `Hello ${contactName},`,
      ``,
      `The AINPI developer key for ${organization} lapsed after ${DEVELOPER_IDLE_DAYS} days without use.`,
      `Requests with it now return 401.`,
      ``,
      `To get a new key, request one again at ${SITE}/access with this address, or reply to`,
      `this email. Anonymous access and the free published data under ${SITE}/api/v1/ keep working.`,
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Issue
// ---------------------------------------------------------------------------

/** The columns of a trial_signups row that a request reads. */
export interface SignupRow {
  id: string;
  contactName: string;
  apiKeyId: string | null;
  revokedAt: Date | null;
  convertedAt: Date | null;
  expiresAt: Date | null;
  reminderSentAt: Date | null;
  endedSentAt: Date | null;
  lapseReminderSentAt: Date | null;
  lapsedSentAt: Date | null;
}

export interface TrialDb {
  trialSignup: {
    findUnique(args: { where: { emailNorm: string } }): Promise<SignupRow | null>;
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
    updateMany(args: {
      where: { id: string; apiKeyId: string | null };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    delete(args: { where: { id: string } }): Promise<unknown>;
  };
  apiKey: {
    findUnique(args: { where: { id: string } }): Promise<KeyRow | null>;
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
}

export type Send = (e: Email) => Promise<boolean>;

/**
 * Rate gates owned by the route (they use the shared counter). `mailOnce`
 * returns false when this address was already emailed today. `reserveNew`
 * returns false when today's ceiling of new keys is reached; it is charged
 * only when a key is about to be issued, so repeat requests from an address
 * that holds a working key cannot use up the ceiling.
 */
export interface Gates {
  mailOnce(emailNorm: string): Promise<boolean>;
  reserveNew(): Promise<boolean>;
}

export type StartOutcome =
  | { kind: 'issued'; signupId: string }
  | { kind: 'converted' }
  | { kind: 'existing' }
  | { kind: 'paused' }
  | { kind: 'send-failed' };

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2002';
}

export function newKey(): { plaintext: string; keyHash: string; keyPrefix: string } {
  const plaintext = `ainpi_live_${randomBytes(32).toString('base64url')}`;
  return {
    plaintext,
    keyHash: createHash('sha256').update(plaintext).digest('hex'),
    keyPrefix: plaintext.slice(0, 20),
  };
}

/**
 * Handle a request from the /access form. Never returns the key: it goes
 * only into the email. Any database error other than a duplicate address
 * propagates to the caller.
 *
 * - No row for the address: issue a developer key.
 * - A row whose key is a live trial key: convert it in place (same key, no
 *   end date) and say so. No key is sent.
 * - A row whose key still works otherwise, or that was revoked by hand:
 *   nothing changes; an "already" email.
 * - A row whose key expired (trial) or lapsed (developer): issue a new key
 *   and point the row at it.
 */
export async function requestDeveloperKey(
  t: TrialInput,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
  db: TrialDb,
  send: Send,
  gates: Gates,
): Promise<StartOutcome> {
  const emailNorm = normalizeEmail(t.email);
  const existing = await db.trialSignup.findUnique({ where: { emailNorm } });
  if (existing) {
    const old = existing.apiKeyId ? await db.apiKey.findUnique({ where: { id: existing.apiKeyId } }) : null;
    const live = keyIsLive(old, now.getTime());
    // Never re-issue for a row or key revoked by hand (scripts/trial.ts or
    // scripts/api-key.ts), or for an address that became a customer.
    const stopped = existing.revokedAt || existing.convertedAt || (old && (old.revokedAt || !old.active));
    if (stopped || (live && old.tier !== TRIAL_TIER)) {
      if (await gates.mailOnce(emailNorm)) {
        await send(alreadyEmail(existing.contactName, t.email)).catch(() => false);
      }
      return { kind: 'existing' };
    }
    if (live) {
      await db.apiKey.update({
        where: { id: old.id },
        data: { tier: DEVELOPER_TIER, expiresAt: null, lastUsedAt: now, notes: 'Trial key moved to developer (/access).' },
      });
      await db.trialSignup.update({
        where: { id: existing.id },
        data: { expiresAt: null, reminderSentAt: null, endedSentAt: null },
      });
      if (await gates.mailOnce(emailNorm)) {
        await send(convertedEmail(existing.contactName, t.email)).catch(() => false);
      }
      return { kind: 'converted' };
    }
    return reissue(t, existing, emailNorm, db, send, gates);
  }
  if (!(await gates.reserveNew())) return { kind: 'paused' };
  // Count the key email against the address's one email a day.
  await gates.mailOnce(emailNorm);

  const signupId = randomUUID();
  const k = newKey();
  const key = await db.apiKey.create({
    data: {
      keyHash: k.keyHash,
      keyPrefix: k.keyPrefix,
      label: `${TRIAL_LABEL_PREFIX}${signupId}`,
      tier: DEVELOPER_TIER,
      organization: t.organization,
      contactEmail: t.email,
      notes: 'Self-serve developer key (/access).',
    },
  });
  const revoke = () =>
    db.apiKey.update({ where: { id: key.id }, data: { active: false, revokedAt: new Date() } }).catch(() => {});

  try {
    await db.trialSignup.create({
      data: {
        id: signupId,
        organization: t.organization,
        contactName: t.contactName,
        email: t.email,
        emailNorm,
        role: t.role,
        useCase: t.useCase,
        apiKeyId: key.id,
        expiresAt: null,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
  } catch (e) {
    await revoke();
    // Two submissions for one address at once: the other one won.
    if (isUniqueViolation(e)) return { kind: 'existing' };
    throw e;
  }

  const sent = await send(keyEmail(t, k.plaintext)).catch(() => false);
  if (!sent) {
    // Nobody holds the key, so remove both and let the person try again.
    await revoke();
    await db.trialSignup.delete({ where: { id: signupId } }).catch(() => {});
    return { kind: 'send-failed' };
  }
  return { kind: 'issued', signupId };
}

/** A new key for an address whose old key expired or lapsed. */
async function reissue(
  t: TrialInput,
  row: SignupRow,
  emailNorm: string,
  db: TrialDb,
  send: Send,
  gates: Gates,
): Promise<StartOutcome> {
  const signupId = row.id;
  const oldKeyId = row.apiKeyId;
  if (!(await gates.reserveNew())) return { kind: 'paused' };
  await gates.mailOnce(emailNorm);
  const k = newKey();
  const key = await db.apiKey.create({
    data: {
      keyHash: k.keyHash,
      keyPrefix: k.keyPrefix,
      label: `${TRIAL_LABEL_PREFIX}${signupId}`,
      tier: DEVELOPER_TIER,
      organization: t.organization,
      contactEmail: t.email,
      notes: 'Self-serve developer key (/access), issued after the previous key ended.',
    },
  });
  const retire = () =>
    db.apiKey.update({ where: { id: key.id }, data: { active: false, revokedAt: new Date() } }).catch(() => {});
  // Claim the row only while it still points at the old key, so two requests
  // at once cannot both hand out a working key.
  const claimed = await db.trialSignup.updateMany({
    where: { id: signupId, apiKeyId: oldKeyId },
    data: {
      apiKeyId: key.id,
      expiresAt: null,
      reminderSentAt: null,
      endedSentAt: null,
      lapseReminderSentAt: null,
      lapsedSentAt: null,
    },
  });
  if (claimed.count !== 1) {
    await retire();
    return { kind: 'existing' };
  }
  const sent = await send(keyEmail(t, k.plaintext)).catch(() => false);
  if (!sent) {
    // Nobody holds the new key: retire it and put the row back as it was,
    // unless another request has moved it on since.
    await retire();
    await db.trialSignup
      .updateMany({
        where: { id: signupId, apiKeyId: key.id },
        data: {
          apiKeyId: oldKeyId,
          expiresAt: row.expiresAt,
          reminderSentAt: row.reminderSentAt,
          endedSentAt: row.endedSentAt,
          lapseReminderSentAt: row.lapseReminderSentAt,
          lapsedSentAt: row.lapsedSentAt,
        },
      })
      .catch(() => {});
    return { kind: 'send-failed' };
  }
  return { kind: 'issued', signupId };
}
