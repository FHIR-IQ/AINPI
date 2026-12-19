import { describe, expect, it } from 'vitest';
import { buildProfileView } from '@/lib/provider-view';
import type { DigestRoleOrg } from '@/lib/provider-digest';
import { buildProfile, digest, digestRow, NOW } from '../profile-fixtures';

const notFound = { checked: true as const, found: false as const, fetched_at: NOW };
const old = (org_npi: string | null, org_name: string | null): DigestRoleOrg => ({ org_npi, org_name, active: true, new_patients: null });
const rebuilt = (org_npi: string | null, org_name: string | null): DigestRoleOrg => ({ ...old(org_npi, org_name), period_start: null, parent_npi: null, parent_name: null });

async function affiliations(role_orgs: DigestRoleOrg[]) {
  const p = await buildProfile(notFound, digest(digestRow({ role_orgs })));
  return buildProfileView(p).affiliations;
}

describe('archived role entries with no organization name or NPI', () => {
  it('on an old-release row, count as roles that name no organization', async () => {
    // A row built before 2026-12-19 cannot tell an unresolved organization from a network membership.
    const a = await affiliations([old('2000000002', 'Example Clinic'), old(null, null)]);
    expect([a.unnamed_roles, a.unread_orgs, a.no_org_roles]).toEqual([0, 0, 1]);
  });

  it('on a rebuilt row, count distinct organizations the file does not name (network roles are not in it)', async () => {
    const a = await affiliations([
      rebuilt('2000000002', 'Example Clinic'),
      { ...rebuilt(null, null), unnamed_org: 1 },
      { ...rebuilt(null, null), unnamed_org: 1, active: false },
      { ...rebuilt(null, null), unnamed_org: 2 },
      rebuilt(null, null), // an organization element with no reference and no display
    ]);
    expect([a.unnamed_roles, a.unread_orgs, a.no_org_roles]).toEqual([0, 3, 0]);
  });

  it('shows an organization named only by the reference display as an affiliation', async () => {
    const a = await affiliations([{ ...rebuilt(null, 'EXAMPLE CLINIC'), org_name_from: 'reference' as const }]);
    expect(a.items.map((i) => i.name)).toEqual(['Example Clinic']);
    expect([a.unnamed_roles, a.unread_orgs]).toEqual([0, 0]);
  });
});
