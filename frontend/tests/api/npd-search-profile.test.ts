// @vitest-environment node
/**
 * GET /api/npd/search?npi= returns the shared provider-profile builder output.
 * The builder, limiter and BigQuery are mocked; nothing here touches a network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const NPI = '1234567893';

const m = vi.hoisted(() => ({
  getProviderProfile: vi.fn(),
  enforceRateLimit: vi.fn(),
  getSuppressedNpis: vi.fn(),
  query: vi.fn(),
}));

vi.mock('@/lib/provider-profile', () => ({ getProviderProfile: m.getProviderProfile }));
vi.mock('@/lib/bigquery', () => ({ getBigQueryClient: () => ({ query: m.query }) }));
vi.mock('@/lib/suppression', () => ({
  getSuppressedNpis: m.getSuppressedNpis,
  getOrgSuppressedNpis: vi.fn(async () => new Set<string>()),
  filterSuppressed: (rows: unknown[]) => rows,
}));
vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: m.enforceRateLimit,
  withRateLimitHeaders: (res: Response) => {
    res.headers.set('x-ratelimit-tier', 'anonymous');
    return res;
  },
}));

import { GET } from '@/app/api/npd/search/route';

const profile = { npi: NPI, kind: 'individual', record_check: { rows: [] }, endpoints: [], marker: 'unchanged' };

function call(qs: string): Promise<Response> {
  return GET(new NextRequest(`https://ainpi.dev/api/npd/search?${qs}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.enforceRateLimit.mockResolvedValue({ ok: true, caller: { tier: { name: 'anonymous' }, dailyUnitCap: 100 }, units: 1 });
  m.getSuppressedNpis.mockResolvedValue(new Set<string>());
  m.query.mockResolvedValue([[]]);
});

describe('/api/npd/search?npi= profile branch', () => {
  it('returns the builder output unchanged, with no source or release_date', async () => {
    m.getProviderProfile.mockResolvedValue({ status: 'ok', profile });
    const res = await call(`npi=${NPI}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ type: 'provider_profile', data: profile });
    expect(body.source).toBeUndefined();
    expect(body.release_date).toBeUndefined();
    expect(m.query).not.toHaveBeenCalled();
  });

  it('charges the provider/profile shape', async () => {
    m.getProviderProfile.mockResolvedValue({ status: 'ok', profile });
    await call(`npi=${NPI}`);
    expect(m.enforceRateLimit).toHaveBeenCalledTimes(1);
    expect(m.enforceRateLimit.mock.calls[0][1]).toEqual({ shape: 'provider/profile' });
  });

  it('a suppressed NPI returns data null with HTTP 200', async () => {
    m.getProviderProfile.mockResolvedValue({ status: 'suppressed' });
    const res = await call(`npi=${NPI}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      type: 'provider_profile',
      data: null,
      status: 'not_found',
      message: 'No record of this NPI was found in the sources AINPI checks.',
    });
  });

  it('suppressed and not-found answers are identical in body, status and headers', async () => {
    m.getProviderProfile.mockResolvedValueOnce({ status: 'suppressed' });
    const a = await call(`npi=${NPI}`);
    m.getProviderProfile.mockResolvedValueOnce({ status: 'not_found' });
    const b = await call(`npi=${NPI}`);
    expect(a.status).toBe(b.status);
    expect(await a.text()).toBe(await b.text());
    expect([...a.headers.entries()]).toEqual([...b.headers.entries()]);
  });

  it('an invalid check digit is a 400 with a plain sentence and no builder-side lookup beyond the call', async () => {
    m.getProviderProfile.mockResolvedValue({ status: 'invalid' });
    const res = await call('npi=1234567890');
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not a valid NPI/);
    expect(body.data).toBeUndefined();
    expect(m.query).not.toHaveBeenCalled();
  });

  it('a builder that throws (suppression list unreadable) is a 500, never not found', async () => {
    m.getProviderProfile.mockRejectedValue(new Error('suppression down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(`npi=${NPI}`);
    spy.mockRestore();
    expect(res.status).toBe(500);
  });

  it('?npi= with another type keeps the search path and its shape', async () => {
    const res = await call(`npi=${NPI}&type=practitioner`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.type).toBe('search');
    expect(m.getProviderProfile).not.toHaveBeenCalled();
    expect(m.enforceRateLimit.mock.calls[0][1]).toEqual({ shape: 'npd/search:npi' });
  });
});
