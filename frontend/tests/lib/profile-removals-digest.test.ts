import { describe, it, expect } from 'vitest';
import { applyRemovals, type ProfileSources } from '@/lib/profile-removals';
import type { DigestRoleOrg, DigestRow } from '@/lib/provider-digest';
import { cmsOrg } from '../profile-fixtures';

const ORG = '2000000002';
const PARENT = '1999936853';
const HIDDEN = '1234567893';
const ORG2 = '1000000004';
const AT = '2026-12-19T00:00:00Z';

function row(role_orgs: DigestRoleOrg[]): DigestRow {
  return {
    npi: '1234567893', release_date: '2026-12-10', kind: 'individual', active: true, names: [], addresses: [],
    taxonomy_codes: [], role_orgs, new_patients: null, identity_verified: null, medicare_enrolled: null,
    medicare_groups: [], medicare_accepts_assignment: null, telehealth: null, gender: null, credentials: [],
    family_norm: null, given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null,
  };
}

function sources(role_orgs: DigestRoleOrg[]): ProfileSources {
  return {
    cms: { checked: false, fetched_at: AT, reason: 'timeout' },
    nppes: { checked: false, fetched_at: AT, page_url: 'https://npiregistry.cms.hhs.gov/' },
    digest: { checked: true, rows: [row(role_orgs)] },
  };
}

const roleOrgs = (s: ProfileSources) => (s.digest.checked ? s.digest.rows[0].role_orgs : undefined);
const entry = (over: Partial<DigestRoleOrg> = {}): DigestRoleOrg => ({
  org_npi: ORG, org_name: 'Example Clinic', active: true, new_patients: null,
  period_start: '2012-05-01', parent_npi: PARENT, parent_name: 'Example Health System', ...over,
});

describe('applyRemovals on the role parent fields', () => {
  it('keeps the parent when nothing is hidden', () => {
    expect(roleOrgs(applyRemovals(sources([entry()]), new Set(), new Set()))).toEqual([entry()]);
  });

  it('nulls both parent keys when the parent NPI is hidden, as if no parent were listed', () => {
    const out = roleOrgs(applyRemovals(sources([entry()]), new Set([PARENT]), new Set([PARENT])));
    expect(out).toEqual([entry({ parent_npi: null, parent_name: null })]);
    expect(Object.keys(out![0])).toEqual(Object.keys(entry()));
  });

  it('leaves an old-release entry without the keys untouched', () => {
    const old = { org_npi: ORG, org_name: 'Example Clinic', active: true, new_patients: null };
    expect(roleOrgs(applyRemovals(sources([old]), new Set([PARENT]), new Set([PARENT])))).toEqual([old]);
  });

  // The 2026-12-10 shape: every parent is a tax-level record with no NPI, so only its name can match.
  it('withholds an ein parent (null NPI) whose name is a removed name, and keeps a different one', () => {
    const removedOrg = entry({ org_npi: HIDDEN, org_name: 'Example Health System', parent_npi: null, parent_name: null });
    const matching = entry({ parent_npi: null, parent_name: 'Example Health System' });
    const other = entry({ org_npi: ORG2, parent_npi: null, parent_name: 'Other Health System' });
    const out = roleOrgs(applyRemovals(sources([removedOrg, matching, other]), new Set([HIDDEN]), new Set([HIDDEN])));
    expect(out).toEqual([entry({ parent_npi: null, parent_name: null }), other]);
  });

  it('screens another entry by the name of a hidden parent', () => {
    const viaParent = entry({ org_npi: ORG2, org_name: 'Other Clinic', parent_npi: HIDDEN, parent_name: 'Example Health System' });
    const sameName = entry({ org_npi: ORG, org_name: 'Example Health System', parent_npi: null, parent_name: null });
    const out = roleOrgs(applyRemovals(sources([viaParent, sameName]), new Set([HIDDEN]), new Set([HIDDEN])));
    expect(out).toEqual([entry({ org_npi: ORG2, org_name: 'Other Clinic', parent_npi: null, parent_name: null })]);
  });

  it('keeps a parent whose NPI is on the removal list but not confirmed (organization data uses the confirmed list)', () => {
    expect(roleOrgs(applyRemovals(sources([entry()]), new Set([PARENT]), new Set()))).toEqual([entry()]);
  });

  it('withholds a hidden parent on the organization-profile branch too', () => {
    const s: ProfileSources = { ...sources([entry()]), cms: cmsOrg() };
    expect(roleOrgs(applyRemovals(s, new Set([PARENT]), new Set([PARENT])))).toEqual([entry({ parent_npi: null, parent_name: null })]);
  });

  it('cleans a number out of the parent name and leaves a missing one missing', () => {
    const out = roleOrgs(applyRemovals(sources([entry({ parent_npi: null, parent_name: 'SYSTEM 900-12-3456' }),
      { org_npi: ORG, org_name: 'Old', active: true, new_patients: null }]), new Set(), new Set()));
    expect(out?.[0].parent_name).toBe('SYSTEM');
    expect(out?.[1] && 'parent_name' in out[1]).toBe(false);
  });

  it('drops the display marker when the display name was only a number', () => {
    const out = roleOrgs(applyRemovals(sources([entry({ org_npi: null, org_name: '900-12-3456', org_name_from: 'reference' })]), new Set(), new Set()));
    expect(out?.[0].org_name).toBeNull();
    expect(out?.[0] && 'org_name_from' in out[0]).toBe(false);
  });

  it('screens a display-named organization by a removed name', () => {
    const removedOrg = entry({ org_npi: HIDDEN, org_name: 'Example Health System', parent_npi: null, parent_name: null });
    const display = entry({ org_npi: null, org_name: 'Example Health System', org_name_from: 'reference', parent_npi: null, parent_name: null });
    const kept = entry({ parent_name: 'Other Health System' });
    expect(roleOrgs(applyRemovals(sources([removedOrg, display, kept]), new Set([HIDDEN]), new Set([HIDDEN])))).toEqual([kept]);
  });

  it('withholds every affiliation when the removal list could not be read', () => {
    expect(roleOrgs(applyRemovals(sources([entry()]), new Set(), null))).toBeNull();
  });
});
