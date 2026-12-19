/**
 * watch-digest: count-only Watch section of the weekly admin digest. Empty
 * while WATCH_ENABLED is unset. Never throws: a missing table reads
 * "unavailable". It does not count as news for the skip-a-quiet-week rule.
 * No addresses, no NPIs.
 */
export type WatchCounts =
  | { status: 'off' }
  | { status: 'ok'; addresses: number; npis: number; alertedLast7: number }
  | { status: 'unavailable'; reason: string };

export async function loadWatchDigest(
  enabled: boolean,
  load: () => Promise<{ addresses: number; npis: number; alertedLast7: number }>,
): Promise<WatchCounts> {
  if (!enabled) return { status: 'off' };
  try {
    return { status: 'ok', ...(await load()) };
  } catch (err) {
    return { status: 'unavailable', reason: err instanceof Error ? err.name : 'unknown' };
  }
}

export function renderWatchText(c: WatchCounts): string {
  if (c.status === 'off') return '';
  if (c.status !== 'ok') return `WATCH ALERTS\n  unavailable: ${c.reason}\n`;
  return [
    'WATCH ALERTS (counts only)',
    `  Confirmed addresses:                 ${c.addresses}`,
    `  Distinct NPIs watched:               ${c.npis}`,
    `  Addresses emailed an alert, 7 days:  ${c.alertedLast7}`,
    '',
  ].join('\n');
}

export function renderWatchHtml(c: WatchCounts): string {
  if (c.status === 'off') return '';
  const h = '<h2 style="font-size: 14px; margin: 24px 0 8px 0; text-transform: uppercase; letter-spacing: 0.05em; color: #374151;">Watch alerts</h2>';
  if (c.status !== 'ok') return `${h}<p style="font-size:13px;color:#6b7280;">Unavailable.</p>`;
  const row = (k: string, v: number) =>
    `<tr><td style="padding:6px 0;">${k}</td><td style="padding:6px 0;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;">${v}</td></tr>`;
  return `${h}<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px;">${[
    row('Confirmed addresses', c.addresses),
    row('Distinct NPIs watched', c.npis),
    row('Addresses emailed an alert, last 7 days', c.alertedLast7),
  ].join('')}</table>`;
}
