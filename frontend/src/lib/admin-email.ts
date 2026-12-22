/**
 * admin-email: realtime admin notifications for subscriber + download events.
 *
 * Two top-level helpers:
 *   - sendSubscriptionAlert  fires on POST /api/v1/subscribe (and on
 *                            alsoSubscribe=true from /api/v1/download-report).
 *   - sendDownloadAlert      fires on POST /api/v1/download-report success.
 *
 * Both are fire-and-forget, the API handler should `void` the promise so
 * the request doesn't block on SMTP. Errors are logged, not thrown.
 *
 * Auth model: no auth needed; this is server-only code calling Resend
 * directly via RESEND_API_KEY. The user-facing API handlers are the
 * gatekeepers.
 *
 * Env:
 *   RESEND_API_KEY                   required
 *   RESEND_FROM_ADDRESS              optional; defaults to 'AINPI <onboarding@resend.dev>'
 *   ADMIN_EMAIL                      optional; defaults to gene@fhiriq.com
 */
import { Resend } from 'resend';

import { ORG_TYPES } from '@/data/npd-mcp';
import { DATA_WANTED, VOLUMES, labelFor } from '@/data/partner-access';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'gene@fhiriq.com';
const FROM_ADDRESS =
  process.env.RESEND_FROM_ADDRESS || 'AINPI <onboarding@resend.dev>';
const SITE_URL = process.env.SITE_URL || 'https://ainpi.dev';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

function getResend(): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn('[admin-email] RESEND_API_KEY not set; skipping alert.');
    return null;
  }
  return new Resend(key);
}

async function sendOnce(args: {
  subject: string;
  text: string;
  html: string;
  tag: string;
}): Promise<void> {
  const resend = getResend();
  if (!resend) return;
  try {
    const result = await resend.emails.send({
      from: FROM_ADDRESS,
      to: ADMIN_EMAIL,
      subject: args.subject,
      text: args.text,
      html: args.html,
    });
    if (result.error) {
      console.error(
        `[admin-email:${args.tag}] resend error:`,
        result.error.name,
        result.error.message,
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[admin-email:${args.tag}] send failed:`, msg);
  }
}

export interface SubscriptionAlertArgs {
  email: string;
  source: string;
  /**
   * Total subscriber count *after* this row was inserted. Optional: * we'll show it in the email if the caller passes it (saves an extra
   * Prisma round trip for callers that already counted).
   */
  totalAfter?: number;
}

export async function sendSubscriptionAlert(
  args: SubscriptionAlertArgs,
): Promise<void> {
  const { email, source, totalAfter } = args;
  const subject = `[AINPI admin] New subscriber · ${email}`;

  const text = [
    `New subscriber on AINPI.`,
    ``,
    `Email:     ${email}`,
    `Source:    ${source}`,
    totalAfter != null ? `Total now: ${totalAfter} subscribers` : '',
    ``,
    `Manage list:  ${SITE_URL}/api/v1/admin/weekly-report (cron-only)`,
    `Subscribers:  https://app.supabase.com/project/_/sql (Subscriber table)`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;color:#1f2937;line-height:1.5;">
      <div style="border-left:4px solid #10b981;padding:14px 18px;background:#f0fdf4;margin-bottom:20px;">
        <p style="margin:0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#065f46;">AINPI Admin · Subscriber event</p>
        <h1 style="margin:6px 0 0 0;font-size:18px;color:#064e3b;">New subscriber</h1>
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
        <tr><td style="padding:6px 0;color:#6b7280;">Email</td><td style="padding:6px 0;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(email)}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">Source</td><td style="padding:6px 0;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(source)}</td></tr>
        ${totalAfter != null ? `<tr><td style="padding:6px 0;color:#6b7280;">Total now</td><td style="padding:6px 0;text-align:right;font-weight:600;tabular-nums:1;">${totalAfter} subscribers</td></tr>` : ''}
      </table>
      <p style="margin:0;font-size:11px;color:#9ca3af;">
        Sent by /api/v1/subscribe on ${esc(new Date().toISOString())}. Admin alerts only.
      </p>
    </div>
  `.trim();

  await sendOnce({ subject, text, html, tag: 'subscription' });
}

export interface DownloadAlertArgs {
  email: string;
  name: string | null;
  organization: string | null;
  useCase: string | null;
  reportId: string;
  reportTitle: string;
  reportVersion: string;
  alsoSubscribed: boolean;
  /** Total downloads *after* this insert. Optional. */
  totalAfter?: number;
}

export interface SurveyAlertArgs {
  survey: 'healthcare-service';
  email: string | null;
  name: string | null;
  organization: string | null;
  roleType: string | null;
  categoriesUsed: string[];
  fhirProfile: string | null;
  painPoints: string | null;
  recommendations: string | null;
  wantsFollowUp: boolean;
  totalAfter?: number;
}

export async function sendSurveyAlert(args: SurveyAlertArgs): Promise<void> {
  const {
    survey,
    email,
    name,
    organization,
    roleType,
    categoriesUsed,
    fhirProfile,
    painPoints,
    recommendations,
    wantsFollowUp,
    totalAfter,
  } = args;

  const subject = `[AINPI admin] Survey response (${survey}) · ${organization || email || 'anonymous'}`;

  const text = [
    `New ${survey} survey response on AINPI.`,
    ``,
    `Email:        ${email || '(anonymous)'}`,
    `Name:         ${name || '(none)'}`,
    `Organization: ${organization || '(none)'}`,
    `Role:         ${roleType || '(unspecified)'}`,
    `FHIR profile: ${fhirProfile || '(unspecified)'}`,
    `Categories:   ${categoriesUsed.length > 0 ? categoriesUsed.join(', ') : '(none selected)'}`,
    `Wants follow-up: ${wantsFollowUp ? 'yes' : 'no'}`,
    totalAfter != null ? `Total responses: ${totalAfter}` : '',
    ``,
    `--- Pain points ---`,
    painPoints || '(none)',
    ``,
    `--- Recommendations ---`,
    recommendations || '(none)',
  ]
    .filter(Boolean)
    .join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;color:#1f2937;line-height:1.5;">
      <div style="border-left:4px solid #7c3aed;padding:14px 18px;background:#f5f3ff;margin-bottom:20px;">
        <p style="margin:0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#5b21b6;">AINPI Admin · Survey response</p>
        <h1 style="margin:6px 0 0 0;font-size:18px;color:#4c1d95;">${esc(survey)} · ${esc(organization || email || 'anonymous')}</h1>
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
        <tr><td style="padding:6px 0;color:#6b7280;width:140px;">Email</td><td style="padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(email || '(anonymous)')}</td></tr>
        ${name ? `<tr><td style="padding:6px 0;color:#6b7280;">Name</td><td style="padding:6px 0;">${esc(name)}</td></tr>` : ''}
        ${organization ? `<tr><td style="padding:6px 0;color:#6b7280;">Organization</td><td style="padding:6px 0;">${esc(organization)}</td></tr>` : ''}
        <tr><td style="padding:6px 0;color:#6b7280;">Role</td><td style="padding:6px 0;">${esc(roleType || '(unspecified)')}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">FHIR profile</td><td style="padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">${esc(fhirProfile || '(unspecified)')}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">Categories</td><td style="padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">${categoriesUsed.length > 0 ? esc(categoriesUsed.join(', ')) : '(none selected)'}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">Follow-up</td><td style="padding:6px 0;font-weight:${wantsFollowUp ? 600 : 400};color:${wantsFollowUp ? '#059669' : '#9ca3af'};">${wantsFollowUp ? 'yes: wants to talk' : 'no'}</td></tr>
        ${totalAfter != null ? `<tr><td style="padding:6px 0;color:#6b7280;">Total responses</td><td style="padding:6px 0;font-weight:600;">${totalAfter}</td></tr>` : ''}
      </table>
      ${
        painPoints
          ? `<div style="margin-bottom:14px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#b91c1c;">Pain points</p>
              <blockquote style="margin:0;padding:10px 14px;background:#fef2f2;border-left:3px solid #fca5a5;font-size:13px;color:#374151;white-space:pre-wrap;">${esc(painPoints.slice(0, 1500))}${painPoints.length > 1500 ? '…' : ''}</blockquote>
            </div>`
          : ''
      }
      ${
        recommendations
          ? `<div style="margin-bottom:14px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#065f46;">Recommendations</p>
              <blockquote style="margin:0;padding:10px 14px;background:#f0fdf4;border-left:3px solid #86efac;font-size:13px;color:#374151;white-space:pre-wrap;">${esc(recommendations.slice(0, 1500))}${recommendations.length > 1500 ? '…' : ''}</blockquote>
            </div>`
          : ''
      }
      <p style="margin:0;font-size:11px;color:#9ca3af;">Admin alerts only · sent by /api/v1/${esc(survey)}-survey</p>
    </div>
  `.trim();

  await sendOnce({ subject, text, html, tag: `survey-${survey}` });
}

export interface NpdMcpSignupAlertArgs {
  /** Row id, for the approve statement. */
  id: string;
  organization: string;
  contactName: string;
  email: string;
  orgType: string;
  participation: string[];
  useCase: string | null;
  listPublicly: boolean;
}

/**
 * Fires on POST /api/v1/npd-mcp/participate for every accepted sign-up,
 * repeats included. Same contract as the other alerts: skips without
 * RESEND_API_KEY and never throws.
 */
export async function sendNpdMcpSignupAlert(args: NpdMcpSignupAlertArgs): Promise<void> {
  const { id, organization, contactName, email, orgType, participation, useCase, listPublicly } = args;
  // A newline in a subject header can break the message; collapse all runs.
  const subject = `NPD MCP sign-up: ${organization.replace(/\s+/g, ' ').trim()}`;
  const takePart = participation.length > 0 ? participation.join(', ') : '(none selected)';
  // Listing needs approval. Single quotes in the id are doubled so the
  // statement stays one literal whatever the id holds.
  const approveSql = listPublicly
    ? `update npd_mcp_participants set approved = true where id = '${id.replace(/'/g, "''")}';`
    : null;
  // The id is a server-generated UUID; the quotes keep the command one shell word regardless.
  const issueCmd = `npx tsx scripts/npd-mcp-issue-key.ts '${id.replace(/'/g, '')}'`;

  const text = [
    `New sign-up for the NPD MCP working group (${SITE_URL}/npd-mcp).`,
    ``,
    `Organization: ${organization}`,
    `Type:         ${orgType}`,
    `Contact:      ${contactName}`,
    `Email:        ${email}`,
    `Take part:    ${takePart}`,
    `List name publicly: ${listPublicly ? 'yes, after approval' : 'no'}`,
    ``,
    `--- Use case ---`,
    useCase || '(none)',
    ...(approveSql
      ? [``, `--- To list this organization on the page ---`, `Run in the Supabase SQL editor after checking the sign-up:`, approveSql]
      : []),
    ``,
    `--- To give this organization a test API key ---`,
    `After checking the sign-up, from frontend/ (dry run first, then add --confirm):`,
    issueCmd,
  ].join('\n');

  const row = (label: string, value: string, mono = false) =>
    `<tr><td style="padding:6px 0;color:#7d7466;width:160px;">${label}</td><td style="padding:6px 0;${mono ? 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;' : ''}">${esc(value)}</td></tr>`;

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;color:#171310;line-height:1.5;">
      <div style="border-left:4px solid #08519c;padding:14px 18px;background:#eef4fb;margin-bottom:20px;">
        <p style="margin:0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#08519c;">AINPI Admin · NPD MCP sign-up</p>
        <h1 style="margin:6px 0 0 0;font-size:18px;color:#171310;">${esc(organization)}</h1>
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
        ${row('Type', orgType, true)}
        ${row('Contact', contactName)}
        ${row('Email', email, true)}
        ${row('Take part', takePart, true)}
        ${row('List name publicly', listPublicly ? 'yes, after approval' : 'no')}
      </table>
      ${
        useCase
          ? `<div style="margin-bottom:14px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#5d564b;">Use case</p>
              <blockquote style="margin:0;padding:10px 14px;background:#faf8f5;border-left:3px solid #e4dfd6;font-size:13px;white-space:pre-wrap;">${esc(useCase)}</blockquote>
            </div>`
          : ''
      }
      ${
        approveSql
          ? `<div style="margin-bottom:14px;">
              <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#5d564b;">To list this organization on the page</p>
              <p style="margin:0 0 6px 0;font-size:13px;">Run in the Supabase SQL editor after checking the sign-up:</p>
              <pre style="margin:0;padding:10px 14px;background:#faf8f5;border-left:3px solid #e4dfd6;font-size:12px;white-space:pre-wrap;">${esc(approveSql)}</pre>
            </div>`
          : ''
      }
      <div style="margin-bottom:14px;">
        <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#5d564b;">To give this organization a test API key</p>
        <p style="margin:0 0 6px 0;font-size:13px;">After checking the sign-up, from frontend/ (dry run first, then add --confirm):</p>
        <pre style="margin:0;padding:10px 14px;background:#faf8f5;border-left:3px solid #e4dfd6;font-size:12px;white-space:pre-wrap;">${esc(issueCmd)}</pre>
      </div>
      <p style="margin:0;font-size:11px;color:#a49b8c;">Admin alerts only · sent by /api/v1/npd-mcp/participate</p>
    </div>
  `.trim();

  await sendOnce({ subject, text, html, tag: 'npd-mcp-signup' });
}

export async function sendDownloadAlert(
  args: DownloadAlertArgs,
): Promise<void> {
  const {
    email,
    name,
    organization,
    useCase,
    reportId,
    reportTitle,
    reportVersion,
    alsoSubscribed,
    totalAfter,
  } = args;

  const subject = `[AINPI admin] Report downloaded · ${reportId} · ${email}`;

  const text = [
    `Report download on AINPI.`,
    ``,
    `Report:       ${reportTitle}`,
    `ID:           ${reportId}`,
    `Version:      ${reportVersion}`,
    ``,
    `Email:        ${email}`,
    `Name:         ${name || '(none)'}`,
    `Organization: ${organization || '(none)'}`,
    `Use case:     ${useCase ? useCase.slice(0, 200) : '(none)'}`,
    `Also sub'd:   ${alsoSubscribed ? 'yes' : 'no'}`,
    totalAfter != null ? `Total downloads: ${totalAfter}` : '',
    ``,
    `Report URL:   ${SITE_URL}/reports/${reportId}`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;color:#1f2937;line-height:1.5;">
      <div style="border-left:4px solid #2563eb;padding:14px 18px;background:#eff6ff;margin-bottom:20px;">
        <p style="margin:0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#1e40af;">AINPI Admin · Download event</p>
        <h1 style="margin:6px 0 0 0;font-size:18px;color:#1e3a8a;">Report downloaded</h1>
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
        <tr><td style="padding:6px 0;color:#6b7280;">Report</td><td style="padding:6px 0;text-align:right;font-weight:600;">${esc(reportTitle)}</td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">ID · version</td><td style="padding:6px 0;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">${esc(reportId)} · ${esc(reportVersion)}</td></tr>
        <tr><td colspan="2" style="padding:12px 0 4px 0;border-top:1px solid #e5e7eb;"></td></tr>
        <tr><td style="padding:6px 0;color:#6b7280;">Email</td><td style="padding:6px 0;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(email)}</td></tr>
        ${name ? `<tr><td style="padding:6px 0;color:#6b7280;">Name</td><td style="padding:6px 0;text-align:right;">${esc(name)}</td></tr>` : ''}
        ${organization ? `<tr><td style="padding:6px 0;color:#6b7280;">Organization</td><td style="padding:6px 0;text-align:right;">${esc(organization)}</td></tr>` : ''}
        <tr><td style="padding:6px 0;color:#6b7280;">Also subscribed</td><td style="padding:6px 0;text-align:right;color:${alsoSubscribed ? '#059669' : '#9ca3af'};font-weight:${alsoSubscribed ? 600 : 400};">${alsoSubscribed ? 'yes' : 'no'}</td></tr>
        ${totalAfter != null ? `<tr><td style="padding:6px 0;color:#6b7280;">Total downloads</td><td style="padding:6px 0;text-align:right;font-weight:600;tabular-nums:1;">${totalAfter}</td></tr>` : ''}
      </table>
      ${
        useCase
          ? `
        <div style="margin-bottom:18px;">
          <p style="margin:0 0 6px 0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#6b7280;">Use case</p>
          <blockquote style="margin:0;padding:10px 14px;background:#f9fafb;border-left:3px solid #d1d5db;font-size:13px;color:#374151;white-space:pre-wrap;">${esc(useCase.slice(0, 600))}${useCase.length > 600 ? '…' : ''}</blockquote>
        </div>
      `
          : ''
      }
      <p style="margin:0;font-size:11px;color:#9ca3af;">
        Sent by /api/v1/download-report on ${esc(new Date().toISOString())}. Admin alerts only.
      </p>
    </div>
  `.trim();

  await sendOnce({ subject, text, html, tag: 'download' });
}

export interface InstallAlertArgs {
  email: string;
  installedBy: string;
  company: string | null;
  sharingIdentifier: string | null;
  welcomed: boolean;
  /** Set when the notice could not be parsed; the raw subject for triage. */
  parseFailureSubject?: string;
}

/** Fires from /api/v1/marketplace-install on every install notice. */
export async function sendInstallAlert(args: InstallAlertArgs): Promise<void> {
  if (args.parseFailureSubject) {
    const subject = `[AINPI] Marketplace install notice could not be parsed`;
    const text = `A message reached installs@ainpi.dev that looked like an install notice but did not parse.\nSubject: ${args.parseFailureSubject}\nNo welcome was sent. Check the Resend inbox.`;
    await sendOnce({ subject, text, html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, tag: 'install-parse' });
    return;
  }
  const subject = `[AINPI] Marketplace install: ${args.installedBy}${args.company ? ` (${args.company})` : ''}`;
  const lines = [
    `Installed by: ${args.installedBy}`,
    `Email:        ${args.email}`,
    `Company:      ${args.company ?? 'not specified'}`,
    `Sharing id:   ${args.sharingIdentifier ?? 'unknown'}`,
    `Welcome:      ${args.welcomed ? 'sent' : 'not sent (already welcomed)'}`,
  ];
  await sendOnce({
    subject,
    text: lines.join('\n'),
    html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;">${esc(lines.join('\n'))}</pre>`,
    tag: 'install',
  });
}

/**
 * Operational alert from the /api/v1/admin/marketplace-installs-poll cron:
 * a Databricks failure, a failed welcome send, or the per-run cap being hit.
 */
export async function sendInstallPollAlert(message: string): Promise<void> {
  await sendOnce({
    subject: '[AINPI] Marketplace install poll needs a look',
    text: message,
    html: `<p>${esc(message).replace(/\n/g, '<br>')}</p>`,
    tag: 'install-poll',
  });
}


export interface SuppressionAlertArgs {
  npi: string;
  source: 'form' | 'email' | 'manual';
  requesterEmail: string | null;
  basis: 'nppes' | 'ainpi_files' | 'unverified' | 'manual';
  notBefore: Date | null;
  capReached: boolean;
}

const BASIS_TEXT: Record<string, string> = {
  nppes: 'NPPES lists it as an individual (NPI-1).',
  ainpi_files: 'NPPES did not answer for it (deactivated, or the API was down); it is in AINPI\'s individual-level data, so it was accepted as an individual.',
  unverified: 'NPPES did not answer for it and it is in none of AINPI\'s files. Until NPPES confirms its type it filters practitioner search only and never organization data; the confirm cron re-checks NPPES daily.',
  manual: 'Recorded by hand with scripts/suppress-npi.ts --force.',
};

/**
 * Notice of an accepted removal request (src/lib/suppression-intake.ts).
 * Nothing to do: search already filters it (or will at the next UTC day if
 * queued), the files follow within 6 hours, and the requester is emailed when
 * it is live. Declined (organization) requests send no alert. Admin only.
 */
export async function sendSuppressionAlert(args: SuppressionAlertArgs): Promise<void> {
  const { npi, source, requesterEmail, basis, notBefore, capReached } = args;
  const subject = capReached
    ? '[AINPI admin] NPI removal daily cap reached; later requests queued'
    : `[AINPI admin] NPI removal request (${source})`;
  const lines = [
    capReached
      ? `The daily cap on removal requests was reached. This and later requests today are queued to ${notBefore?.toISOString().slice(0, 10)} and processed then, automatically. No action needed unless this is abuse; raise SUPPRESSION_DAILY_CAP in Vercel if it is genuine demand.`
      : 'New NPI removal request. Recorded and already filtered from search. No action needed.',
    '',
    `NPI:       ${npi}`,
    `Source:    ${source}`,
    `Requester: ${requesterEmail ?? '(none given)'}`,
    `Basis:     ${BASIS_TEXT[basis] ?? basis}`,
    notBefore ? `Queued to: ${notBefore.toISOString()}` : '',
  ].filter((l, i) => l !== '' || i === 1);
  const text = lines.join('\n');
  await sendOnce({
    subject,
    text,
    html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap;">${esc(text)}</pre>`,
    tag: 'suppression',
  });
}

/** Removal requests older than 5 days and not yet confirmed (sent once per row). */
export async function sendSuppressionOverdueAlert(
  rows: { npi: string; status: string; requestedAt: Date }[],
): Promise<void> {
  const text = [
    `${rows.length} NPI removal request(s) are more than 5 days old and not yet confirmed. The privacy`,
    'policy promises 7 days. Everything retries automatically; this alert is sent once per request.',
    '',
    ...rows.map((r) => `  ${r.npi}  ${r.status.padEnd(9)}  requested ${r.requestedAt.toISOString().slice(0, 10)}`),
    '',
    'Usual causes: suppression-apply.yml failing (check its runs), a deploy not going out, or the',
    'page still cached. The suppression-confirm cron re-checks daily.',
  ].join('\n');
  await sendOnce({
    subject: `[AINPI admin] ${rows.length} NPI removal request(s) near the 7-day limit`,
    text,
    html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;">${esc(text)}</pre>`,
    tag: 'suppression-overdue',
  });
}

/** The removal inbox webhook was called but no signing secret is configured. */
export async function sendSuppressionWebhookUnconfiguredAlert(): Promise<void> {
  const text =
    'An email reached /api/v1/privacy/remove-inbound, but RESEND_REMOVAL_WEBHOOK_SECRET is not set ' +
    'in Vercel, so it could not be verified and nothing was recorded. Resend will retry. Add the ' +
    "removal webhook's signing secret: vercel env add RESEND_REMOVAL_WEBHOOK_SECRET production (and preview).";
  await sendOnce({
    subject: '[AINPI admin] Removal inbox webhook is not configured',
    text,
    html: `<p>${esc(text)}</p>`,
    tag: 'suppression-webhook',
  });
}

/** An email reached the removal inbox but named no valid NPI. */
export async function sendSuppressionUnparsedAlert(args: {
  sender: string | null;
  subject: string;
}): Promise<void> {
  const text = [
    'An email to the AINPI removal inbox named no valid 10-digit NPI, so nothing was recorded.',
    '',
    `From:    ${args.sender ?? '(unparseable sender)'}`,
    `Subject: ${args.subject}`,
    '',
    'If it is a real request, record it with frontend/scripts/suppress-npi.ts.',
  ].join('\n');
  await sendOnce({
    subject: '[AINPI admin] Removal email with no NPI',
    text,
    html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;">${esc(text)}</pre>`,
    tag: 'suppression-unparsed',
  });
}

/** The global daily ceiling on removal requests was reached (sent once a day). */
export async function sendRemovalCeilingAlert(ceiling: number): Promise<void> {
  const text =
    `The daily ceiling on NPI removal requests (${ceiling}, REMOVAL_DAILY_CEILING) was reached. ` +
    'Further form posts and removal emails are refused until 00:00 UTC. Search and the rest of ' +
    'the site are unaffected. If this is genuine demand rather than abuse, raise the ceiling in Vercel.';
  await sendOnce({
    subject: '[AINPI admin] Removal request daily ceiling reached',
    text,
    html: `<p>${esc(text)}</p>`,
    tag: 'removal-ceiling',
  });
}

/** One sender went over the removal inbox limits (sent once per sender per day). */
export async function sendRemovalSenderOverflowAlert(sender: string, reason: string): Promise<void> {
  const text =
    `Removal email from ${sender} was not recorded: ${reason}. Resend was told 200 so it will not ` +
    'retry. Later mail from this sender today is dropped without another alert. If it is a real ' +
    'request, record it with frontend/scripts/suppress-npi.ts.';
  await sendOnce({
    subject: '[AINPI admin] Removal email over limit',
    text,
    html: `<p>${esc(text)}</p>`,
    tag: 'removal-sender-overflow',
  });
}

// ---------------------------------------------------------------------------
// Developer keys (/access; the 14-day trial until 2026-12-22)
// ---------------------------------------------------------------------------

/**
 * Send one email to a trialist (not the admin). Reply-To is ADMIN_EMAIL, so
 * "reply to talk about a plan" reaches a person. Returns false on any failure
 * so the caller can roll back an undelivered key.
 */
export async function sendTrialEmail(e: { to: string; subject: string; text: string }): Promise<boolean> {
  const resend = getResend();
  if (!resend) return false;
  try {
    const { error } = await resend.emails.send({
      from: FROM_ADDRESS,
      to: e.to,
      replyTo: ADMIN_EMAIL,
      subject: e.subject,
      text: e.text,
    });
    if (error) {
      console.error('[trial-email] resend error:', error.name);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[trial-email] send failed:', err instanceof Error ? err.name : 'unknown');
    return false;
  }
}

export interface TrialAlertArgs {
  signupId: string;
  organization: string;
  contactName: string;
  email: string;
  role: string | null;
  useCase: string | null;
}

export async function sendTrialAlert(a: TrialAlertArgs): Promise<void> {
  const cmd = `npx tsx scripts/trial.ts convert '${a.signupId.replace(/'/g, '')}'`;
  const text = [
    `New developer key (${SITE_URL}/access). The key was emailed to the contact; it lapses after 90 days unused.`,
    ``,
    `Organization: ${a.organization}`,
    `Contact:      ${a.contactName}`,
    `Email:        ${a.email}`,
    `Role:         ${a.role || '(not given)'}`,
    ``,
    `--- Use case ---`,
    a.useCase || '(none)',
    ``,
    `--- When they become a partner ---`,
    `From frontend/ (dry run first, then add --confirm):`,
    cmd,
    `To restore a lapsed key: npx tsx scripts/trial.ts extend '${a.signupId.replace(/'/g, '')}'`,
  ].join('\n');
  const row = (label: string, value: string) =>
    `<tr><td style="padding:6px 0;color:#7d7466;width:120px;">${label}</td><td style="padding:6px 0;">${esc(value)}</td></tr>`;
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;color:#171310;line-height:1.5;">
      <div style="border-left:4px solid #08519c;padding:14px 18px;background:#eef4fb;margin-bottom:20px;">
        <p style="margin:0;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#08519c;">AINPI Admin · Developer key</p>
        <h1 style="margin:6px 0 0 0;font-size:18px;color:#171310;">${esc(a.organization)}</h1>
        <p style="margin:4px 0 0 0;font-size:13px;color:#5d564b;">Key emailed to the contact. It lapses after 90 days unused.</p>
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:18px;">
        ${row('Contact', a.contactName)}
        ${row('Email', a.email)}
        ${row('Role', a.role || '(not given)')}
      </table>
      ${a.useCase ? `<blockquote style="margin:0 0 14px 0;padding:10px 14px;background:#faf8f5;border-left:3px solid #e4dfd6;font-size:13px;white-space:pre-wrap;">${esc(a.useCase)}</blockquote>` : ''}
      <p style="margin:0 0 6px 0;font-size:13px;">When they become a partner, from frontend/ (dry run first, then add --confirm):</p>
      <pre style="margin:0;padding:10px 14px;background:#faf8f5;border-left:3px solid #e4dfd6;font-size:12px;white-space:pre-wrap;">${esc(cmd)}</pre>
    </div>`;
  const subject = `Developer key: ${a.organization.replace(/\s+/g, ' ').trim()}`;
  await sendOnce({ subject, text, html, tag: 'trial' });
}

export interface PartnerApplicationAlertArgs {
  id: string;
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

/** A partner application (/access#partner) to review, with the commands that do it. */
export async function sendPartnerApplicationAlert(a: PartnerApplicationAlertArgs): Promise<void> {
  const cmd = (verb: string) => `npx tsx scripts/partner.ts ${verb} '${a.id.replace(/'/g, '')}'`;
  const text = [
    `New partner application (${SITE_URL}/access#partner). The page promises a reply within 5 business days.`,
    ``,
    `Organization: ${a.organization} (${labelFor(ORG_TYPES, a.orgType)})`,
    `Contact:      ${a.contactName}`,
    `Email:        ${a.email}`,
    `Role:         ${a.role || '(not given)'}`,
    `Volume:       ${labelFor(VOLUMES, a.volume)}`,
    `Wants:        ${a.dataWanted.map((d) => labelFor(DATA_WANTED, d)).join(', ')}`,
    `List on /partners if approved: ${a.listPublicly ? 'yes' : 'no'}`,
    ``,
    `--- Use case ---`,
    a.useCase,
    ``,
    `--- To review ---`,
    `The address is not verified. From frontend/ (dry run first, then add --confirm):`,
    cmd('approve'),
    `${cmd('decline')}   (add --notify to email them)`,
  ].join('\n');
  await sendOnce({
    subject: `Partner application: ${a.organization.replace(/\s+/g, ' ').trim()}`,
    text,
    html: `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;white-space:pre-wrap;">${esc(text)}</pre>`,
    tag: 'partner',
  });
}

/** One alert a UTC day when the global ceiling of new self-serve keys is reached. */
export async function sendTrialCeilingAlert(ceiling: number): Promise<void> {
  const text = `The daily ceiling of ${ceiling} new developer keys was reached. Further requests today get "new keys are paused, try tomorrow". Raise TRIAL_DAILY_CEILING in Vercel if this is real demand.`;
  await sendOnce({ subject: 'Developer keys paused for today (ceiling reached)', text, html: `<p>${esc(text)}</p>`, tag: 'trial-ceiling' });
}

/** One alert a UTC day when the daily ceiling on profile BigQuery lookups is reached. */
export async function sendProfileQueryCeilingAlert(ceiling: number): Promise<void> {
  const text =
    `The daily ceiling on provider profile BigQuery lookups (${ceiling}, PROFILE_QUERY_DAILY_CEILING) was reached. ` +
    'Profiles still load, but their release history reads "not checked" until 00:00 UTC. ' +
    'Raise the ceiling in Vercel if this is genuine demand rather than a crawl.';
  await sendOnce({
    subject: '[AINPI admin] Profile lookup daily ceiling reached',
    text,
    html: `<p>${esc(text)}</p>`,
    tag: 'profile-query-ceiling',
  });
}

// ---------------------------------------------------------------------------
// Watch alerts (/watch)
// ---------------------------------------------------------------------------

/**
 * One watch email (confirmation or alert) from the no-reply address, plain
 * text, no Reply-To. Returns false on any failure. Logs an error name only,
 * never the address or an NPI.
 */
export async function sendWatchEmail(e: {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}): Promise<boolean> {
  const resend = getResend();
  if (!resend) return false;
  try {
    const { error } = await resend.emails.send({
      from: process.env.REMOVAL_FROM_ADDRESS || 'AINPI <no-reply@ainpi.dev>',
      to: e.to,
      subject: e.subject,
      text: e.text,
      ...(e.headers ? { headers: e.headers } : {}),
    });
    if (error) {
      console.error('[watch-email] resend error:', error.name);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[watch-email] send failed:', err instanceof Error ? err.name : 'unknown');
    return false;
  }
}

const WATCH_CAP_TEXT: Record<'addresses' | 'npis' | 'emails' | 'signups', string> = {
  addresses:
    'Watch alerts reached the cap of active addresses. New sign-ups are refused with "watch is full" until addresses unsubscribe or the cap (MAX_ACTIVE_ADDRESSES in src/lib/watch.ts) is raised.',
  npis:
    'Watch alerts reached the cap of watched NPIs. Confirmations that would add NPIs are refused until watches are removed or the cap (MAX_WATCHED_NPIS in src/lib/watch.ts) is raised.',
  emails:
    'Watch alerts reached the daily cap of emails. Confirmation emails are paused and queued alerts wait for tomorrow. The cap is MAX_EMAILS_PER_DAY in src/lib/watch.ts.',
  signups:
    'Watch alerts reached the daily ceiling of new sign-ups (WATCH_DAILY_CEILING). Further new addresses today are told the form is paused. Raise the ceiling in Vercel if this is real demand.',
};

/** One alert a UTC day per cap; the caller claims the day. Counts only, never an address or NPI. */
export async function sendWatchCapAlert(cap: 'addresses' | 'npis' | 'emails' | 'signups', limit: number): Promise<void> {
  const text = `${WATCH_CAP_TEXT[cap]} Limit: ${limit}.`;
  await sendOnce({
    subject: `[AINPI admin] Watch alerts: ${cap} cap reached`,
    text,
    html: `<p>${esc(text)}</p>`,
    tag: `watch-cap-${cap}`,
  });
}

/** A watch-run alert (positive control, digest release). Counts and source names only. */
export async function sendWatchAdminAlert(text: string): Promise<void> {
  await sendOnce({ subject: '[AINPI admin] Watch alerts: check the sources', text, html: `<p>${esc(text)}</p>`, tag: 'watch-run' });
}
