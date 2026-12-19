import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { buildProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import { NOW, ORG, ORG_B, archived, buildProfile, digest, digestRow } from '../profile-fixtures';

// The 2026-12-19 parity work: network-only roles, endpoints per affiliation, role dates,
// previously listed affiliations and Medicare codes.

const show = (p: ProviderProfile, variant: 'page' | 'sheet' = 'page') => {
  cleanup();
  return render(<ProviderRecordView profile={p} variant={variant} />).container;
};
const sectionText = (c: HTMLElement, id: string) => c.querySelector(`#${id}`)!.closest('section')!.textContent!;
const CMS_DOWN = { checked: false as const, fetched_at: NOW, reason: 'timeout' as const };

describe('an archived profile: roles that name no organization', () => {
  it('are not counted as affiliations, and the page does not mention them', async () => {
    const networkOnly = archived(null, null);
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG, 'EXAMPLE CLINIC'), networkOnly, networkOnly, networkOnly] })));
    const v = buildProfileView(p);
    expect(v.affiliations.unnamed_roles).toBe(0);
    expect(v.affiliations.unread_orgs).toBe(0);
    expect(v.affiliations.items.map((i) => i.name)).toEqual(['Example Clinic']);
    const text = sectionText(show(p), 'affiliations-title');
    expect(text).not.toMatch(/names? no\s+organization/);
  });

  it('still reports a role whose organization has an NPI and no name', async () => {
    const p = await buildProfile(CMS_DOWN, digest(digestRow({ role_orgs: [archived(ORG_B, null), archived(null, null)] })));
    const v = buildProfileView(p);
    expect(v.affiliations.unread_orgs).toBe(1);
    expect(v.affiliations.unnamed_roles).toBe(0);
  });
});
