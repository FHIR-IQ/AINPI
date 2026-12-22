/**
 * digest-news: decides whether the weekly admin digest has anything worth an
 * email. A week with no new subscribers, downloads, Marketplace requests or
 * installs, flagged archive readers, removal requests, trials
 * or partner applications (new or waiting) is skipped.
 *
 * A section that could not be read is always news: skipping on a failure
 * would hide a broken control, the silent-zero failure this project guards
 * against everywhere else. So is anything overdue.
 *
 * Marketplace listing views and ordinary archive reads alone are not news;
 * they happen most weeks and are what made the quiet digests read as spam.
 *
 * The first digest of each month (UTC day 1 to 7) always sends, so a run of
 * quiet weeks still shows that the job is alive.
 */
import type { FunnelSection } from './marketplace-funnel';
import type { ShareUsageSection } from './share-usage';
import type { RemovalCounts } from './suppression-digest';
import type { TrialCounts } from './trial-digest';
import type { PartnerCounts } from './partner';

export interface DigestNewsInput {
  newSubscribers: number;
  downloads: number;
  funnel: FunnelSection;
  usage: ShareUsageSection;
  removals: RemovalCounts;
  trials: TrialCounts;
  partners: PartnerCounts;
}

/** Reasons the digest should send; empty means a quiet week. */
export function digestNews(input: DigestNewsInput): string[] {
  const reasons: string[] = [];
  if (input.newSubscribers > 0) reasons.push(`${input.newSubscribers} new subscribers`);
  if (input.downloads > 0) reasons.push(`${input.downloads} report downloads`);

  const { funnel } = input;
  if (funnel.status === 'unavailable') {
    reasons.push('Marketplace funnel unavailable');
  } else if (funnel.status === 'ok') {
    const moved = funnel.listings.reduce((n, l) => {
      const c = l.current;
      return n + c.requests + c.installs + c.started + c.completed + c.abandoned + c.failed;
    }, 0);
    if (moved > 0) reasons.push(`${moved} Marketplace requests, installs or get-data events`);
  }

  const { usage } = input;
  if (usage.status === 'unavailable') {
    reasons.push('archive reads unavailable');
  } else if (usage.status === 'ok') {
    if (usage.flaggedCount > 0) reasons.push(`${usage.flaggedCount} flagged archive readers`);
    if (usage.filesWarning !== null) reasons.push('archive files warning');
  }

  const { removals } = input;
  if (removals.status === 'unavailable') {
    reasons.push('removal counts unavailable');
  } else {
    if (removals.received > 0) reasons.push(`${removals.received} removal requests`);
    if (removals.overdue > 0) reasons.push(`${removals.overdue} overdue removal requests`);
  }

  const { trials } = input;
  if (trials.status === 'unavailable') {
    reasons.push('trial counts unavailable');
  } else {
    if (trials.started > 0) reasons.push(`${trials.started} trials started`);
    if (trials.trialKeysRealBatch > 0) reasons.push(`${trials.trialKeysRealBatch} trial keys running real batches`);
  }

  const { partners } = input;
  if (partners.status === 'unavailable') {
    reasons.push('partner application counts unavailable');
  } else {
    if (partners.received > 0) reasons.push(`${partners.received} partner applications received`);
    if (partners.pending > 0) reasons.push(`${partners.pending} partner applications waiting for review`);
  }
  return reasons;
}

/** True for the first digest of a month (UTC day 1 to 7), which always sends. */
export function isMonthlyHeartbeat(now: Date): boolean {
  return now.getUTCDate() <= 7;
}
