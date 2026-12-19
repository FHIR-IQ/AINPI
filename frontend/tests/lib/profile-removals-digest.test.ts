import { describe, it, expect } from 'vitest';
import { applyRemovals, type ProfileSources } from '@/lib/profile-removals';
import type { DigestRoleOrg, DigestRow } from '@/lib/provider-digest';

const ORG = '2000000002';
const PARENT = '1999936853';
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

  it('drops both parent keys (unknown, not "none") when the parent NPI is hidden', () => {
    const out = roleOrgs(applyRemovals(sources([entry()]), new Set([PARENT]), new Set([PARENT])));
    expect(out).toEqual([{ org_npi: ORG, org_name: 'Example Clinic', active: true, new_patients: null, period_start: '2012-05-01' }]);
  });

  it('cleans a number out of the parent name and leaves a missing one missing', () => {
    const out = roleOrgs(applyRemovals(sources([entry({ parent_npi: null, parent_name: 'SYSTEM 900-12-3456' }),
      { org_npi: ORG, org_name: 'Old', active: true, new_patients: null }]), new Set(), new Set()));
    expect(out?.[0].parent_name).toBe('SYSTEM');
    expect(out?.[1] && 'parent_name' in out[1]).toBe(false);
  });

  it('withholds every affiliation when the removal list could not be read', () => {
    expect(roleOrgs(applyRemovals(sources([entry()]), new Set(), null))).toBeNull();
  });
});
