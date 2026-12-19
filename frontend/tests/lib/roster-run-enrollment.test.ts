/**
 * runRoster end to end with every source mocked: the enrollment read gets the
 * NPIs that are not under a removal request, once, and its facts reach each
 * result. Synthetic, check-digit-valid NPIs only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  charge: vi.fn(),
  suppressed: vi.fn(),
  orgSuppressed: vi.fn(),
  warehouse: vi.fn(),
  nppes: vi.fn(),
  orgIndex: vi.fn(),
  bq: vi.fn(),
  enroll: vi.fn(),
  audit: vi.fn(),
}));

vi.mock('@/lib/prisma', () => {
  const client = { rosterVerification: { create: m.audit } };
  return { default: client, prisma: client };
});
vi.mock('@/lib/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/rate-limit')>()),
  enforceForCaller: m.charge,
}));
vi.mock('@/lib/suppression', async (orig) => ({
  ...(await orig<typeof import('@/lib/suppression')>()),
  getSuppressedNpis: m.suppressed,
  getOrgSuppressedNpis: m.orgSuppressed,
}));
vi.mock('@/lib/roster-sources', async (orig) => ({
  ...(await orig<typeof import('@/lib/roster-sources')>()),
  queryWarehouse: m.warehouse,
  fetchNppes: m.nppes,
}));
vi.mock('@/lib/org-index', () => ({ loadOrgIndex: m.orgIndex }));
vi.mock('@/lib/bigquery', () => ({ queryBigQuery: m.bq, getProjectId: () => 'p', getDatasetId: () => 'd' }));
vi.mock('@/lib/provider-enrichment', async (orig) => ({
  ...(await orig<typeof import('@/lib/provider-enrichment')>()),
  lookupEnrollmentBatch: m.enroll,
}));

import { runRoster } from '@/lib/roster-run';
import { enrollmentFacts } from '@/lib/provider-enrichment';
import { ENROLLMENT_FILES } from '@/lib/enrollment-answer';
import type { Caller } from '@/lib/rate-limit';
import { buildOrgIndex } from '@/lib/org-lookup';

const KEEP = '1234567893';
const REMOVED = '1999907946';
const SECOND = '1999936853';
// Five synthetic NPIs for the NPPES positive control (five or more checked, all not found).
const FIVE = ['1999933017', '1999933702', '1999934387', '1999935483', '1999936168'];
const EMPTY_INDEX = buildOrgIndex({
  // One row each for an unrelated synthetic organization, so the index loads and no roster NPI is in it.
  crosswalkCsv: 'endpoint_id,base_url,status,org_id,org_npi,org_name,org_state\nE1,https://fhir.example.org/r4,active,O1,1999936853,EXAMPLE ORG,PA\n',
  vendorCsv: 'url,org_name,org_npi,vendor,in_ndh,ndh_has_owner,npis_on_url\nhttps://fhir.example.org/r4,EXAMPLE ORG,1999936853,example,true,true,1\n',
  linkageJson: null,
});
const caller = { subject: 'k', keyId: 'k1', dailyUnitCap: 1000, tier: { name: 'free' } } as unknown as Caller;
const today = new Date().toISOString().slice(0, 10);
const sources = Object.fromEntries(ENROLLMENT_FILES.map((k) => [k, { as_of: today, rows: 1, url: 'https://x.test' }]));

beforeEach(() => {
  vi.clearAllMocks();
  m.charge.mockImplementation(async () => ({ ok: true }));
  m.suppressed.mockResolvedValue(new Set([REMOVED]));
  m.orgSuppressed.mockResolvedValue(new Set());
  m.warehouse.mockResolvedValue(new Map());
  m.nppes.mockImplementation(async (npis: string[]) => new Map(npis.map((n) => [n, { checked: true, found: false }])));
  m.orgIndex.mockResolvedValue({ index: EMPTY_INDEX, stale: false });
  m.bq.mockResolvedValue([{ leie: 9000, sam: 7000, leie_mod: Date.now(), sam_mod: Date.now() }]);
  m.audit.mockResolvedValue({});
  m.enroll.mockImplementation(async (npis: string[]) => ({
    configured: true, checked: true, build: 'b1', now: Date.now(), sources,
    facts: new Map(npis.map((n) => [n, enrollmentFacts({ dx: '2026-11-02' }, sources, Date.now())])),
    shards_read: npis.length, shards_failed: 0,
  }));
});

describe('runRoster and Medicare enrollment', () => {
  it('reads enrollment once, for the NPIs not under a removal request only', async () => {
    const out = await runRoster(caller, [KEEP, REMOVED], 'api');
    expect(out.status).toBe(200);
    expect(m.enroll).toHaveBeenCalledTimes(1);
    expect(m.enroll.mock.calls[0][0]).toEqual([KEEP]);
    expect(m.enroll.mock.calls[0][1]).toMatchObject({ isolated: true });
    if (out.status !== 200 || !('results' in out.body)) throw new Error('expected results');
    const by = Object.fromEntries(out.body.results.map((r) => [r.npi, r]));
    // NPPES returned no record and a current report lists it.
    expect(by[KEEP].flags).toEqual(expect.arrayContaining(['not_in_nppes', 'nppes_deactivated']));
    expect(by[KEEP].medicare_enrollment.files.deactivated.status).toBe('found');
    for (const k of ENROLLMENT_FILES) expect(by[REMOVED].medicare_enrollment.files[k].status).toBe('not_checked');
    expect(by[REMOVED].flags).not.toContain('nppes_deactivated');
    expect(out.body.sources.medicare_enrollment).toMatch(/enrichment build b1/);
  });

  it('a roster of removed NPIs only reads no enrollment at all', async () => {
    const out = await runRoster(caller, [REMOVED], 'api');
    expect(out.status).toBe(200);
    expect(m.enroll).not.toHaveBeenCalled();
    if (out.status !== 200 || !('sources' in out.body)) throw new Error('expected a body');
    expect(out.body.sources.medicare_enrollment).toMatch(/not read for this batch/);
  });

  it('a failed enrollment read leaves every file not_checked; summary.complete is unaffected', async () => {
    m.enroll.mockRejectedValue(new Error('r2 down'));
    const out = await runRoster(caller, [KEEP], 'api');
    if (out.status !== 200 || !('results' in out.body)) throw new Error('expected results');
    expect(out.body.results[0].flags).toContain('medicare_enrollment_not_checked');
    expect(out.body.results[0].flags).not.toContain('nppes_deactivated');
    // complete keeps meaning the directory, NPPES, exclusion and endpoint checks, all of which ran here.
    expect(out.body.summary).toMatchObject({ complete: true, incomplete: 0, medicare_enrollment_complete: false, medicare_enrollment_not_checked: 1 });
  });

  it('a shard failing mid-batch marks only its NPIs not checked', async () => {
    m.enroll.mockImplementation(async (npis: string[]) => ({
      configured: true, checked: true, build: 'b1', now: Date.now(), sources,
      facts: new Map(npis.map((n) => [n, n === SECOND ? null : enrollmentFacts(undefined, sources, Date.now())])),
      shards_read: 1, shards_failed: 1,
    }));
    const out = await runRoster(caller, [KEEP, SECOND], 'api');
    if (out.status !== 200 || !('results' in out.body)) throw new Error('expected results');
    const by = Object.fromEntries(out.body.results.map((r) => [r.npi, r]));
    expect(by[KEEP].flags).not.toContain('medicare_enrollment_not_checked');
    expect(by[KEEP].medicare_enrollment.checked).toBe(true);
    expect(by[SECOND].flags).toContain('medicare_enrollment_not_checked');
    for (const k of ENROLLMENT_FILES) expect(by[SECOND].medicare_enrollment.files[k].status).toBe('not_checked');
    expect(out.body.summary).toMatchObject({ complete: true, medicare_enrollment_complete: false, medicare_enrollment_not_checked: 1 });
  });

  it('a batch the NPPES control downgrades gets no nppes_deactivated, even with a current report', async () => {
    // Every NPI reads "not found" in NPPES and is on a current deactivation report.
    const out = await runRoster(caller, FIVE, 'api');
    if (out.status !== 200 || !('results' in out.body)) throw new Error('expected results');
    for (const r of out.body.results) {
      expect(r.medicare_enrollment.files.deactivated.status).toBe('found');
      expect(r.flags).toContain('nppes_not_checked');
      expect(r.flags).not.toContain('not_in_nppes');
      expect(r.flags).not.toContain('nppes_deactivated');
    }
  });
});
