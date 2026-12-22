import { describe, expect, it } from 'vitest';
import { digestNews, isMonthlyHeartbeat, type DigestNewsInput } from '@/lib/digest-news';
import type { FunnelCounts } from '@/lib/marketplace-funnel';

const zeroCounts: FunnelCounts = {
  views: 0, requests: 0, installs: 0, started: 0, completed: 0, abandoned: 0, failed: 0,
};

function quiet(): DigestNewsInput {
  return {
    newSubscribers: 0,
    downloads: 0,
    funnel: {
      status: 'ok',
      listings: [{ listingName: 'L', current: { ...zeroCounts }, prior: { ...zeroCounts } }],
      allTime: { views: 100, installs: 5 },
    },
    usage: { status: 'ok', rows: [], control30d: 40, filesWarning: null, flaggedCount: 0 },
    removals: {
      status: 'ok', received: 0, autoAccepted: 0, queued: 0, declined: 0,
      hadPage: 0, confirmed: 0, overdue: 0, unverified: 0,
    },
    trials: {
      status: 'ok', started: 0, live: 2, trialKeysVerifying: 0,
      trialKeysRealBatch: 0, rosterCalls: 0, rosterNpis: 0,
    },
    partners: { status: 'ok', received: 0, pending: 0, overdue: 0 },
  };
}

describe('digestNews', () => {
  it('returns no reasons for a quiet week', () => {
    expect(digestNews(quiet())).toEqual([]);
  });

  it('sends while a partner application waits, or cannot be counted', () => {
    expect(digestNews({ ...quiet(), partners: { status: 'ok', received: 0, pending: 1, overdue: 1 } })).toEqual([
      '1 partner applications waiting for review',
    ]);
    expect(digestNews({ ...quiet(), partners: { status: 'unavailable', reason: 'P2021' } })).toHaveLength(1);
  });

  it('treats listing views and ordinary archive reads as quiet', () => {
    const input = quiet();
    if (input.funnel.status === 'ok') input.funnel.listings[0].current.views = 40;
    if (input.usage.status === 'ok') {
      input.usage.rows = [{
        recipient: 'r', auth: 'open', org: 'o', queries: 12, activeDays: 3,
        gb: 4, files: 9, filteredQueries: 12, lastSeen: '2026-12-16', flags: [],
      }];
    }
    expect(digestNews(input)).toEqual([]);
  });

  it('sends on a new subscriber or a download', () => {
    expect(digestNews({ ...quiet(), newSubscribers: 1 })).toEqual(['1 new subscribers']);
    expect(digestNews({ ...quiet(), downloads: 2 })).toEqual(['2 report downloads']);
  });

  it('sends on a Marketplace install or request', () => {
    const input = quiet();
    if (input.funnel.status === 'ok') {
      input.funnel.listings[0].current.installs = 1;
      input.funnel.listings[0].current.requests = 1;
    }
    expect(digestNews(input)).toEqual(['2 Marketplace requests, installs or get-data events']);
  });

  it('sends on a flagged reader or a files warning', () => {
    const input = quiet();
    if (input.usage.status === 'ok') {
      input.usage.flaggedCount = 1;
      input.usage.filesWarning = 'w';
    }
    expect(digestNews(input)).toEqual(['1 flagged archive readers', 'archive files warning']);
  });

  it('sends on a removal request or an overdue one', () => {
    const input = quiet();
    if (input.removals.status === 'ok') {
      input.removals.received = 1;
      input.removals.overdue = 1;
    }
    expect(digestNews(input)).toEqual(['1 removal requests', '1 overdue removal requests']);
  });

  it('sends on a new trial or a real roster batch', () => {
    const input = quiet();
    if (input.trials.status === 'ok') {
      input.trials.started = 1;
      input.trials.trialKeysRealBatch = 1;
    }
    expect(digestNews(input)).toEqual(['1 trials started', '1 trial keys running real batches']);
  });

  it('sends whenever a section could not be read', () => {
    const input: DigestNewsInput = {
      ...quiet(),
      funnel: { status: 'unavailable', reason: 'x' },
      usage: { status: 'unavailable', reason: 'x' },
      removals: { status: 'unavailable', reason: 'x' },
      trials: { status: 'unavailable', reason: 'x' },
    };
    expect(digestNews(input)).toEqual([
      'Marketplace funnel unavailable',
      'archive reads unavailable',
      'removal counts unavailable',
      'trial counts unavailable',
    ]);
  });

  it('treats unconfigured Databricks sections as quiet', () => {
    const input: DigestNewsInput = {
      ...quiet(),
      funnel: { status: 'not_configured' },
      usage: { status: 'not_configured' },
    };
    expect(digestNews(input)).toEqual([]);
  });
});

describe('isMonthlyHeartbeat', () => {
  it('is true for UTC days 1 to 7 and false after', () => {
    expect(isMonthlyHeartbeat(new Date('2027-01-07T14:12:00Z'))).toBe(true);
    expect(isMonthlyHeartbeat(new Date('2027-01-01T14:12:00Z'))).toBe(true);
    expect(isMonthlyHeartbeat(new Date('2027-01-08T14:12:00Z'))).toBe(false);
    expect(isMonthlyHeartbeat(new Date('2026-12-17T14:12:00Z'))).toBe(false);
  });
});
