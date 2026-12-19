/**
 * Watch alerts (/watch): the pure part. Request validation, tokens, the
 * snapshot of one NPI, the comparison of two snapshots, and the two emails.
 * No I/O here; src/lib/watch-run.ts holds the flows and src/lib/watch-store.ts
 * the database.
 *
 * Rules every function here keeps:
 *  - Three states. A source is in a reading only when it was read this run
 *    and its copy is recent enough to count. A source not read is not compared:
 *    it never produces a change line and never overwrites the stored value.
 *  - The first value stored for a source is a baseline and produces no line,
 *    so a source that appears in a later build does not alert everyone.
 *  - Every line names its source and that source's own date.
 *  - No score, no "verified", no "clear": "lists" / "does not list".
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { HistoryChange, HistoryField } from '@/lib/provider-history';
import { ENROLLMENT_MAX_AGE_DAYS } from '@/lib/provider-enrichment';
import { isValidNpi } from '@/lib/suppression';
import { normalizeEmail } from '@/lib/trial';

export { normalizeEmail };

// ---------------------------------------------------------------------------
// Switch and caps
// ---------------------------------------------------------------------------

/** Read per request, never at module scope, so the switch takes effect without a rebuild. */
export function isWatchEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.WATCH_ENABLED === '1';
}

export const DISABLED_SENTENCE = 'Watch alerts are not open yet.';

/**
 * Caps. The address and NPI caps are read, then written, without a lock, so
 * sign-ups or confirmations landing at the same moment can pass a cap by the
 * few that were in flight. The email cap is a counter bumped before each send,
 * so it is exact, but a send refunded after a failure frees its place again.
 */
export const MAX_NPIS_PER_ADDRESS = 25;
export const MAX_ACTIVE_ADDRESSES = 500;
export const MAX_WATCHED_NPIS = 2000;
export const MAX_EMAILS_PER_DAY = 300;
/** NPIs checked per cron run, least recently checked first. */
export const NPIS_PER_RUN = 1000;
/** Directory digest reads per run; they share the profile's daily BigQuery ceiling (3,000). */
export const DIGEST_READS_PER_RUN = 200;
export const UNCONFIRMED_TTL_DAYS = 7;
export const SEND_CLAIM_EXPIRY_MS = 15 * 60 * 1000;
export const SITE = 'https://ainpi.dev';

export type WatchCap = 'addresses' | 'npis' | 'emails';

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export const MAX_EMAIL = 254;
export const MAX_NPI_TEXT = 2000;
/**
 * Sendable spellings only, checked before any lookup. A wider rule let a
 * spelling the mail service refuses reach the address lookup: a new address
 * then answered "could not send" while a confirmed one answered "ok", which
 * told the two apart. Anything else is a 400 for every address.
 */
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/** EMAIL_RE plus the structure rules mail services enforce: local part of at most 64 with no empty dot-separated part, labels not starting or ending with a hyphen. */
export function sendableEmail(email: string): boolean {
  if (!EMAIL_RE.test(email)) return false;
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || local.split('.').some((p) => p === '')) return false;
  return domain.split('.').every((l) => l.length <= 63 && !l.startsWith('-') && !l.endsWith('-'));
}
/** Same rule as the trial form: a value that looks like a link is refused. */
const LINKISH = /:\/\/|www\.|<|>/i;

export interface WatchRequest {
  email: string;
  npis: string[];
}

export type WatchParse = { ok: true; value: WatchRequest } | { ok: false; error: string };

/**
 * NPIs in free text: separated by spaces, commas, semicolons or new lines.
 * Every entry must be a 10-digit NPI with a valid check digit. Repeats are
 * dropped. Type 1 and Type 2 are both allowed; nothing is looked up here.
 */
export function parseNpiList(raw: string): { ok: true; npis: string[] } | { ok: false; error: string } {
  const tokens = raw.split(/[\s,;]+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return { ok: false, error: 'Please enter at least one NPI.' };
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!isValidNpi(t)) {
      return {
        ok: false,
        error: `Entry ${i + 1} is not a valid NPI. An NPI has 10 digits and a valid check digit.`,
      };
    }
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > MAX_NPIS_PER_ADDRESS) {
    return { ok: false, error: `Please enter at most ${MAX_NPIS_PER_ADDRESS} NPIs.` };
  }
  return { ok: true, npis: out };
}

export function parseWatchRequest(body: unknown): WatchParse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Please fill in the form and try again.' };
  }
  const b = body as Record<string, unknown>;
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  const npiText = typeof b.npis === 'string' ? b.npis : '';
  if (LINKISH.test(email) || LINKISH.test(npiText)) {
    return { ok: false, error: 'Please enter an email address and NPIs only, without links.' };
  }
  if (!email) return { ok: false, error: 'Please enter your email address.' };
  if (email.length > MAX_EMAIL || !sendableEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (npiText.length > MAX_NPI_TEXT) {
    return { ok: false, error: `Please enter at most ${MAX_NPIS_PER_ADDRESS} NPIs.` };
  }
  const list = parseNpiList(npiText);
  if (!list.ok) return list;
  return { ok: true, value: { email, npis: list.npis } };
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A confirmation token: random, sent only in the email, stored as its hash. */
export function newConfirmToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * The secret the unsubscribe link is derived from. WATCH_SECRET, else
 * CRON_SECRET (already set wherever the cron runs). Null when neither is set;
 * the routes then answer 503.
 */
export function watchSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.WATCH_SECRET || env.CRON_SECRET || null;
}

/**
 * `<subscription id>.<HMAC>`. Derived, so every alert can carry the link
 * although only its hash is stored. The hash stored at sign-up keeps links in
 * earlier emails working if the secret is later changed.
 */
export function unsubscribeToken(subscriptionId: string, secret: string): string {
  const mac = createHmac('sha256', secret).update(`ainpi-watch-unsubscribe:${subscriptionId}`).digest('base64url');
  return `${subscriptionId}.${mac}`;
}

export function subscriptionIdOf(token: string): string | null {
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const id = token.slice(0, dot);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function unsubscribeTokenValid(token: string, storedHash: string, secret: string | null): boolean {
  const id = subscriptionIdOf(token);
  if (!id) return false;
  if (same(hashToken(token), storedHash)) return true;
  return secret !== null && same(token, unsubscribeToken(id, secret));
}

export const confirmUrl = (token: string, site = SITE) =>
  `${site}/api/v1/watch/confirm?t=${encodeURIComponent(token)}`;
export const unsubscribeUrl = (token: string, site = SITE) =>
  `${site}/api/v1/watch/unsubscribe?t=${encodeURIComponent(token)}`;

/**
 * What stands for an address in a rate-limit bucket id: a truncated HMAC, so
 * the bucket table never holds an email address.
 */
export function addressKey(emailNorm: string, secret: string): string {
  return createHmac('sha256', secret).update(`ainpi-watch-mailto:${emailNorm}`).digest('hex').slice(0, 24);
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

/** Shard fields of the enrichment build (spec 2026-12-18 Part A). */
export type EnrollKey = 'or' | 'ar' | 'oo' | 'rv' | 'dx';
export const ENROLL_KEYS: readonly EnrollKey[] = ['or', 'ar', 'oo', 'rv', 'dx'];

/** Manifest source key behind each shard field, and the age past which its copy is not used. */
export const ENROLL_SOURCES: Record<EnrollKey, { source: string; maxAgeDays: number; file: string }> = {
  or: { source: 'order_referring', maxAgeDays: ENROLLMENT_MAX_AGE_DAYS.order_referring, file: "Medicare's Order and Referring file" },
  ar: { source: 'fiss_attending', maxAgeDays: ENROLLMENT_MAX_AGE_DAYS.fiss_attending, file: "Medicare's FISS Attending and Rendering file" },
  oo: { source: 'opt_out', maxAgeDays: ENROLLMENT_MAX_AGE_DAYS.opt_out, file: "Medicare's Opt Out Affidavits list" },
  rv: { source: 'revalidation', maxAgeDays: ENROLLMENT_MAX_AGE_DAYS.revalidation, file: "Medicare's Revalidation Due Date List" },
  dx: { source: 'deactivated', maxAgeDays: ENROLLMENT_MAX_AGE_DAYS.deactivated, file: 'the NPPES Deactivated NPI Report' },
};

export interface ListValue {
  /** Date of our copy of the list, YYYY-MM-DD. */
  as_of: string;
  /** One readable text per entry for this NPI, sorted. Empty: the list does not name this NPI. */
  hits: string[];
}

export interface NppesValue {
  /** Day of the live read, YYYY-MM-DD. */
  read_on: string;
  found: boolean;
  status: string | null;
}

export interface EnrollValue {
  as_of: string;
  /** The shard value in canonical form; null when the file does not list this NPI. */
  value: unknown;
}

export interface WatchSnapshot {
  v: 1;
  leie?: ListValue;
  sam?: ListValue;
  nppes?: NppesValue;
  enroll?: Partial<Record<EnrollKey, EnrollValue>>;
  /** The newest CMS directory release this NPI was compared at. */
  digest?: { release: string };
}

/** What one run read. A source missing here was not read, or its copy was too old to count. */
export interface WatchReading {
  leie?: ListValue;
  sam?: ListValue;
  nppes?: NppesValue;
  enroll?: Partial<Record<EnrollKey, EnrollValue>>;
  digest?: {
    release: string;
    /** The release compared against; null for a baseline (nothing to compare). */
    previous: string | null;
    /** Presence of the NPI in each release; null when not known. */
    was_present: boolean | null;
    present: boolean | null;
    changes: HistoryChange[];
  };
}

/** Canonical JSON: keys sorted, arrays of rv entries sorted, so equal values compare equal. */
export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) {
    const items = v.map(canonical);
    return items.map((x) => JSON.stringify(x)).sort().map((s) => JSON.parse(s));
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = canonical(x);
    }
    return out;
  }
  return v === undefined ? null : v;
}

const eq = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** New stored snapshot: each source read this run replaces the stored one; the rest are kept. */
export function mergeSnapshot(prev: WatchSnapshot | null, r: WatchReading): WatchSnapshot {
  const out: WatchSnapshot = { v: 1 };
  const leie = r.leie ?? prev?.leie;
  const sam = r.sam ?? prev?.sam;
  const nppes = r.nppes ?? prev?.nppes;
  if (leie) out.leie = leie;
  if (sam) out.sam = sam;
  if (nppes) out.nppes = nppes;
  const enroll: Partial<Record<EnrollKey, EnrollValue>> = { ...(prev?.enroll ?? {}), ...(r.enroll ?? {}) };
  if (Object.keys(enroll).length) out.enroll = enroll;
  const digest = r.digest ? { release: r.digest.release } : prev?.digest;
  if (digest) out.digest = digest;
  return out;
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

function listLines(name: string, prev: ListValue | undefined, cur: ListValue | undefined, note: string): string[] {
  if (!prev || !cur) return [];
  const before = new Set(prev.hits);
  const after = new Set(cur.hits);
  if (prev.hits.length === cur.hits.length && cur.hits.every((h) => before.has(h))) return [];
  const list = (hits: string[]) => hits.join('; ');
  if (prev.hits.length === 0) {
    return [`${name} dated ${cur.as_of} lists this NPI (${list(cur.hits)}); our copy dated ${prev.as_of} did not.${note}`];
  }
  if (cur.hits.length === 0) {
    return [`${name} dated ${cur.as_of} no longer lists this NPI; our copy dated ${prev.as_of} did (${list(prev.hits)}).`];
  }
  // Still listed, with a different entry: never worded as a removal.
  const added = cur.hits.filter((h) => !before.has(h));
  const gone = prev.hits.filter((h) => !after.has(h));
  return [
    `${name} dated ${cur.as_of} still lists this NPI, with a changed entry: now (${list(cur.hits)}); ` +
      `our copy dated ${prev.as_of} had (${list(prev.hits)}).` + (added.length && !gone.length ? note : ''),
  ];
}

const NPPES_STATUS: Record<string, string> = { A: 'active', D: 'deactivated' };
const statusText = (s: string | null) => (s === null ? 'not stated' : NPPES_STATUS[s] ?? s);

function nppesLines(prev: NppesValue | undefined, cur: NppesValue | undefined): string[] {
  if (!prev || !cur) return [];
  const src = `NPPES NPI Registry, read on ${cur.read_on}`;
  if (prev.found && !cur.found) return [`${src}: no record returned for this NPI; it returned one on ${prev.read_on}.`];
  if (!prev.found && cur.found) return [`${src}: returns a record for this NPI again; it returned none on ${prev.read_on}.`];
  if (cur.found && prev.status !== cur.status) {
    return [`${src}: status ${statusText(cur.status)}; it was ${statusText(prev.status)} on ${prev.read_on}.`];
  }
  return [];
}

const OR_NAMES: [string, string][] = [
  ['b', 'Part B'], ['d', 'DME'], ['h', 'home health'], ['p', 'power mobility devices'], ['s', 'hospice'],
];

function yesNo(v: unknown): string {
  if (v === true || v === 'Y' || v === 'y' || v === 1) return 'yes';
  if (v === false || v === 'N' || v === 'n' || v === 0) return 'no';
  return 'not stated';
}

/** Plain words for one shard value. Unknown shapes fall back to their JSON. */
export function describeEnroll(key: EnrollKey, value: unknown): string {
  if (value === null || value === undefined || value === 0 || value === false) {
    return 'does not list this NPI';
  }
  switch (key) {
    case 'or': {
      if (typeof value !== 'object' || Array.isArray(value)) break;
      const v = value as Record<string, unknown>;
      const on = OR_NAMES.filter(([k]) => v[k] === true || v[k] === 1).map(([, n]) => n);
      return on.length ? `lists this NPI as eligible to order or refer for ${on.join(', ')}` : 'lists this NPI with no category marked';
    }
    case 'ar':
      return 'lists this NPI';
    case 'oo': {
      if (typeof value !== 'object' || Array.isArray(value)) break;
      const v = value as Record<string, unknown>;
      return `lists an opt-out from ${v.start ?? 'a start date not stated'} to ${v.end ?? 'an end date not stated'}; may still order and refer: ${yesNo(v.order_refer)}`;
    }
    case 'rv': {
      if (!Array.isArray(value)) break;
      if (value.length === 0) return 'does not list this NPI';
      const items = (canonical(value) as Record<string, unknown>[]).map((e) => {
        const due = e?.due === 'TBD' ? 'due date not yet set' : `due ${e?.due ?? 'date not stated'}`;
        const where = [e?.state, e?.type].filter((x) => typeof x === 'string' && x).join(', ');
        return where ? `${due} (${where})` : due;
      });
      return `lists ${items.join('; ')}`;
    }
    case 'dx':
      if (typeof value === 'string') return `lists this NPI as deactivated on ${value}`;
      break;
  }
  return `lists this NPI (${JSON.stringify(canonical(value))})`;
}

function enrollLines(prev: WatchSnapshot['enroll'], cur: WatchReading['enroll']): string[] {
  const out: string[] = [];
  for (const k of ENROLL_KEYS) {
    const a = prev?.[k];
    const b = cur?.[k];
    if (!a || !b || eq(a.value, b.value)) continue;
    const file = ENROLL_SOURCES[k].file;
    out.push(
      `${file[0].toUpperCase()}${file.slice(1)} dated ${b.as_of} ${describeEnroll(k, b.value)}; ` +
        `our copy dated ${a.as_of} ${describeEnroll(k, a.value)}.`,
    );
  }
  return out;
}

const FIELD_LABEL: Record<HistoryField, string> = {
  name: 'name',
  address: 'address',
  affiliation: 'organization affiliation',
  specialty: 'taxonomy code',
  active: 'directory status',
  new_patients: 'new patients',
  medicare_group: 'Medicare group',
};

function digestLines(prev: WatchSnapshot['digest'], cur: WatchReading['digest']): string[] {
  if (!prev || !cur || !cur.previous || cur.release <= prev.release) return [];
  const src = `CMS National Provider Directory release ${cur.release}`;
  if (cur.was_present === true && cur.present === false) {
    return [`${src} does not include this NPI; release ${cur.previous} did.`];
  }
  if (cur.was_present === false && cur.present === true) {
    return [`${src} includes this NPI again; release ${cur.previous} did not.`];
  }
  return cur.changes.map((c) => {
    const what =
      c.change === 'added' ? `${FIELD_LABEL[c.field]} added: ${c.after}` :
      c.change === 'removed' ? `${FIELD_LABEL[c.field]} removed: ${c.before}` :
      `${FIELD_LABEL[c.field]} changed from ${c.before} to ${c.after}`;
    const wide = c.directory_wide_pct === null
      ? ''
      : ` CMS changed this field for ${c.directory_wide_pct}% of providers of this kind in that release.`;
    return `${src}, compared with release ${cur.previous}: ${what}.${wide}`;
  });
}

const SAM_NOTE = ' SAM records are matched by NPI only, and the NPI on a SAM record can be wrong: check the name on the record.';

/**
 * Change lines between the stored snapshot and this run's reading. Pure.
 * No stored snapshot (the first check after confirmation): no lines. A source
 * missing from either side: no line for it.
 */
export function diffSnapshots(prev: WatchSnapshot | null, r: WatchReading): string[] {
  if (!prev) return [];
  return [
    ...listLines('The OIG LEIE exclusion list', prev.leie, r.leie, ''),
    ...listLines('The SAM.gov exclusion list', prev.sam, r.sam, SAM_NOTE),
    ...nppesLines(prev.nppes, r.nppes),
    ...enrollLines(prev.enroll, r.enroll),
    ...digestLines(prev.digest, r.digest),
  ];
}

// ---------------------------------------------------------------------------
// Emails (plain text, no-reply sender)
// ---------------------------------------------------------------------------

export interface Email {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}

export const DISCLAIMER = [
  'AINPI is independent research on public CMS, NPPES, OIG and SAM.gov data. It is not produced or',
  'endorsed by CMS, HHS, OIG or GSA. A change listed here is a reason to look at the source, not a',
  'finding about the provider.',
].join('\n');

const NO_REPLY = 'This mailbox is not monitored, and replies are not read.';

/** Every source the cron can compare, in the order the page and the emails list them. */
export const WATCH_SOURCE_LABELS: Record<WatchSourceKey, string> = {
  directory: 'the CMS National Provider Directory record, on each new release',
  nppes: 'NPPES status',
  leie: 'the OIG LEIE exclusion list',
  sam: 'the SAM.gov exclusion list',
  or: "Medicare's Order and Referring file",
  ar: "Medicare's FISS Attending and Rendering file",
  oo: "Medicare's opt-out list",
  rv: "Medicare's revalidation due date list",
  dx: 'the NPPES deactivation report',
};
export type WatchSourceKey = 'directory' | 'nppes' | 'leie' | 'sam' | EnrollKey;
export const WATCH_SOURCE_KEYS: readonly WatchSourceKey[] = ['directory', 'nppes', 'leie', 'sam', 'or', 'ar', 'oo', 'rv', 'dx'];

/**
 * The sources to name as watched. `readAtLastRun` is the read counts of the
 * last cron run (null before any run): a source is named only if the last run
 * read it for at least one NPI. The directory is always named, because it is
 * read only when a new release is loaded. Before any run, every source.
 */
export function watchedSources(readAtLastRun: Partial<Record<WatchSourceKey, number>> | null): WatchSourceKey[] {
  if (!readAtLastRun) return [...WATCH_SOURCE_KEYS];
  return WATCH_SOURCE_KEYS.filter((k) => k === 'directory' || (readAtLastRun[k] ?? 0) > 0);
}

export function watchedSourcesText(keys: readonly WatchSourceKey[]): string {
  const labels = keys.map((k) => WATCH_SOURCE_LABELS[k]);
  return labels.length <= 1 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

export function confirmationEmail(
  to: string,
  npis: string[],
  token: string,
  site = SITE,
  sources: readonly WatchSourceKey[] = WATCH_SOURCE_KEYS,
): Email {
  return {
    to,
    subject: 'Confirm your AINPI watch',
    text: [
      `Someone, probably you, asked ainpi.dev to email this address when the public records of`,
      `these ${npis.length === 1 ? 'NPI change' : `${npis.length} NPIs change`}:`,
      ``,
      ...npis.map((n) => `  ${n}`),
      ``,
      `Nothing is watched until you confirm. To start, open this link within ${UNCONFIRMED_TTL_DAYS} days`,
      `and press the Confirm button on the page:`,
      ``,
      `  ${confirmUrl(token, site)}`,
      ``,
      `We check ${watchedSourcesText(sources)}.`,
      `We check up to ${NPIS_PER_RUN.toLocaleString('en-US')} watched NPIs a day, those checked longest ago first.`,
      `You get at most one email a day, only when something changed. It is free.`,
      `Every alert has a link to stop the emails and delete your address.`,
      ``,
      `If you did not ask for this, ignore this email. The request is deleted after ${UNCONFIRMED_TTL_DAYS} days.`,
      ``,
      DISCLAIMER,
      ``,
      NO_REPLY,
    ].join('\n'),
  };
}

export interface AlertItem {
  npi: string;
  lines: string[];
}

export function alertEmail(to: string, items: AlertItem[], unsubscribeToken: string, today: string, site = SITE): Email {
  const unsub = unsubscribeUrl(unsubscribeToken, site);
  const n = items.length;
  const body: string[] = [`Changes found on ${today} for ${n === 1 ? 'an NPI' : `${n} NPIs`} you watch on ainpi.dev.`, ``];
  for (const it of items) {
    body.push(`NPI ${it.npi} (${site}/provider/${it.npi})`);
    for (const l of it.lines) body.push(`- ${l}`);
    body.push(``);
  }
  body.push(
    `Each line names its source and that source's own date.`,
    ``,
    DISCLAIMER,
    ``,
    `Stop these emails and delete your address: ${unsub}`,
    ``,
    NO_REPLY,
  );
  return {
    to,
    subject: n === 1 ? `AINPI watch: a change for NPI ${items[0].npi}` : `AINPI watch: changes for ${n} NPIs`,
    text: body.join('\n'),
    headers: {
      'List-Unsubscribe': `<${unsub}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
