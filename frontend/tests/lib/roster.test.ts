import { describe, expect, it, vi } from 'vitest';

import { buildOrgIndex } from '@/lib/org-lookup';
import {
  assemble,
  invalidResult,
  NOT_CHECKED_FLAGS,
  parseRoster,
  rosterUnits,
  samNameMatches,
  summarize,
  type NppesResult,
  type WarehouseRow,
} from '@/lib/roster';
import { parseNppes } from '@/lib/roster-sources';
import { enrollmentFacts, type EnrichmentSource, type EnrollmentSourceKey } from '@/lib/provider-enrichment';
import { ENROLLMENT_FILES } from '@/lib/enrollment-answer';
import { enrollmentSourceLine, readEnrollment } from '@/lib/roster-run';

// Enrollment facts on a pinned clock: every file read, inside its age limit.
const T = Date.parse('2026-12-15T12:00:00Z');
const daysAgo = (n: number) => new Date(T - n * 86_400_000).toISOString().slice(0, 10);
const SRC = (as_of: string): EnrichmentSource => ({ as_of, rows: 1, url: 'https://x.test/file.csv' });
const freshSources = (over: Partial<Record<EnrollmentSourceKey, EnrichmentSource>> = {}) =>
  ({ ...Object.fromEntries(ENROLLMENT_FILES.map((k) => [k, SRC(daysAgo(5))])), ...over });
/** An NPI no file lists: six none. */
const ENROLLED_NONE = enrollmentFacts(undefined, freshSources(), T);

// Synthetic, check-digit-valid NPIs (never real people in tests).
const P = '1234567893';
const O = '1245319599';
const BAD = '1234567890';

const NPPES_P: NppesResult = {
  checked: true, found: true, enumeration_type: 'NPI-1', status: 'A', name: 'PAT EXAMPLE',
  last_name: 'EXAMPLE', first_name: 'PAT', primary_taxonomy: { code: '207R00000X', desc: 'Internal Medicine' }, last_updated: '2025-01-01',
};
const NPPES_O: NppesResult = {
  checked: true, found: true, enumeration_type: 'NPI-2', status: 'A', name: 'ACME CLINIC LLC',
  last_name: null, first_name: null, primary_taxonomy: null, last_updated: null,
};

const row = (over: Partial<WarehouseRow> = {}): WarehouseRow => ({
  npi: P,
  prac: { npi: P, active: true, family: 'EXAMPLE', given: 'PAT', state: 'PA' },
  org: null,
  roles: { active_roles: 2, org_npis: [O], org_refs_total: 1 },
  leie: null,
  sam: null,
  ...over,
});

const CROSSWALK = 'endpoint_id,base_url,status,org_id,org_npi,org_name,org_state\n' +
  `e1,https://fhir.acme.example/r4,active,Organization-${O},${O},ACME CLINIC,PA\n`;
const VENDOR = 'url,org_name,org_npi,vendor,in_ndh,ndh_has_owner,npis_on_url\n' +
  `https://wide.example/r4,BIG BRAND,${O},EpicLike,no,no,40\n`;
const index = buildOrgIndex({ crosswalkCsv: CROSSWALK, vendorCsv: VENDOR, linkageJson: null });

describe('parseRoster', () => {
  it('dedupes, separates bad check digits, and enforces the tier limit', () => {
    const r = parseRoster([P, P, BAD, Number(O)], 25);
    expect(r).toEqual({ ok: true, npis: [P, O], invalid: [BAD], duplicates: 1 });
    expect(parseRoster(Array(26).fill(0).map((_, i) => String(1000000000 + i)), 25).ok).toBe(false);
  });
  it('rejects anything that is not ten digits, and an empty list', () => {
    expect(parseRoster(['123'], 25).ok).toBe(false);
    expect(parseRoster(['Pat Example'], 25).ok).toBe(false);
    expect(parseRoster([], 25).ok).toBe(false);
    expect(parseRoster('1234567893', 25).ok).toBe(false);
  });
  it('charges a base plus two units per NPI', () => {
    expect(rosterUnits(25)).toBe(55);
  });
});

describe('assemble', () => {
  it('a clean practitioner: found everywhere, reachable through a deterministic endpoint', () => {
    const r = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: ENROLLED_NONE });
    expect(r.directory).toMatchObject({ found: true, kind: 'practitioner', active_roles: 2, linked_organizations: 1 });
    expect(r.endpoint.reachable).toBe(true);
    expect(r.endpoint.endpoints[0]).toMatchObject({ org_npi: O, source: 'ndh' });
    expect(r.flags).toEqual([]);
  });

  it('does not count a practice-wide vendor list as reach', () => {
    // A crosswalk that names some other organization, so this one has only the wide vendor list.
    const cw = 'endpoint_id,base_url,status,org_id,org_npi,org_name,org_state\n' +
      'e9,https://other.example/r4,active,Organization-1234567893,1234567893,OTHER,PA\n';
    const idx = buildOrgIndex({ crosswalkCsv: cw, vendorCsv: VENDOR, linkageJson: null });
    const r = assemble({ npi: P, row: row(), nppes: NPPES_P, index: idx, suppressed: false });
    expect(r.endpoint).toMatchObject({ reachable: false, practice_wide_only: true });
    expect(r.flags).toContain('no_endpoint');
  });

  it('flags an OIG exclusion and a SAM match whose name agrees with NPPES', () => {
    const r = assemble({
      npi: P,
      row: row({
        leie: { excldate: '20180101', excltype: '1128a1' },
        sam: { active_date: '2019-01-01', name: null, first_name: 'Pat', last_name: 'Example', agency: 'HHS' },
      }),
      nppes: NPPES_P, index, suppressed: false,
    });
    expect(r.flags).toEqual(expect.arrayContaining(['oig_excluded', 'sam_excluded']));
    expect(r.exclusions.sam.needs_review).toBe(false);
  });

  it('marks a SAM match on another name as needs_review, never a plain exclusion', () => {
    const r = assemble({
      npi: P,
      row: row({ sam: { active_date: '2019-01-01', name: null, first_name: 'Chris', last_name: 'Other', agency: 'OPM' } }),
      nppes: NPPES_P, index, suppressed: false,
    });
    expect(r.flags).toContain('sam_excluded_needs_review');
    expect(r.flags).not.toContain('sam_excluded');
  });

  it('a failed NPPES call reads "not checked", never "not in NPPES"', () => {
    const r = assemble({ npi: P, row: row(), nppes: { checked: false }, index, suppressed: false });
    expect(r.flags).toContain('nppes_not_checked');
    expect(r.flags).not.toContain('not_in_nppes');
  });

  it('a failed warehouse query reads "not checked" for the directory and exclusions', () => {
    const r = assemble({ npi: P, row: null, nppes: NPPES_P, index, suppressed: false });
    expect(r.flags).toEqual(expect.arrayContaining(['directory_not_checked', 'exclusions_not_checked']));
    expect(r.exclusions.checked).toBe(false);
  });

  it('an organization NPI uses its own endpoints', () => {
    const r = assemble({
      npi: O, row: row({ npi: O, prac: null, roles: null, org: { active: true, name: 'ACME CLINIC', state: 'PA' } }),
      nppes: NPPES_O, index, suppressed: false,
    });
    expect(r.directory.kind).toBe('organization');
    expect(r.endpoint.reachable).toBe(true);
  });

  it('a practitioner with no roles and no record elsewhere is flagged accordingly', () => {
    const r = assemble({ npi: P, row: row({ prac: null, roles: null }), nppes: { checked: true, found: false }, index, suppressed: false });
    expect(r.flags).toEqual(expect.arrayContaining(['not_in_nppes', 'not_in_ndh']));
  });

  it('a suppressed NPI returns nothing, looking exactly like an NPI no source could check', () => {
    const r = assemble({ npi: P, row: row({ leie: { excldate: '20180101', excltype: 'x' } }), nppes: NPPES_P, index, suppressed: true });
    expect(r.flags).toEqual([...NOT_CHECKED_FLAGS, 'medicare_enrollment_not_checked']);
    const s = summarize([r], 0);
    expect(s).toMatchObject({ incomplete: 1, complete: false, medicare_enrollment_not_checked: 1, medicare_enrollment_complete: false });
    expect(r.directory.found).toBe(false);
    expect(r.nppes.checked).toBe(false);
    expect(r.exclusions.oig_leie.excluded).toBe(false);
  });
});

describe('samNameMatches', () => {
  it('compares organizations on normalized names', () => {
    const sam = { active_date: 'x', name: 'Acme Clinic, L.L.C.', first_name: null, last_name: null, agency: null };
    expect(samNameMatches(sam, NPPES_O)).toBe(true);
    expect(samNameMatches({ ...sam, name: 'Other Corp' }, NPPES_O)).toBe(false);
    expect(samNameMatches(sam, { checked: false })).toBeNull();
  });
});

describe('summarize and invalid results', () => {
  it('counts action flags, not "not checked" ones', () => {
    const ok = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false });
    const unchecked = assemble({ npi: O, row: row(), nppes: { checked: false }, index, suppressed: false });
    const bad = invalidResult(BAD);
    const s = summarize([ok, unchecked, bad], 2);
    expect(s).toMatchObject({ submitted: 5, verified: 3, duplicates_removed: 2, flagged: 1 });
    expect(s.by_flag).toMatchObject({ invalid_check_digit: 1, nppes_not_checked: 1 });
  });
});

describe('parseNppes', () => {
  it('reads a found record and a deactivated or unknown one', () => {
    const found = parseNppes({
      result_count: 1,
      results: [{ enumeration_type: 'NPI-2', basic: { status: 'A', organization_name: 'ACME CLINIC LLC', last_updated: '2016-12-14' },
        taxonomies: [{ code: '3336C0003X', desc: 'Community/Retail Pharmacy', primary: true }] }],
    });
    expect(found).toMatchObject({ checked: true, found: true, enumeration_type: 'NPI-2', name: 'ACME CLINIC LLC', primary_taxonomy: { code: '3336C0003X' } });
    expect(parseNppes({ result_count: 0, results: [] })).toEqual({ checked: true, found: false });
    expect(parseNppes({ Errors: [{ description: 'x' }] })).toEqual({ checked: false });
    expect(parseNppes('nonsense')).toEqual({ checked: false });
  });
});

describe('review fixes', () => {
  it('a failed warehouse query makes the summary incomplete, never a clean roster', () => {
    const r = assemble({ npi: P, row: null, nppes: NPPES_P, index, suppressed: false });
    const s = summarize([r], 0);
    expect(s.flagged).toBe(0);
    expect(s).toMatchObject({ incomplete: 1, complete: false });
  });
  it('exclusion tables failing their control report exclusions as not checked', () => {
    const r = assemble({ npi: P, row: row({ leie: { excldate: '20180101', excltype: 'x' } }), nppes: NPPES_P, index, suppressed: false, exclusionsOk: false });
    expect(r.exclusions.checked).toBe(false);
    expect(r.flags).toContain('exclusions_not_checked');
    expect(r.flags).not.toContain('oig_excluded');
  });
  it('a practitioner whose active flag is null is still found', () => {
    const r = assemble({ npi: P, row: row({ prac: { npi: P, active: null, family: 'X', given: 'Y', state: null } }), nppes: NPPES_P, index, suppressed: false });
    expect(r.directory.found).toBe(true);
    expect(r.flags).not.toContain('not_in_ndh');
  });
  it('never shows an endpoint through an organization NPI under a removal request', () => {
    const r = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, hiddenOrgNpis: new Set([O]) });
    expect(r.endpoint.endpoints).toHaveLength(0);
  });
});

describe('nppesControl', () => {
  it('downgrades a batch where every lookup was "not found" to not checked', async () => {
    const { nppesControl } = await import('@/lib/roster-run');
    const all = new Map(Array.from({ length: 5 }, (_, i) => [String(i), { checked: true, found: false } as NppesResult]));
    expect(Array.from(nppesControl(all).values()).every((r) => !r.checked)).toBe(true);
    const mixed = new Map(all);
    mixed.set('x', NPPES_P);
    expect(nppesControl(mixed).get('0')).toEqual({ checked: true, found: false });
  });
});

describe('Medicare enrollment in a roster', () => {
  const DX = enrollmentFacts({ dx: '2026-11-02' }, freshSources(), T);
  const DX_OLD = enrollmentFacts({ dx: '2026-11-02' }, freshSources({ deactivated: SRC(daysAgo(61)) }), T);

  it('flags nppes_deactivated when NPPES returned no record and a current report lists the NPI', () => {
    const r = assemble({ npi: P, row: row(), nppes: { checked: true, found: false }, index, suppressed: false, enrollment: DX });
    expect(r.flags).toEqual(expect.arrayContaining(['not_in_nppes', 'nppes_deactivated']));
    expect(r.medicare_enrollment.files.deactivated).toEqual({
      status: 'found', reason: null, as_of: daysAgo(5), fact: { on_list: true, deactivation_date: '2026-11-02' },
    });
    expect(summarize([r], 0).flagged).toBe(1);
  });

  it('never flags nppes_deactivated when NPPES found the NPI or was not read', () => {
    const found = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: DX });
    const unread = assemble({ npi: P, row: row(), nppes: { checked: false }, index, suppressed: false, enrollment: DX });
    expect(found.flags).not.toContain('nppes_deactivated');
    expect(unread.flags).not.toContain('nppes_deactivated');
    // The report's fact still stands in the file answer, with its date.
    expect(found.medicare_enrollment.files.deactivated.status).toBe('found');
  });

  it('an old deactivation report does not flag, and reads not checked', () => {
    const r = assemble({ npi: P, row: row(), nppes: { checked: true, found: false }, index, suppressed: false, enrollment: DX_OLD });
    expect(r.flags).toContain('not_in_nppes');
    expect(r.flags).not.toContain('nppes_deactivated');
    expect(r.medicare_enrollment.files.deactivated).toMatchObject({ status: 'not_checked', reason: 'copy_too_old', as_of: daysAgo(61) });
    expect(r.medicare_enrollment.checked).toBe(false);
    expect(r.flags).toContain('medicare_enrollment_not_checked');
  });

  it('every file read and none listing the NPI is checked, with none on every file', () => {
    const r = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: ENROLLED_NONE });
    expect(r.medicare_enrollment.checked).toBe(true);
    for (const k of ENROLLMENT_FILES) expect(r.medicare_enrollment.files[k]).toEqual({ status: 'none', reason: null, as_of: daysAgo(5), fact: { on_list: false } });
    expect(summarize([r], 0)).toMatchObject({ incomplete: 0, complete: true, medicare_enrollment_not_checked: 0, medicare_enrollment_complete: true });
  });

  it('unread enrollment is not checked on every file, never none, and counted apart from complete', () => {
    const r = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: null });
    for (const k of ENROLLMENT_FILES) expect(r.medicare_enrollment.files[k]).toEqual({ status: 'not_checked', reason: 'source_unavailable', as_of: null, fact: null });
    expect(r.flags).toEqual(['medicare_enrollment_not_checked']);
    expect(NOT_CHECKED_FLAGS).not.toContain('medicare_enrollment_not_checked');
    const ok = assemble({ npi: O, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: ENROLLED_NONE });
    expect(summarize([r, ok], 0)).toMatchObject({
      incomplete: 0, complete: true, medicare_enrollment_not_checked: 1, medicare_enrollment_complete: false,
    });
  });

  it('a suppressed NPI reads exactly as unread enrollment, whatever facts were passed', () => {
    const r = assemble({ npi: P, row: row(), nppes: { checked: true, found: false }, index, suppressed: true, enrollment: DX });
    const unread = assemble({ npi: P, row: row(), nppes: NPPES_P, index, suppressed: false, enrollment: null });
    expect(r.medicare_enrollment).toEqual(unread.medicare_enrollment);
    expect(r.flags).not.toContain('nppes_deactivated');
  });
});

describe('readEnrollment', () => {
  const batch = { configured: true as const, checked: true as const, build: 'b1', now: T, sources: freshSources(), facts: new Map(), shards_read: 0, shards_failed: 0 };

  it('passes the list and its budget to the reader once', async () => {
    const read = vi.fn(async () => batch);
    expect(await readEnrollment([P, O], read, 5_000)).toBe(batch);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith([P, O], { budgetMs: 5_000, isolated: true });
  });

  it('a throwing, unconfigured or unread build is null', async () => {
    expect(await readEnrollment([P], vi.fn(async () => { throw new Error('boom'); }))).toBeNull();
    expect(await readEnrollment([P], vi.fn(async () => ({ configured: false as const })))).toBeNull();
    expect(await readEnrollment([P], vi.fn(async () => ({ configured: true as const, checked: false as const })))).toBeNull();
  });

  it('a read that outlives its budget is null', async () => {
    vi.useFakeTimers();
    try {
      const p = readEnrollment([P], () => new Promise(() => {}), 1_000);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(await p).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads nothing for an empty list', async () => {
    const read = vi.fn(async () => batch);
    expect(await readEnrollment([], read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('names each file with its date, or says it was not read', () => {
    expect(enrollmentSourceLine(batch)).toMatch(/CMS Order and Referring \d{4}-\d{2}-\d{2}/);
    expect(enrollmentSourceLine({ ...batch, sources: {} })).toMatch(/CMS Opt Out Affidavits not in build/);
    expect(enrollmentSourceLine(null)).toMatch(/not read for this batch/);
  });
});
