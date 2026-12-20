import { describe, expect, it } from 'vitest';
import type { CmsRecord } from '@/lib/cms-fhir';
import { apiProfile, cmsCounts, RAW_UNIT_BYTES, rawCmsUnits, wantsRawCms } from '@/lib/profile-api';
import type { ProviderProfile } from '@/lib/provider-profile';

const at = '2026-12-20T00:00:00.000Z';
const big = (bytes: number) => ({ resourceType: 'Location', id: 'l', pad: 'x'.repeat(bytes) });

const org = {
  checked: true,
  found: true,
  fetched_at: at,
  kind: 'organization',
  resource: { resourceType: 'Organization', id: 'o' },
  staff: { checked: true, complete: false, total: 30000, items: [{ npi: '1234567893', name: 'A', active: true, specialties: [] }] },
  locations: { checked: true, complete: true, total: 2, items: [big(10), big(10)] },
  partial: false,
} as CmsRecord;

describe('wantsRawCms', () => {
  it.each([
    ['cms', true],
    ['CMS', true],
    ['digest, cms', true],
    ['cmsx', false],
    ['', false],
    [null, false],
  ])('%s -> %s', (v, want) => expect(wantsRawCms(v as string | null)).toBe(want));
});

describe('cmsCounts', () => {
  it('keeps an organization staff summary list and counts its raw locations, never as an empty list', () => {
    const c = cmsCounts(org) as Record<string, any>;
    expect(c.resource).toBeUndefined();
    expect(c.staff).toEqual((org as any).staff);
    expect(c.locations).toEqual({ checked: true, complete: true, total: 2, items_omitted: 2 });
    expect('items' in c.locations).toBe(false);
    expect(c.raw_records).toBe('omitted');
  });

  it('leaves an unread or not-found record as it is', () => {
    const unread = { checked: false, fetched_at: at, reason: 'network' } as CmsRecord;
    const none = { checked: true, found: false, fetched_at: at } as CmsRecord;
    expect(cmsCounts(unread)).toEqual(unread);
    expect(cmsCounts(none)).toEqual(none);
    expect(rawCmsUnits(unread)).toBe(0);
  });
});

describe('rawCmsUnits', () => {
  it('charges one unit per started RAW_UNIT_BYTES', () => {
    const one = { ...org, locations: { ...(org as any).locations, items: [big(100)] } } as CmsRecord;
    const three = { ...org, locations: { ...(org as any).locations, items: [big(RAW_UNIT_BYTES), big(RAW_UNIT_BYTES)] } } as CmsRecord;
    expect(rawCmsUnits(one)).toBe(1);
    expect(rawCmsUnits(three)).toBe(3);
  });
});

describe('apiProfile', () => {
  it('returns the profile itself only when raw records were asked for', () => {
    const p = { npi: '1234567893', cms: org } as unknown as ProviderProfile;
    expect(apiProfile(p, true)).toBe(p);
    expect((apiProfile(p, false) as any).cms.raw_records).toBe('omitted');
  });
});
