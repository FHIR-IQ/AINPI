import { describe, it, expect } from 'vitest';
import type { DigestRow } from '@/lib/provider-digest';
import {
  buildHistory,
  DIRECTORY_WIDE_PCT,
  MEDICARE_GROUP_FIRST_RELEASE,
} from '@/lib/provider-history';

const R1 = '2026-05-08', R2 = '2026-08-20', R3 = '2026-10-07', R4 = '2026-11-03', R5 = '2026-12-10';
const ALL = [R1, R2, R3, R4, R5];

function row(release_date: string, over: Partial<DigestRow> = {}): DigestRow {
  return {
    npi: '1234567893', release_date, kind: 'individual', active: true,
    names: [{ use: 'official', family: 'Example', given: ['Ada'], period_end: null }],
    addresses: [{ use: null, type: 'physical', line: ['1 Main St'], city: 'Town', state: 'PA', postal_code: '15000' }],
    taxonomy_codes: ['207R00000X'],
    role_orgs: [{ org_npi: '2000000002', org_name: 'Example Clinic', active: true, new_patients: true }],
    new_patients: true, identity_verified: null, medicare_enrolled: null,
    medicare_groups: [{ org_pac_id: '9', org_name: 'Example Group', city: 'Town', state: 'PA', zip: '15000', specialty: null }],
    medicare_accepts_assignment: null, telehealth: null, gender: null, credentials: null,
    family_norm: null, given_norm: null, state: null, city: null, zip5: null, lat: null, lng: null,
    ...over,
  };
}
const addr = (line: string, zip = '15000') =>
  ({ use: null, type: 'physical', line: [line], city: 'Town', state: 'PA', postal_code: zip });
const nm = (family: string, given: string[], use: string | null = 'official') =>
  ({ use, family, given, period_end: null });
const org = (org_npi: string | null, org_name: string | null, active: boolean | null = true) =>
  ({ org_npi, org_name, active, new_patients: null });

const pair = (a: Partial<DigestRow>, b: Partial<DigestRow>, from = R1, to = R2) =>
  buildHistory([row(from, a), row(to, b)], ALL);

describe('buildHistory', () => {
  it('name order swap is a change', () => {
    const h = pair(
      { names: [nm('Example', ['Ada']), nm('Sample', ['Ada'])] },
      { names: [nm('Sample', ['Ada']), nm('Example', ['Ada'])] },
    );
    const ch = h.entries[0].changes.filter((c) => c.field === 'name');
    expect(ch).toHaveLength(1);
    expect(ch[0].change).toBe('changed');
    expect(ch[0].before).toContain('Example');
    expect(ch[0].after!.indexOf('Sample')).toBeLessThan(ch[0].after!.indexOf('Example'));
  });

  it('address set reorder is not a change', () => {
    const h = pair(
      { addresses: [addr('1 Main St'), addr('2 Oak Ave')] },
      { addresses: [addr('2 Oak Ave'), addr('1 Main St')] },
    );
    expect(h.entries[0].changes.filter((c) => c.field === 'address')).toEqual([]);
  });

  it('affiliation added and removed', () => {
    const h = pair(
      { role_orgs: [org('2000000002', 'Example Clinic')] },
      { role_orgs: [org(null, 'Other Practice')] },
    );
    const ch = h.entries[0].changes.filter((c) => c.field === 'affiliation');
    expect(ch.map((c) => c.change).sort()).toEqual(['added', 'removed']);
    expect(ch.find((c) => c.change === 'added')!.after).toContain('Other Practice');
    expect(ch.find((c) => c.change === 'removed')!.before).toContain('Example Clinic');
  });

  it('gap release listed in absent_from, not as removal and re-adding', () => {
    const h = buildHistory([row(R1), row(R3)], ALL);
    expect(h.absent_from).toEqual([R2, R4, R5]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0].from_release).toBe(R1);
    expect(h.entries[0].to_release).toBe(R3);
    expect(h.entries[0].changes).toEqual([]);
    expect(h.entries[0].changes.some((c) => c.change === 'removed')).toBe(false);
  });

  it('single release yields no entries', () => {
    const h = buildHistory([row(R3)], ALL);
    expect(h.entries).toEqual([]);
    expect(h.releases).toEqual([R3]);
    expect(h.first_seen).toBe(R3);
    expect(h.absent_from).toEqual([R1, R2, R4, R5]);
  });

  it('absent_from includes releases before first_seen', () => {
    const h = buildHistory([row(R4), row(R5)], ALL);
    expect(h.first_seen).toBe(R4);
    expect(h.absent_from).toEqual([R1, R2, R3]);
  });

  it('input order and duplicate rows do not matter', () => {
    const h = buildHistory([row(R3, { active: false }), row(R1), row(R3, { active: false }), row(R2)], ALL);
    expect(h.releases).toEqual([R1, R2, R3]);
    expect(h.entries.map((e) => e.to_release)).toEqual([R2, R3]);
  });

  it('role entries with neither org_npi nor org_name are ignored', () => {
    const h = pair(
      { role_orgs: [org('2000000002', 'Example Clinic')] },
      { role_orgs: [org('2000000002', 'Example Clinic'), org(null, null), org(null, '  ')] },
    );
    expect(h.entries[0].changes.filter((c) => c.field === 'affiliation')).toEqual([]);
  });

  it('org name change for the same org_npi is not an affiliation change; org_name fallback normalizes', () => {
    const h = pair(
      { role_orgs: [org('2000000002', 'Example Clinic'), org(null, 'Side  Practice, LLC')] },
      { role_orgs: [org('2000000002', 'Example Clinic Renamed'), org(null, 'side practice llc')] },
    );
    expect(h.entries[0].changes.filter((c) => c.field === 'affiliation')).toEqual([]);
  });

  it('an affiliation going inactive is a removal; inactive on both sides is nothing', () => {
    const h = pair(
      { role_orgs: [org('2000000002', 'Example Clinic', true), org('2000000003', 'Old Place', false)] },
      { role_orgs: [org('2000000002', 'Example Clinic', false), org('2000000003', 'Old Place', false)] },
    );
    const ch = h.entries[0].changes.filter((c) => c.field === 'affiliation');
    expect(ch).toHaveLength(1);
    expect(ch[0].change).toBe('removed');
  });

  it('new_patients: null on either side is not a change; true to false is', () => {
    expect(pair({ new_patients: null }, { new_patients: true }).entries[0].changes.filter((c) => c.field === 'new_patients')).toEqual([]);
    expect(pair({ new_patients: false }, { new_patients: null }).entries[0].changes.filter((c) => c.field === 'new_patients')).toEqual([]);
    const ch = pair({ new_patients: true }, { new_patients: false }).entries[0].changes.filter((c) => c.field === 'new_patients');
    expect(ch).toHaveLength(1);
    expect(ch[0].change).toBe('changed');
  });

  it('a malformed (null) field on either side is skipped, not treated as empty', () => {
    const h = pair(
      { names: null, addresses: null, taxonomy_codes: null, role_orgs: null, active: null },
      {},
    );
    expect(h.entries[0].changes).toEqual([]);
    const h2 = pair({}, { addresses: null, taxonomy_codes: null, role_orgs: null, names: null });
    expect(h2.entries[0].changes).toEqual([]);
  });

  it('a genuinely empty list is a real removal', () => {
    const h = pair({}, { addresses: [] });
    expect(h.entries[0].changes.filter((c) => c.field === 'address').map((c) => c.change)).toEqual(['removed']);
  });

  it('medicare_group is compared only when both releases are on or after the new Medicare file', () => {
    expect(MEDICARE_GROUP_FIRST_RELEASE).toBe('2026-12-10');
    const none = pair({ medicare_groups: [] }, { medicare_groups: [{ org_pac_id: '5', org_name: 'New Group', city: null, state: null, zip: null, specialty: null }] }, R4, R5);
    expect(none.entries[0].changes.filter((c) => c.field === 'medicare_group')).toEqual([]);
    const later = buildHistory(
      [row('2026-12-10', { medicare_groups: [] }), row('2027-01-14', { medicare_groups: [{ org_pac_id: '5', org_name: 'New Group', city: null, state: null, zip: null, specialty: null }] })],
      ['2026-12-10', '2027-01-14'],
    );
    const ch = later.entries[0].changes.filter((c) => c.field === 'medicare_group');
    expect(ch.map((c) => c.change)).toEqual(['added']);
    expect(ch[0].after).toContain('New Group');
  });

  it('case, punctuation, spacing and ZIP+4 are not changes, and before/after keep the original text', () => {
    const same = pair(
      { addresses: [addr('1 Main St.', '15000')], names: [nm('O\'Brien', ['Ada'])] },
      { addresses: [addr('1  MAIN ST', '15000-1234')], names: [nm('OBRIEN', ['ADA'])] },
    );
    expect(same.entries[0].changes.filter((c) => c.field === 'address' || c.field === 'name')).toEqual([]);
    const diff = pair({ addresses: [addr('1 Main St.')] }, { addresses: [addr('9 Elm St.')] });
    const ch = diff.entries[0].changes.filter((c) => c.field === 'address');
    expect(ch.find((c) => c.change === 'removed')!.before).toContain('1 Main St.');
    expect(ch.find((c) => c.change === 'added')!.after).toContain('9 Elm St.');
  });

  it('name labels alone are not a change; one changed entry per pair with full ordered lists', () => {
    const labels = pair({ names: [nm('Example', ['Ada'], 'official')] }, { names: [nm('Example', ['Ada'], 'usual')] });
    expect(labels.entries[0].changes.filter((c) => c.field === 'name')).toEqual([]);
    const h = pair(
      { names: [nm('Example', ['Ada'])] },
      { names: [nm('Example', ['Ada']), nm('Example', ['Ada', 'Q'], 'usual'), nm('Sample', ['Ada'], null)] },
    );
    const ch = h.entries[0].changes.filter((c) => c.field === 'name');
    expect(ch).toHaveLength(1);
    expect(ch[0].before).toBe('Example, Ada');
    expect(ch[0].after).toBe('Example, Ada; Example, Ada Q; Sample, Ada');
  });

  it('specialty before and after carry the taxonomy code', () => {
    const h = pair({ taxonomy_codes: ['207R00000X'] }, { taxonomy_codes: ['207R00000X', '363L00000X'] });
    const ch = h.entries[0].changes.filter((c) => c.field === 'specialty');
    expect(ch).toEqual([{ field: 'specialty', change: 'added', before: null, after: '363L00000X', directory_wide_pct: ch[0].directory_wide_pct }]);
  });

  it('active flips are a change', () => {
    const ch = pair({ active: true }, { active: false }).entries[0].changes.filter((c) => c.field === 'active');
    expect(ch).toHaveLength(1);
    expect(ch[0].change).toBe('changed');
  });

  it('directory_wide_pct: consecutive pair carries the measured value, a gap is null', () => {
    const consecutive = buildHistory(
      [row(R3, { names: [nm('A', ['B'])] }), row(R4, { names: [nm('A', ['B']), nm('A', ['B', 'C'])] })], ALL,
    );
    const c = consecutive.entries[0].changes.find((x) => x.field === 'name')!;
    expect(c.directory_wide_pct).toBe(DIRECTORY_WIDE_PCT[`${R3}|${R4}`].individual.name);
    expect(typeof c.directory_wide_pct).toBe('number');
    const gap = buildHistory(
      [row(R2, { names: [nm('A', ['B'])] }), row(R4, { names: [nm('Z', ['Z'])] })], ALL,
    );
    expect(gap.entries[0].changes.find((x) => x.field === 'name')!.directory_wide_pct).toBeNull();
  });

  it('directory_wide_pct is null for an unmeasured kind', () => {
    const h = buildHistory([row(R3, { kind: 'weird', active: true }), row(R4, { kind: 'weird', active: false })], ALL);
    expect(h.entries[0].changes[0].directory_wide_pct).toBeNull();
  });
});
