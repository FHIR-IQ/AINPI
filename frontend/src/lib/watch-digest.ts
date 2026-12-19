/**
 * watch-digest: count-only Watch section of the weekly admin digest. Empty
 * while WATCH_ENABLED is unset. Never throws: a missing table reads
 * "unavailable". It does not count as news for the skip-a-quiet-week rule.
 * No addresses, no NPIs. Shows the last run's per-source read counts, the
 * positive control: a source at 0 was not compared in that run.
 */
import { WATCH_SOURCE_KEYS, type WatchSourceKey } from '@/lib/watch';

interface LastRun {
  at: Date;
  checked: number;
  read: Partial<Record<WatchSourceKey, number>>;
}

export type WatchCounts =
  | { status: 'off' }
  | { status: 'ok'; addresses: number; npis: number; alertedLast7: number; lastRun: LastRun | null }
  | { status: 'unavailable'; reason: string };

export async function loadWatchDigest(
  enabled: boolean,
  load: () => Promise<{ addresses: number; npis: number; alertedLast7: number; lastRun: LastRun | null }>,
): Promise<WatchCounts> {
  if (!enabled) return { status: 'off' };
  try {
    return { status: 'ok', ...(await load()) };
  } catch (err) {
    return { status: 'unavailable', reason: err instanceof Error ? err.name : 'unknown' };
  }
}

function runLines(r: LastRun | null): string[] {
  if (!r) return ['  Last run:                            none recorded'];
  return [
    `  Last run:                            ${r.at.toISOString().slice(0, 16).replace('T', ' ')} UTC, ${r.checked} NPIs checked`,
    `  Read per source (0 = not compared):  ${WATCH_SOURCE_KEYS.map((k) => `${k} ${r.read[k] ?? 0}`).join(', ')}`,
  ];
}

export function renderWatchText(c: WatchCounts): string {
  if (c.status === 'off') return '';
  if (c.status !== 'ok') return `WATCH ALERTS\n  unavailable: ${c.reason}\n`;
  return [
    'WATCH ALERTS (counts only)',
    `  Confirmed addresses:                 ${c.addresses}`,
    `  Distinct NPIs watched:               ${c.npis}`,
    `  Addresses emailed an alert, 7 days:  ${c.alertedLast7}`,
    ...runLines(c.lastRun),
    '',
  ].join('\n');
}

export function renderWatchHtml(c: WatchCounts): string {
  if (c.status === 'off') return '';
  const h = '<h2 style="font-size: 14px; margin: 24px 0 8px 0; text-transform: uppercase; letter-spacing: 0.05em; color: #374151;">Watch alerts</h2>';
  if (c.status !== 'ok') return `${h}<p style="font-size:13px;color:#6b7280;">Unavailable.</p>`;
  const row = (k: string, v: number | string) =>
    `<tr><td style="padding:6px 0;">${k}</td><td style="padding:6px 0;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;">${v}</td></tr>`;
  const run = c.lastRun
    ? [
        row('NPIs checked in the last run', c.lastRun.checked),
        ...WATCH_SOURCE_KEYS.map((k) => row(`Last run, read from ${k} (0 = not compared)`, c.lastRun!.read[k] ?? 0)),
      ]
    : [row('Last run', 'none recorded')];
  return `${h}<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px;">${[
    row('Confirmed addresses', c.addresses),
    row('Distinct NPIs watched', c.npis),
    row('Addresses emailed an alert, last 7 days', c.alertedLast7),
    ...run,
  ].join('')}</table>`;
}
