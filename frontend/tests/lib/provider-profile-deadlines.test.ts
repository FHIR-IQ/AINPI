import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProviderProfile, type ProfileDeps, type ProviderProfile } from '@/lib/provider-profile';
import { NPI, ORG, NOW, cmsPerson, digest, digestRow, lists, nppes, role } from '../profile-fixtures';

// One source that never answers must not hold the page: it ends as "not checked".

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const never = () => new Promise<never>(() => undefined);
const base: Partial<ProfileDeps> = {
  getSuppressedNpis: async () => new Set<string>(),
  getOrgSuppressedNpis: async () => new Set<string>(),
  cachedCms: () => undefined,
  fetchCms: async () => cmsPerson(),
  fetchNppes: async () => nppes(),
  ...digest(digestRow({})),
  lookupExclusions: async () => lists(),
  loadOrgIndex: async () => ({ index: {} as never, stale: false, loadedAt: 0 }),
  lookupOrg: (_i, npi) => ({ npi, found: false, names: [], state: null, states: [], endpoints: [], release_date: '', notes: '' }),
  now: () => NOW,
};
/** The profile, and how long it took on the fake clock. */
async function timed(over: Partial<ProfileDeps>): Promise<{ p: ProviderProfile; ms: number }> {
  const t0 = Date.now();
  let ms = -1;
  const run = getProviderProfile(NPI, { ...base, ...over }).then((r) => { ms = Date.now() - t0; return r; });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ms).toBeGreaterThanOrEqual(0);
  const out = await run;
  if (out.status !== 'ok') throw new Error('expected ok, got ' + out.status);
  expect(vi.getTimerCount()).toBe(0);
  return { p: out.profile, ms };
}

describe('a source that never answers', () => {
  it('nothing slow: no wait and no timer left', async () => {
    expect((await timed({})).ms).toBe(0);
  });

  it('the digest: 5 seconds, then not checked', async () => {
    const { p, ms } = await timed({ lookupDigest: never });
    expect(ms).toBe(5000);
    expect(p.digest).toEqual({ checked: false });
    expect(p.history).toBeNull();
    expect(p.record_source.kind).toBe('live');
  });

  it('the exclusion lists: 8 seconds, then not checked', async () => {
    const { p, ms } = await timed({ lookupExclusions: never });
    expect(ms).toBe(8000);
    expect(p.exclusions).toEqual({ checked: false });
    expect(p.record_check.rows.find((r) => r.fact === 'exclusions')!.verdict).toBe('not_checked');
  });

  it('the endpoint files: 8 seconds, then not checked', async () => {
    const cms = cmsPerson({ roles: [role(ORG)] });
    const { p, ms } = await timed({ fetchCms: async () => cms, loadOrgIndex: never });
    expect(ms).toBe(8000);
    expect(p.record_check.rows.find((r) => r.fact === 'reachable')!.verdict).toBe('not_checked');
  });

  it('CMS: past its own limit, then not checked', async () => {
    const { p, ms } = await timed({ fetchCms: never });
    expect(ms).toBeGreaterThan(8700);
    expect(ms).toBeLessThanOrEqual(10_000);
    expect(p.cms.checked).toBe(false);
    expect(p.record_source.kind).toBe('archive');
  });

  it('NPPES: past its own limit, then not checked', async () => {
    const { p, ms } = await timed({ fetchNppes: never });
    expect(ms).toBeGreaterThan(4000);
    expect(ms).toBeLessThanOrEqual(6000);
    expect(p.nppes.checked).toBe(false);
  });

  it('all of them at once wait together, not one after the other', async () => {
    const { ms } = await timed({ fetchNppes: never, lookupDigest: never, lookupExclusions: never, loadOrgIndex: never, fetchCms: never });
    expect(ms).toBeLessThanOrEqual(10_000);
  });

  it('the organization removal list: null as before, so no affiliation is shown', async () => {
    const { p, ms } = await timed({ getOrgSuppressedNpis: never });
    expect(ms).toBe(5000);
    expect(p.affiliations_withheld).toBe(true);
  });

  it('the removal list: throws, and no source is asked', async () => {
    const fetchCms = vi.fn(base.fetchCms!);
    const end = vi.fn();
    const p = getProviderProfile(NPI, { ...base, fetchCms, getSuppressedNpis: never }).catch(end);
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(end).toHaveBeenCalledTimes(1);
    expect(fetchCms).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
