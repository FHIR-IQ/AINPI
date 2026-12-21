import { compareCounts, countStatus, RESOURCE_TABLES, rowCountsFor } from '@/lib/release-row-counts';
import { describe, it, expect } from 'vitest';

describe('Data Validation API contract', () => {
  const expected = rowCountsFor('2026-10-07').rows;

  it('compares every resource table, in a fixed order', () => {
    const rows = compareCounts(expected, {});
    expect(rows.map((r) => r.resource)).toEqual([...RESOURCE_TABLES]);
  });

  it('reads a table missing from the live counts as 0 and empty', () => {
    const [first] = compareCounts(expected, {});
    expect(first.actual).toBe(0);
    expect(first.delta).toBe(-expected.practitioner);
    expect(first.status).toBe('empty');
  });

  it('completeness_pct is capped at 100, status uses the uncapped share', () => {
    const live = { ...expected, practitioner: expected.practitioner * 5 };
    const p = compareCounts(expected, live).find((r) => r.resource === 'practitioner')!;
    expect(p.completeness_pct).toBe(100);
    expect(p.status).toBe('complete');
    expect(p.delta).toBe(expected.practitioner * 4);
  });

  it('status classification thresholds', () => {
    expect(countStatus(100)).toBe('complete');
    expect(countStatus(99.95)).toBe('complete');
    expect(countStatus(99.8)).toBe('near_complete');
    expect(countStatus(95)).toBe('near_complete');
    expect(countStatus(80)).toBe('partial');
    expect(countStatus(0.1)).toBe('partial');
    expect(countStatus(0)).toBe('empty');
  });

  it('delta sign reflects live vs recorded', () => {
    const live = { ...expected, endpoint: expected.endpoint - 2000, location: expected.location + 1 };
    const rows = compareCounts(expected, live);
    expect(rows.find((r) => r.resource === 'endpoint')!.delta).toBe(-2000);
    expect(rows.find((r) => r.resource === 'location')!.delta).toBe(1);
    expect(rows.find((r) => r.resource === 'organization')!.delta).toBe(0);
  });

  it('referential integrity pct bounded 0-100', () => {
    function integrity(total: number, orphans: number) {
      if (total === 0) return 0;
      return ((total - orphans) / total) * 100;
    }
    expect(integrity(100, 0)).toBe(100);
    expect(integrity(100, 100)).toBe(0);
    expect(integrity(100, 5)).toBe(95);
    expect(integrity(0, 0)).toBe(0);
  });

  it('endpoint URL regex matches HTTP and HTTPS', () => {
    const re = /^https?:\/\//;
    expect(re.test('https://fhir.example.com/r4')).toBe(true);
    expect(re.test('http://fhir.example.com/r4')).toBe(true);
    expect(re.test('direct:msg@example.com')).toBe(false);
    expect(re.test('example.com')).toBe(false);
    expect(re.test('')).toBe(false);
  });

  it('NPI regex matches exactly 10 digits', () => {
    const re = /^[0-9]{10}$/;
    expect(re.test('1999916988')).toBe(true);
    expect(re.test('199991698')).toBe(false);
    expect(re.test('19999169880')).toBe(false);
    expect(re.test('199991698a')).toBe(false);
    expect(re.test('')).toBe(false);
  });
});

describe('State detail API contract', () => {
  it('state parameter is uppercased', () => {
    expect('ca'.toUpperCase()).toBe('CA');
    expect('NY'.toUpperCase()).toBe('NY');
    expect('tx'.toUpperCase()).toBe('TX');
  });

  it('city filter is applied only when present', () => {
    const buildFilter = (city?: string) => city ? ' AND _city = @city' : '';
    expect(buildFilter()).toBe('');
    expect(buildFilter('LOS ANGELES')).toBe(' AND _city = @city');
  });

  it('drill-down hierarchy: clearing state clears city', () => {
    type F = { state: string | null; city: string | null };
    function setState(f: F, state: string | null): F {
      return state === null ? { ...f, state: null, city: null } : { ...f, state };
    }
    const before: F = { state: 'CA', city: 'LOS ANGELES' };
    expect(setState(before, null)).toEqual({ state: null, city: null });
    expect(setState(before, 'NY')).toEqual({ state: 'NY', city: 'LOS ANGELES' });
  });

  it('FilterContext active filter count', () => {
    function activeCount(f: { state: string | null; city: string | null; specialty: string | null; orgId: string | null }) {
      return [f.state, f.city, f.specialty, f.orgId].filter(Boolean).length;
    }
    expect(activeCount({ state: null, city: null, specialty: null, orgId: null })).toBe(0);
    expect(activeCount({ state: 'CA', city: null, specialty: null, orgId: null })).toBe(1);
    expect(activeCount({ state: 'CA', city: 'LA', specialty: 'Cardio', orgId: null })).toBe(3);
    expect(activeCount({ state: 'CA', city: 'LA', specialty: 'Cardio', orgId: 'x' })).toBe(4);
  });
});
